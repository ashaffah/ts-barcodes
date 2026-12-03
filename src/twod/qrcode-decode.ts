/**
 * QR Code decoder (Model 2, versions 1 to 40).
 *
 * Reads the format information (BCH-corrected), unmasks the data modules in
 * the zigzag order of ISO/IEC 18004, splits the codewords into blocks,
 * corrects each block with Reed-Solomon and decodes the segments: numeric,
 * alphanumeric, byte, kanji (written as Shift JIS bytes), ECI, FNC1 in first
 * and second position, and structured append. Byte and ECI data are written
 * as is, without character set conversion.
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
  Binary,
  type ImageView,
  LocalThreshold,
  Outcome,
  attempt,
  round,
  toIndex,
} from "../common/scan.js";
import { detectQr } from "./qrcode-detect.js";
import {
  ALPHANUMERIC_CHARSET,
  ECC_CODEWORDS_PER_BLOCK,
  Ecc,
  NUM_ERROR_CORRECTION_BLOCKS,
  getNumDataCodewords,
  getNumRawDataModules,
} from "./qrcode.js";

const GS = 0x1d;

/** The 15-bit format word for an error correction level and mask. */
function formatWord(ecl: Ecc, mask: number): number {
  const data = (ecl.formatBits << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
}

/** Whether the mask pattern inverts module (x, y). */
function maskBit(mask: number, x: number, y: number): boolean {
  switch (mask) {
    case 0:
      return (x + y) % 2 === 0;
    case 1:
      return y % 2 === 0;
    case 2:
      return x % 3 === 0;
    case 3:
      return (x + y) % 3 === 0;
    case 4:
      return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
    case 5:
      return ((x * y) % 2) + ((x * y) % 3) === 0;
    case 6:
      return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
    default:
      return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
  }
}

function popcount(v: number): number {
  let n = 0;
  for (; v; v &= v - 1) n++;
  return n;
}

/** The function modules of a symbol of `version`, as the encoder marks them. */
function functionModules(version: number): boolean[][] {
  const size = version * 4 + 17;
  const f = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const mark = (x: number, y: number) => {
    if (x >= 0 && x < size && y >= 0 && y < size) f[y][x] = true;
  };
  for (let i = 0; i < size; i++) {
    mark(6, i);
    mark(i, 6);
  }
  // Finder patterns with their separators.
  for (const [cx, cy] of [
    [3, 3],
    [size - 4, 3],
    [3, size - 4],
  ]) {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) mark(cx + dx, cy + dy);
  }
  // Alignment patterns, except where they would overlap the finders.
  const align: number[] = [];
  if (version > 1) {
    const numAlign = Math.floor(version / 7) + 2;
    const step = version === 32 ? 26 : Math.ceil((version * 4 + 4) / (numAlign * 2 - 2)) * 2;
    align.push(6);
    for (let pos = size - 7; align.length < numAlign; pos -= step) align.splice(1, 0, pos);
  }
  const n = align.length;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === n - 1) || (i === n - 1 && j === 0)) continue;
      for (let dy = -2; dy <= 2; dy++)
        for (let dx = -2; dx <= 2; dx++) mark(align[i] + dx, align[j] + dy);
    }
  }
  // Format information (both copies) and the dark module.
  for (let i = 0; i <= 8; i++) {
    mark(8, i);
    mark(i, 8);
  }
  for (let i = 0; i < 8; i++) mark(size - 1 - i, 8);
  for (let i = 0; i < 8; i++) mark(8, size - 1 - i);
  // Version information.
  if (version >= 7) {
    for (let i = 0; i < 18; i++) {
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      mark(a, b);
      mark(b, a);
    }
  }
  return f;
}

/** Bit reader over the data codewords. */
class BitReader {
  private pos = 0;

  constructor(private readonly bytes: readonly number[]) {}

  remaining(): number {
    return this.bytes.length * 8 - this.pos;
  }

  read(n: number): number {
    if (n > this.remaining()) throw DecodeError.format("segment runs past the data");
    let v = 0;
    for (let i = 0; i < n; i++) {
      const bit = (this.bytes[this.pos >> 3] >> (7 - (this.pos & 7))) & 1;
      v = v * 2 + bit;
      this.pos++;
    }
    return v;
  }
}

/** Decodes the segments of the data codewords into `o`. Returns the AIM identifier modifier. */
function decodeSegments(data: readonly number[], version: number, o: ByteOut): number {
  const group = version <= 9 ? 0 : version <= 26 ? 1 : 2;
  const r = new BitReader(data);
  let eci = false;
  let fnc1First = false;
  let fnc1Second = false;
  while (r.remaining() >= 4) {
    const mode = r.read(4);
    if (mode === 0) break;
    switch (mode) {
      case 1: {
        let count = r.read([10, 12, 14][group]);
        while (count > 0) {
          const [bits, digits] = count === 1 ? [4, 1] : count === 2 ? [7, 2] : [10, 3];
          const v = r.read(bits);
          if (v >= 10 ** digits) throw DecodeError.format("numeric value");
          for (const c of String(v).padStart(digits, "0")) o.push(c.charCodeAt(0));
          count -= digits;
        }
        break;
      }
      case 2: {
        const count = r.read([9, 11, 13][group]);
        const start = o.length;
        for (let k = 0; k < count; k += 2) {
          const chars: number[] = [];
          if (count - k >= 2) {
            const v = r.read(11);
            chars.push(Math.floor(v / 45), v % 45);
          } else {
            chars.push(r.read(6));
          }
          for (const c of chars) {
            if (c >= ALPHANUMERIC_CHARSET.length) throw DecodeError.format("alphanumeric value");
            o.push(ALPHANUMERIC_CHARSET.charCodeAt(c));
          }
        }
        if (fnc1First || fnc1Second) o.replacePercentWithFnc1(start, GS);
        break;
      }
      case 4: {
        const count = r.read([8, 16, 16][group]);
        for (let i = 0; i < count; i++) o.push(r.read(8));
        break;
      }
      case 8: {
        const count = r.read([8, 10, 12][group]);
        for (let i = 0; i < count; i++) {
          const v = r.read(13);
          let sjis = (Math.floor(v / 0xc0) << 8) | (v % 0xc0);
          sjis += sjis < 0x1f00 ? 0x8140 : 0xc140;
          o.push((sjis >> 8) & 0xff);
          o.push(sjis & 0xff);
        }
        break;
      }
      case 7: {
        // ECI designator: 1, 2 or 3 bytes by its leading bits.
        const first = r.read(8);
        if (first & 0x80) {
          if ((first & 0x40) === 0) r.read(8);
          else if ((first & 0x20) === 0) r.read(16);
          else throw DecodeError.format("ECI designator");
        }
        eci = true;
        break;
      }
      case 5:
        fnc1First = true;
        break;
      case 9: {
        // Application indicator: two digits, or a letter as 100 + value.
        const ind = r.read(8);
        if (ind <= 99) {
          o.push(0x30 + Math.floor(ind / 10));
          o.push(0x30 + (ind % 10));
        } else if ((ind >= 165 && ind <= 190) || (ind >= 197 && ind <= 222)) {
          o.push(ind - 100);
        } else {
          throw DecodeError.format("application indicator");
        }
        fnc1Second = true;
        break;
      }
      case 3:
        // Structured append: index, count and parity.
        r.read(16);
        break;
      default:
        throw DecodeError.format("segment mode");
    }
  }
  if (fnc1First) return eci ? 4 : 3;
  if (fnc1Second) return eci ? 6 : 5;
  return eci ? 2 : 1;
}

/** Decodes a QR Code from its `size` × `size` modules. */
export function decodeQrGrid(at: (x: number, y: number) => boolean, size: number): Decoded {
  if (size < 21 || size > 177 || (size - 17) % 4 !== 0) throw DecodeError.notFound();
  const version = (size - 17) / 4;

  // Format information: both copies, nearest valid word within 3 bits.
  let copy1 = 0;
  let copy2 = 0;
  for (let i = 0; i < 15; i++) {
    const [x1, y1] =
      i <= 5 ? [8, i] : i === 6 ? [8, 7] : i === 7 ? [8, 8] : i === 8 ? [7, 8] : [14 - i, 8];
    const [x2, y2] = i < 8 ? [size - 1 - i, 8] : [8, size - 15 + i];
    if (at(x1, y1)) copy1 |= 1 << i;
    if (at(x2, y2)) copy2 |= 1 << i;
  }
  let best: [number, Ecc, number] | undefined;
  for (const e of [Ecc.LOW, Ecc.MEDIUM, Ecc.QUARTILE, Ecc.HIGH]) {
    for (let m = 0; m < 8; m++) {
      const w = formatWord(e, m);
      const d = Math.min(popcount(w ^ copy1), popcount(w ^ copy2));
      if (!best || d < best[0]) best = [d, e, m];
    }
  }
  if (!best || best[0] > 3) throw DecodeError.format("format information");
  const [, ecl, mask] = best;

  // Zigzag read of the data modules, unmasked.
  const func = functionModules(version);
  const raw = Math.floor(getNumRawDataModules(version) / 8);
  const cw = new Array<number>(raw).fill(0);
  let i = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vert : vert;
        if (!func[y][x] && i < raw * 8) {
          if (at(x, y) !== maskBit(mask, x, y)) cw[i >> 3] |= 0x80 >> (i & 7);
          i++;
        }
      }
    }
  }

  // Undo the interleaving and correct each block.
  const blocks = NUM_ERROR_CORRECTION_BLOCKS[ecl.ordinal][version];
  const ec = ECC_CODEWORDS_PER_BLOCK[ecl.ordinal][version];
  const shortBlocks = blocks - (raw % blocks);
  const shortLen = Math.floor(raw / blocks) - ec;
  const dataLen = getNumDataCodewords(version, ecl);
  const field = new Field(0x11d, 256, 0);
  const data: number[] = [];
  for (let b = 0; b < blocks; b++) {
    const len = shortLen + (b >= shortBlocks ? 1 : 0);
    const block: number[] = [];
    let k = b;
    for (let j = 0; j < len; j++) {
      if (j === shortLen) k -= shortBlocks;
      block.push(cw[k]);
      k += blocks;
    }
    for (let j = 0; j < ec; j++) block.push(cw[dataLen + b + j * blocks]);
    correct(field, block, ec);
    data.push(...block.slice(0, len));
  }

  const o = new ByteOut();
  const modifier = decodeSegments(data, version, o);
  return o.finish(`]Q${modifier}`);
}

export function decodeQrCode(input: DecodeInput): Decoded {
  const modules = matrixModules(input);
  // The dark bounding box is the symbol, so a quiet zone around it is allowed.
  const box = darkBox(modules);
  if (!box || box[2] !== box[3] || box[2] > 177) throw DecodeError.notFound();
  const [top, left, size] = box;
  return decodeQrGrid((x, y) => modules[top + y][left + x], size);
}

/**
 * Decodes the GS1 element string; a QR Code without FNC1 in first position is
 * not GS1 QR.
 */
export function decodeGs1QrCode(input: DecodeInput): Decoded {
  const d = decodeQrCode(input);
  if (d.identifier !== "]Q3" && d.identifier !== "]Q4") throw DecodeError.notFound();
  return d;
}

/**
 * Reads a QR Code from a pure image: the top edge of the top-left finder
 * pattern is 7 modules wide, which gives the module size and so the version.
 */
function decodeQrPure(img: ImageView): Decoded {
  const bin = Binary.global(img);
  const bb = bin.boundingBox();
  if (!bb) throw DecodeError.notFound();
  // First along the top edge, then through the middle of the finder's outer
  // ring, away from blended edge pixels.
  let [runs, x] = bin.rowRuns(bb.top, bb.left, bb.right);
  if (runs.length === 0 || x !== bb.left) throw DecodeError.notFound();
  const y = bb.top + toIndex(runs[0] / 14);
  [runs, x] = bin.rowRuns(y, bb.left, bb.right);
  if (runs.length === 0 || x !== bb.left) throw DecodeError.notFound();
  const m = runs[0] / 7;
  const estimate = round((bb.width() / m - 17) / 4);
  let error = DecodeError.notFound();
  for (const v of [estimate, estimate + 1, Math.max(estimate - 1, 0)]) {
    if (v < 1 || v > 40) continue;
    const size = 17 + 4 * v;
    const grid = bin.sample(bb.left, bb.top, bb.width() / size, bb.height() / size, size, size);
    const r = attempt(() => decodeQrGrid((gx, gy) => grid[gy][gx], size));
    if (!(r instanceof DecodeError)) return r;
    error = r;
  }
  throw error;
}

/**
 * A pure image first, then detection with a global threshold, a local one,
 * and a local one on the negated image.
 */
export function readQr(img: ImageView): Decoded {
  const out = new Outcome();
  const pure = attempt(() => decodeQrPure(img));
  if (!(pure instanceof DecodeError)) return pure;
  out.error = pure;
  const global = Binary.global(img);
  const d = out.keep(attempt(() => detectQr(global)));
  if (d) return d;
  for (const negated of [false, true]) {
    const bin = Binary.local(img, new LocalThreshold(img, negated));
    const r = out.keep(attempt(() => detectQr(bin)));
    if (r) return r;
  }
  throw out.error;
}

export function decodeGs1QrCodeImage(img: ImageView): Decoded {
  const d = readQr(img);
  if (d.identifier !== "]Q3" && d.identifier !== "]Q4") throw DecodeError.notFound();
  return d;
}
