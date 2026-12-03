/**
 * UPC-E barcode encoder.
 *
 * A zero-suppressed form of UPC-A. Accepts 6 digits (data, number system 0),
 * 7 digits (number system 0 or 1, then the 6 data digits, as Zint and ZXing
 * read them) or 8 digits (number system, 6 data digits, check digit). The 6
 * digits must be the zero-suppressed form of a UPC-A number.
 */

import { Barcode, linear } from "../common/barcode.js";
import { EncodeError } from "../common/types.js";
import { L_CODE, G_CODE, GUARD_NORMAL, checkDigit, toDigits } from "./tables.js";
import { type DecodeInput, type Decoded, type ImageView } from "../common/decode.js";
import { decodeUpcE, decodeUpcEImage } from "./decode.js";

/** UPC-E end guard: 010101 */
export const GUARD_END: readonly boolean[] = [false, true, false, true, false, true];

/** Parity pattern indexed by check digit (0–9): `false` = L, `true` = G. */
export const UPCE_PARITY: readonly boolean[][] = [
  [true, true, true, false, false, false], // 0
  [true, true, false, true, false, false], // 1
  [true, true, false, false, true, false], // 2
  [true, true, false, false, false, true], // 3
  [true, false, true, true, false, false], // 4
  [true, false, false, true, true, false], // 5
  [true, false, false, false, true, true], // 6
  [true, false, true, false, true, false], // 7
  [true, false, true, false, false, true], // 8
  [true, false, false, true, false, true], // 9
];

export class UpcE {
  static readonly symbology = "UPC-E";

  /**
   * Encode `input` (6, 7 or 8 digits) into a UPC-E barcode.
   *
   * @throws {EncodeError} `InvalidInput` for other lengths, a number system
   * other than 0 or 1, a wrong check digit, or 6 digits that are not the
   * zero-suppressed form of a UPC-A number (such as `541009`).
   */
  static encode(input: string): Barcode {
    const { numberSystem, six, check } = parseAndValidate(input);
    return linear(UpcE.symbology, encodeBars(numberSystem, six, check), 69);
  }

  /** Decode 8 digits: number system, the 6 digits and the check digit. */
  static decode(input: DecodeInput): Decoded {
    return decodeUpcE(input);
  }

  /** Find and decode the symbol in a grayscale image (see grayscale() for RGBA input). */
  static decodeImage(image: ImageView): Decoded {
    return decodeUpcEImage(image);
  }
}

interface Parsed {
  numberSystem: number;
  six: number[];
  check: number;
}

function parseAndValidate(input: string): Parsed {
  const d = toDigits(input, "UPC-E");
  let parsed: Parsed;
  switch (d.length) {
    case 6: {
      const six = d.slice(0, 6);
      parsed = { numberSystem: 0, six, check: checkDigit(expandToUpcA(0, six).slice(0, 11)) };
      break;
    }
    case 7:
    case 8: {
      const ns = d[0];
      if (ns > 1) throw EncodeError.invalidInput("UPC-E number system must be 0 or 1");
      const six = d.slice(1, 7);
      const expected = checkDigit(expandToUpcA(ns, six).slice(0, 11));
      if (d.length === 8 && d[7] !== expected)
        throw EncodeError.invalidInput("UPC-E check digit mismatch");
      parsed = { numberSystem: ns, six, check: expected };
      break;
    }
    default:
      throw EncodeError.invalidInput("UPC-E input must be 6, 7, or 8 digits");
  }
  const back = compressUpcA(expandToUpcA(parsed.numberSystem, parsed.six));
  if (back === undefined || back.some((v, i) => v !== parsed.six[i])) {
    throw EncodeError.invalidInput(
      "UPC-E digits are not the zero-suppressed form of a UPC-A number",
    );
  }
  return parsed;
}

/** The UPC-E data digits of a UPC-A number, if it can be zero-suppressed. */
function compressUpcA(upca: number[]): number[] | undefined {
  const m = upca.slice(1, 6);
  const p = upca.slice(6, 11);
  const zeros = (a: number[]) => a.every((v) => v === 0);
  if (m[2] <= 2 && zeros(m.slice(3, 5)) && zeros(p.slice(0, 2)))
    return [m[0], m[1], p[2], p[3], p[4], m[2]];
  if (zeros(m.slice(3, 5)) && zeros(p.slice(0, 3))) return [m[0], m[1], m[2], p[3], p[4], 3];
  if (m[4] === 0 && zeros(p.slice(0, 4))) return [m[0], m[1], m[2], m[3], p[4], 4];
  if (m[4] !== 0 && zeros(p.slice(0, 4)) && p[4] >= 5) return [m[0], m[1], m[2], m[3], m[4], p[4]];
  return undefined;
}

/** Expand a UPC-E number to the equivalent 12-digit UPC-A number. */
export function expandToUpcA(numberSystem: number, six: number[]): number[] {
  const u = new Array<number>(12).fill(0);
  u[0] = numberSystem;
  const last = six[5];
  if (last <= 2) {
    u[1] = six[0];
    u[2] = six[1];
    u[3] = six[5];
    u[8] = six[2];
    u[9] = six[3];
    u[10] = six[4];
  } else if (last === 3) {
    u[1] = six[0];
    u[2] = six[1];
    u[3] = six[2];
    u[9] = six[3];
    u[10] = six[4];
  } else if (last === 4) {
    u[1] = six[0];
    u[2] = six[1];
    u[3] = six[2];
    u[4] = six[3];
    u[10] = six[4];
  } else {
    u[1] = six[0];
    u[2] = six[1];
    u[3] = six[2];
    u[4] = six[3];
    u[5] = six[4];
    u[10] = last;
  }
  return u;
}

function encodeBars(numberSystem: number, six: number[], check: number): boolean[] {
  const parity = UPCE_PARITY[check];
  const bars: boolean[] = [];
  bars.push(...GUARD_NORMAL);
  for (let pos = 0; pos < 6; pos++) {
    const useG = numberSystem === 0 ? parity[pos] : !parity[pos];
    bars.push(...(useG ? G_CODE[six[pos]] : L_CODE[six[pos]]));
  }
  bars.push(...GUARD_END);
  return bars;
}
