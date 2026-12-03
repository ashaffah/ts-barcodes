/**
 * PDF417 barcode encoder.
 *
 * Text, numeric and byte compaction chosen per run of input, as ZXing's
 * automatic mode does, Reed–Solomon error correction over GF(929) and the
 * standard ISO/IEC 15438 low-level codeword patterns. Input is taken as UTF-8
 * bytes without an ECI. Each row is emitted three times so square-module
 * rendering produces the tall rows a scanner needs.
 */

import { Barcode, matrix } from "../common/barcode.js";
import { EncodeError } from "../common/types.js";
import { CODEWORD_TABLE } from "./pdf417-table.js";
import { type DecodeInput, type Decoded, type ImageView } from "../common/decode.js";
import { decodePdf417, readPdf417 } from "./pdf417-decode.js";

const START_PATTERN = 0x1fea8;
const STOP_PATTERN = 0x3fa29;
const PRIME = 929;
/** Maximum total codewords (data + EC) in a symbol. */
const MAX_CW = 929;
const MAX_EC = 64;
const MAX_COLS = 30;
const MAX_ROWS = 90;
const ROW_HEIGHT = 3;

// EC generator coefficients (ISO/IEC 15438), levels 0..5. Source: ZXing.
const EC_COEFFICIENTS: readonly (readonly number[])[] = [
  [27, 917],
  [522, 568, 723, 809],
  [237, 308, 436, 284, 646, 653, 428, 379],
  [274, 562, 232, 755, 599, 524, 801, 132, 295, 116, 442, 428, 295, 42, 176, 65],
  [
    361, 575, 922, 525, 176, 586, 640, 321, 536, 742, 677, 742, 687, 284, 193, 517, 273, 494, 263,
    147, 593, 800, 571, 320, 803, 133, 231, 390, 685, 330, 63, 410,
  ],
  [
    539, 422, 6, 93, 862, 771, 453, 106, 610, 287, 107, 505, 733, 877, 381, 612, 723, 476, 462, 172,
    430, 609, 858, 822, 543, 376, 511, 400, 672, 762, 283, 184, 440, 35, 519, 31, 460, 594, 225,
    535, 517, 352, 605, 158, 651, 201, 488, 502, 648, 733, 717, 83, 404, 97, 280, 771, 840, 629, 4,
    381, 843, 623, 264, 543,
  ],
];

function generateEc(data: number[], level: number): number[] {
  const coeff = EC_COEFFICIENTS[level];
  const k = coeff.length;
  const e = new Array<number>(MAX_EC).fill(0);
  for (const cwv of data) {
    const t1 = (cwv + e[k - 1]) % PRIME;
    for (let j = k - 1; j >= 1; j--) {
      const t2 = (t1 * coeff[j]) % PRIME;
      e[j] = (e[j - 1] + (PRIME - t2)) % PRIME;
    }
    e[0] = (PRIME - ((t1 * coeff[0]) % PRIME)) % PRIME;
  }
  const out = new Array<number>(k).fill(0);
  for (let i = 0; i < k; i++) {
    const v = e[k - 1 - i];
    out[i] = v !== 0 ? PRIME - v : 0;
  }
  return out;
}

// ---- High-level encoding (ISO/IEC 15438 5.4, after ZXing) ----

const LATCH_TEXT = 900;
const LATCH_BYTE_PADDED = 901;
const LATCH_NUMERIC = 902;
const SHIFT_BYTE = 913;
const LATCH_BYTE = 924;

/** Text compaction mixed submode, by value (NUL marks an unused value). */
const MIXED = "0123456789&\r\t,:#-.$/+%*=^\0 \0\0\0";
/** Text compaction punctuation submode, by value (NUL marks an unused value). */
const PUNCTUATION = ";<>@[\\]_`~!\r\t,:\n-.$/\"|*()?{}'\0";

// Text compaction values that switch submode.
const PS = 29; // punctuation shift (alpha, lower, mixed) or alpha latch (punctuation)
const ML = 28; // mixed latch (alpha, lower) or alpha latch (mixed)
const LL = 27; // lower latch (alpha, mixed) or alpha shift (lower)
const PL = 25; // punctuation latch (mixed)

const enum Submode {
  Alpha,
  Lower,
  Mixed,
  Punctuation,
}

function valueIn(table: string, b: number): number | undefined {
  if (b === 0) return undefined;
  const v = table.indexOf(String.fromCharCode(b));
  return v < 0 ? undefined : v;
}

const isUpper = (b: number) => b === 0x20 || (b >= 0x41 && b <= 0x5a);
const isLower = (b: number) => b === 0x20 || (b >= 0x61 && b <= 0x7a);
const isText = (b: number) => b === 0x09 || b === 0x0a || b === 0x0d || (b >= 32 && b <= 126);
const isDigit = (b: number) => b >= 0x30 && b <= 0x39;

/** Codeword output; more than {@link MAX_CW} codewords is DataTooLong. */
class Out {
  readonly cw: number[] = [0]; // [0] is the length descriptor
  push(v: number): void {
    if (this.cw.length >= MAX_CW) throw EncodeError.dataTooLong();
    this.cw.push(v);
  }
}

/**
 * Text compaction of `data` (all text bytes) from `submode`; returns the
 * submode at the end. Two values are packed per codeword.
 */
function encodeText(data: readonly number[], submode: Submode, out: Out): Submode {
  let half: number | undefined;
  const put = (v: number) => {
    if (half === undefined) {
      half = v;
    } else {
      out.push(half * 30 + v);
      half = undefined;
    }
  };
  const spaceValue = (b: number, base: number) => (b === 0x20 ? 26 : b - base);
  const punct = (b: number) => {
    put(PS);
    put(valueIn(PUNCTUATION, b) ?? 0);
  };
  let i = 0;
  while (i < data.length) {
    const b = data[i];
    if (submode === Submode.Alpha) {
      if (isUpper(b)) {
        put(spaceValue(b, 0x41));
      } else if (isLower(b)) {
        put(LL);
        submode = Submode.Lower;
        continue;
      } else if (valueIn(MIXED, b) !== undefined) {
        put(ML);
        submode = Submode.Mixed;
        continue;
      } else {
        punct(b);
      }
    } else if (submode === Submode.Lower) {
      if (isLower(b)) {
        put(spaceValue(b, 0x61));
      } else if (isUpper(b)) {
        // Alpha shift for one character.
        put(LL);
        put(b - 0x41);
      } else if (valueIn(MIXED, b) !== undefined) {
        put(ML);
        submode = Submode.Mixed;
        continue;
      } else {
        punct(b);
      }
    } else if (submode === Submode.Mixed) {
      const v = valueIn(MIXED, b);
      if (v !== undefined) {
        put(v);
      } else if (isUpper(b)) {
        put(ML); // alpha latch
        submode = Submode.Alpha;
        continue;
      } else if (isLower(b)) {
        put(LL);
        submode = Submode.Lower;
        continue;
      } else if (i + 1 < data.length && valueIn(PUNCTUATION, data[i + 1]) !== undefined) {
        put(PL);
        submode = Submode.Punctuation;
        continue;
      } else {
        punct(b);
      }
    } else {
      const v = valueIn(PUNCTUATION, b);
      if (v !== undefined) {
        put(v);
      } else {
        put(PS); // alpha latch
        submode = Submode.Alpha;
        continue;
      }
    }
    i++;
  }
  if (half !== undefined) out.push(half * 30 + PS);
  return submode;
}

/**
 * Numeric compaction: each group of up to 44 digits, prefixed with 1, is
 * written in base 900.
 */
function encodeNumeric(digits: readonly number[], out: Out): void {
  for (let g = 0; g < digits.length; g += 44) {
    let num = BigInt("1" + String.fromCharCode(...digits.slice(g, g + 44)));
    const rev: number[] = [];
    while (num > 0n) {
      rev.push(Number(num % 900n));
      num /= 900n;
    }
    for (let k = rev.length - 1; k >= 0; k--) out.push(rev[k]);
  }
}

/**
 * Byte compaction of `bytes`. From text mode a single byte uses Shift to Byte;
 * otherwise 924 latches for a multiple of 6 bytes and 901 for others.
 */
function encodeBinary(bytes: readonly number[], fromText: boolean, out: Out): void {
  if (bytes.length === 1 && fromText) {
    out.push(SHIFT_BYTE);
  } else {
    out.push(bytes.length % 6 === 0 ? LATCH_BYTE : LATCH_BYTE_PADDED);
  }
  let i = 0;
  for (; i + 6 <= bytes.length; i += 6) {
    let t = 0n;
    for (let j = 0; j < 6; j++) t = (t << 8n) | BigInt(bytes[i + j]);
    const five = new Array<number>(5);
    for (let k = 4; k >= 0; k--) {
      five[k] = Number(t % 900n);
      t /= 900n;
    }
    for (const v of five) out.push(v);
  }
  for (; i < bytes.length; i++) out.push(bytes[i]);
}

function digitRun(data: readonly number[], from: number): number {
  let i = from;
  while (i < data.length && isDigit(data[i])) i++;
  return i - from;
}

/** Text bytes from `from` up to the next run of 13 digits or non-text byte. */
function textRun(data: readonly number[], from: number): number {
  let i = from;
  while (i < data.length) {
    const digits = Math.min(digitRun(data, i), 13);
    if (digits >= 13) return i - from;
    if (digits > 0) {
      i += digits;
      continue;
    }
    if (!isText(data[i])) break;
    i++;
  }
  return i - from;
}

/** Bytes from `from` up to the next run of 13 digits. */
function binaryRun(data: readonly number[], from: number): number {
  let i = from;
  while (i < data.length && digitRun(data, i) < 13) i++;
  return i - from;
}

/**
 * Encodes `data` into data codewords, choosing numeric compaction for runs of
 * 13 digits or more, text compaction for runs of 5 text bytes or more, and
 * byte compaction otherwise (ZXing's automatic mode). The symbol starts in
 * text compaction, alpha submode.
 */
function highLevel(data: readonly number[], out: Out): void {
  type Mode = "text" | "byte" | "numeric";
  let mode: Mode = "text";
  let submode = Submode.Alpha;
  let p = 0;
  while (p < data.length) {
    const n = digitRun(data, p);
    if (n >= 13) {
      out.push(LATCH_NUMERIC);
      mode = "numeric";
      submode = Submode.Alpha;
      encodeNumeric(data.slice(p, p + n), out);
      p += n;
      continue;
    }
    const t = textRun(data, p);
    if (t >= 5 || n === data.length) {
      if (mode !== "text") {
        out.push(LATCH_TEXT);
        mode = "text";
        submode = Submode.Alpha;
      }
      submode = encodeText(data.slice(p, p + t), submode, out);
      p += t;
      continue;
    }
    const b = Math.max(binaryRun(data, p), 1);
    if (b === 1 && mode === "text") {
      encodeBinary(data.slice(p, p + 1), true, out);
    } else {
      encodeBinary(data.slice(p, p + b), false, out);
      mode = "byte";
      submode = Submode.Alpha;
    }
    p += b;
  }
}

// ---- Symbol geometry ----

function isqrt(n: number): number {
  return n === 0 ? 0 : Math.floor(Math.sqrt(n));
}

function recommendedLevel(dataCw: number): number {
  if (dataCw <= 40) return 2;
  if (dataCw <= 160) return 3;
  if (dataCw <= 320) return 4;
  return 5;
}

function dimensions(total: number): [number, number] {
  const start = Math.min(Math.max(isqrt(total), 1), MAX_COLS);
  for (let c = start; c <= MAX_COLS; c++) {
    const r = Math.ceil(total / c);
    if (r >= 3 && r <= MAX_ROWS) return [r, c];
  }
  for (let c = start - 1; c >= 1; c--) {
    const r = Math.ceil(total / c);
    if (r >= 3 && r <= MAX_ROWS) return [r, c];
  }
  throw EncodeError.dataTooLong();
}

function rowIndicators(
  y: number,
  r: number,
  c: number,
  level: number,
  cluster: number,
): [number, number] {
  const base = 30 * Math.floor(y / 3);
  if (cluster === 0) return [base + Math.floor((r - 1) / 3), base + (c - 1)];
  if (cluster === 1) return [base + level * 3 + ((r - 1) % 3), base + Math.floor((r - 1) / 3)];
  return [base + (c - 1), base + level * 3 + ((r - 1) % 3)];
}

function rowWidth(cols: number): number {
  return 17 * (cols + 3) + 18;
}

export class Pdf417 {
  static readonly symbology = "PDF417";

  /**
   * Encode `input` (as UTF-8 bytes) into a PDF417 barcode, with automatic
   * text, numeric and byte compaction and the EC level auto-selected.
   */
  static encode(input: string): Barcode {
    if (input.length === 0) throw EncodeError.invalidInput("PDF417 input must not be empty");

    const out = new Out();
    highLevel(Array.from(new TextEncoder().encode(input)), out);
    const cw = out.cw;
    const payloadEnd = cw.length;

    const level = recommendedLevel(payloadEnd);
    const ec = 1 << (level + 1);

    const [rows, cols] = dimensions(payloadEnd + ec);
    const capacity = rows * cols;
    const dataLen = capacity - ec;
    if (dataLen > MAX_CW - MAX_EC || payloadEnd > dataLen) throw EncodeError.dataTooLong();

    // Pad the data region with 900, then write the length descriptor.
    while (cw.length < dataLen) cw.push(900);
    cw[0] = dataLen;

    const ecCw = generateEc(cw.slice(0, dataLen), level);
    const all = cw.slice(0, dataLen).concat(ecCw);

    const width = rowWidth(cols);
    const modules: boolean[][] = [];
    for (let y = 0; y < rows; y++) {
      const cluster = y % 3;
      const [left, right] = rowIndicators(y, rows, cols, level, cluster);
      const rowBits: boolean[] = [];
      appendPattern(rowBits, START_PATTERN, 17);
      appendPattern(rowBits, CODEWORD_TABLE[cluster][left], 17);
      for (let x = 0; x < cols; x++) {
        appendPattern(rowBits, CODEWORD_TABLE[cluster][all[y * cols + x]], 17);
      }
      appendPattern(rowBits, CODEWORD_TABLE[cluster][right], 17);
      appendPattern(rowBits, STOP_PATTERN, 18);
      for (let h = 0; h < ROW_HEIGHT; h++) modules.push(rowBits.slice());
    }

    return matrix(Pdf417.symbology, modules);
  }

  /**
   * Decode the data bytes. Each symbol row may span any number of module rows, and light modules
   * may surround the symbol.
   */
  static decode(input: DecodeInput): Decoded {
    return decodePdf417(input);
  }

  /** Find and decode a PDF417 symbol in a grayscale image (see grayscale() for RGBA input). */
  static decodeImage(image: ImageView): Decoded {
    return readPdf417(image);
  }
}

function appendPattern(bits: boolean[], pattern: number, len: number): void {
  for (let i = len - 1; i >= 0; i--) bits.push(((pattern >> i) & 1) === 1);
}
