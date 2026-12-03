/**
 * Code 128 barcode encoder.
 *
 * Code 128 encodes ASCII 0-127 in three subsets: A (control codes, upper case
 * and digits), B (printable ASCII) and C (digit pairs). The encoder switches
 * between them (start code, CODE A/B/C latches and SHIFT) so that the symbol
 * has the fewest symbol characters possible.
 */

import { Barcode, linear } from "../common/barcode.js";
import { EncodeError } from "../common/types.js";
import { type DecodeInput, type Decoded, type ImageView } from "../common/decode.js";
import { decodeCode128, decodeCode128Image } from "./decode.js";

/** Symbol bar patterns 0–106; each is [bar, space, bar, space, bar, space]. */
export const PATTERNS: readonly number[][] = [
  [2, 1, 2, 2, 2, 2],
  [2, 2, 2, 1, 2, 2],
  [2, 2, 2, 2, 2, 1],
  [1, 2, 1, 2, 2, 3],
  [1, 2, 1, 3, 2, 2],
  [1, 3, 1, 2, 2, 2],
  [1, 2, 2, 2, 1, 3],
  [1, 2, 2, 3, 1, 2],
  [1, 3, 2, 2, 1, 2],
  [2, 2, 1, 2, 1, 3],
  [2, 2, 1, 3, 1, 2],
  [2, 3, 1, 2, 1, 2],
  [1, 1, 2, 2, 3, 2],
  [1, 2, 2, 1, 3, 2],
  [1, 2, 2, 2, 3, 1],
  [1, 1, 3, 2, 2, 2],
  [1, 2, 3, 1, 2, 2],
  [1, 2, 3, 2, 2, 1],
  [2, 2, 3, 2, 1, 1],
  [2, 2, 1, 1, 3, 2],
  [2, 2, 1, 2, 3, 1],
  [2, 1, 3, 2, 1, 2],
  [2, 2, 3, 1, 1, 2],
  [3, 1, 2, 1, 3, 1],
  [3, 1, 1, 2, 2, 2],
  [3, 2, 1, 1, 2, 2],
  [3, 2, 1, 2, 2, 1],
  [3, 1, 2, 2, 1, 2],
  [3, 2, 2, 1, 1, 2],
  [3, 2, 2, 2, 1, 1],
  [2, 1, 2, 1, 2, 3],
  [2, 1, 2, 3, 2, 1],
  [2, 3, 2, 1, 2, 1],
  [1, 1, 1, 3, 2, 3],
  [1, 3, 1, 1, 2, 3],
  [1, 3, 1, 3, 2, 1],
  [1, 1, 2, 3, 1, 3],
  [1, 3, 2, 1, 1, 3],
  [1, 3, 2, 3, 1, 1],
  [2, 1, 1, 3, 1, 3],
  [2, 3, 1, 1, 1, 3],
  [2, 3, 1, 3, 1, 1],
  [1, 1, 2, 1, 3, 3],
  [1, 1, 2, 3, 3, 1],
  [1, 3, 2, 1, 3, 1],
  [1, 1, 3, 1, 2, 3],
  [1, 1, 3, 3, 2, 1],
  [1, 3, 3, 1, 2, 1],
  [3, 1, 3, 1, 2, 1],
  [2, 1, 1, 3, 3, 1],
  [2, 3, 1, 1, 3, 1],
  [2, 1, 3, 1, 1, 3],
  [2, 1, 3, 3, 1, 1],
  [2, 1, 3, 1, 3, 1],
  [3, 1, 1, 1, 2, 3],
  [3, 1, 1, 3, 2, 1],
  [3, 3, 1, 1, 2, 1],
  [3, 1, 2, 1, 1, 3],
  [3, 1, 2, 3, 1, 1],
  [3, 3, 2, 1, 1, 1],
  [3, 1, 4, 1, 1, 1],
  [2, 2, 1, 4, 1, 1],
  [4, 3, 1, 1, 1, 1],
  [1, 1, 1, 2, 2, 4],
  [1, 1, 1, 4, 2, 2],
  [1, 2, 1, 1, 2, 4],
  [1, 2, 1, 4, 2, 1],
  [1, 4, 1, 1, 2, 2],
  [1, 4, 1, 2, 2, 1],
  [1, 1, 2, 2, 1, 4],
  [1, 1, 2, 4, 1, 2],
  [1, 2, 2, 1, 1, 4],
  [1, 2, 2, 4, 1, 1],
  [1, 4, 2, 1, 1, 2],
  [1, 4, 2, 2, 1, 1],
  [2, 4, 1, 2, 1, 1],
  [2, 2, 1, 1, 1, 4],
  [4, 1, 3, 1, 1, 1],
  [2, 4, 1, 1, 1, 2],
  [1, 3, 4, 1, 1, 1],
  [1, 1, 1, 2, 4, 2],
  [1, 2, 1, 1, 4, 2],
  [1, 2, 1, 2, 4, 1],
  [1, 1, 4, 2, 1, 2],
  [1, 2, 4, 1, 1, 2],
  [1, 2, 4, 2, 1, 1],
  [4, 1, 1, 2, 1, 2],
  [4, 2, 1, 1, 1, 2],
  [4, 2, 1, 2, 1, 1],
  [2, 1, 2, 1, 4, 1],
  [2, 1, 4, 1, 2, 1],
  [4, 1, 2, 1, 2, 1],
  [1, 1, 1, 1, 4, 3],
  [1, 1, 1, 3, 4, 1],
  [1, 3, 1, 1, 4, 1],
  [1, 1, 4, 1, 1, 3],
  [1, 1, 4, 3, 1, 1],
  [4, 1, 1, 1, 1, 3],
  [4, 1, 1, 3, 1, 1],
  [1, 1, 3, 1, 4, 1],
  [1, 1, 4, 1, 3, 1],
  [3, 1, 1, 1, 4, 1],
  [4, 1, 1, 1, 3, 1],
  [2, 1, 1, 4, 1, 2], // 103 Start A
  [2, 1, 1, 2, 1, 4], // 104 Start B
  [2, 1, 1, 2, 3, 2], // 105 Start C
  [2, 3, 3, 1, 1, 1], // 106 Stop (final bar of width 2 appended)
];

const START_A = 103;
const START_B = 104;
const START_C = 105;
export const STOP = 106;
/** FNC1 special function character (used by GS1-128). */
export const FNC1 = 102;
const STOP_TERMINATION = 2;
/** Most input characters in one symbol. */
export const MAX_DATA = 512;

/** SHIFT: the next character is taken from the other of subsets A and B. */
const SHIFT = 98;
const CODE_C = 99;
const CODE_B = 100;
const CODE_A = 101;

const A = 0;
const B = 1;
const C = 2;

/** How a state of the search was reached, for backtracking. */
const enum Step {
  Start,
  Latch,
  Fnc1,
  Char,
  Shift,
  Pair,
}

const inA = (b: number) => b < 0x60;
const inB = (b: number) => b >= 0x20 && b < 0x80;
const valueA = (b: number) => (b < 0x20 ? b + 64 : b - 0x20);
const valueB = (b: number) => b - 0x20;

/**
 * Encodes `data` (character codes 0-127) into Code 128 symbol values, start
 * code included and check and stop excluded, using the fewest symbols. With
 * `gsIsFnc1` a GS (0x1D) becomes FNC1; with `leadingFnc1` an FNC1 follows the
 * start code (GS1-128).
 */
export function encodeData(
  data: readonly number[],
  gsIsFnc1: boolean,
  leadingFnc1: boolean,
): number[] {
  const lead = leadingFnc1 ? 1 : 0;
  const n = data.length + lead;
  if (n > MAX_DATA) throw EncodeError.dataTooLong();
  // -1 stands for FNC1.
  const token = (i: number) =>
    i < lead ? -1 : gsIsFnc1 && data[i - lead] === 0x1d ? -1 : data[i - lead];
  const digit = (i: number) => {
    if (i >= n) return false;
    const t = token(i);
    return t >= 0x30 && t <= 0x39;
  };

  // cost[i][s]: fewest symbols that encode the first i tokens and leave
  // subset s active. prev[i][s] records the step that reached it.
  const INF = Number.MAX_SAFE_INTEGER;
  const cost: number[][] = Array.from({ length: n + 1 }, () => [INF, INF, INF]);
  const prev: [number, number, Step][][] = Array.from({ length: n + 1 }, () => [
    [0, 0, Step.Start],
    [0, 0, Step.Start],
    [0, 0, Step.Start],
  ]);
  cost[0] = [1, 1, 1];

  for (let i = 0; i <= n; i++) {
    // Latching costs one symbol and changes subset without consuming input.
    const base = cost[i].slice();
    for (let t = 0; t < 3; t++) {
      for (let s = 0; s < 3; s++) {
        const c = base[s];
        if (s !== t && c !== INF && c + 1 < cost[i][t]) {
          cost[i][t] = c + 1;
          prev[i][t] = [i, s, Step.Latch];
        }
      }
    }
    if (i === n) break;
    for (let s = 0; s < 3; s++) {
      const c = cost[i][s];
      if (c === INF) continue;
      const relax = (j: number, add: number, step: Step) => {
        if (c + add < cost[j][s]) {
          cost[j][s] = c + add;
          prev[j][s] = [i, s, step];
        }
      };
      const t = token(i);
      if (t < 0) {
        relax(i + 1, 1, Step.Fnc1);
      } else if (s === C) {
        if (digit(i) && digit(i + 1)) relax(i + 2, 1, Step.Pair);
      } else if (s === A) {
        if (inA(t)) relax(i + 1, 1, Step.Char);
        else if (inB(t)) relax(i + 1, 2, Step.Shift);
      } else {
        if (inB(t)) relax(i + 1, 1, Step.Char);
        else if (inA(t)) relax(i + 1, 2, Step.Shift);
      }
    }
  }

  // The first subset with the lowest cost.
  let s = [0, 1, 2].reduce((best, k) => (cost[n][k] < cost[n][best] ? k : best), 0);
  const total = cost[n][s];
  if (total === INF) {
    throw EncodeError.invalidInput("input contains characters outside the Code 128 character set");
  }
  // Room for the start code and up to MAX_DATA data symbols.
  if (total > MAX_DATA + 1) throw EncodeError.dataTooLong();
  // Walk back from the end, writing symbol values from the right.
  const out = new Array<number>(total);
  let k = total;
  const put = (v: number) => {
    out[--k] = v;
  };
  let i = n;
  for (;;) {
    const [pi, ps, step] = prev[i][s];
    if (step === Step.Start) {
      put([START_A, START_B, START_C][s]);
      break;
    } else if (step === Step.Latch) {
      put(s === A ? CODE_A : s === B ? CODE_B : CODE_C);
    } else if (step === Step.Fnc1) {
      put(FNC1);
    } else if (step === Step.Pair) {
      put((token(pi) - 0x30) * 10 + (token(pi + 1) - 0x30));
    } else {
      const b = token(pi);
      // A shifted character takes its value from the other subset.
      const useA = (s === A) === (step === Step.Char);
      put(useA ? valueA(b) : valueB(b));
      if (step === Step.Shift) put(SHIFT);
    }
    i = pi;
    s = ps;
  }
  return out;
}

export class Code128 {
  static readonly symbology = "Code 128";

  /**
   * Encode `input` (ASCII 0-127) into a Code 128 barcode, choosing start
   * code, latches and shifts for the shortest symbol. Characters above 127
   * (which would need FNC4) are rejected.
   */
  static encode(input: string): Barcode {
    if (input.length === 0) throw EncodeError.invalidInput("Code 128 input must not be empty");
    for (const c of input) {
      if (c.charCodeAt(0) > 127) throw EncodeError.invalidCharacter(c);
    }
    const symbols = encodeData(
      Array.from(input, (c) => c.charCodeAt(0)),
      false,
      false,
    );
    symbols.push(computeCheck(symbols), STOP);
    return linear(Code128.symbology, symbolsToBars(symbols), 50);
  }

  /**
   * Decode the data bytes. FNC1 in first position gives the identifier ]C1 and is not written;
   * later FNC1 characters are written as GS (0x1D).
   */
  static decode(input: DecodeInput): Decoded {
    return decodeCode128(input);
  }

  /** Find and decode the symbol in a grayscale image (see grayscale() for RGBA input). */
  static decodeImage(image: ImageView): Decoded {
    return decodeCode128Image(image);
  }
}

/** Weighted modulo-103 check over the start code and data symbols. */
export function computeCheck(symbols: readonly number[]): number {
  let sum = symbols[0];
  for (let i = 1; i < symbols.length; i++) sum += i * symbols[i];
  return sum % 103;
}

/** Expands symbol values into modules; the stop symbol gets its final bar. */
export function symbolsToBars(symbols: readonly number[]): boolean[] {
  const bars: boolean[] = [];
  for (const sym of symbols) {
    let dark = true;
    for (const w of PATTERNS[sym]) {
      for (let k = 0; k < w; k++) bars.push(dark);
      dark = !dark;
    }
    if (sym === STOP) for (let k = 0; k < STOP_TERMINATION; k++) bars.push(true);
  }
  return bars;
}
