/**
 * Aztec Code decoder, compact (1-4 layers) and full-range (1-32 layers).
 *
 * The bull's-eye tells compact from full-range, the mode message gives the
 * layer and data word counts, and the data spiral is read with the same
 * reference grid map as the encoder. After Reed-Solomon correction and bit
 * unstuffing, the high-level data is decoded with all five character tables,
 * Binary Shift, FLG(0) as FNC1 and FLG(1) to FLG(6) as ECI, following
 * ISO/IEC 24778 and zxing-cpp. Bytes are written as decoded, without character
 * set conversion. Aztec Runes are not supported.
 */

import {
  ByteOut,
  DecodeError,
  type DecodeInput,
  type Decoded,
  matrixModules,
} from "../common/decode.js";
import { Field, correct } from "../common/reed-solomon.js";
import { WORD_SIZE, totalBitsInLayer } from "./aztec.js";
import {
  Binary,
  type ImageView,
  LocalThreshold,
  Outcome,
  attempt,
  toIndex,
} from "../common/scan.js";
import { detectAztec } from "./aztec-detect.js";

const GS = 0x1d;

const enum Table {
  Upper,
  Lower,
  Mixed,
  Punct,
  Digit,
  Binary,
}

/** A character table entry: bytes, a shift or latch to a table, or FLG(n). */
type Code = { text: string } | { table: Table; latch: boolean } | { flag: true };

const text = (s: string): Code => ({ text: s });
const shiftTo = (table: Table): Code => ({ table, latch: false });
const latchTo = (table: Table): Code => ({ table, latch: true });

/** Upper or Lower table: P/S, space, 26 letters, then the controls. */
function letters(alpha: string, l28: Code): Code[] {
  return [
    shiftTo(Table.Punct),
    text(" "),
    ...Array.from(alpha, (c) => text(c)),
    l28,
    latchTo(Table.Mixed),
    latchTo(Table.Digit),
    shiftTo(Table.Binary),
  ];
}

const UPPER = letters("ABCDEFGHIJKLMNOPQRSTUVWXYZ", latchTo(Table.Lower));
const LOWER = letters("abcdefghijklmnopqrstuvwxyz", shiftTo(Table.Upper));
const MIXED: Code[] = [
  shiftTo(Table.Punct),
  text(" "),
  ...Array.from(
    "\x01\x02\x03\x04\x05\x06\x07\x08\t\n\x0b\x0c\r\x1b\x1c\x1d\x1e\x1f@\\^_`|~\x7f",
    (c) => text(c),
  ),
  latchTo(Table.Lower),
  latchTo(Table.Upper),
  latchTo(Table.Punct),
  shiftTo(Table.Binary),
];
const PUNCT: Code[] = [
  { flag: true },
  ...["\r", "\r\n", ". ", ", ", ": "].map(text),
  ...Array.from("!\"#$%&'()*+,-./:;<=>?[]{}", (c) => text(c)),
  latchTo(Table.Upper),
];
const DIGIT: Code[] = [
  shiftTo(Table.Punct),
  ...Array.from(" 0123456789,.", (c) => text(c)),
  latchTo(Table.Upper),
  shiftTo(Table.Upper),
];

/** Reads bits most significant first. */
class BitReader {
  pos = 0;

  constructor(private readonly bits: readonly boolean[]) {}

  remaining(): number {
    return this.bits.length - this.pos;
  }

  read(n: number): number {
    if (this.pos + n > this.bits.length) throw DecodeError.format("truncated data");
    let v = 0;
    for (let i = 0; i < n; i++) v = v * 2 + (this.bits[this.pos + i] ? 1 : 0);
    this.pos += n;
    return v;
  }
}

/** Decodes the high-level bit stream. Returns whether FNC1 and ECI occur. */
function decodeContent(bits: readonly boolean[], o: ByteOut): [boolean, boolean] {
  let fnc1 = false;
  let eci = false;
  let latch = Table.Upper;
  let shift = Table.Upper;
  const r = new BitReader(bits);
  // Fewer bits than one character are padding (ISO/IEC 24778 7.3.1.2).
  while (r.remaining() >= (shift === Table.Digit ? 4 : 5)) {
    if (shift === Table.Binary) {
      if (r.remaining() <= 6) break;
      let len = r.read(5);
      if (len === 0) len = r.read(11) + 31;
      for (let i = 0; i < len; i++) o.push(r.read(8));
      shift = latch;
      continue;
    }
    const code = r.read(shift === Table.Digit ? 4 : 5);
    const entry: Code = [UPPER, LOWER, MIXED, PUNCT, DIGIT, DIGIT][shift][code];
    if ("table" in entry) {
      // A shift returns to the mode it was invoked from, which can itself be
      // a shift (U/S then B/S in Lower).
      latch = shift;
      shift = entry.table;
      if (entry.latch) latch = entry.table;
    } else if ("flag" in entry) {
      const n = r.read(3);
      if (n === 0) {
        fnc1 = true;
        o.push(GS);
      } else if (n <= 6) {
        for (let i = 0; i < n; i++) {
          const digit = r.read(4);
          if (digit < 2 || digit > 11) throw DecodeError.format("ECI digit");
        }
        eci = true;
      } else {
        throw DecodeError.format("FLG(7)");
      }
      shift = latch;
    } else {
      for (const c of entry.text) o.push(c.charCodeAt(0));
      shift = latch;
    }
  }
  return [fnc1, eci];
}

type At = (x: number, y: number) => boolean;

/** Whether the ring at Chebyshev distance `r` from `c` is all `dark`. */
function ringIs(at: At, c: number, r: number, dark: boolean): boolean {
  for (let i = c - r; i <= c + r; i++) {
    if (
      at(i, c - r) !== dark ||
      at(i, c + r) !== dark ||
      at(c - r, i) !== dark ||
      at(c + r, i) !== dark
    ) {
      return false;
    }
  }
  return true;
}

/** Reads and corrects the mode message around the bull's-eye. Returns [layers, data words]. */
function readModeMessage(at: At, c: number, compact: boolean): [number, number] {
  const bits = new Array<boolean>(40).fill(false);
  if (compact) {
    for (let i = 0; i < 7; i++) {
      const offset = c - 3 + i;
      bits[i] = at(offset, c - 5);
      bits[i + 7] = at(c + 5, offset);
      bits[20 - i] = at(offset, c + 5);
      bits[27 - i] = at(c - 5, offset);
    }
  } else {
    for (let i = 0; i < 10; i++) {
      const offset = c - 5 + i + Math.floor(i / 5);
      bits[i] = at(offset, c - 7);
      bits[i + 10] = at(c + 7, offset);
      bits[29 - i] = at(offset, c + 7);
      bits[39 - i] = at(c - 7, offset);
    }
  }
  const [n, data] = compact ? [7, 2] : [10, 4];
  const words: number[] = [];
  for (let k = 0; k < n; k++) {
    words.push(bits.slice(4 * k, 4 * k + 4).reduce((v, b) => (v << 1) | (b ? 1 : 0), 0));
  }
  correct(new Field(0x13, 16, 1), words, n - data);
  const v = words.slice(0, data).reduce((acc, w) => (acc << 4) | w, 0);
  return compact ? [(v >> 6) + 1, (v & 0x3f) + 1] : [(v >> 11) + 1, (v & 0x7ff) + 1];
}

function fieldFor(wordSize: number): Field {
  switch (wordSize) {
    case 6:
      return new Field(0x43, 64, 1);
    case 8:
      return new Field(0x12d, 256, 1);
    case 10:
      return new Field(0x409, 1024, 1);
    default:
      return new Field(0x1069, 4096, 1);
  }
}

const isUpperAscii = (b: number) => b >= 0x41 && b <= 0x5a;
const isAlphaAscii = (b: number) => isUpperAscii(b) || (b >= 0x61 && b <= 0x7a);
const isDigitAscii = (b: number) => b >= 0x30 && b <= 0x39;

/**
 * Decodes a symbol centred in a square matrix (any quiet zone must be the
 * same on all sides).
 */
export function decodeAztecModules(modules: readonly (readonly boolean[])[]): Decoded {
  const width = modules.length;
  if (width === 0 || modules.some((row) => row.length !== width) || width % 2 === 0 || width < 15) {
    throw DecodeError.notFound();
  }
  const at: At = (x, y) => modules[y][x];
  const c = Math.floor(width / 2);

  // Bull's-eye: dark rings at even distances up to 4 (compact) or 6
  // (full-range). Compact symbols have orientation marks at distance 5.
  for (let r = 0; r <= 4; r++) if (!ringIs(at, c, r, r % 2 === 0)) throw DecodeError.notFound();
  const compact = !(c >= 7 && ringIs(at, c, 5, false) && ringIs(at, c, 6, true));
  const [layers, dataWords] = readModeMessage(at, c, compact);
  if (compact && layers > 4) throw DecodeError.format("mode message");

  // Base size and the map from base coordinates to symbol coordinates, which
  // skips the reference grid lines of full-range symbols.
  const base = (compact ? 11 : 14) + 4 * layers;
  const size = compact ? base : base + 1 + 2 * Math.floor((Math.floor(base / 2) - 1) / 15);
  if (size > width) throw DecodeError.format("mode message");
  const origin = c - Math.floor(size / 2);
  const map = new Array<number>(base).fill(0);
  if (compact) {
    for (let i = 0; i < base; i++) map[i] = origin + i;
  } else {
    const origCenter = Math.floor(base / 2);
    const center = Math.floor(size / 2);
    for (let i = 0; i < origCenter; i++) {
      const offset = i + Math.floor(i / 15);
      map[origCenter - i - 1] = origin + center - offset - 1;
      map[origCenter + i] = origin + center + offset + 1;
    }
  }

  // The data spiral, outermost layer first in bit order.
  const totalBits = totalBitsInLayer(layers, compact);
  const raw = new Array<boolean>(totalBits).fill(false);
  let rowOffset = 0;
  for (let i = 0; i < layers; i++) {
    const rowSize = (layers - i) * 4 + (compact ? 9 : 12);
    const low = i * 2;
    const high = base - 1 - i * 2;
    for (let j = 0; j < rowSize; j++) {
      for (let k = 0; k < 2; k++) {
        const p = rowOffset + j * 2 + k;
        raw[p] = at(map[low + k], map[low + j]);
        raw[p + 2 * rowSize] = at(map[low + j], map[high - k]);
        raw[p + 4 * rowSize] = at(map[high - k], map[high - j]);
        raw[p + 6 * rowSize] = at(map[high - j], map[low + k]);
      }
    }
    rowOffset += rowSize * 8;
  }

  // Codewords after the leading pad bits, then Reed-Solomon.
  const wordSize = WORD_SIZE[layers];
  const totalWords = Math.floor(totalBits / wordSize);
  if (dataWords >= totalWords) throw DecodeError.format("mode message");
  const pad = totalBits % wordSize;
  const words: number[] = [];
  for (let k = 0; k < totalWords; k++) {
    const start = pad + k * wordSize;
    let w = 0;
    for (let b = start; b < start + wordSize; b++) w = (w << 1) | (raw[b] ? 1 : 0);
    words.push(w);
  }
  correct(fieldFor(wordSize), words, totalWords - dataWords);

  // Unstuffing: 1 and all-ones-but-last stand for wordSize - 1 equal bits.
  const bits: boolean[] = [];
  const allOnes = (1 << wordSize) - 1;
  for (const w of words.slice(0, dataWords)) {
    if (w === 0 || w === allOnes) throw DecodeError.format("stuffed word");
    const [value, count] = w === 1 || w === allOnes - 1 ? [w >> 1, wordSize - 1] : [w, wordSize];
    for (let b = count - 1; b >= 0; b--) bits.push(((value >> b) & 1) === 1);
  }

  const content = new ByteOut();
  const [fnc1, eci] = decodeContent(bits, content);
  const textBytes = content.finish("").bytes;
  const len = textBytes.length;
  if (len === 0) throw DecodeError.format("empty symbol");
  let skip = 0; // bytes to drop from the front
  let remove = -1; // one byte to drop
  let modifier = 0;

  // Structured append: the data starts with M/L U/L (two 5-bit 29s), then an
  // optional space-delimited message ID, the index and the count.
  const word5 = (p: number) => bits.slice(p, p + 5).reduce((v, b) => (v << 1) | (b ? 1 : 0), 0);
  if (bits.length > 20 && word5(0) === 29 && word5(5) === 29) {
    let i = 0;
    if (textBytes[0] === 0x20) {
      const p = textBytes.indexOf(0x20, 1);
      i = p < 0 ? len : p + 1;
    }
    if (i + 1 < len && isUpperAscii(textBytes[i]) && isUpperAscii(textBytes[i + 1])) {
      skip = i + 2;
      modifier += 6;
    }
  }
  const body = textBytes.subarray(skip);
  if (body.length === 0) throw DecodeError.format("empty symbol");
  if (fnc1) {
    if (body[0] === GS) {
      modifier += 1;
      remove = skip;
    } else if (body.length > 1 && isAlphaAscii(body[0]) && body[1] === GS) {
      modifier += 2;
      remove = skip + 1;
    } else if (
      body.length > 2 &&
      isDigitAscii(body[0]) &&
      isDigitAscii(body[1]) &&
      body[2] === GS
    ) {
      modifier += 2;
      remove = skip + 2;
    }
  }
  if (eci) modifier += 3;

  const o = new ByteOut();
  for (let r = skip; r < len; r++) if (r !== remove) o.push(textBytes[r]);
  const code = modifier < 10 ? String(modifier) : String.fromCharCode(0x41 + modifier - 10);
  return o.finish(`]z${code}`);
}

/**
 * Decodes an Aztec Code symbol that fills the matrix or sits centred in it
 * with an equal quiet zone on every side.
 */
export function decodeAztec(input: DecodeInput): Decoded {
  return decodeAztecModules(matrixModules(input));
}

/**
 * Decodes the GS1 element string; an Aztec Code without FNC1 first is not GS1
 * Aztec Code.
 */
export function decodeGs1Aztec(input: DecodeInput): Decoded {
  const d = decodeAztec(input);
  if (d.identifier !== "]z1" && d.identifier !== "]z4") throw DecodeError.notFound();
  return d;
}

// ---- Images ----

/**
 * Finds the bull's-eye centre on a line of `runs` starting at `origin`: 7
 * runs of about equal width, light, dark, light, dark (the centre module),
 * light, dark, light. Returns the centre and the module size of the candidate
 * closest to `near`.
 */
function bullsEye(
  runs: readonly number[],
  origin: number,
  near: number,
): [number, number] | undefined {
  let best: [number, number] | undefined;
  const starts: number[] = [];
  let pos = origin;
  for (const r of runs) {
    starts.push(pos);
    pos += r;
  }
  for (let i = 1; i < Math.max(runs.length - 6, 0); i += 2) {
    const w = runs.slice(i, i + 7);
    const mean = w.reduce((a, b) => a + b, 0) / 7;
    if (w.some((r) => r < 0.5 * mean || r > 1.5 * mean)) continue;
    // Edge to similar edge over 6 modules, and the middle of the dark rings
    // at distance 2, so a threshold that thickens bars cancels out.
    const module = (starts[i + 6] - starts[i]) / 6;
    const centre = (starts[i + 1] + starts[i + 6]) / 2;
    if (!best || Math.abs(centre - near) < Math.abs(best[0] - near)) best = [centre, module];
  }
  return best;
}

/**
 * In full-range symbols the centre row and column are reference grid lines
 * that alternate one module at a time from edge to edge, which measures the
 * module size over the whole symbol. Returns that size when `runs` look like
 * such a line, else `m`.
 */
function gridLineModule(runs: readonly number[], m: number): number {
  const span = runs.reduce((a, b) => a + b, 0);
  const line = span / Math.max(runs.length, 1);
  const even = runs.every((r) => r > 0.5 * line && r < 1.5 * line);
  return runs.length > 15 && even && Math.abs(line - m) < 0.25 * m ? line : m;
}

/**
 * Reads an Aztec Code from a pure image: the bull's-eye gives the centre and
 * module size, and a square grid around it goes to the module decoder, which
 * reads the size from the mode message.
 */
function decodeAztecPure(img: ImageView): Decoded {
  const bin = Binary.global(img);
  const bb = bin.boundingBox();
  if (!bb) throw DecodeError.notFound();
  const midX = (bb.left + bb.right) / 2;
  const midY = (bb.top + bb.bottom) / 2;
  const fail = () => DecodeError.notFound();
  let [runs, o] = bin.rowRuns(toIndex(midY), bb.left, bb.right);
  const e1 = bullsEye(runs, o, midX);
  if (!e1) throw fail();
  [runs, o] = bin.colRuns(toIndex(e1[0]), bb.top, bb.bottom);
  const e2 = bullsEye(runs, o, midY);
  if (!e2) throw fail();
  const cy = e2[0];
  [runs, o] = bin.rowRuns(toIndex(cy), bb.left, bb.right);
  const e3 = bullsEye(runs, o, e1[0]);
  if (!e3) throw fail();
  const cx = e3[0];
  const mx = gridLineModule(runs, e3[1]);
  [runs] = bin.colRuns(toIndex(cx), bb.top, bb.bottom);
  const my = gridLineModule(runs, e2[1]);
  const reach = Math.max(0, cx - bb.left, bb.right + 1 - cx, cy - bb.top, bb.bottom + 1 - cy);
  const half = toIndex(reach / Math.min(mx, my)) + 2;
  const size = 2 * half + 1;
  if (size > 161) throw DecodeError.notFound();
  const grid = bin.sample(cx - (half + 0.5) * mx, cy - (half + 0.5) * my, mx, my, size, size);
  return decodeAztecModules(grid);
}

/**
 * A pure image first, then detection with a global threshold, a local one,
 * and a local one on the negated image.
 */
export function readAztec(img: ImageView): Decoded {
  const out = new Outcome();
  const pure = attempt(() => decodeAztecPure(img));
  if (!(pure instanceof DecodeError)) return pure;
  out.error = pure;
  const global = Binary.global(img);
  const d = out.keep(attempt(() => detectAztec(global)));
  if (d) return d;
  for (const negated of [false, true]) {
    const bin = Binary.local(img, new LocalThreshold(img, negated));
    const r = out.keep(attempt(() => detectAztec(bin)));
    if (r) return r;
  }
  throw out.error;
}

export function decodeGs1AztecImage(img: ImageView): Decoded {
  const d = readAztec(img);
  if (d.identifier !== "]z1" && d.identifier !== "]z4") throw DecodeError.notFound();
  return d;
}
