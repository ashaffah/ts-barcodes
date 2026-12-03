/**
 * Reed-Solomon error correction for decoding, over GF(2^m).
 *
 * Berlekamp-Massey finds the error locator, a Chien search its roots and
 * Forney's formula the error values. Codewords are in symbol order (the first
 * is the highest-degree coefficient), with the error correction codewords at
 * the end.
 */

import { DecodeError } from "./decode.js";

/** Most error correction codewords in one block. */
const MAX_EC = 2048;

/**
 * GF(2^m) with exp/log tables and the first root of the generator polynomial
 * (`base`: 0 for QR Code, 1 for Data Matrix and Aztec).
 */
export class Field {
  private readonly exp: Uint16Array;
  private readonly log: Uint16Array;

  constructor(
    primitive: number,
    readonly size: number,
    readonly base: number,
  ) {
    this.exp = new Uint16Array(2 * size);
    this.log = new Uint16Array(size);
    let x = 1;
    for (let i = 0; i < size - 1; i++) {
      this.exp[i] = x;
      this.log[x] = i;
      x <<= 1;
      if (x >= size) x ^= primitive;
    }
    for (let i = 0; i < size - 1; i++) this.exp[size - 1 + i] = this.exp[i];
  }

  mul(a: number, b: number): number {
    return a === 0 || b === 0 ? 0 : this.exp[this.log[a] + this.log[b]];
  }

  inv(a: number): number {
    return this.exp[this.size - 1 - this.log[a]];
  }

  /** α^e for any non-negative exponent. */
  pow(e: number): number {
    return this.exp[e % (this.size - 1)];
  }
}

/**
 * Corrects `block` in place (data followed by `ec` error correction
 * codewords). Returns the number of corrected codewords.
 */
export function correct(field: Field, block: number[] | Uint16Array, ec: number): number {
  const n = block.length;
  if (ec === 0 || ec > MAX_EC || n > field.size - 1) throw DecodeError.format("block size");
  // Syndromes S_j = r(α^(base + j)), r(x) = Σ block[i] x^(n-1-i).
  const syn = new Uint16Array(ec);
  let clean = true;
  for (let j = 0; j < ec; j++) {
    const x = field.pow(field.base + j);
    let v = 0;
    for (let i = 0; i < n; i++) v = field.mul(v, x) ^ block[i];
    syn[j] = v;
    if (v !== 0) clean = false;
  }
  if (clean) return 0;

  // Berlekamp-Massey: error locator Λ(x) (low degree first).
  const lambda = new Uint16Array(ec + 1);
  let prev = new Uint16Array(ec + 1);
  lambda[0] = 1;
  prev[0] = 1;
  let l = 0;
  let m = 1;
  let b = 1;
  for (let k = 0; k < ec; k++) {
    let d = syn[k];
    for (let i = 1; i <= l; i++) d ^= field.mul(lambda[i], syn[k - i]);
    if (d === 0) {
      m += 1;
      continue;
    }
    const coef = field.mul(d, field.inv(b));
    const saved = lambda.slice();
    for (let i = 0; i <= ec - m; i++) lambda[i + m] ^= field.mul(coef, prev[i]);
    if (2 * l <= k) {
      l = k + 1 - l;
      prev = saved;
      b = d;
      m = 1;
    } else {
      m += 1;
    }
  }
  if (2 * l > ec) throw DecodeError.tooManyErrors();

  // Ω(x) = S(x) Λ(x) mod x^ec.
  const omega = new Uint16Array(ec);
  for (let i = 0; i < ec; i++) {
    let v = 0;
    for (let j = 0; j <= Math.min(i, l); j++) v ^= field.mul(lambda[j], syn[i - j]);
    omega[i] = v;
  }
  const evalPoly = (poly: Uint16Array, len: number, x: number) => {
    let acc = 0;
    for (let i = len - 1; i >= 0; i--) acc = field.mul(acc, x) ^ poly[i];
    return acc;
  };

  // Chien search over the block positions, then Forney for each root.
  let found = 0;
  for (let p = 0; p < n; p++) {
    const power = n - 1 - p;
    const xInv = field.inv(field.pow(power));
    if (evalPoly(lambda, l + 1, xInv) !== 0) continue;
    // Formal derivative in characteristic 2: odd terms only.
    let deriv = 0;
    let xp = 1;
    const xInvSq = field.mul(xInv, xInv);
    for (let i = 1; i <= l; i += 2) {
      deriv ^= field.mul(lambda[i], xp);
      xp = field.mul(xp, xInvSq);
    }
    if (deriv === 0) throw DecodeError.tooManyErrors();
    // e = X^(1 - base) Ω(X^-1) / Λ'(X^-1).
    let e = field.mul(evalPoly(omega, ec, xInv), field.inv(deriv));
    if (field.base === 0) e = field.mul(e, field.pow(power));
    block[p] ^= e;
    found += 1;
  }
  if (found !== l) throw DecodeError.tooManyErrors();
  return found;
}
