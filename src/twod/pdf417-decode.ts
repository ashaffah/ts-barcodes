/**
 * PDF417 decoder.
 *
 * Rows are read from the modules (each row may span several module rows),
 * codewords are looked up in the cluster table of their row, the row
 * indicators give the error correction level, and Reed-Solomon over GF(929)
 * corrects the codewords. Text, byte and numeric compaction, ECI, reader
 * initialisation and the Macro PDF417 control block are decoded following
 * ISO/IEC 15438 and zxing-cpp. Bytes are written as decoded, without
 * character set conversion. Compact (truncated) PDF417 is not supported.
 */

import {
  ByteOut,
  DecodeError,
  type DecodeInput,
  type Decoded,
  matrixModules,
} from "../common/decode.js";
import { CODEWORD_TABLE } from "./pdf417-table.js";
import { Binary, type ImageView, LocalThreshold, Outcome, attempt, round } from "../common/scan.js";
import { detectPdf417 } from "./pdf417-detect.js";

const START_PATTERN = 0x1fea8;
const STOP_PATTERN = 0x3fa29;
const MAX_ROWS = 90;
const MAX_COLS = 30;
/** Most codewords in a symbol, data and error correction together. */
const MAX_CW = 928;

const TEXT_LATCH = 900;
const BYTE_LATCH = 901;
const NUMERIC_LATCH = 902;
const BYTE_SHIFT = 913;
const LINKAGE_GS1 = 920;
const READER_INIT = 921;
const MACRO_TERMINATOR = 922;
const MACRO_OPTIONAL_FIELD = 923;
const BYTE_LATCH_6 = 924;
const ECI_USER_DEFINED = 925;
const ECI_GENERAL_PURPOSE = 926;
const ECI_CHARSET = 927;
const MACRO_CONTROL_BLOCK = 928;

const MIXED_CHARS = "0123456789&\r\t,:#-.$/+%*=^";
const PUNCT_CHARS = ";<>@[\\]_`~!\r\t,:\n-.$/\"|*()?{}'";

// ---- Reed-Solomon over GF(929) ----

const P = 929;

/** Powers and logarithms of the generator 3. */
const GF_EXP = new Uint16Array(928);
const GF_LOG = new Uint16Array(929);
for (let i = 0, x = 1; i < 928; i++, x = (x * 3) % P) {
  GF_EXP[i] = x;
  GF_LOG[x] = i;
}
const mul = (a: number, b: number) => (a * b) % P;
const inv = (a: number) => GF_EXP[(928 - GF_LOG[a]) % 928];
const pow = (e: number) => GF_EXP[e % 928];
const add = (a: number, b: number) => (a + b) % P;
const sub = (a: number, b: number) => (a + P - b) % P;

/**
 * Corrects `block` (data then `ec` check codewords) in place. Syndromes are
 * taken at 3^1..3^ec. Returns the number of corrected codewords.
 */
function correct(block: number[], ec: number): number {
  const n = block.length;
  const syn = new Array<number>(ec).fill(0);
  for (let j = 0; j < ec; j++) {
    const x = pow(j + 1);
    syn[j] = block.reduce((v, c) => add(mul(v, x), c), 0);
  }
  if (syn.every((s) => s === 0)) return 0;

  // Berlekamp-Massey: error locator Λ(x), low degree first.
  let lambda = new Array<number>(ec + 1).fill(0);
  let prev = new Array<number>(ec + 1).fill(0);
  lambda[0] = 1;
  prev[0] = 1;
  let l = 0;
  let m = 1;
  let b = 1;
  for (let k = 0; k < ec; k++) {
    let d = syn[k];
    for (let i = 1; i <= l; i++) d = add(d, mul(lambda[i], syn[k - i]));
    if (d === 0) {
      m++;
      continue;
    }
    const coef = mul(d, inv(b));
    const saved = lambda.slice();
    for (let i = 0; i <= ec - m; i++) lambda[i + m] = sub(lambda[i + m], mul(coef, prev[i]));
    if (2 * l <= k) {
      l = k + 1 - l;
      prev = saved;
      b = d;
      m = 1;
    } else {
      m++;
    }
  }
  if (2 * l > ec) throw DecodeError.tooManyErrors();
  lambda = lambda.slice(0, l + 1);

  // Ω(x) = S(x) Λ(x) mod x^ec.
  const omega = new Array<number>(ec).fill(0);
  for (let i = 0; i < ec; i++) {
    let v = 0;
    for (let j = 0; j <= Math.min(i, l); j++) v = add(v, mul(lambda[j], syn[i - j]));
    omega[i] = v;
  }
  const evalPoly = (poly: readonly number[], x: number) =>
    poly.reduceRight((v, c) => add(mul(v, x), c), 0);

  let found = 0;
  for (let p = 0; p < n; p++) {
    const xInv = inv(pow(n - 1 - p));
    if (evalPoly(lambda, xInv) !== 0) continue;
    // Λ'(x) = Σ i λ_i x^(i-1).
    let deriv = 0;
    let xp = 1;
    for (let i = 1; i <= l; i++) {
      deriv = add(deriv, mul(mul(i % P, lambda[i]), xp));
      xp = mul(xp, xInv);
    }
    if (deriv === 0) throw DecodeError.tooManyErrors();
    // Forney with the first root at 3^1: e = -Ω(X^-1) / Λ'(X^-1).
    const e = sub(0, mul(evalPoly(omega, xInv), inv(deriv)));
    block[p] = sub(block[p], e);
    found++;
  }
  if (found !== l) throw DecodeError.tooManyErrors();
  return found;
}

// ---- High-level decoding ----

const isEci = (c: number) => c >= ECI_USER_DEFINED && c <= ECI_CHARSET;

/** Whether `c` ends a compaction mode (ISO/IEC 15438 5.4.2.5, 5.4.3.4, 5.4.4.3). */
const terminates = (c: number) =>
  c === TEXT_LATCH ||
  c === BYTE_LATCH ||
  c === NUMERIC_LATCH ||
  c === BYTE_LATCH_6 ||
  c === MACRO_CONTROL_BLOCK ||
  c === MACRO_OPTIONAL_FIELD ||
  c === MACRO_TERMINATOR;

/** Skips the parameters of ECI codeword `code` starting at `i`. */
function skipEci(cw: readonly number[], i: number, code: number): number {
  const n = code === ECI_GENERAL_PURPOSE ? 2 : 1;
  if (i + n > cw.length) throw DecodeError.format("ECI");
  for (let k = i; k < i + n; k++) if (cw[k] >= TEXT_LATCH) throw DecodeError.format("ECI");
  return i + n;
}

const enum Sub {
  Alpha,
  Lower,
  Mixed,
  Punct,
  AlphaShift,
  PunctShift,
}

interface Flags {
  eci: boolean;
}

/**
 * Text compaction from `i`. Values are collected first, as zxing-cpp does,
 * because a trailing Punctuation Shift depends on the value after it.
 */
function text(cw: readonly number[], i: number, o: ByteOut, flags: Flags): number {
  // Two values per codeword, plus markers for Byte Shift and ECI.
  const vals: number[] = [];
  while (i < cw.length) {
    const code = cw[i];
    i++;
    if (code < TEXT_LATCH) {
      vals.push(Math.floor(code / 30), code % 30);
    } else if (code === BYTE_SHIFT || isEci(code)) {
      const start = i;
      if (isEci(code)) {
        i = skipEci(cw, i, code);
      } else {
        while (i < cw.length && isEci(cw[i])) {
          i = skipEci(cw, i + 1, cw[i]);
          flags.eci = true;
        }
        if (i >= cw.length || cw[i] > 255) throw DecodeError.format("byte shift");
        i++;
      }
      vals.push(code, ...cw.slice(start, i));
    } else if (terminates(code)) {
      i--;
      break;
    } else {
      throw DecodeError.format("reserved codeword");
    }
  }

  const n = vals.length;
  let mode = Sub.Alpha;
  let prior = Sub.Alpha;
  let k = 0;
  while (k < n) {
    const v = vals[k];
    if (isEci(v)) {
      k = skipEci(vals, k + 1, v);
      flags.eci = true;
      continue;
    }
    if (v === BYTE_SHIFT) {
      k++;
      while (k < n && isEci(vals[k])) k = skipEci(vals, k + 1, vals[k]);
      if (k < n) {
        o.push(vals[k] & 0xff);
        k++;
      }
      continue;
    }
    // PS is padding when it is last or followed by Byte Shift (5.4.2.4).
    const psIsShift = k + 1 < n && vals[k + 1] !== BYTE_SHIFT;
    let ch: number | undefined;
    switch (mode) {
      case Sub.Alpha:
      case Sub.Lower:
        if (v <= 25) ch = (mode === Sub.Alpha ? 0x41 : 0x61) + v;
        else if (v === 26) ch = 0x20;
        else if (v === 27 && mode === Sub.Alpha) mode = Sub.Lower;
        else if (v === 27) {
          prior = mode;
          mode = Sub.AlphaShift;
        } else if (v === 28) mode = Sub.Mixed;
        else if (psIsShift) {
          prior = mode;
          mode = Sub.PunctShift;
        }
        break;
      case Sub.Mixed:
        if (v <= 24) ch = MIXED_CHARS.charCodeAt(v);
        else if (v === 25) mode = Sub.Punct;
        else if (v === 26) ch = 0x20;
        else if (v === 27) mode = Sub.Lower;
        else if (v === 28) mode = Sub.Alpha;
        else if (psIsShift) {
          prior = mode;
          mode = Sub.PunctShift;
        }
        break;
      case Sub.Punct:
        if (v <= 28) ch = PUNCT_CHARS.charCodeAt(v);
        else mode = Sub.Alpha;
        break;
      case Sub.AlphaShift:
        mode = prior;
        if (v <= 25) ch = 0x41 + v;
        else if (v === 26) ch = 0x20;
        // Anything else is padding.
        break;
      case Sub.PunctShift:
        mode = prior;
        if (v <= 28) ch = PUNCT_CHARS.charCodeAt(v);
        else mode = Sub.Alpha;
        break;
    }
    if (ch !== undefined) o.push(ch);
    k++;
  }
  return i;
}

/** Byte compaction (901 or 924) from `i`. */
function bytes(mode: number, cw: readonly number[], i: number, o: ByteOut, flags: Flags): number {
  // Count the data codewords up to the next terminator.
  let count = 0;
  let j = i;
  while (j < cw.length) {
    const code = cw[j];
    j++;
    if (code >= TEXT_LATCH) {
      if (mode === BYTE_LATCH_6 && count % 5 !== 0) throw DecodeError.format("byte compaction");
      if (isEci(code)) {
        j = skipEci(cw, j, code);
        continue;
      }
      if (!terminates(code)) throw DecodeError.format("byte compaction");
      break;
    }
    count++;
  }
  // With 901 the last group of up to 5 codewords holds one byte each.
  let groups: number;
  let trailing: number;
  if (count === 0) [groups, trailing] = [0, 0];
  else if (mode === BYTE_LATCH && count % 5 === 0) [groups, trailing] = [count / 5 - 1, 5];
  else if (mode === BYTE_LATCH) [groups, trailing] = [Math.floor(count / 5), count % 5];
  else if (count % 5 === 0) [groups, trailing] = [count / 5, 0];
  else throw DecodeError.format("byte compaction");
  const skipEcis = (at: number) => {
    while (at < cw.length && cw[at] >= TEXT_LATCH && !terminates(cw[at])) {
      if (!isEci(cw[at])) throw DecodeError.format("byte compaction");
      at = skipEci(cw, at + 1, cw[at]);
      flags.eci = true;
    }
    return at;
  };
  i = skipEcis(i);
  for (let g = 0; g < groups; g++) {
    // 900^5 < 2^53, so the group value is exact as a number.
    let value = 0;
    for (let k = 0; k < 5; k++) {
      if (i >= cw.length || cw[i] >= TEXT_LATCH) throw DecodeError.format("byte compaction");
      value = value * 900 + cw[i];
      i++;
    }
    for (let k = 5; k >= 0; k--) o.push(Math.floor(value / 2 ** (8 * k)) % 256);
    i = skipEcis(i);
  }
  for (let t = 0; t < trailing; t++) {
    if (i >= cw.length) break;
    if (cw[i] > 255) throw DecodeError.format("byte compaction");
    o.push(cw[i]);
    i = skipEcis(i + 1);
  }
  return i;
}

/** Writes the decimal value of up to 15 base-900 codewords without its leading 1. */
function base900ToDecimal(group: readonly number[], o: ByteOut): void {
  // Digits least significant first.
  const digits = [0];
  for (const c of group) {
    let carry = c;
    for (let d = 0; d < digits.length; d++) {
      const v = digits[d] * 900 + carry;
      digits[d] = v % 10;
      carry = Math.floor(v / 10);
    }
    while (carry > 0) {
      digits.push(carry % 10);
      carry = Math.floor(carry / 10);
    }
  }
  while (digits.length > 1 && digits[digits.length - 1] === 0) digits.pop();
  if (digits[digits.length - 1] !== 1) throw DecodeError.format("numeric compaction");
  for (let d = digits.length - 2; d >= 0; d--) o.push(0x30 + digits[d]);
}

/** Numeric compaction from `i`, in groups of up to 15 codewords. */
function numeric(cw: readonly number[], i: number, o: ByteOut, flags: Flags): number {
  let start = i;
  while (i < cw.length) {
    const code = cw[i];
    if (code < TEXT_LATCH) i++;
    const count = i - start;
    if (count > 0 && (count === 15 || i === cw.length || code >= TEXT_LATCH)) {
      base900ToDecimal(cw.slice(start, i), o);
      start = i;
    }
    if (code >= TEXT_LATCH) {
      if (isEci(code)) {
        i = skipEci(cw, i + 1, code);
        flags.eci = true;
        start = i;
      } else if (terminates(code)) {
        break;
      } else {
        throw DecodeError.format("numeric compaction");
      }
    }
  }
  return i;
}

/**
 * Decodes the data codewords `cw[1..]` (`cw[0]` is the length descriptor).
 * Returns whether an ECI was present.
 */
function decodeData(cw: readonly number[], o: ByteOut): boolean {
  const flags: Flags = { eci: false };
  let i = 1;
  while (i < cw.length) {
    const code = cw[i];
    i++;
    if (code === TEXT_LATCH) {
      i = text(cw, i, o, flags);
    } else if (code === BYTE_SHIFT) {
      i = text(cw, i - 1, o, flags);
    } else if (code === BYTE_LATCH || code === BYTE_LATCH_6) {
      i = bytes(code, cw, i, o, flags);
    } else if (code === NUMERIC_LATCH) {
      i = numeric(cw, i, o, flags);
    } else if (isEci(code)) {
      flags.eci = true;
      i = skipEci(cw, i, code);
    } else if (code === MACRO_CONTROL_BLOCK) {
      // Macro PDF417 control block: segment index, file ID and optional
      // fields, the end of the data. It carries no message data.
      break;
    } else if ((code === READER_INIT || code === LINKAGE_GS1) && i === 2) {
      // Reader initialisation or GS1 linkage flag in first position.
    } else if (code < TEXT_LATCH) {
      i = text(cw, i - 1, o, flags);
    } else {
      throw DecodeError.format("reserved codeword");
    }
  }
  return flags.eci;
}

// ---- Symbol ----

const CODEWORD_INDEX = CODEWORD_TABLE.map((t) => new Map(t.map((p, v) => [p, v])));

/** Value of the 17-module codeword at `x` in `row`, looked up in `cluster`. */
function codeword(row: readonly boolean[], x: number, cluster: number): number | undefined {
  return CODEWORD_INDEX[cluster].get(pattern(row, x, 17));
}

function pattern(row: readonly boolean[], x: number, n: number): number {
  let v = 0;
  for (let i = x; i < x + n; i++) v = v * 2 + (row[i] ? 1 : 0);
  return v;
}

const sameRow = (a: readonly boolean[], b: readonly boolean[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

export function decodePdf417Modules(cells: readonly (readonly boolean[])[]): Decoded {
  // Distinct rows: a symbol row may repeat over several module rows, and
  // neighbouring symbol rows always differ (they use different clusters).
  const kept: (readonly boolean[])[] = [];
  let start: number | undefined;
  let cols = 0;
  for (const row of cells) {
    const s = row.indexOf(true);
    if (s < 0) continue;
    if (kept.length > 0 && sameRow(row, kept[kept.length - 1])) continue;
    const e = row.lastIndexOf(true);
    const len = e + 1 - s;
    if (len < 17 * 4 + 18 || (len - 69) % 17 !== 0) throw DecodeError.notFound();
    const c = (len - 69) / 17;
    if (start === undefined) start = s;
    if (start !== s || (kept.length > 0 && c !== cols) || c < 1 || c > MAX_COLS) {
      throw DecodeError.notFound();
    }
    cols = c;
    if (pattern(row, s, 17) !== START_PATTERN || pattern(row, e + 1 - 18, 18) !== STOP_PATTERN) {
      throw DecodeError.notFound();
    }
    if (kept.length >= MAX_ROWS) throw DecodeError.notFound();
    kept.push(row);
  }
  if (start === undefined) throw DecodeError.notFound();
  const s = start;
  const rows = kept.length;
  if (rows < 3) throw DecodeError.notFound();
  const total = rows * cols;
  if (total > MAX_CW) throw DecodeError.format("too many codewords");

  // Codewords; an unreadable one is left as 0 for the error correction.
  const cw = new Array<number>(total).fill(0);
  let level: number | undefined;
  kept.forEach((row, r) => {
    const cluster = r % 3;
    for (let k = 0; k < cols; k++) cw[r * cols + k] = codeword(row, s + 17 * (k + 2), cluster) ?? 0;
    // The level is in the left indicator of cluster 1 rows and the right
    // indicator of cluster 2 rows: 3 × level + (rows - 1) % 3.
    const indicator =
      cluster === 1
        ? codeword(row, s + 17, cluster)
        : cluster === 2
          ? codeword(row, s + 17 * (cols + 2), cluster)
          : undefined;
    if (level === undefined && indicator !== undefined) {
      const v = indicator % 30;
      const rest = (rows - 1) % 3;
      if (v >= rest && (v - rest) % 3 === 0) level = (v - rest) / 3;
    }
  });
  if (level === undefined) throw DecodeError.format("row indicator");
  const ec = 2 << level;
  if (level > 8 || ec >= total) throw DecodeError.format("row indicator");
  correct(cw, ec);
  const dataLen = cw[0];
  if (dataLen === 0 || dataLen > total - ec) throw DecodeError.format("length descriptor");

  const o = new ByteOut();
  const eci = decodeData(cw.slice(0, dataLen), o);
  return o.finish(eci ? "]L1" : "]L2");
}

/**
 * Decodes a PDF417 symbol. Each symbol row may span any number of module
 * rows, and light modules may surround the symbol.
 */
export function decodePdf417(input: DecodeInput): Decoded {
  return decodePdf417Modules(matrixModules(input));
}

// ---- Images ----

/** Cells of the fixed sampling buffer in the Rust version. */
const PURE_GRID_CELLS = (17 * MAX_COLS + 69) * 2 * MAX_ROWS;

/**
 * Reads a pure image: the module size from the start pattern (17 modules),
 * rows sampled at that pitch, repeated rows merged.
 */
function decodePdf417Pure(img: ImageView): Decoded {
  const bin = Binary.global(img);
  const bb = bin.boundingBox();
  if (!bb) throw DecodeError.notFound();
  const [runs, x] = bin.rowRuns(bb.top + Math.floor(bb.height() / 2), bb.left, bb.right);
  if (runs.length < 8 || x !== bb.left) throw DecodeError.notFound();
  const m = runs.slice(0, 8).reduce((a, b) => a + b, 0) / 17;
  const c = round((bb.width() / m - 69) / 17);
  if (c < 1 || c > MAX_COLS) throw DecodeError.notFound();
  const width = 17 * c + 69;
  const mx = bb.width() / width;
  const rows = Math.max(round(bb.height() / mx), 1);
  const my = bb.height() / rows;
  const kept = bin.sampleDistinctRows(bb.left, bb.top, mx, my, width, rows, PURE_GRID_CELLS);
  if (!kept) throw DecodeError.notFound();
  return decodePdf417Modules(kept);
}

/**
 * A pure image first, then detection with a global threshold, a local one,
 * and a local one on the negated image.
 */
export function readPdf417(img: ImageView): Decoded {
  const out = new Outcome();
  const pure = attempt(() => decodePdf417Pure(img));
  if (!(pure instanceof DecodeError)) return pure;
  out.error = pure;
  const global = Binary.global(img);
  const d = out.keep(attempt(() => detectPdf417(global)));
  if (d) return d;
  for (const negated of [false, true]) {
    const bin = Binary.local(img, new LocalThreshold(img, negated));
    const r = out.keep(attempt(() => detectPdf417(bin)));
    if (r) return r;
  }
  throw out.error;
}
