/**
 * QR Code (Model 2) encoder.
 *
 * A faithful port of Nayuki's QR Code generator: numeric/alphanumeric/byte
 * segments, automatic version and mask selection, Reed–Solomon error
 * correction and the standard penalty-based mask scoring.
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
import { decodeGs1QrCode, decodeQrCode, decodeGs1QrCodeImage, readQr } from "./qrcode-decode.js";

/** Error-correction level. */
export class Ecc {
  static readonly LOW = new Ecc(0, 1);
  static readonly MEDIUM = new Ecc(1, 0);
  static readonly QUARTILE = new Ecc(2, 3);
  static readonly HIGH = new Ecc(3, 2);
  private constructor(
    readonly ordinal: number,
    readonly formatBits: number,
  ) {}
}

const MIN_VERSION = 1;
const MAX_VERSION = 40;
const PENALTY_N1 = 3;
const PENALTY_N2 = 3;
const PENALTY_N3 = 40;
const PENALTY_N4 = 10;

export const ECC_CODEWORDS_PER_BLOCK: readonly (readonly number[])[] = [
  [
    -1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30,
    30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30,
  ],
  [
    -1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28,
    28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28,
  ],
  [
    -1, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30, 28, 30, 30,
    30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30,
  ],
  [
    -1, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24, 30,
    30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30,
  ],
];
export const NUM_ERROR_CORRECTION_BLOCKS: readonly (readonly number[])[] = [
  [
    -1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14,
    15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25,
  ],
  [
    -1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23,
    25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49,
  ],
  [
    -1, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34,
    34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68,
  ],
  [
    -1, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35,
    37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81,
  ],
];

export const ALPHANUMERIC_CHARSET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:";

// ---- Segment ---------------------------------------------------------------

type Mode = "numeric" | "alphanumeric" | "byte";

const MODE_BITS: Record<Mode, number> = { numeric: 0x1, alphanumeric: 0x2, byte: 0x4 };
const MODE_CCBITS: Record<Mode, [number, number, number]> = {
  numeric: [10, 12, 14],
  alphanumeric: [9, 11, 13],
  byte: [8, 16, 16],
};

class Segment {
  constructor(
    readonly mode: Mode,
    readonly numChars: number,
    readonly bits: number[],
  ) {}

  static makeBytes(data: number[]): Segment {
    const bits: number[] = [];
    for (const b of data) appendBits(bits, b, 8);
    return new Segment("byte", data.length, bits);
  }

  static makeNumeric(text: string): Segment {
    const bits: number[] = [];
    for (let i = 0; i < text.length;) {
      const n = Math.min(text.length - i, 3);
      appendBits(bits, parseInt(text.substring(i, i + n), 10), n * 3 + 1);
      i += n;
    }
    return new Segment("numeric", text.length, bits);
  }

  static makeAlphanumeric(text: string): Segment {
    const bits: number[] = [];
    let i = 0;
    for (; i + 2 <= text.length; i += 2) {
      let v = ALPHANUMERIC_CHARSET.indexOf(text[i]) * 45;
      v += ALPHANUMERIC_CHARSET.indexOf(text[i + 1]);
      appendBits(bits, v, 11);
    }
    if (i < text.length) appendBits(bits, ALPHANUMERIC_CHARSET.indexOf(text[i]), 6);
    return new Segment("alphanumeric", text.length, bits);
  }

  numCharCountBits(version: number): number {
    return MODE_CCBITS[this.mode][Math.floor((version + 7) / 17)];
  }
}

function isNumeric(t: string): boolean {
  return /^[0-9]*$/.test(t);
}
function isAlphanumeric(t: string): boolean {
  for (const c of t) if (ALPHANUMERIC_CHARSET.indexOf(c) < 0) return false;
  return true;
}

function getTotalBits(segs: Segment[], version: number): number {
  let result = 0;
  for (const seg of segs) {
    const ccbits = seg.numCharCountBits(version);
    if (seg.numChars >= 1 << ccbits) return Infinity;
    result += 4 + ccbits + seg.bits.length;
  }
  return result;
}

function appendBits(bits: number[], val: number, len: number): void {
  for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
}

// ---- Options ---------------------------------------------------------------

export interface QrOptions {
  ecl?: Ecc;
  minVersion?: number;
  maxVersion?: number;
  /** Mask 0–7, or -1 for automatic selection. */
  mask?: number;
  boostEcl?: boolean;
}

// ---- QrCode ----------------------------------------------------------------

export class QrCode {
  static readonly symbology = "QR Code";

  readonly size: number;
  readonly version: number;
  readonly errorCorrectionLevel: Ecc;
  readonly mask: number;
  private readonly modules: boolean[][];
  private readonly isFunction: boolean[][];

  /** Encode `text`, returning a uniform {@link Barcode} (matrix). */
  static encode(text: string, options: QrOptions = {}): Barcode {
    return matrix(QrCode.symbology, qrModules(QrCode.encodeText(text, options)));
  }

  /** Encode `text` into a {@link QrCode} (native API with `getModule`). */
  static encodeText(text: string, options: QrOptions = {}): QrCode {
    let seg: Segment;
    if (isNumeric(text)) seg = Segment.makeNumeric(text);
    else if (isAlphanumeric(text)) seg = Segment.makeAlphanumeric(text);
    else seg = Segment.makeBytes(utf8Bytes(text));
    return QrCode.encodeSegments([seg], options);
  }

  /** Encode raw bytes into a {@link QrCode}. */
  static encodeBinary(data: number[], options: QrOptions = {}): QrCode {
    return QrCode.encodeSegments([Segment.makeBytes(data)], options);
  }

  static encodeSegments(segs: Segment[], options: QrOptions = {}): QrCode {
    return encodeSegmentsWith(segs, options, false);
  }

  constructor(version: number, ecl: Ecc, dataCodewords: number[], msk: number) {
    this.version = version;
    this.errorCorrectionLevel = ecl;
    this.size = version * 4 + 17;
    const size = this.size;
    this.modules = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
    this.isFunction = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));

    this.drawFunctionPatterns();
    const allCodewords = this.addEccAndInterleave(dataCodewords);
    this.drawCodewords(allCodewords);

    if (msk < 0) {
      let minPenalty = Infinity;
      for (let i = 0; i < 8; i++) {
        this.applyMask(i);
        this.drawFormatBits(i);
        const penalty = this.getPenaltyScore();
        if (penalty < minPenalty) {
          msk = i;
          minPenalty = penalty;
        }
        this.applyMask(i);
      }
    }
    this.mask = msk;
    this.applyMask(msk);
    this.drawFormatBits(msk);
  }

  getModule(x: number, y: number): boolean {
    return x >= 0 && x < this.size && y >= 0 && y < this.size && this.modules[y][x];
  }

  // ---- Function patterns ----

  private drawFunctionPatterns(): void {
    const size = this.size;
    for (let i = 0; i < size; i++) {
      this.setFunctionModule(6, i, i % 2 === 0);
      this.setFunctionModule(i, 6, i % 2 === 0);
    }
    this.drawFinderPattern(3, 3);
    this.drawFinderPattern(size - 4, 3);
    this.drawFinderPattern(3, size - 4);

    const alignPos = this.getAlignmentPatternPositions();
    const n = alignPos.length;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        if (!((i === 0 && j === 0) || (i === 0 && j === n - 1) || (i === n - 1 && j === 0))) {
          this.drawAlignmentPattern(alignPos[i], alignPos[j]);
        }
      }
    }

    this.drawFormatBits(0);
    this.drawVersion();
  }

  private drawFormatBits(msk: number): void {
    const data = (this.errorCorrectionLevel.formatBits << 3) | msk;
    let rem = data;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const bits = ((data << 10) | rem) ^ 0x5412;

    for (let i = 0; i <= 5; i++) this.setFunctionModule(8, i, getBit(bits, i));
    this.setFunctionModule(8, 7, getBit(bits, 6));
    this.setFunctionModule(8, 8, getBit(bits, 7));
    this.setFunctionModule(7, 8, getBit(bits, 8));
    for (let i = 9; i < 15; i++) this.setFunctionModule(14 - i, 8, getBit(bits, i));

    const size = this.size;
    for (let i = 0; i < 8; i++) this.setFunctionModule(size - 1 - i, 8, getBit(bits, i));
    for (let i = 8; i < 15; i++) this.setFunctionModule(8, size - 15 + i, getBit(bits, i));
    this.setFunctionModule(8, size - 8, true);
  }

  private drawVersion(): void {
    if (this.version < 7) return;
    let rem = this.version;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const bits = (this.version << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const bit = getBit(bits, i);
      const a = this.size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      this.setFunctionModule(a, b, bit);
      this.setFunctionModule(b, a, bit);
    }
  }

  private drawFinderPattern(x: number, y: number): void {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const dist = Math.max(Math.abs(dx), Math.abs(dy));
        const xx = x + dx;
        const yy = y + dy;
        if (xx >= 0 && xx < this.size && yy >= 0 && yy < this.size) {
          this.setFunctionModule(xx, yy, dist !== 2 && dist !== 4);
        }
      }
    }
  }

  private drawAlignmentPattern(x: number, y: number): void {
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        this.setFunctionModule(x + dx, y + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      }
    }
  }

  private setFunctionModule(x: number, y: number, isDark: boolean): void {
    this.modules[y][x] = isDark;
    this.isFunction[y][x] = true;
  }

  private getAlignmentPatternPositions(): number[] {
    if (this.version === 1) return [];
    const numAlign = Math.floor(this.version / 7) + 2;
    const step =
      this.version === 32 ? 26 : Math.ceil((this.version * 4 + 4) / (numAlign * 2 - 2)) * 2;
    const result = [6];
    for (let pos = this.size - 7; result.length < numAlign; pos -= step) result.splice(1, 0, pos);
    return result;
  }

  // ---- Codewords / ECC ----

  private addEccAndInterleave(data: number[]): number[] {
    const ver = this.version;
    const ecl = this.errorCorrectionLevel;
    const numBlocks = NUM_ERROR_CORRECTION_BLOCKS[ecl.ordinal][ver];
    const blockEccLen = ECC_CODEWORDS_PER_BLOCK[ecl.ordinal][ver];
    const rawCodewords = Math.floor(getNumRawDataModules(ver) / 8);
    const numShortBlocks = numBlocks - (rawCodewords % numBlocks);
    const shortBlockLen = Math.floor(rawCodewords / numBlocks);

    const blocks: number[][] = [];
    const rsDiv = reedSolomonComputeDivisor(blockEccLen);
    let k = 0;
    for (let i = 0; i < numBlocks; i++) {
      const datLen = shortBlockLen - blockEccLen + (i < numShortBlocks ? 0 : 1);
      const dat = data.slice(k, k + datLen);
      k += datLen;
      const ecc = reedSolomonComputeRemainder(dat, rsDiv);
      if (i < numShortBlocks) dat.push(0);
      blocks.push(dat.concat(ecc));
    }

    const result: number[] = [];
    for (let i = 0; i < blocks[0].length; i++) {
      blocks.forEach((block, j) => {
        if (i !== shortBlockLen - blockEccLen || j >= numShortBlocks) result.push(block[i]);
      });
    }
    return result;
  }

  private drawCodewords(data: number[]): void {
    let i = 0;
    for (let right = this.size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < this.size; vert++) {
        for (let j = 0; j < 2; j++) {
          const x = right - j;
          const upward = ((right + 1) & 2) === 0;
          const y = upward ? this.size - 1 - vert : vert;
          if (!this.isFunction[y][x] && i < data.length * 8) {
            this.modules[y][x] = getBit(data[i >>> 3], 7 - (i & 7));
            i++;
          }
        }
      }
    }
  }

  private applyMask(msk: number): void {
    for (let y = 0; y < this.size; y++) {
      for (let x = 0; x < this.size; x++) {
        let invert: boolean;
        switch (msk) {
          case 0:
            invert = (x + y) % 2 === 0;
            break;
          case 1:
            invert = y % 2 === 0;
            break;
          case 2:
            invert = x % 3 === 0;
            break;
          case 3:
            invert = (x + y) % 3 === 0;
            break;
          case 4:
            invert = (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
            break;
          case 5:
            invert = ((x * y) % 2) + ((x * y) % 3) === 0;
            break;
          case 6:
            invert = (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
            break;
          case 7:
            invert = (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
            break;
          default:
            throw new Error("unreachable");
        }
        if (invert && !this.isFunction[y][x]) this.modules[y][x] = !this.modules[y][x];
      }
    }
  }

  private getPenaltyScore(): number {
    let result = 0;
    const size = this.size;
    const mods = this.modules;

    for (let y = 0; y < size; y++) {
      let runColor = false;
      let runX = 0;
      const runHistory = [0, 0, 0, 0, 0, 0, 0];
      for (let x = 0; x < size; x++) {
        if (mods[y][x] === runColor) {
          runX++;
          if (runX === 5) result += PENALTY_N1;
          else if (runX > 5) result++;
        } else {
          this.finderPenaltyAddHistory(runX, runHistory);
          if (!runColor) result += this.finderPenaltyCountPatterns(runHistory) * PENALTY_N3;
          runColor = mods[y][x];
          runX = 1;
        }
      }
      result += this.finderPenaltyTerminateAndCount(runColor, runX, runHistory) * PENALTY_N3;
    }
    for (let x = 0; x < size; x++) {
      let runColor = false;
      let runY = 0;
      const runHistory = [0, 0, 0, 0, 0, 0, 0];
      for (let y = 0; y < size; y++) {
        if (mods[y][x] === runColor) {
          runY++;
          if (runY === 5) result += PENALTY_N1;
          else if (runY > 5) result++;
        } else {
          this.finderPenaltyAddHistory(runY, runHistory);
          if (!runColor) result += this.finderPenaltyCountPatterns(runHistory) * PENALTY_N3;
          runColor = mods[y][x];
          runY = 1;
        }
      }
      result += this.finderPenaltyTerminateAndCount(runColor, runY, runHistory) * PENALTY_N3;
    }

    for (let y = 0; y < size - 1; y++) {
      for (let x = 0; x < size - 1; x++) {
        const c = mods[y][x];
        if (c === mods[y][x + 1] && c === mods[y + 1][x] && c === mods[y + 1][x + 1]) {
          result += PENALTY_N2;
        }
      }
    }

    let dark = 0;
    for (const row of mods) for (const c of row) if (c) dark++;
    const total = size * size;
    const k = Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1;
    result += k * PENALTY_N4;
    return result;
  }

  private finderPenaltyCountPatterns(runHistory: number[]): number {
    const n = runHistory[1];
    const core =
      n > 0 &&
      runHistory[2] === n &&
      runHistory[3] === n * 3 &&
      runHistory[4] === n &&
      runHistory[5] === n;
    return (
      (core && runHistory[0] >= n * 4 && runHistory[6] >= n ? 1 : 0) +
      (core && runHistory[6] >= n * 4 && runHistory[0] >= n ? 1 : 0)
    );
  }

  private finderPenaltyTerminateAndCount(
    currentRunColor: boolean,
    currentRunLength: number,
    runHistory: number[],
  ): number {
    if (currentRunColor) {
      this.finderPenaltyAddHistory(currentRunLength, runHistory);
      currentRunLength = 0;
    }
    currentRunLength += this.size;
    this.finderPenaltyAddHistory(currentRunLength, runHistory);
    return this.finderPenaltyCountPatterns(runHistory);
  }

  private finderPenaltyAddHistory(currentRunLength: number, runHistory: number[]): void {
    if (runHistory[0] === 0) currentRunLength += this.size;
    runHistory.pop();
    runHistory.unshift(currentRunLength);
  }

  /**
   * Decode the data bytes (byte and ECI segments as is, kanji as Shift JIS). A quiet zone around
   * the symbol is allowed.
   */
  static decode(input: DecodeInput): Decoded {
    return decodeQrCode(input);
  }

  /** Find and decode a QR Code in a grayscale image (see grayscale() for RGBA input). */
  static decodeImage(image: ImageView): Decoded {
    return readQr(image);
  }
}

// ---- Reed–Solomon over GF(256), primitive polynomial 0x11D ----

// ---- GS1 QR Code -----------------------------------------------------------

/**
 * GS1 QR Code (QR Code Model 2 carrying GS1 element strings).
 *
 * The data starts with the FNC1 in first position mode indicator. The whole
 * element string goes into one segment: numeric mode if it is all digits,
 * alphanumeric mode if every character fits (a separator is written as `%` and
 * a literal `%` as `%%`, as Zint does), otherwise byte mode with GS (`\x1d`)
 * as the separator, as ZXing does. Uses the same defaults as
 * {@link QrCode.encode}: ECC Medium (raised when it fits), automatic version
 * and mask.
 */
export class Gs1QrCode {
  static readonly symbology = "GS1 QR Code";

  /**
   * Encode parenthesized GS1 input such as `"(01)12345678901231(10)ABC123"`.
   * Each AI must be known, predefined-length AIs must have exactly their data
   * length, and data must be printable ASCII.
   */
  static encode(input: string): Barcode {
    return Gs1QrCode.encodeSegments(parseParenthesized(input.trim()));
  }

  /** Encode AI segments, with the same rules as {@link Gs1QrCode.encode}. */
  static encodeSegments(segments: readonly AiSegment[]): Barcode {
    const text = encodeElementString(segments);
    let seg: Segment;
    if (isNumeric(text)) {
      seg = Segment.makeNumeric(text);
    } else if ([...text].every((c) => c === GS || ALPHANUMERIC_CHARSET.includes(c))) {
      seg = Segment.makeAlphanumeric(text.replace(/[%\x1d]/g, (c) => (c === "%" ? "%%" : "%")));
    } else {
      // Element strings are ASCII, so each character is one byte.
      seg = Segment.makeBytes(Array.from(text, (c) => c.charCodeAt(0)));
    }
    const qr = encodeSegmentsWith([seg], {}, true);
    return matrix(Gs1QrCode.symbology, qrModules(qr));
  }

  /**
   * Decode the GS1 element string (separators as GS); a QR Code without FNC1 in first position is
   * not GS1 QR.
   */
  static decode(input: DecodeInput): Decoded {
    return decodeGs1QrCode(input);
  }

  /** Find and decode a GS1 QR Code in a grayscale image. */
  static decodeImage(image: ImageView): Decoded {
    return decodeGs1QrCodeImage(image);
  }
}

function qrModules(qr: QrCode): boolean[][] {
  const mods: boolean[][] = [];
  for (let y = 0; y < qr.size; y++) {
    const row: boolean[] = [];
    for (let x = 0; x < qr.size; x++) row.push(qr.getModule(x, y));
    mods.push(row);
  }
  return mods;
}

/**
 * Body of {@link QrCode.encodeSegments}, optionally preceded by the FNC1 in
 * first position mode indicator that marks GS1 QR Code (ISO/IEC 18004 mode
 * indicator `0101`, no data).
 */
function encodeSegmentsWith(segs: Segment[], options: QrOptions, fnc1First: boolean): QrCode {
  const headerBits = fnc1First ? 4 : 0;

  let ecl = options.ecl ?? Ecc.MEDIUM;
  const minVersion = options.minVersion ?? MIN_VERSION;
  const maxVersion = options.maxVersion ?? MAX_VERSION;
  const mask = options.mask ?? -1;
  const boostEcl = options.boostEcl ?? true;

  let version = minVersion;
  let dataUsedBits: number;
  for (;;) {
    const capacityBits = getNumDataCodewords(version, ecl) * 8;
    const used = getTotalBits(segs, version) + headerBits;
    if (used <= capacityBits) {
      dataUsedBits = used;
      break;
    }
    if (version >= maxVersion) throw EncodeError.dataTooLong();
    version++;
  }

  for (const newEcl of [Ecc.MEDIUM, Ecc.QUARTILE, Ecc.HIGH]) {
    if (boostEcl && dataUsedBits <= getNumDataCodewords(version, newEcl) * 8) ecl = newEcl;
  }

  const bits: number[] = [];
  if (fnc1First) appendBits(bits, 0b0101, 4);
  for (const seg of segs) {
    appendBits(bits, MODE_BITS[seg.mode], 4);
    appendBits(bits, seg.numChars, seg.numCharCountBits(version));
    for (const b of seg.bits) bits.push(b);
  }

  const dataCapacityBits = getNumDataCodewords(version, ecl) * 8;
  appendBits(bits, 0, Math.min(4, dataCapacityBits - bits.length));
  appendBits(bits, 0, (8 - (bits.length % 8)) % 8);
  for (let padByte = 0xec; bits.length < dataCapacityBits; padByte ^= 0xec ^ 0x11) {
    appendBits(bits, padByte, 8);
  }

  const dataCodewords = new Array<number>(Math.floor(bits.length / 8)).fill(0);
  bits.forEach((b, i) => (dataCodewords[i >>> 3] |= b << (7 - (i & 7))));

  return new QrCode(version, ecl, dataCodewords, mask);
}

function reedSolomonComputeDivisor(degree: number): number[] {
  const result = new Array<number>(degree).fill(0);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < result.length; j++) {
      result[j] = reedSolomonMultiply(result[j], root);
      if (j + 1 < result.length) result[j] ^= result[j + 1];
    }
    root = reedSolomonMultiply(root, 0x02);
  }
  return result;
}

function reedSolomonComputeRemainder(data: number[], divisor: number[]): number[] {
  const result = new Array<number>(divisor.length).fill(0);
  for (const b of data) {
    const factor = b ^ result.shift()!;
    result.push(0);
    divisor.forEach((d, i) => (result[i] ^= reedSolomonMultiply(d, factor)));
  }
  return result;
}

function reedSolomonMultiply(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z & 0xff;
}

// ---- Helpers ----

export function getNumRawDataModules(ver: number): number {
  let result = (16 * ver + 128) * ver + 64;
  if (ver >= 2) {
    const numAlign = Math.floor(ver / 7) + 2;
    result -= (25 * numAlign - 10) * numAlign - 55;
    if (ver >= 7) result -= 36;
  }
  return result;
}

export function getNumDataCodewords(ver: number, ecl: Ecc): number {
  return (
    Math.floor(getNumRawDataModules(ver) / 8) -
    ECC_CODEWORDS_PER_BLOCK[ecl.ordinal][ver] * NUM_ERROR_CORRECTION_BLOCKS[ecl.ordinal][ver]
  );
}

function getBit(x: number, i: number): boolean {
  return ((x >>> i) & 1) !== 0;
}

function utf8Bytes(str: string): number[] {
  return Array.from(new TextEncoder().encode(str));
}
