/**
 * ITF (Interleaved 2 of 5) and ITF-14 barcode encoders.
 *
 * Numeric only. Digit pairs are interleaved: the first digit is carried by the
 * bars, the second by the spaces. Odd-length ITF input gets a leading zero.
 */

import { Barcode, linear, matrix } from "../common/barcode.js";
import { EncodeError } from "../common/types.js";
import { type DecodeInput, type Decoded, type ImageView } from "../common/decode.js";
import { decodeItf, decodeItf14, decodeItf14Image, decodeItfImage } from "./decode.js";

// Per digit: 5 booleans, `true` = wide.
export const TABLE: readonly boolean[][] = [
  [false, false, true, true, false], // 0
  [true, false, false, false, true], // 1
  [false, true, false, false, true], // 2
  [true, true, false, false, false], // 3
  [false, false, true, false, true], // 4
  [true, false, true, false, false], // 5
  [false, true, true, false, false], // 6
  [false, false, false, true, true], // 7
  [true, false, false, true, false], // 8
  [false, true, false, true, false], // 9
];

export class Itf {
  static readonly symbology = "ITF";

  /** Encode `input` (numeric) into an ITF barcode. */
  static encode(input: string): Barcode {
    const t = input.trim();
    if (t.length === 0) throw EncodeError.invalidInput("ITF input must not be empty");
    if (!/^[0-9]+$/.test(t)) throw EncodeError.invalidInput("ITF input must contain digits only");
    const digits = Array.from(t.length % 2 === 1 ? "0" + t : t, (c) => c.charCodeAt(0) - 48);
    return linear(Itf.symbology, encodeBars(digits), 50);
  }

  /** Decode the digits. */
  static decode(input: DecodeInput): Decoded {
    return decodeItf(input);
  }

  /** Find and decode the symbol in a grayscale image (see grayscale() for RGBA input). */
  static decodeImage(image: ImageView): Decoded {
    return decodeItfImage(image);
  }
}

const ITF14_BEARER = 5;
const ITF14_QUIET = 10;
const ITF14_BAR_HEIGHT = 50;

export class Itf14 {
  static readonly symbology = "ITF-14";

  /**
   * Encode 13 digits (the check digit is added) or 14 digits (the check digit
   * is verified) into an ITF-14 barcode. The result is a matrix that includes
   * the bearer bar box (5 modules thick) and 10-module quiet zones inside it.
   */
  static encode(input: string): Barcode {
    const t = input.trim();
    if (!/^[0-9]*$/.test(t))
      throw EncodeError.invalidInput("ITF-14 input must contain digits only");
    if (t.length !== 13 && t.length !== 14)
      throw EncodeError.invalidInput("ITF-14 input must be 13 or 14 digits");
    const digits = Array.from(t.slice(0, 13), (c) => c.charCodeAt(0) - 48);
    const check = gs1CheckDigit(digits);
    if (t.length === 14 && t.charCodeAt(13) - 48 !== check) {
      throw EncodeError.invalidInput("ITF-14 check digit mismatch");
    }
    digits.push(check);
    const bars = encodeBars(digits);
    const width = 2 * (ITF14_BEARER + ITF14_QUIET) + bars.length;
    const height = 2 * ITF14_BEARER + ITF14_BAR_HEIGHT;
    const modules: boolean[][] = [];
    for (let y = 0; y < height; y++) {
      const bearerRow = y < ITF14_BEARER || y >= height - ITF14_BEARER;
      const row: boolean[] = [];
      for (let x = 0; x < width; x++) {
        if (bearerRow || x < ITF14_BEARER || x >= width - ITF14_BEARER) {
          row.push(true);
        } else {
          const bx = x - ITF14_BEARER - ITF14_QUIET;
          row.push(bx >= 0 && bx < bars.length && bars[bx]);
        }
      }
      modules.push(row);
    }
    return matrix(Itf14.symbology, modules);
  }

  /**
   * Decode the 14 digits and verify the check digit. Takes the matrix that encode() returns or a
   * plain linear ITF row.
   */
  static decode(input: DecodeInput): Decoded {
    return decodeItf14(input);
  }

  /** Find and decode the symbol in a grayscale image (see grayscale() for RGBA input). */
  static decodeImage(image: ImageView): Decoded {
    return decodeItf14Image(image);
  }
}

/** GS1 mod-10 check digit of `digits` (weights 3 and 1 from the right). */
export function gs1CheckDigit(digits: readonly number[]): number {
  let sum = 0;
  for (let i = 0; i < digits.length; i++)
    sum += digits[digits.length - 1 - i] * (i % 2 === 0 ? 3 : 1);
  return (10 - (sum % 10)) % 10;
}

/** Start pattern, interleaved digit pairs, stop pattern. */
function encodeBars(digits: readonly number[]): boolean[] {
  const bars: boolean[] = [];
  // Start pattern NNNN: dark, light, dark, light.
  bars.push(true, false, true, false);
  for (let i = 0; i + 1 < digits.length; i += 2) {
    const p1 = TABLE[digits[i]];
    const p2 = TABLE[digits[i + 1]];
    for (let j = 0; j < 5; j++) {
      pushRun(bars, true, p1[j] ? 3 : 1); // bar
      pushRun(bars, false, p2[j] ? 3 : 1); // space
    }
  }
  // Stop pattern WNN: wide bar, narrow space, narrow bar.
  pushRun(bars, true, 3);
  bars.push(false, true);
  return bars;
}

function pushRun(bars: boolean[], dark: boolean, n: number): void {
  for (let k = 0; k < n; k++) bars.push(dark);
}
