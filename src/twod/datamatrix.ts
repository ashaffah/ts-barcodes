/**
 * Data Matrix ECC 200 and GS1 DataMatrix encoders.
 *
 * All standard sizes of ISO/IEC 16022: square symbols from 10×10 to 144×144
 * (up to 1558 data codewords, with interleaved Reed-Solomon blocks from 52×52
 * up) and the six rectangular sizes from 8×18 to 16×48. ASCII encodation
 * (digit pairs, Upper Shift for bytes 128 to 255), GF(256) error correction
 * and the standard placement. 144×144 symbols use the rotated error
 * correction block layout that Zint writes. As in barcodes 0.3.0.
 */

import { Barcode, matrix } from "../common/barcode.js";
import { EncodeError } from "../common/types.js";
import {
  type AiSegment,
  GS,
  encodeElementString,
  parseParenthesized,
} from "../gs1/element-string.js";
import { type DecodeInput, type Decoded, type ImageView } from "../common/decode.js";
import {
  decodeDataMatrix,
  decodeGs1DataMatrix,
  decodeGs1DataMatrixImage,
  readDataMatrix,
} from "./datamatrix-decode.js";

/** A symbol size (ISO/IEC 16022, via zint). */
export interface Size {
  rows: number;
  cols: number;
  /** Rows and columns of one region, finder and timing pattern included. */
  regionRows: number;
  regionCols: number;
  /** Data codewords in the whole symbol. */
  data: number;
  /** Data codewords per interleaved block (in 144×144 the last two blocks hold one fewer). */
  blockData: number;
  /** Error correction codewords per block. */
  blockEc: number;
}

const size = (
  rows: number,
  cols: number,
  regionRows: number,
  regionCols: number,
  data: number,
  blockData: number,
  blockEc: number,
): Size => ({ rows, cols, regionRows, regionCols, data, blockData, blockEc });

export const SQUARE: readonly Size[] = [
  size(10, 10, 10, 10, 3, 3, 5),
  size(12, 12, 12, 12, 5, 5, 7),
  size(14, 14, 14, 14, 8, 8, 10),
  size(16, 16, 16, 16, 12, 12, 12),
  size(18, 18, 18, 18, 18, 18, 14),
  size(20, 20, 20, 20, 22, 22, 18),
  size(22, 22, 22, 22, 30, 30, 20),
  size(24, 24, 24, 24, 36, 36, 24),
  size(26, 26, 26, 26, 44, 44, 28),
  size(32, 32, 16, 16, 62, 62, 36),
  size(36, 36, 18, 18, 86, 86, 42),
  size(40, 40, 20, 20, 114, 114, 48),
  size(44, 44, 22, 22, 144, 144, 56),
  size(48, 48, 24, 24, 174, 174, 68),
  size(52, 52, 26, 26, 204, 102, 42),
  size(64, 64, 16, 16, 280, 140, 56),
  size(72, 72, 18, 18, 368, 92, 36),
  size(80, 80, 20, 20, 456, 114, 48),
  size(88, 88, 22, 22, 576, 144, 56),
  size(96, 96, 24, 24, 696, 174, 68),
  size(104, 104, 26, 26, 816, 136, 56),
  size(120, 120, 20, 20, 1050, 175, 68),
  size(132, 132, 22, 22, 1304, 163, 62),
  size(144, 144, 24, 24, 1558, 156, 62),
];

export const RECTANGLE: readonly Size[] = [
  size(8, 18, 8, 18, 5, 5, 7),
  size(8, 32, 8, 16, 10, 10, 11),
  size(12, 26, 12, 26, 16, 16, 14),
  size(12, 36, 12, 18, 22, 22, 18),
  size(16, 36, 16, 18, 32, 32, 24),
  size(16, 48, 16, 24, 49, 49, 28),
];

/** Largest data codeword count (144×144). */
const MAX_DATA_CW = 1558;

/** Symbol shapes the encoder may choose from. */
export type Shape = "square" | "rectangle" | "any";

/** Options for {@link DataMatrix.encode} and {@link Gs1DataMatrix.encode}. */
export interface DataMatrixOptions {
  /**
   * `"square"` (the default), `"rectangle"` (the six rectangular sizes, up to
   * 49 data codewords) or `"any"` (the smaller of the two that fits).
   */
  shape?: Shape;
}

function pickSize(n: number, shape: Shape): Size | undefined {
  const square = SQUARE.find((s) => s.data >= n);
  const rect = RECTANGLE.find((s) => s.data >= n);
  if (shape === "square") return square;
  if (shape === "rectangle") return rect;
  if (square && rect) return rect.data < square.data ? rect : square;
  return square ?? rect;
}

// GF(256) for Data Matrix Reed-Solomon.

const PRIM_POLY = 0x12d;

function gfMul(a: number, b: number): number {
  let result = 0;
  while (b > 0) {
    if (b & 1) result ^= a;
    a <<= 1;
    if (a & 0x100) a ^= PRIM_POLY;
    b >>= 1;
  }
  return result;
}

function rsEncode(data: readonly number[], ecCount: number): number[] {
  // Generator polynomial with roots 2^1 .. 2^ecCount.
  let poly = [1];
  let root = 1;
  for (let i = 0; i < ecCount; i++) {
    root = gfMul(root, 2);
    const next = new Array<number>(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  const rem = new Array<number>(ecCount).fill(0);
  for (const d of data) {
    const lead = d ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    if (lead !== 0) for (let i = 0; i < ecCount; i++) rem[i] ^= gfMul(lead, poly[i + 1]);
  }
  return rem;
}

/** Upper Shift: the next ASCII value stands for a byte 128 to 255. */
export const UPPER_SHIFT = 235;
/** FNC1 codeword. */
export const FNC1 = 232;

function asciiEncode(input: readonly number[], out: number[]): void {
  const isDigit = (b: number | undefined) => b !== undefined && b >= 0x30 && b <= 0x39;
  let i = 0;
  while (i < input.length) {
    if (isDigit(input[i]) && isDigit(input[i + 1])) {
      out.push(130 + (input[i] - 0x30) * 10 + (input[i + 1] - 0x30));
      i += 2;
    } else if (input[i] < 128) {
      out.push(input[i] + 1);
      i++;
    } else {
      out.push(UPPER_SHIFT, input[i] - 127);
      i++;
    }
  }
}

/**
 * The ISO/IEC 16022 Annex F placement over an `nr` × `nc` mapping matrix:
 * calls `sink(row, col, tag)` for every cell, with `tag` = codeword number
 * (from 1) × 8 + bit, or 1 for the fixed dark modules of the bottom-right
 * corner.
 */
export function ecc200Placement(
  nr: number,
  nc: number,
  sink: (row: number, col: number, tag: number) => void,
): void {
  const visited = new Uint8Array(nr * nc);
  const put = (idx: number, tag: number) => {
    visited[idx] = 1;
    sink(Math.floor(idx / nc), idx % nc, tag);
  };
  const bit = (r: number, c: number, p: number, b: number) => {
    if (r < 0) {
      r += nr;
      c += 4 - ((nr + 4) % 8);
    }
    if (c < 0) {
      c += nc;
      r += 4 - ((nc + 4) % 8);
    }
    put(r * nc + c, (p << 3) | b);
  };
  const block = (r: number, c: number, p: number) => {
    bit(r - 2, c - 2, p, 7);
    bit(r - 2, c - 1, p, 6);
    bit(r - 1, c - 2, p, 5);
    bit(r - 1, c - 1, p, 4);
    bit(r - 1, c, p, 3);
    bit(r, c - 2, p, 2);
    bit(r, c - 1, p, 1);
    bit(r, c, p, 0);
  };
  const cornerA = (p: number) => {
    bit(nr - 1, 0, p, 7);
    bit(nr - 1, 1, p, 6);
    bit(nr - 1, 2, p, 5);
    bit(0, nc - 2, p, 4);
    bit(0, nc - 1, p, 3);
    bit(1, nc - 1, p, 2);
    bit(2, nc - 1, p, 1);
    bit(3, nc - 1, p, 0);
  };
  const cornerB = (p: number) => {
    bit(nr - 3, 0, p, 7);
    bit(nr - 2, 0, p, 6);
    bit(nr - 1, 0, p, 5);
    bit(0, nc - 4, p, 4);
    bit(0, nc - 3, p, 3);
    bit(0, nc - 2, p, 2);
    bit(0, nc - 1, p, 1);
    bit(1, nc - 1, p, 0);
  };
  const cornerC = (p: number) => {
    bit(nr - 3, 0, p, 7);
    bit(nr - 2, 0, p, 6);
    bit(nr - 1, 0, p, 5);
    bit(0, nc - 2, p, 4);
    bit(0, nc - 1, p, 3);
    bit(1, nc - 1, p, 2);
    bit(2, nc - 1, p, 1);
    bit(3, nc - 1, p, 0);
  };
  const cornerD = (p: number) => {
    bit(nr - 1, 0, p, 7);
    bit(nr - 1, nc - 1, p, 6);
    bit(0, nc - 3, p, 5);
    bit(0, nc - 2, p, 4);
    bit(0, nc - 1, p, 3);
    bit(1, nc - 3, p, 2);
    bit(1, nc - 2, p, 1);
    bit(1, nc - 1, p, 0);
  };

  let p = 1;
  let r = 4;
  let c = 0;
  do {
    if (r === nr && c === 0) cornerA(p++);
    if (r === nr - 2 && c === 0 && nc % 4 !== 0) cornerB(p++);
    if (r === nr - 2 && c === 0 && nc % 8 === 4) cornerC(p++);
    if (r === nr + 4 && c === 2 && nc % 8 === 0) cornerD(p++);
    // Sweep diagonally up and to the right.
    do {
      if (r < nr && c >= 0 && !visited[r * nc + c]) block(r, c, p++);
      r -= 2;
      c += 2;
    } while (r >= 0 && c < nc);
    r += 1;
    c += 3;
    // Sweep diagonally down and to the left.
    do {
      if (r >= 0 && c < nc && !visited[r * nc + c]) block(r, c, p++);
      r += 2;
      c -= 2;
    } while (r < nr && c >= 0);
    r += 3;
    c += 1;
  } while (r < nr || c < nc);

  // Fixed pattern for the unfilled bottom-right corner (some sizes).
  if (!visited[nr * nc - 1]) {
    put(nr * nc - 1, 1);
    put(nr * nc - nc - 2, 1);
  }
}

/**
 * Position of error correction codeword `j` of block `b`. With `skewed`, the
 * blocks of a 144×144 symbol are rotated: block b takes the codewords of
 * block b + 2 (the last two take those of blocks 0 and 1). Zint, BWIPP and
 * ZXing write 144×144 symbols this way and libdmtx does not (see zxing-cpp
 * issue 259); this encoder follows Zint.
 */
export function ecPosition(
  sz: Size,
  blocks: number,
  b: number,
  j: number,
  skewed: boolean,
): number {
  const n = sz.data + b + j * blocks;
  if (!skewed) return n;
  return b < 8 ? n + 2 : n - 8;
}

function buildGrid(sz: Size, codewords: readonly number[]): boolean[][] {
  const { rows, cols, regionRows: rr, regionCols: rc } = sz;
  const grid = Array.from({ length: rows }, () => new Array<boolean>(cols).fill(false));
  for (let r0 = 0; r0 < rows; r0 += rr) {
    for (let c0 = 0; c0 < cols; c0 += rc) {
      for (let i = 0; i < rc; i++) grid[r0 + rr - 1][c0 + i] = true; // bottom solid
      for (let i = 0; i < rr; i++) grid[r0 + i][c0] = true; // left solid
      for (let i = 0; i < rc; i += 2) grid[r0][c0 + i] = true; // top timing: even columns
      for (let i = 1; i < rr; i += 2) grid[r0 + i][c0 + rc - 1] = true; // right timing: odd rows
    }
  }
  // Each mapping cell goes to its region's interior, past the border.
  const dr = rr - 2;
  const dc = rc - 2;
  ecc200Placement((rows / rr) * dr, (cols / rc) * dc, (mr, mc, tag) => {
    const dark = tag === 1 || ((codewords[(tag >> 3) - 1] >> (tag & 7)) & 1) === 1;
    const pr = Math.floor(mr / dr) * rr + 1 + (mr % dr);
    const pc = Math.floor(mc / dc) * rc + 1 + (mc % dc);
    grid[pr][pc] = dark;
  });
  return grid;
}

/** Pads, adds error correction and lays out the data codewords. */
function encodeCodewords(dataCw: readonly number[], shape: Shape): boolean[][] {
  const n = dataCw.length;
  const sz = pickSize(n, shape);
  if (!sz) throw EncodeError.dataTooLong();
  const blocks = Math.ceil(sz.data / sz.blockData);
  const cw = new Array<number>(sz.data + blocks * sz.blockEc).fill(0);
  for (let i = 0; i < n; i++) cw[i] = dataCw[i];
  // Pad to the data capacity: codeword 129 first, then the 253-state
  // pseudo-random algorithm.
  if (n < sz.data) {
    cw[n] = 129;
    for (let i = n + 1; i < sz.data; i++) {
      const v = 129 + (((149 * (i + 1)) % 253) + 1);
      cw[i] = v > 254 ? v - 254 : v;
    }
  }
  // Block b holds data codewords b, b + blocks, b + 2 × blocks, ...; its
  // error correction codewords are interleaved the same way, rotated in
  // 144×144 symbols.
  for (let b = 0; b < blocks; b++) {
    const block: number[] = [];
    for (let i = b; i < sz.data; i += blocks) block.push(cw[i]);
    rsEncode(block, sz.blockEc).forEach((e, j) => {
      cw[ecPosition(sz, blocks, b, j, sz.rows === 144)] = e;
    });
  }
  return buildGrid(sz, cw);
}

const utf8 = new TextEncoder();

export class DataMatrix {
  static readonly symbology = "Data Matrix";

  /**
   * Encode `input` (as UTF-8 bytes) into the smallest Data Matrix of the
   * chosen shape (square by default). Bytes above 127 use Upper Shift; no ECI
   * is written.
   */
  static encode(input: string, options: DataMatrixOptions = {}): Barcode {
    if (input.length === 0) throw EncodeError.invalidInput("Data Matrix input must not be empty");
    const cw: number[] = [];
    asciiEncode(Array.from(utf8.encode(input)), cw);
    if (cw.length > MAX_DATA_CW + 1) throw EncodeError.dataTooLong();
    return matrix(DataMatrix.symbology, encodeCodewords(cw, options.shape ?? "square"));
  }

  /**
   * Decode the data bytes of any square or rectangular ECC 200 symbol, in every encodation mode. A
   * quiet zone around the symbol is allowed.
   */
  static decode(input: DecodeInput): Decoded {
    return decodeDataMatrix(input);
  }

  /** Find and decode a Data Matrix in a grayscale image (see grayscale() for RGBA input). */
  static decodeImage(image: ImageView): Decoded {
    return readDataMatrix(image);
  }
}

export class Gs1DataMatrix {
  static readonly symbology = "GS1 DataMatrix";

  /**
   * Encode parenthesized GS1 input such as `"(01)12345678901231(10)ABC123"`:
   * FNC1 first, and FNC1 after every variable-length AI except the last.
   * Each AI must be known, predefined-length AIs must have exactly their data
   * length, and data must be printable ASCII.
   */
  static encode(input: string, options: DataMatrixOptions = {}): Barcode {
    return Gs1DataMatrix.encodeSegments(parseParenthesized(input.trim()), options);
  }

  /** Encode AI segments, with the same rules as {@link Gs1DataMatrix.encode}. */
  static encodeSegments(segments: readonly AiSegment[], options: DataMatrixOptions = {}): Barcode {
    const text = encodeElementString(segments);
    // ASCII packs at most two digits per codeword, so a longer element string
    // cannot fit the largest symbol anyway.
    if (text.length > 2 * MAX_DATA_CW) throw EncodeError.dataTooLong();
    const cw = [FNC1];
    text.split(GS).forEach((part, i) => {
      if (i > 0) cw.push(FNC1);
      asciiEncode(
        Array.from(part, (c) => c.charCodeAt(0)),
        cw,
      );
    });
    if (cw.length > MAX_DATA_CW + 1) throw EncodeError.dataTooLong();
    return matrix(Gs1DataMatrix.symbology, encodeCodewords(cw, options.shape ?? "square"));
  }

  /**
   * Decode the GS1 element string (separators as GS); a Data Matrix without FNC1 first is not GS1
   * DataMatrix.
   */
  static decode(input: DecodeInput): Decoded {
    return decodeGs1DataMatrix(input);
  }

  /** Find and decode a GS1 DataMatrix in a grayscale image. */
  static decodeImage(image: ImageView): Decoded {
    return decodeGs1DataMatrixImage(image);
  }
}
