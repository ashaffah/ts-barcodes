/**
 * GS1 DataBar Expanded and Expanded Stacked encoders (ISO/IEC 24724).
 *
 * Both carry a GS1 element string (up to 74 numeric or 41 alphanumeric
 * characters). The compressed encodation methods for GTIN with weight, price
 * and date are chosen when the data fits them, as in zint and the Rust
 * barcodes crate. Expanded Stacked splits the symbol into rows of 1 to 11
 * columns (pairs of characters around a finder).
 */

import { Barcode, linear, matrix } from "../common/barcode.js";
import { EncodeError } from "../common/types.js";
import { Grid, interleave } from "./databar.js";
import { type AiSegment, GS, encodeElementString, parseParenthesized } from "./element-string.js";
import { type DecodeInput, type Decoded, type ImageView } from "../common/decode.js";
import {
  decodeDataBarExpanded,
  decodeDataBarExpandedStacked,
  decodeDataBarExpandedImage,
  decodeDataBarExpandedStackedImage,
} from "./databar-decode.js";

export const EXP_G_SUM = [0, 348, 1388, 2948, 3988];
export const EXP_T_EVEN = [4, 20, 52, 104, 204];
export const EXP_MODULES = [12, 10, 8, 6, 4];
export const EXP_WIDEST = [7, 5, 4, 3, 1];
export const EXP_CHECKSUM_WEIGHT: readonly number[][] = [
  [1, 3, 9, 27, 81, 32, 96, 77],
  [20, 60, 180, 118, 143, 7, 21, 63],
  [189, 145, 13, 39, 117, 140, 209, 205],
  [193, 157, 49, 147, 19, 57, 171, 91],
  [62, 186, 136, 197, 169, 85, 44, 132],
  [185, 133, 188, 142, 4, 12, 36, 108],
  [113, 128, 173, 97, 80, 29, 87, 50],
  [150, 28, 84, 41, 123, 158, 52, 156],
  [46, 138, 203, 187, 139, 206, 196, 166],
  [76, 17, 51, 153, 37, 111, 122, 155],
  [43, 129, 176, 106, 107, 110, 119, 146],
  [16, 48, 144, 10, 30, 90, 59, 177],
  [109, 116, 137, 200, 178, 112, 125, 164],
  [70, 210, 208, 202, 184, 130, 179, 115],
  [134, 191, 151, 31, 93, 68, 204, 190],
  [148, 22, 66, 198, 172, 94, 71, 2],
  [6, 18, 54, 162, 64, 192, 154, 40],
  [120, 149, 25, 75, 14, 42, 126, 167],
  [79, 26, 78, 23, 69, 207, 199, 175],
  [103, 98, 83, 38, 114, 131, 182, 124],
  [161, 61, 183, 127, 170, 88, 53, 159],
  [55, 165, 73, 8, 24, 72, 5, 15],
  [45, 135, 194, 160, 58, 174, 100, 89],
];
export const EXP_FINDER: readonly number[][] = [
  [1, 8, 4, 1, 1],
  [1, 1, 4, 8, 1],
  [3, 6, 4, 1, 1],
  [1, 1, 4, 6, 3],
  [3, 4, 6, 1, 1],
  [1, 1, 6, 4, 3],
  [3, 2, 8, 1, 1],
  [1, 1, 8, 2, 3],
  [2, 6, 5, 1, 1],
  [1, 1, 5, 6, 2],
  [2, 2, 9, 1, 1],
  [1, 1, 9, 2, 2],
];
export const EXP_FINDER_SEQUENCE: readonly number[][] = [
  [1, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [1, 4, 3, 0, 0, 0, 0, 0, 0, 0, 0],
  [1, 6, 3, 8, 0, 0, 0, 0, 0, 0, 0],
  [1, 10, 3, 8, 5, 0, 0, 0, 0, 0, 0],
  [1, 10, 3, 8, 7, 12, 0, 0, 0, 0, 0],
  [1, 10, 3, 8, 9, 12, 11, 0, 0, 0, 0],
  [1, 2, 3, 4, 5, 6, 7, 8, 0, 0, 0],
  [1, 2, 3, 4, 5, 6, 7, 10, 9, 0, 0],
  [1, 2, 3, 4, 5, 6, 7, 10, 11, 12, 0],
  [1, 2, 3, 4, 5, 8, 7, 10, 9, 12, 11],
];
export const EXP_WEIGHT_ROWS: readonly number[][] = [
  [0, 1, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 5, 6, 3, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 9, 10, 3, 4, 13, 14, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 17, 18, 3, 4, 13, 14, 7, 8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 17, 18, 3, 4, 13, 14, 11, 12, 21, 22, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 17, 18, 3, 4, 13, 14, 15, 16, 21, 22, 19, 20, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 17, 18, 15, 16, 0, 0, 0, 0],
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 17, 18, 19, 20, 21, 22, 0, 0],
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 13, 14, 11, 12, 17, 18, 15, 16, 21, 22, 19, 20],
];

/** Longest element string accepted. */
const MAX_INPUT = 77;
const MAX_DATA_BITS = 252;
/** Room for the general field before the 252-bit limit is checked. */
const MAX_BITS = 1024;
const ROW_HEIGHT = 34;

class Bits {
  readonly bits: boolean[] = [];

  push(value: number, count: number): void {
    for (let i = count - 1; i >= 0; i--) {
      if (this.bits.length >= MAX_BITS) throw EncodeError.dataTooLong();
      this.bits.push(((value >>> i) & 1) === 1);
    }
  }

  get length(): number {
    return this.bits.length;
  }
}

const isDigit = (c: string | undefined) => c !== undefined && c >= "0" && c <= "9";
const isUpper = (c: string) => c >= "A" && c <= "Z";
const isLower = (c: string) => c >= "a" && c <= "z";
const code = (c: string) => c.charCodeAt(0);

/** The number in `s`, or -1 if it has a non-digit. */
function toInt(s: string): number {
  let v = 0;
  for (const c of s) {
    if (!isDigit(c)) return -1;
    v = v * 10 + code(c) - 48;
  }
  return v;
}

function dateValue(s: string, pos: number): number {
  if (pos + 6 > s.length) return -1;
  const yy = toInt(s.slice(pos, pos + 2));
  const mm = toInt(s.slice(pos + 2, pos + 4));
  const dd = toInt(s.slice(pos + 4, pos + 6));
  if (yy < 0 || mm < 1 || mm > 12 || dd < 0 || dd > 31) return -1;
  return yy * 384 + (mm - 1) * 32 + dd;
}

// General purpose field (ISO/IEC 24724 7.2.5.5).

const enum Mode {
  Numeric,
  Alphanumeric,
  IsoIec,
}

export const ALNUM_PUNCT = "*,-./";
export const ISOIEC_PUNCT = "!\"%&'()*+,-./:;<=>?_ ";

function charType(c: string): Mode | undefined {
  if (c === GS || isDigit(c)) return Mode.Numeric;
  if (isUpper(c) || ALNUM_PUNCT.includes(c)) return Mode.Alphanumeric;
  if (isLower(c) || ISOIEC_PUNCT.includes(c)) return Mode.IsoIec;
  return undefined;
}

function nextAre(f: string, i: number, num: number, t: Mode, t2?: Mode): boolean {
  if (i + num > f.length) return false;
  for (let k = i; k < i + num; k++) {
    const ct = charType(f[k]);
    if (!(ct === t || (t2 !== undefined && ct === t2))) return false;
  }
  return true;
}

function restAre(f: string, i: number, num: number, maxNum: number, t: Mode): boolean {
  const rest = f.slice(i);
  return rest.length <= maxNum && rest.length >= num && [...rest].every((c) => charType(c) === t);
}

function nextNone(f: string, i: number, num: number, t: Mode): boolean {
  return [...f.slice(i, i + num)].every((c) => charType(c) !== t);
}

/** Encodes the general field; returns the final mode and a last digit left over. */
function generalField(f: string, bits: Bits): { mode: Mode; lastDigit?: string } {
  let mode = Mode.Numeric;
  let i = 0;
  while (i < f.length) {
    const c = f[i];
    const t = charType(c);
    if (t === undefined) throw EncodeError.invalidCharacter(c);
    if (mode === Mode.Numeric) {
      if (i + 1 < f.length) {
        if (t !== Mode.Numeric || charType(f[i + 1]) !== Mode.Numeric) {
          bits.push(0, 4); // alphanumeric latch
          mode = Mode.Alphanumeric;
        } else {
          const d = (x: string) => (x === GS ? 10 : code(x) - 48);
          bits.push(11 * d(c) + d(f[i + 1]) + 8, 7);
          i += 2;
        }
      } else if (t !== Mode.Numeric) {
        bits.push(0, 4); // alphanumeric latch
        mode = Mode.Alphanumeric;
      } else {
        return { mode, lastDigit: c };
      }
    } else if (mode === Mode.Alphanumeric) {
      if (c === GS) {
        bits.push(15, 5);
        mode = Mode.Numeric;
        i++;
      } else if (t === Mode.IsoIec) {
        bits.push(4, 5); // ISO/IEC 646 latch
        mode = Mode.IsoIec;
      } else if (nextAre(f, i, 6, Mode.Numeric) || restAre(f, i, 4, 5, Mode.Numeric)) {
        bits.push(0, 3); // numeric latch
        mode = Mode.Numeric;
      } else if (isDigit(c)) {
        bits.push(code(c) - 43, 5);
        i++;
      } else if (isUpper(c)) {
        bits.push(code(c) - 33, 6);
        i++;
      } else {
        bits.push(Math.max(0, ALNUM_PUNCT.indexOf(c)) + 58, 6);
        i++;
      }
    } else {
      if (c === GS) {
        bits.push(15, 5);
        mode = Mode.Numeric;
        i++;
      } else {
        const next10NotIso = nextNone(f, i, 10, Mode.IsoIec);
        if (next10NotIso && nextAre(f, i, 4, Mode.Numeric)) {
          bits.push(0, 3); // numeric latch
          mode = Mode.Numeric;
        } else if (next10NotIso && nextAre(f, i, 5, Mode.Alphanumeric, Mode.Numeric)) {
          bits.push(4, 5); // alphanumeric latch
          mode = Mode.Alphanumeric;
        } else if (isDigit(c)) {
          bits.push(code(c) - 43, 5);
          i++;
        } else if (isUpper(c)) {
          bits.push(code(c) - 1, 7);
          i++;
        } else if (isLower(c)) {
          bits.push(code(c) - 7, 7);
          i++;
        } else {
          bits.push(Math.max(0, ISOIEC_PUNCT.indexOf(c)) + 232, 8);
          i++;
        }
      }
    }
  }
  return { mode };
}

// Data encodation (ISO/IEC 24724 7.2.5).

/** The encodation method for element string `s`. */
function method(s: string): number {
  const len = s.length;
  let m = len >= 16 && s[0] === "0" && s[1] === "1" ? 1 : 2;
  if (len >= 20 && m === 1 && s[2] === "9" && s[16] === "3") {
    const dated = (base: number): number | undefined =>
      len === 34 && s[26] === "1" && "1357".includes(s[27]) && dateValue(s, 28) >= 0
        ? base + code(s[27]) - 48
        : undefined;
    if (len >= 26 && s[17] === "1" && s[18] === "0") {
      // (01) with (310x): metric weight.
      const weight = toInt(s.slice(20, 26));
      if (weight >= 0 && weight <= 99999) {
        if (len === 26) {
          m = s[19] === "3" && weight <= 32767 ? 3 : 7;
        } else {
          const d = dated(6);
          if (d !== undefined) m = d;
        }
      }
    } else if (len >= 26 && s[17] === "2" && s[18] === "0") {
      // (01) with (320x): weight in pounds.
      const weight = toInt(s.slice(20, 26));
      if (weight >= 0 && weight <= 99999) {
        if (len === 26) {
          const fits = (s[19] === "2" && weight <= 9999) || (s[19] === "3" && weight <= 22767);
          m = fits ? 4 : 8;
        } else {
          const d = dated(7);
          if (d !== undefined) m = d;
        }
      }
    } else if (s[17] === "9" && s[19] >= "0" && s[19] <= "3") {
      // (01) with (392x) price, or (393x) price with currency.
      if (s[18] === "2") {
        m = 5;
      } else if (len >= 23 && s[18] === "3" && toInt(s.slice(20, 23)) >= 0) {
        m = 6;
      }
    }
  }
  return m;
}

/** The data bits and the symbol character count. */
function encodeData(s: string, charsPerRow: number): { bits: Bits; chars: number } {
  const bits = new Bits();
  bits.push(0, 1); // linkage flag: no composite component
  const m = method(s);
  let readPosn: number;
  if (m === 1) {
    bits.push(4, 3); // "1XX"
    readPosn = 16;
  } else if (m === 2) {
    bits.push(0, 4); // "00XX"
    readPosn = 0;
  } else if (m === 3 || m === 4) {
    bits.push(4 + (m - 3), 4);
    readPosn = 26;
  } else if (m === 5) {
    bits.push(0x30, 7); // "01100XX"
    readPosn = 20;
  } else if (m === 6) {
    bits.push(0x34, 7); // "01101XX"
    readPosn = 23;
  } else {
    bits.push(56 + (m - 7), 7);
    readPosn = s.length;
  }
  if (![...s.slice(0, readPosn)].every((c) => isDigit(c) || c === GS)) {
    throw EncodeError.invalidInput("compressed DataBar Expanded fields must be digits");
  }

  // Compressed data field: GTIN without its indicator 9 or check digit.
  const gtinTriplets = () => {
    for (let i = 3; i < 15; i += 3) bits.push(toInt(s.slice(i, i + 3)), 10);
  };
  if (m === 1) {
    bits.push(code(s[2]) - 48, 4);
    gtinTriplets();
  } else if (m === 3 || m === 4) {
    gtinTriplets();
    const weight = toInt(s.slice(20, 26));
    bits.push(weight + (m === 4 && s[19] === "3" ? 10000 : 0), 15);
  } else if (m === 5 || m === 6) {
    gtinTriplets();
    bits.push(code(s[19]) - 48, 2);
    if (m === 6) bits.push(toInt(s.slice(20, 23)), 10);
  } else if (m >= 7 && m <= 14) {
    gtinTriplets();
    bits.push(toInt(s[19] + s.slice(21, 26)), 20);
    bits.push(s.length === 34 ? dateValue(s, 28) : 38400, 16);
  }

  const { mode, lastDigit } = generalField(s.slice(readPosn), bits);
  const symbolChars = (len: number) => {
    let n = Math.ceil(len / 12) + 1;
    if (charsPerRow > 0 && n % charsPerRow === 1) n++;
    return Math.max(n, 4);
  };
  let chars = symbolChars(bits.length);
  let remainder = 12 * (chars - 1) - bits.length;
  if (lastDigit !== undefined) {
    const d = code(lastDigit) - 48;
    if (remainder >= 4 && remainder <= 6) {
      bits.push(d + 1, 4);
    } else {
      bits.push(d * 11 + 10 + 8, 7); // digit followed by FNC1
    }
    chars = symbolChars(bits.length);
    remainder = 12 * (chars - 1) - bits.length;
  }
  if (bits.length > MAX_DATA_BITS) throw EncodeError.dataTooLong();

  // Padding (7.2.5.5.4).
  if (mode === Mode.Numeric) {
    bits.push(0, 4);
    remainder -= 4;
  }
  while (remainder > 0) {
    bits.push(4, 5);
    remainder -= 5;
  }

  // Variable length symbol field: symbol character count parity and size.
  const at = m === 1 ? 2 : m === 2 ? 3 : m === 5 || m === 6 ? 6 : undefined;
  if (at !== undefined) {
    bits.bits[at] = chars % 2 === 1;
    bits.bits[at + 1] = chars > 14;
  }
  return { bits, chars };
}

function charWidths(value: number): number[] {
  let g = 4;
  while (g > 0 && value < EXP_G_SUM[g]) g--;
  const v = value - EXP_G_SUM[g];
  const out = new Array<number>(8).fill(0);
  interleave(
    out,
    Math.floor(v / EXP_T_EVEN[g]),
    v % EXP_T_EVEN[g],
    EXP_MODULES[g],
    17 - EXP_MODULES[g],
    EXP_WIDEST[g],
    true,
  );
  return out;
}

/** The symbol's element widths (guards left 0), its pattern width and character count. */
function symbolElements(
  segments: readonly AiSegment[],
  charsPerRow: number,
): { elements: number[]; patternWidth: number; symbolChars: number } {
  const s = encodeElementString(segments);
  if (s.length > MAX_INPUT) throw EncodeError.dataTooLong();
  for (const c of s) {
    if (c !== GS && charType(c) === undefined) throw EncodeError.invalidCharacter(c);
  }
  const { bits, chars: symbolChars } = encodeData(s, charsPerRow);
  const dataChars = Math.floor(bits.length / 12);
  const widths: number[][] = [];
  for (let i = 0; i < dataChars; i++) {
    let value = 0;
    for (let b = i * 12; b < i * 12 + 12; b++) value = (value << 1) | (bits.bits[b] ? 1 : 0);
    widths.push(charWidths(value));
  }

  // Check character (7.2.6): weighted sum of element widths mod 211.
  let checksum = 0;
  for (let i = 0; i < dataChars; i++) {
    const row = EXP_WEIGHT_ROWS[Math.floor((dataChars - 2) / 2)][i];
    for (let j = 0; j < 8; j++) checksum += widths[i][j] * EXP_CHECKSUM_WEIGHT[row][j];
  }
  const check = charWidths(211 * (symbolChars - 4) + (checksum % 211));

  const codeblocks = Math.ceil(symbolChars / 2);
  const patternWidth = codeblocks * 5 + symbolChars * 8 + 4;
  const elements = new Array<number>(patternWidth).fill(0);
  const sequence = EXP_FINDER_SEQUENCE[Math.floor((symbolChars - 1) / 2) - 1];
  for (let i = 0; i < codeblocks; i++) {
    const finder = EXP_FINDER[sequence[i] - 1];
    for (let j = 0; j < 5; j++) elements[21 * i + j + 10] = finder[j];
  }
  for (let j = 0; j < 8; j++) elements[2 + j] = check[j];
  for (let i = 1; i < dataChars; i += 2) {
    const k = ((i - 1) / 2) * 21 + 23;
    for (let j = 0; j < 8; j++) elements[k + j] = widths[i][j];
  }
  for (let i = 0; i < dataChars; i += 2) {
    const k = (i / 2) * 21 + 15;
    for (let j = 0; j < 8; j++) elements[k + j] = widths[i][7 - j];
  }
  return { elements, patternWidth, symbolChars };
}

export class DataBarExpanded {
  static readonly symbology = "GS1 DataBar Expanded";

  /**
   * Encode parenthesized GS1 input such as `"(01)98898765432106(3202)012345"`.
   * Each AI must be known, predefined-length AIs must have exactly their data
   * length, and data must be printable ASCII.
   */
  static encode(input: string): Barcode {
    return DataBarExpanded.encodeSegments(parseParenthesized(input.trim()));
  }

  /** Encode AI segments, with the same rules as {@link DataBarExpanded.encode}. */
  static encodeSegments(segments: readonly AiSegment[]): Barcode {
    const { elements, patternWidth } = symbolElements(segments, 0);
    elements[0] = 1;
    elements[1] = 1;
    elements[patternWidth - 2] = 1;
    elements[patternWidth - 1] = 1;
    const bars: boolean[] = [];
    let dark = false;
    for (const w of elements) {
      for (let k = 0; k < w; k++) bars.push(dark);
      dark = !dark;
    }
    return linear(DataBarExpanded.symbology, bars, ROW_HEIGHT);
  }

  /** Decode the GS1 element string (separators as GS). */
  static decode(input: DecodeInput): Decoded {
    return decodeDataBarExpanded(input);
  }

  /** Find and decode the symbol in a grayscale image (see grayscale() for RGBA input). */
  static decodeImage(image: ImageView): Decoded {
    return decodeDataBarExpandedImage(image);
  }
}

/** Options for {@link DataBarExpandedStacked.encode}. */
export interface ExpandedStackedOptions {
  /** Columns (character pairs around a finder) per row, 1 to 11 (default 2). */
  columns?: number;
}

function stackedSeparator(
  g: Grid,
  width: number,
  cols: number,
  sep: number,
  moduleRow: number,
  specialCaseRow: boolean,
  leftToRight: boolean,
  oddLastRow: boolean,
  v2Latch: { value: boolean },
): void {
  const special = specialCaseRow ? 1 : 0;
  for (let j = 4 + special; j < width - 4; j++) g.set(sep, j, !g.get(moduleRow, j));
  let v2 = v2Latch.value;
  let spaceLatch = false;
  const adjust = (x: number) => {
    if (g.get(moduleRow, x)) {
      g.set(sep, x, false);
      spaceLatch = false;
    } else {
      g.set(sep, x, !spaceLatch);
      spaceLatch = !spaceLatch;
    }
  };
  for (let j = 0; j < cols; j++) {
    // 49 = character (17) + finder (15) + character (17); 19 = guard (2) +
    // first character (17).
    let k = 49 * j + 19 + special;
    if (leftToRight) {
      const [start, end] = v2 ? [2, 15] : [0, 13];
      for (let i = start; i < end; i++) adjust(i + k);
    } else {
      if (oddLastRow) k -= 17; // the row starts with a finder
      const [start, end] = v2 ? [14, 2] : [12, 0];
      for (let i = start; i >= end; i--) adjust(i + k);
    }
    v2 = !v2;
  }
  v2Latch.value = v2;
}

export class DataBarExpandedStacked {
  static readonly symbology = "GS1 DataBar Expanded Stacked";

  /**
   * Encode parenthesized GS1 input into DataBar Expanded Stacked, with
   * `options.columns` (default 2) columns per row. Each row is 34 modules
   * high, with three separator rows between rows.
   */
  static encode(input: string, options: ExpandedStackedOptions = {}): Barcode {
    return DataBarExpandedStacked.encodeSegments(parseParenthesized(input.trim()), options);
  }

  /** Encode AI segments, with the same rules as {@link DataBarExpandedStacked.encode}. */
  static encodeSegments(
    segments: readonly AiSegment[],
    options: ExpandedStackedOptions = {},
  ): Barcode {
    const columns = options.columns ?? 2;
    if (!Number.isInteger(columns) || columns < 1 || columns > 11) {
      throw EncodeError.invalidInput("DataBar Expanded Stacked needs 1 to 11 columns");
    }
    const { elements, patternWidth, symbolChars } = symbolElements(segments, columns * 2);
    const dataChars = symbolChars - 1;
    const codeblocks = Math.ceil(symbolChars / 2);
    const stackRows = Math.ceil(codeblocks / columns);

    // Element widths of each row, built before drawing so the symbol width
    // is known.
    interface Row {
      elements: number[];
      columns: number;
      specialCase: boolean;
      leftToRight: boolean;
      width: number;
    }
    const rows: Row[] = [];
    let block = 0;
    for (let r = 0; r < stackRows; r++) {
      const current = r + 1;
      const numColumns = current * columns > codeblocks ? codeblocks - block : columns;
      const els = new Array<number>(2 + 21 * 11 + 2).fill(0);
      els[0] = 1;
      els[1] = 1;
      // Last row, partial, even-numbered, even columns and an odd number of
      // finders: shifted one module right.
      const specialCase =
        current === stackRows &&
        numColumns !== columns &&
        current % 2 === 0 &&
        columns % 2 === 0 &&
        numColumns % 2 === 1;
      if (specialCase) els[0] = 2;
      const leftToRight = columns % 2 === 1 || current % 2 === 1 || specialCase;
      let len = 2;
      let reader = 0;
      for (;;) {
        const start = 2 + block * 21;
        for (let j = 0; j < 21; j++) {
          if (start + j < patternWidth) {
            const at = leftToRight
              ? j + reader * 21 + 2
              : 20 - j + (numColumns - 1 - reader) * 21 + 2;
            els[at] = elements[start + j];
          }
          len++;
        }
        reader++;
        block++;
        if (reader >= columns || block >= codeblocks) break;
      }
      els[len] = 1;
      els[len + 1] = 1;
      const rowEls = els.slice(0, len + 2);
      rows.push({
        elements: rowEls,
        columns: reader,
        specialCase,
        leftToRight,
        width: rowEls.reduce((a, b) => a + b, 0),
      });
    }

    const width = Math.max(...rows.map((r) => r.width));
    const heights: number[] = [];
    for (let r = 0; r < stackRows; r++) {
      if (r > 0) heights.push(1, 1, 1);
      heights.push(ROW_HEIGHT);
    }
    const g = new Grid(width, heights);
    const v2Latch = { value: false };
    rows.forEach((row, r) => {
      const current = r + 1;
      const y = 4 * r;
      const dark = !(current % 2 === 1 || row.specialCase);
      const rowWidth = g.expand(y, 0, dark, row.elements);
      if (current !== 1) {
        for (let j = 5; j < 49 * columns; j += 2) g.set(y - 2, j, true);
        const oddLastRow = current === stackRows && dataChars % 2 === 0;
        // Separator above this row; only the one below a row updates the
        // finder alternation state.
        const latch = { value: v2Latch.value };
        stackedSeparator(
          g,
          rowWidth,
          row.columns,
          y - 1,
          y,
          row.specialCase,
          row.leftToRight,
          oddLastRow,
          latch,
        );
      }
      if (current !== stackRows) {
        stackedSeparator(
          g,
          rowWidth,
          row.columns,
          y + 1,
          y,
          false,
          row.leftToRight,
          false,
          v2Latch,
        );
      }
    });
    return matrix(DataBarExpandedStacked.symbology, g.modules());
  }

  /** Decode the GS1 element string (separators as GS). A linear row is read as DataBar Expanded. */
  static decode(input: DecodeInput): Decoded {
    return decodeDataBarExpandedStacked(input);
  }

  /** Find and decode the symbol in a grayscale image (see grayscale() for RGBA input). */
  static decodeImage(image: ImageView): Decoded {
    return decodeDataBarExpandedStackedImage(image);
  }
}
