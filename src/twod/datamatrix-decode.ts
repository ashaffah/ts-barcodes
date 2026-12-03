/**
 * Data Matrix ECC 200 decoder, all standard square and rectangular sizes.
 *
 * The mapping matrix is read back with the encoder's own placement, the
 * interleaved blocks are corrected with Reed-Solomon, and every encodation
 * mode of ISO/IEC 16022 is decoded: ASCII, C40, Text, ANSI X12, EDIFACT and
 * Base 256, with FNC1, Upper Shift, ECI, Macro 05/06 and structured append.
 * Bytes are written as decoded, without character set conversion.
 */

import {
  ByteOut,
  DecodeError,
  type DecodeInput,
  type Decoded,
  darkBox,
  matrixModules,
} from "../common/decode.js";
import { Field, correct } from "../common/reed-solomon.js";
import {
  FNC1,
  RECTANGLE,
  SQUARE,
  type Size,
  UPPER_SHIFT,
  ecPosition,
  ecc200Placement,
} from "./datamatrix.js";
import {
  Binary,
  type ImageView,
  LocalThreshold,
  Outcome,
  attempt,
  toIndex,
} from "../common/scan.js";
import { detectDm } from "./datamatrix-detect.js";

const GS = 0x1d;

/**
 * Reads the codewords (data then interleaved error correction) of symbol `sz`
 * from `at(row, col)`.
 */
function readCodewords(sz: Size, at: (r: number, c: number) => boolean): number[] {
  const { regionRows: rr, regionCols: rc } = sz;
  const dr = rr - 2;
  const dc = rc - 2;
  const blocks = Math.ceil(sz.data / sz.blockData);
  const cw = new Array<number>(sz.data + blocks * sz.blockEc).fill(0);
  ecc200Placement((sz.rows / rr) * dr, (sz.cols / rc) * dc, (mr, mc, tag) => {
    if (tag > 1) {
      const pr = Math.floor(mr / dr) * rr + 1 + (mr % dr);
      const pc = Math.floor(mc / dc) * rc + 1 + (mc % dc);
      if (at(pr, pc)) cw[(tag >> 3) - 1] |= 1 << (tag & 7);
    }
  });
  return cw;
}

/** Corrects each interleaved block of `cw` in place. */
function correctBlocks(sz: Size, cw: number[], skewed: boolean): void {
  const field = new Field(0x12d, 256, 1);
  const blocks = Math.ceil(sz.data / sz.blockData);
  for (let b = 0; b < blocks; b++) {
    const block: number[] = [];
    for (let i = b; i < sz.data; i += blocks) block.push(cw[i]);
    const k = block.length;
    for (let j = 0; j < sz.blockEc; j++) block.push(cw[ecPosition(sz, blocks, b, j, skewed)]);
    correct(field, block, sz.blockEc);
    for (let n = 0, i = b; n < k; n++, i += blocks) cw[i] = block[n];
  }
}

/** C40 and Text shift 2 set: punctuation, then FNC1 (27) and Upper Shift (30). */
const SHIFT2 = "!\"#$%&'()*+,-./:;<=>?@[\\]^_";

/**
 * The 255-state algorithm reversed for Base 256 codeword `v` at 1-based
 * codeword position `pos`.
 */
function unrandomize255(v: number, pos: number): number {
  const pseudo = ((149 * pos) % 255) + 1;
  const t = v - pseudo;
  return t >= 0 ? t : t + 256;
}

/** Decodes the data codewords. Returns the AIM identifier modifier. */
function decodeData(data: readonly number[], o: ByteOut): number {
  let gs1 = false;
  let fnc1Second = false;
  let eci = false;
  let upper = false;
  let trailer: number[] = [];
  let i = 0;
  // Writes a decoded byte, adding 128 after an Upper Shift.
  const emit = (b: number) => {
    o.push(upper ? (b + 128) & 0xff : b);
    upper = false;
  };
  const ascii = (s: string, k: number) => s.charCodeAt(k);
  while (i < data.length) {
    const c = data[i];
    i++;
    if (c >= 1 && c <= 128) {
      emit(c - 1);
    } else if (c === 129) {
      break; // pad
    } else if (c >= 130 && c <= 229) {
      o.push(0x30 + Math.floor((c - 130) / 10));
      o.push(0x30 + ((c - 130) % 10));
    } else if (c === 230 || c === 239) {
      // C40 (230) or Text (239): three values per codeword pair.
      const text = c === 239;
      let shift = 0;
      while (i + 1 < data.length && data[i] !== 254) {
        const v = data[i] * 256 + data[i + 1] - 1;
        i += 2;
        for (const x of [Math.floor(v / 1600), Math.floor(v / 40) % 40, v % 40]) {
          if (shift === 0) {
            if (x <= 2) shift = x + 1;
            else if (x === 3) emit(0x20);
            else if (x <= 13) emit(0x30 + x - 4);
            else emit((text ? 0x61 : 0x41) + x - 14);
          } else if (shift === 1) {
            emit(x);
            shift = 0;
          } else if (shift === 2) {
            if (x <= 26) emit(ascii(SHIFT2, x));
            else if (x === 27) o.push(GS);
            else if (x === 30) upper = true;
            else throw DecodeError.format("C40 shift 2 value");
            shift = 0;
          } else {
            let b: number;
            if (x === 0) b = 0x60;
            else if (x <= 26) b = (text ? 0x41 : 0x61) + x - 1;
            else if (x <= 31) b = ascii("{|}~\x7f", x - 27);
            else throw DecodeError.format("C40 shift 3 value");
            emit(b);
            shift = 0;
          }
        }
      }
      if (i < data.length && data[i] === 254) i++;
    } else if (c === 238) {
      // ANSI X12: three values per codeword pair.
      while (i + 1 < data.length && data[i] !== 254) {
        const v = data[i] * 256 + data[i + 1] - 1;
        i += 2;
        for (const x of [Math.floor(v / 1600), Math.floor(v / 40) % 40, v % 40]) {
          if (x <= 3) o.push(ascii("\r*> ", x));
          else if (x <= 13) o.push(0x30 + x - 4);
          else if (x <= 39) o.push(0x41 + x - 14);
          else throw DecodeError.format("X12 value");
        }
      }
      if (i < data.length && data[i] === 254) i++;
    } else if (c === 240) {
      // EDIFACT: four 6-bit values per three codewords; 31 returns to ASCII.
      // With two codewords or fewer left the encoder returns to ASCII without
      // an unlatch (ZXing reads it the same way).
      edifact: while (data.length - i > 2) {
        const take = Math.min(data.length - i, 3);
        let bits = 0;
        for (let k = 0; k < 3; k++) bits = bits * 256 + (k < take ? data[i + k] : 0);
        for (let k = 0; k < 4; k++) {
          const v = (bits >> (18 - 6 * k)) & 0x3f;
          if (v === 31) {
            // The unlatch ends the codeword it is in.
            i += Math.min(Math.ceil((k * 6 + 6) / 8), take);
            break edifact;
          }
          o.push(v & 0x20 ? v : v | 0x40);
        }
        i += take;
      }
    } else if (c === 231) {
      // Base 256: a length field, then the bytes, all randomised by codeword
      // position.
      if (i >= data.length) throw DecodeError.format("Base 256");
      const d1 = unrandomize255(data[i], i + 1);
      i++;
      let len: number;
      if (d1 === 0) {
        len = data.length - i;
      } else if (d1 <= 249) {
        len = d1;
      } else {
        if (i >= data.length) throw DecodeError.format("Base 256");
        const d2 = unrandomize255(data[i], i + 1);
        i++;
        len = 250 * (d1 - 249) + d2;
      }
      if (i + len > data.length) throw DecodeError.format("Base 256 length");
      for (let k = 0; k < len; k++) o.push(unrandomize255(data[i + k], i + k + 1));
      i += len;
    } else if (c === FNC1) {
      // FNC1: first position marks GS1, second position AIM; elsewhere it
      // separates fields.
      if (i === 1) {
        gs1 = true;
      } else if (
        (i === 2 && o.length === 1) ||
        (i === 2 && o.length === 2 && data[0] >= 130 && data[0] <= 229)
      ) {
        fnc1Second = true;
      } else {
        o.push(GS);
      }
    } else if (c === 233) {
      // Structured append: symbol sequence and file identification.
      i += 3;
    } else if (c === 234) {
      // Reader programming.
    } else if (c === UPPER_SHIFT) {
      upper = true;
    } else if (c === 236 || c === 237) {
      o.extend(Array.from(c === 236 ? "[)>\x1e05\x1d" : "[)>\x1e06\x1d", (ch) => ch.charCodeAt(0)));
      trailer = [0x1e, 0x04];
    } else if (c === 241) {
      // ECI: one to three codewords by value.
      if (i >= data.length) throw DecodeError.format("ECI");
      const first = data[i];
      i += first >= 1 && first <= 127 ? 1 : first >= 128 && first <= 191 ? 2 : 3;
      eci = true;
    } else {
      throw DecodeError.format("codeword");
    }
  }
  o.extend(trailer);
  if (gs1) return eci ? 5 : 2;
  if (fnc1Second) return eci ? 6 : 3;
  return eci ? 4 : 1;
}

export function decodeDataMatrixModules(modules: readonly (readonly boolean[])[]): Decoded {
  // The L-shaped finder makes the dark bounding box the symbol itself.
  const box = darkBox(modules);
  if (!box) throw DecodeError.notFound();
  const [top, left, rows, cols] = box;
  const sz = [...SQUARE, ...RECTANGLE].find((s) => s.rows === rows && s.cols === cols);
  if (!sz) throw DecodeError.notFound();
  const at = (r: number, c: number) => modules[top + r][left + c];
  // Finder: the bottom row and left column of the symbol are dark.
  for (let c = 0; c < cols; c++) if (!at(rows - 1, c)) throw DecodeError.notFound();
  for (let r = 0; r < rows; r++) if (!at(r, 0)) throw DecodeError.notFound();
  // 144×144 symbols come in two block layouts (see `ecPosition`): the rotated
  // one first, as most encoders write it, then the plain one.
  const skewed = sz.rows === 144;
  let cw = readCodewords(sz, at);
  try {
    correctBlocks(sz, cw, skewed);
  } catch (e) {
    if (!skewed) throw e;
    cw = readCodewords(sz, at);
    correctBlocks(sz, cw, false);
  }
  const o = new ByteOut();
  const modifier = decodeData(cw.slice(0, sz.data), o);
  return o.finish(`]d${modifier}`);
}

export function decodeDataMatrix(input: DecodeInput): Decoded {
  return decodeDataMatrixModules(matrixModules(input));
}

/**
 * Decodes the GS1 element string; a Data Matrix without FNC1 first is not GS1
 * DataMatrix.
 */
export function decodeGs1DataMatrix(input: DecodeInput): Decoded {
  const d = decodeDataMatrix(input);
  if (d.identifier !== "]d2" && d.identifier !== "]d5") throw DecodeError.notFound();
  return d;
}

// ---- Images ----

/**
 * Reads a Data Matrix from a pure image. The timing patterns along the top
 * row and right column alternate one module at a time and end with a light
 * module (every size has an even number of rows and columns), so their run
 * counts give the columns and rows.
 */
function decodeDmPure(img: ImageView): Decoded {
  const bin = Binary.global(img);
  const bb = bin.boundingBox();
  if (!bb) throw DecodeError.notFound();
  let [runs] = bin.rowRuns(bb.top, bb.left, bb.right);
  const m0 = bb.width() / (runs.length + 1);
  [runs] = bin.rowRuns(bb.top + toIndex(m0 / 2), bb.left, bb.right);
  const cols = runs.length + 1;
  const x = Math.max(bb.right - toIndex(m0 / 2), 0);
  [runs] = bin.colRuns(x, bb.top, bb.bottom);
  const rows = runs.length + 1;
  let error = DecodeError.notFound();
  for (const sz of [...SQUARE, ...RECTANGLE]) {
    if (Math.abs(sz.cols - cols) > 2 || Math.abs(sz.rows - rows) > 2) continue;
    const grid = bin.sample(
      bb.left,
      bb.top,
      bb.width() / sz.cols,
      bb.height() / sz.rows,
      sz.cols,
      sz.rows,
    );
    const r = attempt(() => decodeDataMatrixModules(grid));
    if (!(r instanceof DecodeError)) return r;
    error = r;
  }
  throw error;
}

/**
 * A pure image first, then detection with a global threshold, a local one,
 * and a local one on the negated image.
 */
export function readDataMatrix(img: ImageView): Decoded {
  const out = new Outcome();
  const pure = attempt(() => decodeDmPure(img));
  if (!(pure instanceof DecodeError)) return pure;
  out.error = pure;
  const global = Binary.global(img);
  const d = out.keep(attempt(() => detectDm(global)));
  if (d) return d;
  for (const negated of [false, true]) {
    const bin = Binary.local(img, new LocalThreshold(img, negated));
    const r = out.keep(attempt(() => detectDm(bin)));
    if (r) return r;
  }
  throw out.error;
}

export function decodeGs1DataMatrixImage(img: ImageView): Decoded {
  const d = readDataMatrix(img);
  if (d.identifier !== "]d2" && d.identifier !== "]d5") throw DecodeError.notFound();
  return d;
}
