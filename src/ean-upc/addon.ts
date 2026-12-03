/**
 * EAN-2 and EAN-5 add-on symbols, the 2- and 5-digit supplements printed to
 * the right of an EAN-13, UPC-A or UPC-E symbol (for example an issue number
 * or a book price). Each digit is in the L or G code set chosen by a parity
 * pattern; digits are separated by `01`.
 */

import { Barcode, linear } from "../common/barcode.js";
import { EncodeError } from "../common/types.js";
import { G_CODE, L_CODE } from "./tables.js";
import { type DecodeInput, type Decoded, type ImageView } from "../common/decode.js";
import { decodeEan2, decodeEan5, decodeEan2Image, decodeEan5Image } from "./decode.js";

/** EAN-2 parity by value mod 4: `true` = G. */
export const EAN2_PARITY: readonly boolean[][] = [
  [false, false],
  [false, true],
  [true, false],
  [true, true],
];

/** EAN-5 parity by check value: `true` = G. */
export const EAN5_PARITY: readonly boolean[][] = [
  [true, true, false, false, false],
  [true, false, true, false, false],
  [true, false, false, true, false],
  [true, false, false, false, true],
  [false, true, true, false, false],
  [false, false, true, true, false],
  [false, false, false, true, true],
  [false, true, false, true, false],
  [false, true, false, false, true],
  [false, false, true, false, true],
];

const HEIGHT = 69;

function addonDigits(input: string, n: number): number[] {
  const t = input.trim();
  if (!/^[0-9]*$/.test(t)) throw EncodeError.invalidInput("add-on input must contain digits only");
  if (t.length !== n) throw EncodeError.invalidInput("add-on input has the wrong number of digits");
  return Array.from(t, (c) => c.charCodeAt(0) - 48);
}

function encodeAddon(digits: readonly number[], parity: readonly boolean[]): boolean[] {
  const bars: boolean[] = [true, false, true, true];
  digits.forEach((d, i) => {
    if (i > 0) bars.push(false, true);
    bars.push(...(parity[i] ? G_CODE : L_CODE)[d]);
  });
  return bars;
}

export class Ean2 {
  static readonly symbology = "EAN-2";

  /** Encode exactly 2 digits into an EAN-2 add-on. */
  static encode(input: string): Barcode {
    const d = addonDigits(input, 2);
    return linear(Ean2.symbology, encodeAddon(d, EAN2_PARITY[(d[0] * 10 + d[1]) % 4]), HEIGHT);
  }

  /** Decode the 2 add-on digits. */
  static decode(input: DecodeInput): Decoded {
    return decodeEan2(input);
  }

  /** Find and decode the symbol in a grayscale image (see grayscale() for RGBA input). */
  static decodeImage(image: ImageView): Decoded {
    return decodeEan2Image(image);
  }
}

export class Ean5 {
  static readonly symbology = "EAN-5";

  /** Encode exactly 5 digits into an EAN-5 add-on. */
  static encode(input: string): Barcode {
    const d = addonDigits(input, 5);
    const check = (3 * (d[0] + d[2] + d[4]) + 9 * (d[1] + d[3])) % 10;
    return linear(Ean5.symbology, encodeAddon(d, EAN5_PARITY[check]), HEIGHT);
  }

  /** Decode the 5 add-on digits. */
  static decode(input: DecodeInput): Decoded {
    return decodeEan5(input);
  }

  /** Find and decode the symbol in a grayscale image (see grayscale() for RGBA input). */
  static decodeImage(image: ImageView): Decoded {
    return decodeEan5Image(image);
  }
}
