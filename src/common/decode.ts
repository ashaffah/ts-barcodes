/**
 * Decoding support shared by all symbologies.
 *
 * Decoders read a symbol back from its modules, the same layout `encode()`
 * returns, and return the data as bytes together with its AIM symbology
 * identifier (ISO/IEC 15424).
 */

import type { Barcode } from "./barcode.js";
import type { BarcodeData } from "./types.js";

/** The kind of error raised while decoding. */
export type DecodeErrorKind = "NotFound" | "Checksum" | "Format" | "TooManyErrors";

/** Error thrown when a symbol cannot be decoded. */
export class DecodeError extends Error {
  readonly kind: DecodeErrorKind;

  constructor(kind: DecodeErrorKind, message: string) {
    super(message);
    this.name = "DecodeError";
    this.kind = kind;
  }

  /** No symbol of this symbology was found in the modules. */
  static notFound(): DecodeError {
    return new DecodeError("NotFound", "no symbol found");
  }

  /** The symbol was read but its check digit or checksum does not match. */
  static checksum(): DecodeError {
    return new DecodeError("Checksum", "checksum mismatch");
  }

  /** The modules have the shape of the symbology but do not form a valid symbol. */
  static format(message: string): DecodeError {
    return new DecodeError("Format", message);
  }

  /** Too many damaged codewords for the error correction to repair. */
  static tooManyErrors(): DecodeError {
    return new DecodeError("TooManyErrors", "too many errors to correct");
  }
}

/** The result of a successful decode. */
export interface Decoded {
  /** The decoded data. */
  readonly bytes: Uint8Array;
  /** `bytes` read as UTF-8 (invalid sequences become U+FFFD). */
  readonly text: string;
  /**
   * AIM symbology identifier, e.g. `"]E0"`. GS1 data is marked by `]C1`
   * (GS1-128), `]e0` (GS1 DataBar), `]d2` (GS1 DataMatrix), `]Q3` (GS1 QR
   * Code) or `]z1` (GS1 Aztec Code); its FNC1 separators are written as GS
   * (`\x1d`).
   */
  readonly identifier: string;
}

/** Input accepted by the decoders: an encoder result or its module data. */
export type DecodeInput = Barcode | BarcodeData;

export function symbolData(input: DecodeInput): BarcodeData {
  return "data" in input ? input.data : input;
}

const utf8 = new TextDecoder();

/** Growing byte output. */
export class ByteOut {
  private buf: number[] = [];

  get length(): number {
    return this.buf.length;
  }

  push(b: number): void {
    this.buf.push(b);
  }

  extend(bytes: ArrayLike<number>): void {
    for (let i = 0; i < bytes.length; i++) this.buf.push(bytes[i]);
  }

  /** Drops trailing `byte`s written after position `start`. */
  trimTrailing(start: number, byte: number): void {
    while (this.buf.length > start && this.buf[this.buf.length - 1] === byte) this.buf.pop();
  }

  /**
   * In the bytes written after `start`, replaces `%%` with `%` and a single
   * `%` with `fnc1` (QR Code alphanumeric mode in GS1 or FNC1 mode).
   */
  replacePercentWithFnc1(start: number, fnc1: number): void {
    const b = this.buf;
    let r = start;
    let w = start;
    while (r < b.length) {
      if (b[r] === 0x25) {
        if (r + 1 < b.length && b[r + 1] === 0x25) {
          b[w] = 0x25;
          r += 2;
        } else {
          b[w] = fnc1;
          r += 1;
        }
      } else {
        b[w] = b[r];
        r += 1;
      }
      w += 1;
    }
    b.length = w;
  }

  finish(identifier: string): Decoded {
    const bytes = Uint8Array.from(this.buf);
    return { bytes, text: utf8.decode(bytes), identifier };
  }
}

/** The bars of a linear symbol with light modules trimmed from both ends. */
export function linearRow(input: DecodeInput): boolean[] {
  const data = symbolData(input);
  if (data.kind !== "linear") throw DecodeError.notFound();
  const row = data.bars;
  const start = row.indexOf(true);
  if (start < 0) throw DecodeError.notFound();
  const end = row.lastIndexOf(true) + 1;
  return row.slice(start, end);
}

/** The modules of a matrix symbol. */
export function matrixModules(input: DecodeInput): boolean[][] {
  const data = symbolData(input);
  if (data.kind !== "matrix") throw DecodeError.notFound();
  return data.modules;
}

/**
 * The bounding box of the dark modules as `[top, left, rows, cols]`, or
 * `undefined` when there are none.
 */
export function darkBox(
  modules: readonly (readonly boolean[])[],
): [number, number, number, number] | undefined {
  let top = -1;
  let bottom = -1;
  let left = Infinity;
  let right = -1;
  modules.forEach((row, y) => {
    const first = row.indexOf(true);
    if (first < 0) return;
    if (top < 0) top = y;
    bottom = y;
    left = Math.min(left, first);
    right = Math.max(right, row.lastIndexOf(true));
  });
  return top < 0 ? undefined : [top, left, bottom - top + 1, right - left + 1];
}

export type { ImageView } from "./scan.js";
