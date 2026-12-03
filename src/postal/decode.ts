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
