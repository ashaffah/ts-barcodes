/**
 * Decoders for the 4-state postal symbols: USPS Intelligent Mail (IMb) and
 * Royal Mail RM4SCC.
 *
 * Both read the 3-row matrix the encoders return (ascender, tracker and
 * descender rows). ISO/IEC 15424 defines no symbology identifier for these
 * symbols, so they report `]X0` (other barcode), as zxing-cpp's "other"
 * category does.
 */

import {
  ByteOut,
  DecodeError,
  type DecodeInput,
  type Decoded,
  matrixModules,
} from "../common/decode.js";
import { crc11 } from "./imb.js";
import { APPX_D_I, APPX_D_II, APPX_D_IV } from "./imb-table.js";
import { CHECK_TOP_BOTTOM, RM4KIX } from "./rm4scc.js";
import {
  type Binary,
  type ImageView,
  MAX_RUNS,
  type ModuleDecoder,
  Outcome,
  type Rect,
  attempt,
  barcodeRegion,
  eachView,
  toIndex,
} from "../common/scan.js";
import type { BarcodeData } from "../common/types.js";

const ID = "]X0";
/** Most bars a postal symbol here can have (RM4SCC with 50 characters). */
const MAX_BARS = 210;

/**
 * Bar states left to right: 0 = full, 1 = ascender, 2 = descender, 3 =
 * tracker. A bar is a run of dark modules in the tracker row.
 */
function readStates(input: DecodeInput): number[] {
  const rows = matrixModules(input);
  if (rows.length !== 3) throw DecodeError.notFound();
  const [top, tracker, bottom] = rows;
  const width = tracker.length;
  const out: number[] = [];
  let x = 0;
  while (x < width) {
    if (!tracker[x]) {
      if (top[x] || bottom[x]) throw DecodeError.format("bar without tracker");
      x++;
      continue;
    }
    if (out.length >= MAX_BARS) throw DecodeError.notFound();
    out.push(top[x] ? (bottom[x] ? 0 : 1) : bottom[x] ? 2 : 3);
    while (x < width && tracker[x]) x++;
  }
  return out;
}

/**
 * Decodes the 20-digit tracking code and, when present, the routing code as
 * `tracking-routing`, the form the IMb encoder takes. The CRC is verified.
 */
export function decodeImb(input: DecodeInput): Decoded {
  const states = readStates(input);
  if (states.length !== 65) throw DecodeError.notFound();
  // Bit i is the descender of bar i, bit i + 65 the ascender.
  const barMap = new Array<number>(130).fill(0);
  states.forEach((s, i) => {
    barMap[i] = s === 0 || s === 2 ? 1 : 0;
    barMap[i + 65] = s === 0 || s === 1 ? 1 : 0;
  });
  // Bars to 13-bit characters, then characters to codewords. A character
  // found only when inverted carries a CRC bit.
  const lookup = (c: number): number | undefined => {
    const a = APPX_D_I.indexOf(c);
    if (a >= 0) return a;
    const b = APPX_D_II.indexOf(c);
    return b >= 0 ? b + 1287 : undefined;
  };
  const cw = new Array<number>(10).fill(0);
  let crc = 0;
  for (let i = 0; i < 10; i++) {
    let c = 0;
    for (let j = 0; j < 13; j++) c |= barMap[APPX_D_IV[13 * i + j] - 1] << j;
    let v = lookup(c);
    if (v === undefined) {
      crc |= 1 << i;
      v = lookup(0x1fff - c);
      if (v === undefined) throw DecodeError.format("character");
    }
    cw[i] = v;
  }
  if (cw[9] % 2 !== 0) throw DecodeError.format("codeword J");
  cw[9] /= 2;
  if (cw[0] >= 659) {
    cw[0] -= 659;
    crc |= 1 << 10;
  }
  let accum = BigInt(cw[0]);
  for (let i = 1; i < 9; i++) accum = accum * 1365n + BigInt(cw[i]);
  accum = accum * 636n + BigInt(cw[9]);

  const bytes: number[] = [];
  for (let i = 0; i < 13; i++) bytes.push(Number((accum >> BigInt(8 * (12 - i))) & 0xffn));
  if (crc11(bytes) !== crc) throw DecodeError.checksum();

  const tracking = new Array<number>(20).fill(0);
  for (let i = 19; i >= 2; i--) {
    tracking[i] = Number(accum % 10n);
    accum /= 10n;
  }
  tracking[1] = Number(accum % 5n);
  accum /= 5n;
  tracking[0] = Number(accum % 10n);
  accum /= 10n;

  const o = new ByteOut();
  for (const d of tracking) o.push(0x30 + d);
  let zip = 0n;
  let digits = 0;
  if (accum === 0n) {
    digits = 0;
  } else if (accum <= 100_000n) {
    [zip, digits] = [accum - 1n, 5];
  } else if (accum <= 1_000_100_000n) {
    [zip, digits] = [accum - 100_001n, 9];
  } else {
    [zip, digits] = [accum - 1_000_100_001n, 11];
  }
  if (digits > 0) {
    if (zip >= 10n ** BigInt(digits)) throw DecodeError.format("routing code");
    o.push(0x2d);
    o.extend(new TextEncoder().encode(zip.toString().padStart(digits, "0")));
  }
  return o.finish(ID);
}

/** Decodes the characters (0-9, A-Z), verifying the check character. */
export function decodeRm4scc(input: DecodeInput): Decoded {
  const states = readStates(input);
  const n = states.length;
  // Start (ascender), 4 bars per character and the check, stop (full).
  if (n < 10 || (n - 2) % 4 !== 0 || states[0] !== 1 || states[n - 1] !== 0) {
    throw DecodeError.notFound();
  }
  const count = (n - 2) / 4;
  const values: number[] = [];
  for (let k = 0; k < count; k++) {
    const g = states.slice(1 + 4 * k, 5 + 4 * k);
    const v = RM4KIX.findIndex((p) => p.every((x, j) => x === g[j]));
    if (v < 0) throw DecodeError.format("character");
    values.push(v);
  }
  const data = values.slice(0, count - 1);
  const check = values[count - 1];
  let top = 0;
  let bottom = 0;
  for (const v of data) {
    top += CHECK_TOP_BOTTOM[v][0];
    bottom += CHECK_TOP_BOTTOM[v][1];
  }
  const row = top % 6 === 0 ? 5 : (top % 6) - 1;
  const column = bottom % 6 === 0 ? 5 : (bottom % 6) - 1;
  if (6 * row + column !== check) throw DecodeError.checksum();
  const o = new ByteOut();
  for (const v of data) o.push(v < 10 ? 0x30 + v : 0x41 + v - 10);
  return o.finish(ID);
}

// ---- Images ----

/**
 * Reads a 4-state symbol from an image: every bar crosses the middle of the
 * bounding box (the tracker), and a bar is an ascender or descender when it
 * reaches the top or bottom fifth of the box.
 */
function decodePostalImage(img: ImageView, decode: ModuleDecoder): Decoded {
  return eachView(img, (bin) => decodePostal(bin, decode));
}

const postalSymbol = (grid: boolean[][]): BarcodeData => ({
  kind: "matrix",
  modules: grid,
  width: grid[0].length,
  height: 3,
});

/** Reads a 4-state symbol from `bin` as seen. */
function decodePostal(bin: Binary, decode: ModuleDecoder): Decoded {
  // The whole image's dark pixels first (a clean image), then the area around
  // the most barcode-like row.
  const whole = bin.boundingBox();
  if (!whole) throw DecodeError.notFound();
  const first = attempt(() => decodePostalIn(bin, whole, decode));
  if (!(first instanceof DecodeError)) return first;
  const region = barcodeRegion(bin);
  if (region) {
    const r = attempt(() => decodePostalIn(bin, region, decode));
    if (!(r instanceof DecodeError) || r.kind !== "NotFound") {
      if (r instanceof DecodeError) throw r;
      return r;
    }
  }
  const s = attempt(() => scanPostal(bin, decode));
  if (s instanceof DecodeError) throw s.kind === "NotFound" ? first : s;
  return s;
}

/**
 * Finds a 4-state symbol on lines across the image: a line through the
 * tracker crosses every bar, so a segment of evenly spaced bars of a count the
 * symbology allows (65 for IMb, 4n + 2 for RM4SCC) is a candidate. The tracker
 * is only a few pixels high, so lines tilted by up to 6° are scanned as well
 * as horizontal ones. Each bar is followed up and down from the line, and bars
 * reaching well above or below the others are ascenders or descenders.
 */
function scanPostal(bin: Binary, decode: ModuleDecoder): Decoded {
  const out = new Outcome();
  const w = bin.width;
  for (const tilt of [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6]) {
    // tan of the tilt; close enough to the angle in radians this small.
    const slope = (tilt * Math.PI) / 180;
    const rise = toIndex(Math.abs(slope) * w);
    for (let y0 = 0; y0 < bin.height + rise; y0 += 3) {
      const lineY = (x: number) => y0 + x * slope - (slope > 0 ? rise : 0);
      // Runs along the line, light outside the image.
      const runs: number[] = [];
      let last: boolean | undefined;
      for (let x = 0; x < w; x++) {
        const d = bin.darkAt(x + 0.5, lineY(x));
        if (last !== d) {
          if (runs.length === MAX_RUNS) break;
          runs.push(0);
          last = d;
        }
        runs[runs.length - 1]++;
      }
      const n = runs.length;
      const firstDark = bin.darkAt(0.5, lineY(0));
      const dark = (i: number) => (i % 2 === 0) === firstDark;
      let x = 0;
      for (let i = 0; i < n; i++) {
        if (!dark(i)) {
          x += runs[i];
          continue;
        }
        // Bars from run i while each bar-plus-gap pitch stays within 40% of
        // the first.
        const pitch = runs[i] + (runs[i + 1] ?? 0);
        let bars = 0;
        for (let k = i; k < n && dark(k); k += 2) {
          bars++;
          const p = runs[k] + (k + 1 < n ? runs[k + 1] : pitch);
          if (k + 1 >= n || 10 * Math.abs(p - pitch) > 4 * pitch) break;
        }
        if ((bars === 65 || (bars >= 10 && (bars - 2) % 4 === 0)) && bars <= MAX_BARS) {
          const seg = runs.slice(i, i + 2 * bars - 1);
          const d = out.keep(attempt(() => postalFromLine(bin, lineY, x, seg, decode)));
          if (d) return d;
        }
        x += runs[i];
      }
    }
  }
  throw out.error;
}

/**
 * Classifies the bars crossed by the line `lineY` from `x` (`runs` alternate
 * bar and gap) and decodes them.
 */
function postalFromLine(
  bin: Binary,
  lineY: (x: number) => number,
  x: number,
  runs: readonly number[],
  decode: ModuleDecoder,
): Decoded {
  const bars = Math.ceil(runs.length / 2);
  const tops: number[] = [];
  const bottoms: number[] = [];
  let at = x;
  for (let b = 0; b < bars; b++) {
    const col = at + (runs[2 * b] >> 1);
    const y = toIndex(Math.max(lineY(col), 0));
    let top = y;
    let bottom = y;
    while (top > 0 && bin.dark(col, top - 1)) top--;
    while (bottom + 1 < bin.height && bin.dark(col, bottom + 1)) bottom++;
    // Distances above and below the line, so a tilted symbol compares its
    // bars evenly.
    tops.push(y - top);
    bottoms.push(bottom - y);
    at += runs[2 * b] + (runs[2 * b + 1] ?? 0);
  }
  const tLo = Math.min(...tops);
  const tHi = Math.max(...tops);
  const bLo = Math.min(...bottoms);
  const bHi = Math.max(...bottoms);
  const width = 2 * bars - 1;
  const grid = [0, 1, 2].map(() => new Array<boolean>(width).fill(false));
  for (let b = 0; b < bars; b++) {
    // Reaching further up than the midway point: an ascender.
    grid[0][2 * b] = 2 * tops[b] > tLo + tHi;
    grid[1][2 * b] = true;
    grid[2][2 * b] = 2 * bottoms[b] > bLo + bHi;
  }
  return decode(postalSymbol(grid));
}

function decodePostalIn(bin: Binary, bb: Rect, decode: ModuleDecoder): Decoded {
  const h = bb.height();
  const y = bb.top + Math.floor(h / 2);
  const [runs, x0] = bin.rowRuns(y, bb.left, bb.right);
  const bars = Math.ceil(runs.length / 2);
  if (bars < 2 || bars > MAX_BARS) throw DecodeError.notFound();
  const width = 2 * bars - 1;
  const grid = [0, 1, 2].map(() => new Array<boolean>(width).fill(false));
  let x = x0;
  runs.forEach((r, i) => {
    if (i % 2 === 0) {
      const col = x + (r >> 1);
      let top = y;
      let bottom = y;
      while (top > bb.top && bin.dark(col, top - 1)) top--;
      while (bottom < bb.bottom && bin.dark(col, bottom + 1)) bottom++;
      // Bars sit at even columns, gaps at odd ones, like the encoder's.
      grid[0][i] = top <= bb.top + Math.floor(h / 5);
      grid[1][i] = true;
      grid[2][i] = bottom + Math.floor(h / 5) >= bb.bottom;
    }
    x += r;
  });
  return decode(postalSymbol(grid));
}

export const decodeImbImage = (img: ImageView) => decodePostalImage(img, decodeImb);
export const decodeRm4sccImage = (img: ImageView) => decodePostalImage(img, decodeRm4scc);
