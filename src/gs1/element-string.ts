/**
 * GS1 element strings: parsing and writing Application Identifier (AI) data.
 *
 * Two input forms are supported:
 *
 * - Parenthesized (human readable), e.g. `"(01)12345678901231(10)ABC123"`,
 *   via {@link parseParenthesized}.
 * - Raw element string, as delivered by a scanner, e.g.
 *   `"011234567890123110ABC123\x1d21SN1"`, with a GS character (`\x1d`) after
 *   every variable-length AI except the last, via {@link parseElementString}.
 *   {@link writeElementString} produces this form.
 *
 * A symbology identifier such as `]C1` or `]d2` is not part of the element
 * string; strip it before parsing.
 *
 * The AI tables follow the GS1 Barcode Syntax Dictionary and the
 * `fixedAIprefixLengths` table of the GS1 Barcode Syntax Engine, both
 * maintained by GS1 AISBL:
 *
 * - https://github.com/gs1/gs1-syntax-dictionary
 * - https://github.com/gs1/gs1-syntax-engine
 */

import { EncodeError } from "../common/types.js";

/** Maximum number of AI segments a parser returns. */
export const MAX_SEGMENTS = 32;

/** GS (group separator), the FNC1 separator in a raw element string. */
export const GS = "\x1d";

/** An (AI, data) pair. */
export interface AiSegment {
  /** Application Identifier digits, e.g. `"01"` or `"3103"`. */
  ai: string;
  /** Data field following the AI, without any separator. */
  data: string;
}

function isDigit(c: string | undefined): boolean {
  return c !== undefined && c >= "0" && c <= "9";
}

/** The first two characters of `s` if both are ASCII digits. */
function digitPrefix(s: string): string | undefined {
  return s.length >= 2 && isDigit(s[0]) && isDigit(s[1]) ? s.slice(0, 2) : undefined;
}

const AI_LENGTH: Record<string, number> = {};
for (const p of "00 01 02 03 10 11 12 13 15 16 17 20 21 22 30 37 90 91 92 93 94 95 96 97 98 99".split(
  " ",
)) {
  AI_LENGTH[p] = 2;
}
for (const p of "23 24 25 40 41 42 71".split(" ")) AI_LENGTH[p] = 3;
for (const p of "31 32 33 34 35 36 39 43 70 72 80 81 82".split(" ")) AI_LENGTH[p] = 4;

/**
 * The length of the AI code at the start of `s` (2, 3 or 4 digits), looked up
 * from its first two digits, or `undefined` if `s` does not start with two
 * digits or no AI is assigned to that prefix. All AIs sharing the same two
 * leading digits have the same length.
 *
 * ```ts
 * aiLength("01"); // 2
 * aiLength("2350"); // 3
 * aiLength("3103000123"); // 4
 * aiLength("05"); // undefined
 * ```
 */
export function aiLength(s: string): number | undefined {
  const prefix = digitPrefix(s);
  return prefix === undefined ? undefined : AI_LENGTH[prefix];
}

const FIXED_LENGTH: Record<string, number> = {
  "00": 18,
  "01": 14,
  "02": 14,
  "03": 14,
  "04": 16,
  "11": 6,
  "12": 6,
  "13": 6,
  "14": 6,
  "15": 6,
  "16": 6,
  "17": 6,
  "18": 6,
  "19": 6,
  "20": 2,
  "31": 6,
  "32": 6,
  "33": 6,
  "34": 6,
  "35": 6,
  "36": 6,
  "41": 13,
};

/**
 * The data length of a predefined-length AI, looked up from its first two
 * digits, or `undefined` if the AI is variable length. Predefined-length AIs
 * need no FNC1/GS separator after their data. The table also covers the
 * prefixes 04, 14, 18 and 19, which GS1 reserves as predefined length although
 * no AI is assigned to them yet.
 *
 * ```ts
 * fixedDataLength("00"); // 18
 * fixedDataLength("3103"); // 6
 * fixedDataLength("10"); // undefined
 * ```
 */
export function fixedDataLength(ai: string): number | undefined {
  const prefix = digitPrefix(ai);
  return prefix === undefined ? undefined : FIXED_LENGTH[prefix];
}

/**
 * Parses parenthesized AI format such as `"(01)12345678901231(10)ABC123"`.
 * AIs are not checked against the AI tables; any run of digits inside the
 * parentheses is accepted.
 *
 * @throws {EncodeError} `InvalidInput` for malformed input (missing `(` or
 * `)`, non-digit AI, AI without data, empty input); `DataTooLong` for more
 * than {@link MAX_SEGMENTS} AIs.
 */
export function parseParenthesized(input: string): AiSegment[] {
  const out: AiSegment[] = [];
  let pos = 0;
  while (pos < input.length) {
    if (input[pos] !== "(") throw EncodeError.invalidInput("expected '(' at start of AI");
    pos++;
    const aiStart = pos;
    while (pos < input.length && input[pos] !== ")") {
      if (!isDigit(input[pos])) throw EncodeError.invalidInput("AI must contain only digits");
      pos++;
    }
    if (pos >= input.length) throw EncodeError.invalidInput("unclosed '(' in AI specification");
    const ai = input.slice(aiStart, pos);
    pos++;
    const dataStart = pos;
    while (pos < input.length && input[pos] !== "(") pos++;
    const data = input.slice(dataStart, pos);
    if (data.length === 0) throw EncodeError.invalidInput("AI has no data");
    if (out.length >= MAX_SEGMENTS) throw EncodeError.dataTooLong();
    out.push({ ai, data });
  }
  if (out.length === 0) throw EncodeError.invalidInput("no valid AIs found in input");
  return out;
}

const utf8 = new TextEncoder();
const strictUtf8 = new TextDecoder("utf-8", { fatal: true });

/**
 * Parses a raw GS1 element string.
 *
 * The AI length comes from {@link aiLength}. A predefined-length AI (see
 * {@link fixedDataLength}) takes exactly that many data bytes. Any other AI
 * takes data up to the next GS (`\x1d`) or the end of the input.
 *
 * One GS after any element string is skipped, also after predefined-length
 * data and at the end of the input, as GS1 General Specifications section
 * 7.8.6.3 requires. Two GS in a row, or a GS at the start, are rejected. Data
 * content (character set, maximum length, check digits) is not validated.
 *
 * @throws {EncodeError} `InvalidInput` with one of the messages "unknown AI",
 * "expected AI digits", "unexpected GS separator", "truncated AI", "AI must
 * contain only digits", "AI data is shorter than its fixed length",
 * "fixed-length AI data must be ASCII", "AI has no data" or "no valid AIs
 * found in input"; `DataTooLong` for more than {@link MAX_SEGMENTS} AIs.
 */
export function parseElementString(input: string): AiSegment[] {
  // Lengths count bytes, as in the element string a scanner delivers.
  const bytes = utf8.encode(input);
  const text = (from: number, to: number) => strictUtf8.decode(bytes.subarray(from, to));
  const GS_BYTE = 0x1d;
  const digit = (b: number | undefined) => b !== undefined && b >= 0x30 && b <= 0x39;
  const out: AiSegment[] = [];
  let pos = 0;
  while (pos < bytes.length) {
    const head = String.fromCharCode(bytes[pos], bytes[pos + 1] ?? 0);
    const len = digit(bytes[pos]) && digit(bytes[pos + 1]) ? AI_LENGTH[head] : undefined;
    if (len === undefined) {
      if (bytes[pos] === GS_BYTE) throw EncodeError.invalidInput("unexpected GS separator");
      if (digit(bytes[pos]) && digit(bytes[pos + 1])) throw EncodeError.invalidInput("unknown AI");
      if (pos + 1 === bytes.length && digit(bytes[pos]))
        throw EncodeError.invalidInput("truncated AI");
      throw EncodeError.invalidInput("expected AI digits");
    }
    const aiEnd = pos + len;
    if (aiEnd > bytes.length) throw EncodeError.invalidInput("truncated AI");
    for (let i = pos; i < aiEnd; i++) {
      if (!digit(bytes[i])) throw EncodeError.invalidInput("AI must contain only digits");
    }
    const ai = text(pos, aiEnd);
    pos = aiEnd;

    let data: string;
    const fixed = fixedDataLength(ai);
    if (fixed !== undefined) {
      const end = pos + fixed;
      if (end > bytes.length || bytes.subarray(pos, end).includes(GS_BYTE)) {
        throw EncodeError.invalidInput("AI data is shorter than its fixed length");
      }
      try {
        data = text(pos, end);
      } catch {
        throw EncodeError.invalidInput("fixed-length AI data must be ASCII");
      }
      pos = end;
    } else {
      let end = bytes.indexOf(GS_BYTE, pos);
      if (end < 0) end = bytes.length;
      if (end === pos) throw EncodeError.invalidInput("AI has no data");
      data = text(pos, end);
      pos = end;
    }
    // GS1 General Specifications 7.8.6.3: a single separator after any
    // element string must be tolerated, whether it is needed or not.
    if (bytes[pos] === GS_BYTE) pos++;
    if (out.length >= MAX_SEGMENTS) throw EncodeError.dataTooLong();
    out.push({ ai, data });
  }
  if (out.length === 0) throw EncodeError.invalidInput("no valid AIs found in input");
  return out;
}

/**
 * Writes `segments` as a raw element string: each segment as AI then data,
 * with a GS (`\x1d`) after every segment whose AI is not predefined length
 * (see {@link fixedDataLength}), except the last one. Segments are written as
 * given, without validation.
 */
export function writeElementString(segments: readonly AiSegment[]): string {
  let s = "";
  segments.forEach((seg, i) => {
    s += seg.ai + seg.data;
    if (i + 1 < segments.length && fixedDataLength(seg.ai) === undefined) s += GS;
  });
  return s;
}

/**
 * Checks `segments` and writes them as an element string. Encoders that place
 * the element string in a symbol use this so they never emit data a reader
 * would split differently: each AI must be known, predefined-length data must
 * have its exact length, and data must be printable ASCII (a GS or non-ASCII
 * character inside data would be read as a separator or corrupt the symbol).
 */
export function encodeElementString(segments: readonly AiSegment[]): string {
  if (segments.length === 0) throw EncodeError.invalidInput("no valid AIs found in input");
  for (const seg of segments) {
    if (aiLength(seg.ai) !== seg.ai.length || ![...seg.ai].every(isDigit)) {
      throw EncodeError.invalidInput("unknown AI");
    }
    if (seg.data.length === 0) throw EncodeError.invalidInput("AI has no data");
    const fixed = fixedDataLength(seg.ai);
    if (fixed !== undefined && fixed !== utf8.encode(seg.data).length) {
      throw EncodeError.invalidInput("AI data does not match its fixed length");
    }
    for (const c of seg.data) {
      if (c < " " || c > "~") throw EncodeError.invalidCharacter(c);
    }
  }
  return writeElementString(segments);
}
