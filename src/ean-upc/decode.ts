/**
 * Decoders for the EAN/UPC family: EAN-13, EAN-8, UPC-A, UPC-E, EAN-2, EAN-5.
 *
 * Each reads the bars of one symbol (light modules around it are allowed),
 * matches every 7-module digit against the L, G and R patterns, and checks the
 * check digit or parity.
 */

import {
  ByteOut,
  DecodeError,
  type DecodeInput,
  type Decoded,
  linearRow,
} from "../common/decode.js";
import { EAN2_PARITY, EAN5_PARITY } from "./addon.js";
import {
  G_CODE,
  GUARD_CENTRE,
  GUARD_NORMAL,
  L_CODE,
  PARITY,
  R_CODE,
  checkDigit,
} from "./tables.js";
import { GUARD_END, UPCE_PARITY, expandToUpcA } from "./upce.js";
import { type ImageView, decodeLinear } from "../common/scan.js";

/** `]E0`: EAN-13, UPC-A and UPC-E. */
const ID_EAN = "]E0";
/** `]E4`: EAN-8. */
const ID_EAN8 = "]E4";

/** Whether `row[at..]` starts with `pattern`. */
export function matchesAt(
  row: readonly boolean[],
  at: number,
  pattern: readonly boolean[],
): boolean {
  if (at < 0 || at + pattern.length > row.length) return false;
  for (let i = 0; i < pattern.length; i++) if (row[at + i] !== pattern[i]) return false;
  return true;
}

const sameRow = (a: readonly boolean[], b: readonly boolean[]) =>
  a.length === b.length && matchesAt(a, 0, b);

function findIn(table: readonly (readonly boolean[])[], row: readonly boolean[], at: number) {
  return table.findIndex((p) => matchesAt(row, at, p));
}

/** A digit pattern at `row[at..]`: its value and whether it was G (even parity). */
function readLg(row: readonly boolean[], at: number): [number, boolean] | undefined {
  const l = findIn(L_CODE, row, at);
  if (l >= 0) return [l, false];
  const g = findIn(G_CODE, row, at);
  return g >= 0 ? [g, true] : undefined;
}

function expect(row: readonly boolean[], at: number, pattern: readonly boolean[]): void {
  if (!matchesAt(row, at, pattern)) throw DecodeError.format("guard pattern");
}

/** Reads `n` left-half digits from `row[at..]`, returning digits and parities. */
function left(row: readonly boolean[], at: number, n: number): [number[], boolean[]] {
  const digits: number[] = [];
  const parity: boolean[] = [];
  for (let i = 0; i < n; i++) {
    const r = readLg(row, at + 7 * i);
    if (!r) throw DecodeError.format("digit pattern");
    digits.push(r[0]);
    parity.push(r[1]);
  }
  return [digits, parity];
}

function right(row: readonly boolean[], at: number, n: number): number[] {
  const digits: number[] = [];
  for (let i = 0; i < n; i++) {
    const d = findIn(R_CODE, row, at + 7 * i);
    if (d < 0) throw DecodeError.format("digit pattern");
    digits.push(d);
  }
  return digits;
}

/** The 13 digits of an EAN-13 (or UPC-A, first digit 0) symbol. */
function ean13Digits(row: readonly boolean[]): number[] {
  if (row.length !== 95) throw DecodeError.notFound();
  expect(row, 0, GUARD_NORMAL);
  expect(row, 45, GUARD_CENTRE);
  expect(row, 92, GUARD_NORMAL);
  const [l, parity] = left(row, 3, 6);
  const r = right(row, 50, 6);
  const first = PARITY.findIndex((p) => sameRow(p, parity));
  if (first < 0) throw DecodeError.format("parity pattern");
  const digits = [first, ...l, ...r];
  if (checkDigit(digits.slice(0, 12)) !== digits[12]) throw DecodeError.checksum();
  return digits;
}

function writeDigits(digits: readonly number[], id: string): Decoded {
  const o = new ByteOut();
  for (const d of digits) o.push(0x30 + d);
  return o.finish(id);
}

/** Decodes 13 digits. A UPC-A symbol reads as EAN-13 with a leading 0. */
export function decodeEan13(input: DecodeInput): Decoded {
  return writeDigits(ean13Digits(linearRow(input)), ID_EAN);
}

/** Decodes 12 digits; an EAN-13 symbol whose first digit is not 0 is not UPC-A. */
export function decodeUpcA(input: DecodeInput): Decoded {
  const digits = ean13Digits(linearRow(input));
  if (digits[0] !== 0) throw DecodeError.notFound();
  return writeDigits(digits.slice(1), ID_EAN);
}

export function decodeEan8(input: DecodeInput): Decoded {
  const row = linearRow(input);
  if (row.length !== 67) throw DecodeError.notFound();
  expect(row, 0, GUARD_NORMAL);
  expect(row, 31, GUARD_CENTRE);
  expect(row, 64, GUARD_NORMAL);
  const [l, parity] = left(row, 3, 4);
  if (parity.some((g) => g)) throw DecodeError.format("EAN-8 uses L patterns on the left");
  const digits = [...l, ...right(row, 36, 4)];
  if (checkDigit(digits.slice(0, 7)) !== digits[7]) throw DecodeError.checksum();
  return writeDigits(digits, ID_EAN8);
}

/**
 * Decodes 8 digits: number system, the 6 digits and the check digit (which
 * the parity pattern carries).
 */
export function decodeUpcE(input: DecodeInput): Decoded {
  const row = linearRow(input);
  if (row.length !== 51) throw DecodeError.notFound();
  expect(row, 0, GUARD_NORMAL);
  expect(row, 45, GUARD_END);
  const [six, parity] = left(row, 3, 6);
  // Number system 0 uses the parity table; number system 1 inverts it.
  const inverted = parity.map((g) => !g);
  let ns: number;
  let check = UPCE_PARITY.findIndex((p) => sameRow(p, parity));
  if (check >= 0) {
    ns = 0;
  } else {
    check = UPCE_PARITY.findIndex((p) => sameRow(p, inverted));
    if (check < 0) throw DecodeError.format("parity pattern");
    ns = 1;
  }
  const upca = expandToUpcA(ns, six);
  if (checkDigit(upca.slice(0, 11)) !== check) throw DecodeError.checksum();
  return writeDigits([ns, ...six, check], ID_EAN);
}

/** Digits and parities of an add-on: start guard 1011, digits separated by 01. */
function addon(row: readonly boolean[], n: number): [number[], boolean[]] {
  if (row.length !== 4 + 7 * n + 2 * (n - 1)) throw DecodeError.notFound();
  expect(row, 0, [true, false, true, true]);
  const digits: number[] = [];
  const parity: boolean[] = [];
  for (let i = 0; i < n; i++) {
    const at = 4 + 9 * i;
    if (i > 0) expect(row, at - 2, [false, true]);
    const r = readLg(row, at);
    if (!r) throw DecodeError.format("digit pattern");
    digits.push(r[0]);
    parity.push(r[1]);
  }
  return [digits, parity];
}

export function decodeEan2(input: DecodeInput): Decoded {
  const [d, parity] = addon(linearRow(input), 2);
  if (!sameRow(EAN2_PARITY[(d[0] * 10 + d[1]) % 4], parity)) throw DecodeError.checksum();
  return writeDigits(d, "]E1");
}

export function decodeEan5(input: DecodeInput): Decoded {
  const [d, parity] = addon(linearRow(input), 5);
  const check = (3 * (d[0] + d[2] + d[4]) + 9 * (d[1] + d[3])) % 10;
  if (!sameRow(EAN5_PARITY[check], parity)) throw DecodeError.checksum();
  return writeDigits(d, "]E2");
}

// ---- Images ----

const image = (decode: (input: DecodeInput) => Decoded, runs: number) => (img: ImageView) =>
  decodeLinear(img, { decode, runs: [runs, runs] });

export const decodeEan13Image = image(decodeEan13, 59);
export const decodeUpcAImage = image(decodeUpcA, 59);
export const decodeEan8Image = image(decodeEan8, 43);
export const decodeUpcEImage = image(decodeUpcE, 33);
export const decodeEan2Image = image(decodeEan2, 13);
export const decodeEan5Image = image(decodeEan5, 31);
