/**
 * GS1-128 barcode encoder: Code 128 starting with FNC1, carrying a GS1
 * element string with FNC1 after each variable-length AI except the last.
 */

import { Barcode, linear } from "../common/barcode.js";
import { EncodeError } from "../common/types.js";
import { STOP, computeCheck, encodeData, symbolsToBars } from "../linear/code128.js";
import { type AiSegment, encodeElementString, parseParenthesized } from "./element-string.js";
import { type DecodeInput, type Decoded, type ImageView } from "../common/decode.js";
import { decodeGs1_128, decodeGs1_128Image } from "../linear/decode.js";

export class Gs1_128 {
  static readonly symbology = "GS1-128";

  /**
   * Encode parenthesized AI input such as `"(01)12345678901231(10)ABC123"`.
   * Each AI must be known, predefined-length AIs must have exactly their data
   * length, and data must be printable ASCII.
   */
  static encode(input: string): Barcode {
    const t = input.trim();
    if (t.length === 0) throw EncodeError.invalidInput("GS1-128 input must not be empty");
    return Gs1_128.encodeSegments(parseParenthesized(t));
  }

  /** Encode AI segments, with the same rules as {@link Gs1_128.encode}. */
  static encodeSegments(segments: readonly AiSegment[]): Barcode {
    const text = encodeElementString(segments);
    const symbols = encodeData(
      Array.from(text, (c) => c.charCodeAt(0)),
      true,
      true,
    );
    symbols.push(computeCheck(symbols), STOP);
    return linear(Gs1_128.symbology, symbolsToBars(symbols), 50);
  }

  /**
   * Decode the GS1 element string (separators as GS); a Code 128 symbol without FNC1 in first
   * position is not GS1-128.
   */
  static decode(input: DecodeInput): Decoded {
    return decodeGs1_128(input);
  }

  /** Find and decode the symbol in a grayscale image (see grayscale() for RGBA input). */
  static decodeImage(image: ImageView): Decoded {
    return decodeGs1_128Image(image);
  }
}
