/**
 * Decoders for the linear symbologies: Code 128 (and GS1-128), Code 39, Code
 * 93, Codabar, ITF and ITF-14.
 *
 * Bars are read as element widths. Code 39, Codabar and ITF classify each
 * element as narrow or wide against the midpoint between the narrowest and
 * widest element, so both 2:1 and 3:1 ratios read; Code 128 and Code 93 use
 * module widths.
 */

import {
  ByteOut,
  DecodeError,
  type DecodeInput,
  type Decoded,
  linearRow,
  symbolData,
} from "../common/decode.js";
import { CHARS as CODABAR_CHARS, GUARDS as CODABAR_GUARDS } from "./codabar.js";
import { TABLE as CODE39_TABLE } from "./code39.js";
import {
  CHARS as CODE93_CHARS,
  PATTERNS as CODE93_PATTERNS,
  START_STOP,
  checkValue,
} from "./code93.js";
import { FNC1, PATTERNS, STOP, computeCheck } from "./code128.js";
import { TABLE as ITF_TABLE, gs1CheckDigit } from "./itf.js";
import { type ImageView, MAX_RUNS as MAX_IMAGE_RUNS, decodeLinear } from "../common/scan.js";

/** Most elements (bars and spaces) a decoded row may have. */
const MAX_RUNS = 4096;

/** Element widths of `row`, which starts with a bar. */
export function runs(row: readonly boolean[]): number[] {
  const out: number[] = [];
  let i = 0;
  while (i < row.length) {
    const start = i;
    while (i < row.length && row[i] === row[start]) i++;
    if (out.length >= MAX_RUNS) throw DecodeError.format("too many bars");
    out.push(i - start);
  }
  return out;
}

/**
 * Narrow/wide classification: wide when above the midpoint of the narrowest
 * and widest element.
 */
function wideThreshold(widths: readonly number[]): number {
  return Math.min(...widths) + Math.max(...widths);
}

const isWide = (w: number, threshold: number) => 2 * w > threshold;

const samePattern = (a: readonly boolean[], b: readonly boolean[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

function findKey(table: Record<string, boolean[]>, pattern: readonly boolean[]) {
  return Object.keys(table).find((k) => samePattern(table[k], pattern));
}

// ---- Code 128 ----

/** The data of a Code 128 symbol and the identifier modifier (1 = GS1). */
function decodeCode128Row(row: readonly boolean[], out: ByteOut): number {
  const w = runs(row);
  const n = w.length;
  if (n < 7 + 6 * 3 || (n - 7) % 6 !== 0) throw DecodeError.notFound();
  if (!w.slice(n - 7).every((x, i) => x === [2, 3, 3, 1, 1, 1, 2][i])) {
    throw DecodeError.notFound();
  }
  const count = (n - 7) / 6;
  const values: number[] = [];
  for (let k = 0; k < count; k++) {
    const v = PATTERNS.slice(0, STOP).findIndex((p) =>
      p.slice(0, 6).every((x, j) => x === w[6 * k + j]),
    );
    if (v < 0) throw DecodeError.format("symbol pattern");
    values.push(v);
  }
  const start = values[0];
  const data = values.slice(1, count - 1);
  if (start < 103 || start > 105) throw DecodeError.notFound();
  if (computeCheck(values.slice(0, count - 1)) !== values[count - 1]) {
    throw DecodeError.checksum();
  }

  const A = 0;
  const B = 1;
  const C = 2;
  let set = start - 103;
  let modifier = 0;
  let shifted = false;
  let upper = false;
  let shiftUpper = false;
  // FNC4: one shifted character, or (twice) a latch, adds 128.
  const put = (c: number) => {
    const hi = shiftUpper !== upper ? 128 : 0;
    shiftUpper = false;
    out.push((c + hi) & 0xff);
  };
  for (let i = 0; i < data.length; i++) {
    const v = data[i];
    const current = shifted ? (set === A ? B : A) : set;
    shifted = false;
    if (v === FNC1) {
      if (i === 0) {
        modifier = 1;
      } else if (out.length === 1 && modifier === 0 && i === 1) {
        modifier = 2;
      } else {
        out.push(0x1d);
      }
      continue;
    }
    if (current === C && v <= 99) {
      out.push(0x30 + Math.floor(v / 10));
      out.push(0x30 + (v % 10));
    } else if ((current === A && v <= 63) || (current === B && v <= 95)) {
      put(v + 0x20);
    } else if (current === A && v <= 95) {
      put(v - 64);
    } else if (current !== C && v === 96) {
      // FNC3: reader programming
    } else if (current !== C && v === 97) {
      modifier = 4; // FNC2: message append
    } else if (current !== C && v === 98) {
      shifted = true; // SHIFT
    } else if (current !== C && v === 99) {
      set = C; // CODE C
    } else if ((current === A || current === C) && v === 100) {
      set = B; // CODE B
    } else if ((current === B || current === C) && v === 101) {
      set = A; // CODE A
    } else if ((current === A && v === 101) || (current === B && v === 100)) {
      // FNC4
      if (shiftUpper) {
        upper = !upper;
        shiftUpper = false;
      } else {
        shiftUpper = true;
      }
    } else {
      throw DecodeError.format("symbol value");
    }
  }
  return modifier;
}

/**
 * Decodes the data bytes. FNC1 in first position sets `]C1` (GS1) and is not
 * written; later FNC1 characters are written as GS (0x1D).
 */
export function decodeCode128(input: DecodeInput): Decoded {
  const o = new ByteOut();
  const modifier = decodeCode128Row(linearRow(input), o);
  return o.finish(`]C${modifier}`);
}

/**
 * Decodes the GS1 element string (separators as GS); a Code 128 symbol
 * without FNC1 in first position is not GS1-128.
 */
export function decodeGs1_128(input: DecodeInput): Decoded {
  const d = decodeCode128(input);
  if (d.identifier !== "]C1") throw DecodeError.notFound();
  return d;
}

// ---- Code 39 ----

/**
 * Decodes standard Code 39 (no full ASCII, no check digit), without the `*`
 * start and stop characters.
 */
export function decodeCode39(input: DecodeInput): Decoded {
  const w = runs(linearRow(input));
  const n = w.length;
  // Start (9 elements), then a gap and 9 elements per character.
  if (n < 19 || (n - 9) % 10 !== 0) throw DecodeError.notFound();
  const t = wideThreshold(w);
  const charAt = (k: number): string | undefined => {
    const pattern = w.slice(10 * k, 10 * k + 9).map((x) => isWide(x, t));
    return findKey(CODE39_TABLE, pattern);
  };
  const chars = (n - 9) / 10 + 1;
  // An unknown start or stop pattern means this is not Code 39.
  if (charAt(0) !== "*" || charAt(chars - 1) !== "*") throw DecodeError.notFound();
  const o = new ByteOut();
  for (let k = 1; k < chars - 1; k++) {
    const c = charAt(k);
    if (c === undefined) throw DecodeError.format("character pattern");
    if (c === "*") throw DecodeError.format("start/stop inside data");
    o.push(c.charCodeAt(0));
  }
  return o.finish("]A0");
}

// ---- Code 93 ----

const inRange = (c: number, lo: string, hi: string) =>
  c >= lo.charCodeAt(0) && c <= hi.charCodeAt(0);

/**
 * Decodes the data, checking both check characters and expanding the full
 * ASCII shift pairs `($)`, `(%)`, `(/)` and `(+)`.
 */
export function decodeCode93(input: DecodeInput): Decoded {
  const row = linearRow(input);
  // Start, characters and stop (9 modules each), then a termination bar.
  if (row.length < 9 * 4 + 1 || (row.length - 1) % 9 !== 0 || !row[row.length - 1]) {
    throw DecodeError.notFound();
  }
  const count = (row.length - 1) / 9;
  const values: number[] = [];
  for (let k = 0; k < count; k++) {
    let bits = 0;
    for (let j = 0; j < 9; j++) bits = (bits << 1) | (row[9 * k + j] ? 1 : 0);
    const v = CODE93_PATTERNS.indexOf(bits);
    if (v < 0) throw DecodeError.format("character pattern");
    values.push(v);
  }
  if (values[0] !== START_STOP || values[count - 1] !== START_STOP) throw DecodeError.notFound();
  const all = values.slice(1, count - 1);
  const n = all.length;
  if (
    n < 2 ||
    checkValue(all.slice(0, n - 2), 20) !== all[n - 2] ||
    checkValue(all.slice(0, n - 1), 15) !== all[n - 1]
  ) {
    throw DecodeError.checksum();
  }
  const data = all.slice(0, n - 2);
  const o = new ByteOut();
  let i = 0;
  while (i < data.length) {
    const v = data[i];
    if (v === START_STOP) throw DecodeError.format("start/stop inside data");
    if (v < 43) {
      o.push(CODE93_CHARS.charCodeAt(v));
      i++;
      continue;
    }
    // Shift character: the next character selects an ASCII value.
    if (i + 1 >= data.length) throw DecodeError.format("shift at end");
    const next = data[i + 1];
    const c = next < 43 ? CODE93_CHARS.charCodeAt(next) : 0;
    let decoded: number;
    if (v === 43 && inRange(c, "A", "Z"))
      decoded = c - 64; // ($): control characters
    else if (v === 44 && inRange(c, "A", "E"))
      decoded = c - 38; // (%): ESC to US
    else if (v === 44 && inRange(c, "F", "J"))
      decoded = c - 11; // ; < = > ?
    else if (v === 44 && inRange(c, "K", "O"))
      decoded = c + 16; // [ \ ] ^ _
    else if (v === 44 && inRange(c, "P", "T"))
      decoded = c + 43; // { | } ~ DEL
    else if (v === 44 && c === 0x55)
      decoded = 0; // U
    else if (v === 44 && c === 0x56)
      decoded = 0x40; // V: @
    else if (v === 44 && c === 0x57)
      decoded = 0x60; // W: `
    else if (v === 44 && inRange(c, "X", "Z")) decoded = 127;
    else if (v === 45 && inRange(c, "A", "O"))
      decoded = c - 32; // (/): ! to /
    else if (v === 45 && c === 0x5a)
      decoded = 0x3a; // Z: colon
    else if (v === 46 && inRange(c, "A", "Z"))
      decoded = c + 32; // (+): lower case
    else throw DecodeError.format("shift pair");
    o.push(decoded);
    i += 2;
  }
  return o.finish("]G0");
}

// ---- Codabar ----

/**
 * Decodes the data with its start and stop characters (A to D), as ZXing
 * reports it; the Codabar encoder adds `A` and `B`.
 */
export function decodeCodabar(input: DecodeInput): Decoded {
  const w = runs(linearRow(input));
  const n = w.length;
  // 7 elements per character with a gap between characters.
  if (n < 15 || (n - 7) % 8 !== 0) throw DecodeError.notFound();
  const t = wideThreshold(w);
  const chars = (n - 7) / 8 + 1;
  const o = new ByteOut();
  for (let k = 0; k < chars; k++) {
    const pattern = w.slice(8 * k, 8 * k + 7).map((x) => isWide(x, t));
    const edge = k === 0 || k === chars - 1;
    const c = findKey(edge ? CODABAR_GUARDS : CODABAR_CHARS, pattern);
    if (c === undefined) {
      throw edge ? DecodeError.notFound() : DecodeError.format("character pattern");
    }
    o.push(c.charCodeAt(0));
  }
  return o.finish("]F0");
}

// ---- ITF and ITF-14 ----

/** Digits of an ITF symbol (start NNNN, digit pairs, stop WNN). */
function decodeItfRow(row: readonly boolean[], out: ByteOut): void {
  const w = runs(row);
  const n = w.length;
  if (n < 4 + 10 + 3 || (n - 7) % 10 !== 0) throw DecodeError.notFound();
  const t = wideThreshold(w);
  if (
    w.slice(0, 4).some((x) => isWide(x, t)) ||
    !isWide(w[n - 3], t) ||
    isWide(w[n - 2], t) ||
    isWide(w[n - 1], t)
  ) {
    throw DecodeError.notFound();
  }
  for (let p = 0; p < (n - 7) / 10; p++) {
    const el = w.slice(4 + 10 * p, 14 + 10 * p);
    for (let half = 0; half < 2; half++) {
      const pattern = [0, 1, 2, 3, 4].map((j) => isWide(el[2 * j + half], t));
      const d = ITF_TABLE.findIndex((q) => samePattern(q, pattern));
      if (d < 0) throw DecodeError.format("digit pattern");
      out.push(0x30 + d);
    }
  }
}

export function decodeItf(input: DecodeInput): Decoded {
  const o = new ByteOut();
  decodeItfRow(linearRow(input), o);
  return o.finish("]I0");
}

/**
 * Decodes the 14 digits and verifies the check digit. Takes the matrix the
 * ITF-14 encoder returns (the middle row is read and the bearer bars are
 * skipped) or a plain linear ITF row.
 */
export function decodeItf14(input: DecodeInput): Decoded {
  const data = symbolData(input);
  let row: boolean[];
  if (data.kind === "matrix") {
    const mid = data.modules[Math.floor(data.height / 2)];
    if (!mid) throw DecodeError.notFound();
    // Skip the bearer bars at both ends, then the quiet zone.
    const start = mid.indexOf(false);
    if (start < 0) throw DecodeError.notFound();
    const end = mid.lastIndexOf(false) + 1;
    row = linearRow({ kind: "linear", bars: mid.slice(start, end), height: 1 });
  } else {
    row = linearRow(data);
  }
  const o = new ByteOut();
  decodeItfRow(row, o);
  const d = o.finish("]I1");
  if (d.bytes.length !== 14) throw DecodeError.notFound();
  const digits = Array.from(d.bytes, (b) => b - 0x30);
  if (gs1CheckDigit(digits.slice(0, 13)) !== digits[13]) throw DecodeError.checksum();
  return d;
}

// ---- Images ----

const image =
  (decode: (input: DecodeInput) => Decoded, min: number, max = MAX_IMAGE_RUNS) =>
  (img: ImageView) =>
    decodeLinear(img, { decode, runs: [min, max] });

export const decodeCode128Image = image(decodeCode128, 19);
export const decodeGs1_128Image = image(decodeGs1_128, 25);
export const decodeCode39Image = image(decodeCode39, 29);
export const decodeCode93Image = image(decodeCode93, 31);
export const decodeCodabarImage = image(decodeCodabar, 15);
export const decodeItfImage = image(decodeItf, 17);
export const decodeItf14Image = image(decodeItf14, 77, 77);
