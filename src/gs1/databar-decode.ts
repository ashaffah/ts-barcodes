/**
 * Decoders for the GS1 DataBar family: Omnidirectional, Stacked, Stacked
 * Omnidirectional, Limited, Expanded and Expanded Stacked.
 *
 * Element widths are turned back into character values with the inverse of
 * the width generation (`getRSSvalue` in ISO/IEC 24724 Annex B, as in ZXing),
 * the checksums and finder patterns are verified, and the data is written as a
 * GS1 element string (`]e0`).
 */

import {
  ByteOut,
  DecodeError,
  type DecodeInput,
  type Decoded,
  linearRow,
  symbolData,
} from "../common/decode.js";
import {
  CHECKSUM_WEIGHT,
  FINDER,
  G_SUM,
  LTD_CHECKSUM_WEIGHT,
  LTD_FINDER,
  LTD_G_SUM,
  LTD_MODULES,
  LTD_T_EVEN,
  LTD_WIDEST,
  MODULES,
  T_EVEN_ODD,
  WIDEST,
  combins,
  gs1CheckDigit,
} from "./databar.js";
import {
  ALNUM_PUNCT,
  EXP_CHECKSUM_WEIGHT,
  EXP_FINDER,
  EXP_FINDER_SEQUENCE,
  EXP_G_SUM,
  EXP_MODULES,
  EXP_T_EVEN,
  EXP_WEIGHT_ROWS,
  EXP_WIDEST,
  ISOIEC_PUNCT,
} from "./databar-expanded.js";
import {
  type Binary,
  type ImageView,
  MAX_RUNS as MAX_IMAGE_RUNS,
  type ModuleDecoder,
  type Rect,
  attempt,
  barcodeRegion,
  decodeLinear,
  eachView,
  fitModules,
  moduleCount,
  round,
} from "../common/scan.js";

const ID = "]e0";
const GS = 0x1d;
/** Most elements in a row (Expanded with 22 symbol characters has 235). */
const MAX_ELEMENTS = 256;
/** Most symbol rows a stacked symbol has once repeated rows are merged. */
const MAX_ROWS = 64;

// ---- Element widths ----

/** Element widths of `row` and whether the first element is dark. */
function runs(row: readonly boolean[]): [number[], boolean] {
  const out: number[] = [];
  let i = 0;
  while (i < row.length) {
    const start = i;
    while (i < row.length && row[i] === row[start]) i++;
    if (out.length >= MAX_ELEMENTS) throw DecodeError.notFound();
    out.push(i - start);
  }
  return [out, row[0] === true];
}

/** The value encoded by element `widths` (inverse of `getRSSwidths`). */
function rssValue(widths: readonly number[], maxWidth: number, noNarrow: boolean): number {
  const elements = widths.length;
  let n = widths.reduce((a, b) => a + b, 0);
  let val = 0;
  let narrowMask = 0;
  for (let bar = 0; bar < elements - 1; bar++) {
    let elmWidth = 1;
    narrowMask |= 1 << bar;
    while (elmWidth < widths[bar]) {
      let subVal = combins(n - elmWidth - 1, elements - bar - 2);
      if (
        noNarrow &&
        narrowMask === 0 &&
        n - elmWidth - (elements - bar - 1) >= elements - bar - 1
      ) {
        subVal -= combins(n - elmWidth - (elements - bar), elements - bar - 2);
      }
      if (elements - bar - 1 > 1) {
        let lessVal = 0;
        let mxw = n - elmWidth - (elements - bar - 2);
        while (mxw > maxWidth) {
          lessVal += combins(n - elmWidth - mxw - 1, elements - bar - 3);
          mxw--;
        }
        subVal -= lessVal * (elements - 1 - bar);
      } else if (n - elmWidth > maxWidth) {
        subVal--;
      }
      val += subVal;
      elmWidth++;
      narrowMask &= ~(1 << bar);
    }
    n -= elmWidth;
  }
  return val;
}

/** Splits interleaved widths into odd (bar) and even elements. */
function split(w: readonly number[]): [number[], number[]] {
  return [w.filter((_, i) => i % 2 === 0), w.filter((_, i) => i % 2 === 1)];
}

const sum = (a: readonly number[]) => a.reduce((x, y) => x + y, 0);
const same = (a: readonly number[], b: readonly number[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/** Writes "01" and the GTIN-14 of a 13-digit `value`. */
function writeGtin(value: bigint): Decoded {
  const digits = new Array<number>(14).fill(0);
  let v = value;
  for (let i = 12; i >= 0; i--) {
    digits[i] = Number(v % 10n);
    v /= 10n;
  }
  digits[13] = gs1CheckDigit(digits.slice(0, 13));
  const o = new ByteOut();
  o.push(0x30);
  o.push(0x31);
  for (const d of digits) o.push(0x30 + d);
  return o.finish(ID);
}

// ---- Omnidirectional, Stacked, Stacked Omnidirectional ----

/**
 * Decodes the 46 element widths of an Omnidirectional symbol (guards
 * included, starting with the light guard).
 */
function decodeOmni(tw: readonly number[]): Decoded {
  if (!same(tw.slice(0, 2), [1, 1]) || !same(tw.slice(44), [1, 1])) {
    throw DecodeError.notFound();
  }
  const rev = (s: readonly number[]) => s.slice().reverse();
  const widths = [tw.slice(2, 10), rev(tw.slice(15, 23)), rev(tw.slice(36, 44)), tw.slice(23, 31)];
  const chars: number[] = [];
  widths.forEach((w, i) => {
    const outside = i % 2 === 0;
    const [odd, even] = split(w);
    const oddSum = sum(odd);
    const evenSum = sum(even);
    let g = -1;
    for (let k = outside ? 0 : 5; k < (outside ? 5 : 9); k++) {
      if (MODULES[k] === oddSum && MODULES[k + 9] === evenSum) {
        g = k;
        break;
      }
    }
    if (g < 0) throw DecodeError.format("character widths");
    const vOdd = rssValue(odd, WIDEST[g], !outside);
    const vEven = rssValue(even, 9 - WIDEST[g], outside);
    chars.push(G_SUM[g] + (outside ? vOdd * T_EVEN_ODD[g] + vEven : vEven * T_EVEN_ODD[g] + vOdd));
  });
  // The checksum selects both finder patterns.
  let checksum = 0;
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 8; j++) checksum += CHECKSUM_WEIGHT[i][j] * widths[i][j];
  }
  checksum %= 79;
  if (checksum >= 8) checksum++;
  if (checksum >= 72) checksum++;
  const leftFinder = tw.slice(10, 15);
  const rightFinder = [35, 34, 33, 32, 31].map((i) => tw[i]);
  if (
    !same(FINDER[Math.floor(checksum / 9)], leftFinder) ||
    !same(FINDER[checksum % 9], rightFinder)
  ) {
    throw DecodeError.checksum();
  }
  const left = BigInt(chars[0]) * 1597n + BigInt(chars[1]);
  const right = BigInt(chars[2]) * 1597n + BigInt(chars[3]);
  return writeGtin(left * 4_537_077n + right);
}

/** Rows of a matrix symbol with consecutive repeated rows merged. */
function distinctRows(input: DecodeInput): boolean[][] {
  const data = symbolData(input);
  if (data.kind !== "matrix") throw DecodeError.notFound();
  const rows: boolean[][] = [];
  for (const row of data.modules) {
    if (rows.length === 0 || !sameRow(rows[rows.length - 1], row)) {
      if (rows.length >= MAX_ROWS) throw DecodeError.notFound();
      rows.push(row);
    }
  }
  return rows;
}

const sameRow = (a: readonly boolean[], b: readonly boolean[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

export function decodeDataBar(input: DecodeInput): Decoded {
  const [w] = runs(linearRow(input));
  if (w.length !== 45) throw DecodeError.notFound();
  // The light guard at the start was trimmed with the quiet zone.
  return decodeOmni([1, ...w]);
}

/**
 * Decodes the two halves of a stacked symbol: `top` holds the first 23
 * elements and a dark-light pair, `bottom` a dark-light pair and the rest.
 */
function decodeHalves(top: readonly boolean[], bottom: readonly boolean[]): Decoded {
  const [a, aDark] = runs(top);
  const [b, bDark] = runs(bottom);
  // Top: light guard first, 23 elements, then 1 dark and the trailing light
  // (merged with any light padding). Bottom: 1 dark, 1 light, 23 elements.
  if (aDark || a.length !== 25 || !bDark || b.length < 25 || !same(b.slice(0, 2), [1, 1])) {
    throw DecodeError.notFound();
  }
  const tw = Array.from({ length: 46 }, (_, i) => (i < 23 ? a[i] : b[i - 21]));
  return decodeOmni(tw);
}

export function decodeDataBarStacked(input: DecodeInput): Decoded {
  const rows = distinctRows(input);
  if (rows.length !== 3) throw DecodeError.notFound();
  return decodeHalves(rows[0], rows[2]);
}

export function decodeDataBarStackedOmni(input: DecodeInput): Decoded {
  const rows = distinctRows(input);
  if (rows.length !== 5) throw DecodeError.notFound();
  return decodeHalves(rows[0], rows[4]);
}

// ---- Limited ----

export function decodeDataBarLimited(input: DecodeInput): Decoded {
  const [w] = runs(linearRow(input));
  // Guards and the trailing light element were trimmed: 45 elements starting
  // with the dark guard.
  if (w.length !== 45 || w[0] !== 1 || !same(w.slice(43, 45), [1, 1])) {
    throw DecodeError.notFound();
  }
  const pairs = [w.slice(1, 15), w.slice(29, 43)];
  const vals: bigint[] = [];
  let checksum = 0;
  pairs.forEach((p, k) => {
    const [odd, even] = split(p);
    const g = LTD_MODULES.indexOf(sum(odd));
    if (g < 0) throw DecodeError.format("character widths");
    const vOdd = rssValue(odd, LTD_WIDEST[g], false);
    const vEven = rssValue(even, 9 - LTD_WIDEST[g], true);
    vals.push(BigInt(LTD_G_SUM[g] + vOdd * LTD_T_EVEN[g] + vEven));
    p.forEach((x, i) => (checksum += LTD_CHECKSUM_WEIGHT[k][i] * x));
  });
  if (!same(LTD_FINDER[checksum % 89], w.slice(15, 29))) throw DecodeError.checksum();
  return writeGtin(vals[0] * 2_013_571n + vals[1]);
}

// ---- Expanded ----

/** Value of an Expanded symbol character from its 8 widths. */
function expValue(w: readonly number[]): number {
  const [odd, even] = split(w);
  const oddSum = sum(odd);
  const evenSum = sum(even);
  const g = [0, 1, 2, 3, 4].find(
    (k) => EXP_MODULES[k] === oddSum && 17 - EXP_MODULES[k] === evenSum,
  );
  if (g === undefined) throw DecodeError.format("character widths");
  const vOdd = rssValue(odd, EXP_WIDEST[g], true);
  const vEven = rssValue(even, 9 - EXP_WIDEST[g], false);
  return EXP_G_SUM[g] + vOdd * EXP_T_EVEN[g] + vEven;
}

/** Bit string of up to 21 data characters. */
class Bits {
  constructor(
    readonly bits: boolean[],
    readonly len: number,
  ) {}

  get(pos: number, count: number): number | undefined {
    if (pos + count > this.len) return undefined;
    let v = 0;
    for (let i = pos; i < pos + count; i++) v = v * 2 + (this.bits[i] ? 1 : 0);
    return v;
  }
}

/**
 * Decodes the element widths between the guards (`elements[2..pw - 2]` of
 * the linear pattern) into the element string.
 */
function decodeExpanded(inner: readonly number[]): Decoded {
  // Find the symbol character count whose layout has this many elements:
  // check character, then per pair a finder and up to two characters.
  let sc = -1;
  for (let s = 4; s <= 22; s++) {
    if (Math.ceil(s / 2) * 5 + s * 8 === inner.length) {
      sc = s;
      break;
    }
  }
  if (sc < 0) throw DecodeError.notFound();
  const at = (k: number) => inner.slice(k, k + 8);
  const rev = (k: number) => inner.slice(k, k + 8).reverse();
  // Layout (offsets into `inner`): check at 0, finder b at 21b + 8, data
  // character 2b (reversed) at 21b + 13, data character 2b + 1 at 21b + 21.
  const dataChars = sc - 1;
  const widths: number[][] = [];
  for (let i = 0; i < dataChars; i++) {
    widths.push(i % 2 === 0 ? rev((i / 2) * 21 + 13) : at(((i - 1) / 2) * 21 + 21));
  }
  const sequence = EXP_FINDER_SEQUENCE[Math.floor((sc - 1) / 2) - 1];
  for (let b = 0; b < Math.ceil(sc / 2); b++) {
    if (!same(EXP_FINDER[sequence[b] - 1], inner.slice(21 * b + 8, 21 * b + 13))) {
      throw DecodeError.format("finder pattern");
    }
  }

  let checksum = 0;
  widths.forEach((w, i) => {
    const row = EXP_WEIGHT_ROWS[Math.floor((dataChars - 2) / 2)][i];
    for (let j = 0; j < 8; j++) checksum += w[j] * EXP_CHECKSUM_WEIGHT[row][j];
  });
  if (expValue(at(0)) !== 211 * (sc - 4) + (checksum % 211)) throw DecodeError.checksum();

  const bits: boolean[] = [];
  for (const w of widths) {
    const v = expValue(w);
    for (let b = 0; b < 12; b++) bits.push((v & (0x800 >> b)) !== 0);
  }
  const o = new ByteOut();
  decodeExpandedBits(new Bits(bits, dataChars * 12), o);
  return o.finish(ID);
}

function pushDigits(o: ByteOut, value: number, count: number): void {
  o.extend(new TextEncoder().encode(String(value % 10 ** count).padStart(count, "0")));
}

function pushAscii(o: ByteOut, s: string): void {
  for (const c of s) o.push(c.charCodeAt(0));
}

/**
 * Writes "01" and the GTIN-14 for a GTIN whose first digit is `first` and
 * whose next 12 digits are four 10-bit triplets from `pos`.
 */
function pushGtin(bits: Bits, pos: number, first: number, o: ByteOut): number {
  const digits = [first];
  for (let t = 0; t < 4; t++) {
    const v = bits.get(pos + 10 * t, 10);
    if (v === undefined) throw DecodeError.format("short data");
    if (v > 999) throw DecodeError.format("GTIN digits");
    digits.push(Math.floor(v / 100), Math.floor(v / 10) % 10, v % 10);
  }
  pushAscii(o, "01");
  for (const d of digits) o.push(0x30 + d);
  o.push(0x30 + gs1CheckDigit(digits));
  return pos + 40;
}

/**
 * Decodes the encodation method's compressed data field, then the general
 * purpose field (ISO/IEC 24724 7.2.5), into the element string.
 */
function decodeExpandedBits(bits: Bits, o: ByteOut): void {
  const get = (pos: number, n: number) => {
    const v = bits.get(pos, n);
    if (v === undefined) throw DecodeError.format("short data");
    return v;
  };
  let gp: number;
  // Bit 0 is the composite linkage flag.
  if (get(1, 1) === 1) {
    // Method 1: (01), indicator digit in 4 bits.
    gp = pushGtin(bits, 8, get(4, 4), o);
  } else if (get(2, 1) === 0) {
    gp = 5; // Method 2: general purpose field only.
  } else {
    const m4 = get(1, 4);
    if (m4 === 0b0100) {
      // Method 3: (01) and (3103).
      const p = pushGtin(bits, 5, 9, o);
      pushAscii(o, "3103");
      pushDigits(o, get(p, 15), 6);
      gp = p + 15;
    } else if (m4 === 0b0101) {
      // Method 4: (01) and (3202) or (3203).
      const p = pushGtin(bits, 5, 9, o);
      const w = get(p, 15);
      if (w < 10_000) {
        pushAscii(o, "3202");
        pushDigits(o, w, 6);
      } else {
        pushAscii(o, "3203");
        pushDigits(o, w - 10_000, 6);
      }
      gp = p + 15;
    } else {
      const m = get(1, 7);
      if (m >= 0b0110000 && m <= 0b0110111) {
        // Methods 5 and 6: (01) and (392x) or (393x).
        const p = pushGtin(bits, 8, 9, o);
        const x = get(p, 2);
        if (m < 0b0110100) {
          pushAscii(o, "392");
          o.push(0x30 + x);
          gp = p + 2;
        } else {
          pushAscii(o, "393");
          o.push(0x30 + x);
          pushDigits(o, get(p + 2, 10), 3);
          gp = p + 12;
        }
      } else if (m >= 0b0111000 && m <= 0b0111111) {
        // Methods 7 to 14: (01), weight (310x or 320x) and date.
        const method = 7 + (m - 0b0111000);
        const p = pushGtin(bits, 8, 9, o);
        const weight = get(p, 20);
        pushAscii(o, method % 2 === 1 ? "310" : "320");
        o.push(0x30 + Math.floor(weight / 100_000));
        pushDigits(o, weight % 100_000, 6);
        const date = get(p + 20, 16);
        if (date !== 38_400) {
          // (11), (13), (15) or (17) by method.
          o.push(0x31);
          o.push("11357".charCodeAt(Math.floor((method - 7) / 2) + 1));
          pushDigits(o, Math.floor(date / 384), 2);
          pushDigits(o, Math.floor((date % 384) / 32) + 1, 2);
          pushDigits(o, date % 32, 2);
        }
        gp = p + 36;
      } else {
        throw DecodeError.format("encodation method");
      }
    }
  }
  generalField(bits, gp, o);
}

const enum Mode {
  Numeric,
  Alpha,
  Iso,
}

/**
 * Decodes the general purpose field from `pos` (ISO/IEC 24724 7.2.5.5),
 * writing FNC1 as GS and dropping a trailing FNC1.
 */
function generalField(bits: Bits, pos: number, o: ByteOut): void {
  const start = o.length;
  let mode = Mode.Numeric;
  // FNC1 ends a variable-length field and returns to numeric mode.
  const fnc1 = () => {
    mode = Mode.Numeric;
    o.push(GS);
  };
  for (;;) {
    const remaining = bits.len - pos;
    if (mode === Mode.Numeric) {
      if (remaining >= 7 && bits.get(pos, 4) !== 0) {
        const v = bits.get(pos, 7) ?? 0;
        if (v < 8) throw DecodeError.format("numeric value");
        for (const d of [Math.floor((v - 8) / 11), (v - 8) % 11]) {
          if (d === 10) fnc1();
          else o.push(0x30 + d);
        }
        pos += 7;
      } else if (remaining >= 4 && bits.get(pos, 4) !== 0 && remaining < 7) {
        // A final odd digit in 4 bits (value + 1).
        o.push(0x30 + (bits.get(pos, 4) ?? 1) - 1);
        break;
      } else if (remaining >= 4) {
        // 0000: alphanumeric latch (also the start of padding).
        mode = Mode.Alpha;
        pos += 4;
      } else {
        break;
      }
      continue;
    }
    if (bits.get(pos, 3) === 0) {
      mode = Mode.Numeric;
      pos += 3;
      continue;
    }
    const v5 = bits.get(pos, 5);
    if (v5 === undefined) break;
    if (v5 === 0b00100) {
      mode = mode === Mode.Alpha ? Mode.Iso : Mode.Alpha;
      pos += 5;
    } else if (v5 === 15) {
      fnc1();
      pos += 5;
    } else if (v5 >= 5 && v5 < 15) {
      o.push(0x30 + v5 - 5);
      pos += 5;
    } else if (mode === Mode.Alpha) {
      const v6 = bits.get(pos, 6);
      if (v6 === undefined) break;
      if (v6 >= 32 && v6 <= 57) o.push(v6 + 33);
      else if (v6 >= 58 && v6 <= 62) o.push(ALNUM_PUNCT.charCodeAt(v6 - 58));
      else throw DecodeError.format("alphanumeric value");
      pos += 6;
    } else {
      const v7 = bits.get(pos, 7);
      if (v7 !== undefined && v7 >= 64 && v7 <= 89) {
        o.push(v7 + 1);
        pos += 7;
      } else if (v7 !== undefined && v7 >= 90 && v7 <= 115) {
        o.push(v7 + 7);
        pos += 7;
      } else {
        const v8 = bits.get(pos, 8);
        if (v8 === undefined) throw DecodeError.format("short data");
        if (v8 < 232 || v8 - 232 >= ISOIEC_PUNCT.length) {
          throw DecodeError.format("ISO/IEC 646 value");
        }
        o.push(ISOIEC_PUNCT.charCodeAt(v8 - 232));
        pos += 8;
      }
    }
  }
  o.trimTrailing(start, GS);
}

export function decodeDataBarExpanded(input: DecodeInput): Decoded {
  const [w] = runs(linearRow(input));
  const n = w.length;
  // Trimmed row: dark guard, the inner elements, then one or two guard
  // elements depending on whether the last one is dark.
  for (const guards of [1, 2]) {
    if (n > 1 + guards) {
      try {
        return decodeExpanded(w.slice(1, n - guards));
      } catch (e) {
        if (!(e instanceof DecodeError)) throw e;
      }
    }
  }
  throw DecodeError.notFound();
}

export function decodeDataBarExpandedStacked(input: DecodeInput): Decoded {
  // A single row is laid out exactly like DataBar Expanded.
  const data = symbolData(input);
  if (data.kind === "linear") return decodeDataBarExpanded(data);
  const rows = distinctRows(data);
  const n = rows.length;
  if (n === 1) return decodeDataBarExpanded({ kind: "linear", bars: rows[0], height: 1 });
  if (n % 4 !== 1) throw DecodeError.notFound();
  const stackRows = Math.ceil(n / 4);
  // Logical inner elements gathered row by row.
  const inner: number[] = [];
  let columns = 0;
  for (let r = 0; r < stackRows; r++) {
    const [w] = runs(rows[4 * r]);
    const count = w.length;
    // Row elements: two guards, pairs of 21 elements (the last pair may have
    // 13), two guards; a light last guard merges with padding.
    let pairsLen = -1;
    for (let k = 0; k <= 11 && pairsLen < 0; k++) {
      for (const p of [21 * k, 21 * k + 13]) {
        if (p > 0 && (count === p + 4 || count === p + 5)) {
          pairsLen = p;
          break;
        }
      }
    }
    if (pairsLen < 0) throw DecodeError.notFound();
    if (r === 0) columns = Math.floor(pairsLen / 21);
    const special = w[0] === 2;
    const rowNumber = r + 1;
    const leftToRight = columns % 2 === 1 || rowNumber % 2 === 1 || special;
    const seg = w.slice(2, 2 + pairsLen);
    for (let k = 0; k < pairsLen; k++) {
      if (inner.length >= MAX_ELEMENTS) throw DecodeError.notFound();
      inner.push(leftToRight ? seg[k] : seg[pairsLen - 1 - k]);
    }
  }
  return decodeExpanded(inner);
}

// ---- Images ----

/** Cells of the fixed sampling buffer in the Rust version (600 × 64). */
const STACKED_GRID_CELLS = 600 * MAX_ROWS;

/**
 * Reads a stacked DataBar symbol from an image: the module size comes from a
 * row of the top stack row, then the whole symbol is sampled with repeated
 * rows merged. The left edge is tried as the symbol's first module and one
 * module further left, since the first column can be light in every row.
 */
function decodeStackedImage(img: ImageView, decode: ModuleDecoder): Decoded {
  return eachView(img, (bin) => decodeStacked(bin, decode));
}

/** Reads a stacked symbol from `bin` as seen. */
function decodeStacked(bin: Binary, decode: ModuleDecoder): Decoded {
  // The whole image's dark pixels first (a clean image), then the area around
  // the most barcode-like row.
  const whole = bin.boundingBox();
  if (!whole) throw DecodeError.notFound();
  const first = attempt(() => decodeStackedIn(bin, whole, decode));
  if (!(first instanceof DecodeError)) return first;
  const region = barcodeRegion(bin);
  if (!region) throw first;
  const r = attempt(() => decodeStackedIn(bin, region, decode));
  if (r instanceof DecodeError) throw r.kind === "NotFound" ? first : r;
  return r;
}

function decodeStackedIn(bin: Binary, bb: Rect, decode: ModuleDecoder): Decoded {
  const y = bb.top + Math.min(Math.max(Math.floor(bb.height() / 10), 1), bb.height() - 1);
  const [runs, x] = bin.rowRuns(y, bb.left, bb.right);
  const k = moduleCount(runs);
  if (k === undefined) throw DecodeError.notFound();
  const fit = fitModules(runs, x, k);
  if (!fit) throw DecodeError.notFound();
  const [m, firstX] = fit;
  const rows = Math.max(round(bb.height() / m), 1);
  const my = bb.height() / rows;
  let error = DecodeError.notFound();
  for (const lead of [0, 1]) {
    // The fitted row starts at `firstX`; other rows may start whole modules
    // further left.
    const shift = round((firstX - bb.left) / m);
    const x0 = firstX - (shift + lead) * m;
    const cols = round((bb.right + 1 - x0) / m) + 1;
    const kept = bin.sampleDistinctRows(x0, bb.top, m, my, cols, rows, STACKED_GRID_CELLS);
    if (!kept) continue;
    const r = attempt(() =>
      decode({ kind: "matrix", modules: kept, width: cols, height: kept.length }),
    );
    if (!(r instanceof DecodeError)) return r;
    if (r.kind !== "NotFound") error = r;
  }
  throw error;
}

export const decodeDataBarImage = (img: ImageView) =>
  decodeLinear(img, { decode: decodeDataBar, runs: [45, 45] });
export const decodeDataBarLimitedImage = (img: ImageView) =>
  decodeLinear(img, { decode: decodeDataBarLimited, runs: [45, 45] });
export const decodeDataBarExpandedImage = (img: ImageView) =>
  decodeLinear(img, { decode: decodeDataBarExpanded, runs: [25, MAX_IMAGE_RUNS] });
export const decodeDataBarStackedImage = (img: ImageView) =>
  decodeStackedImage(img, decodeDataBarStacked);
export const decodeDataBarStackedOmniImage = (img: ImageView) =>
  decodeStackedImage(img, decodeDataBarStackedOmni);
export const decodeDataBarExpandedStackedImage = (img: ImageView) =>
  decodeStackedImage(img, decodeDataBarExpandedStacked);
