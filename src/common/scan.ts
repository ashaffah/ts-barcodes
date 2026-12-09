/**
 * Shared steps for decoding from grayscale images: global and local
 * thresholds, quarter-turned views, run lengths, module size estimation,
 * perspective transforms and grid sampling, and the row scanner for linear
 * symbols.
 *
 * Each symbology first tries a "pure" image, as zxing-cpp calls it (one
 * upright symbol, measured from its bounding box), then looks for its own
 * patterns across the whole image; the detectors of the 2D symbologies are in
 * their `*-detect` modules. Either way the sampled modules go to the
 * symbology's module decoder.
 */

import { DecodeError, type Decoded } from "./decode.js";
import type { BarcodeData } from "./types.js";

/** Most runs read from one image row or column. */
export const MAX_RUNS = 4096;
/** Most modules in a linear row handed to a decoder. */
const MAX_LINEAR_MODULES = 8192;
/** Smallest difference between the darkest and lightest pixel accepted. */
const MIN_CONTRAST = 24;

/** An 8-bit grayscale image (0 is black, 255 is white), stored row by row. */
export interface ImageView {
  /** Pixel values; row `y` starts at `y * stride` (`stride` defaults to `width`). */
  readonly data: ArrayLike<number>;
  readonly width: number;
  readonly height: number;
  readonly stride?: number;
}

/**
 * A grayscale {@link ImageView} from RGBA pixels, such as a canvas
 * `ImageData`. Uses the BT.709 luma weights, as the Rust `image` crate's
 * `to_luma8` does; alpha is ignored.
 */
export function grayscale(rgba: ArrayLike<number>, width: number, height: number): ImageView {
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) {
    throw new RangeError("RGBA data is smaller than width × height × 4");
  }
  const data = new Uint8Array(width * height);
  for (let i = 0; i < data.length; i++) {
    const r = rgba[4 * i];
    const g = rgba[4 * i + 1];
    const b = rgba[4 * i + 2];
    data[i] = Math.floor((2126 * r + 7152 * g + 722 * b) / 10000);
  }
  return { data, width, height };
}

function checkImage(img: ImageView): number {
  const stride = img.stride ?? img.width;
  if (
    !Number.isInteger(img.width) ||
    !Number.isInteger(img.height) ||
    img.width <= 0 ||
    img.height <= 0 ||
    stride < img.width ||
    img.data.length < (img.height - 1) * stride + img.width
  ) {
    throw new RangeError("invalid image: empty, or data shorter than width × height");
  }
  return stride;
}

/** A module decoder: module data in, decoded data out. */
export type ModuleDecoder = (symbol: BarcodeData) => Decoded;

/** Runs `f`, returning a thrown {@link DecodeError} instead of throwing it. */
export function attempt(f: () => Decoded): Decoded | DecodeError {
  try {
    return f();
  } catch (e) {
    if (e instanceof DecodeError) return e;
    throw e;
  }
}

/** Rounds a non-negative value to the nearest integer (negative and NaN give 0). */
export function round(v: number): number {
  const r = Math.trunc(v + 0.5);
  return r > 0 ? r : 0;
}

/** Truncates towards zero; negative and NaN give 0. */
export function toIndex(v: number): number {
  return v > 0 ? Math.trunc(v) : 0;
}

/** Inclusive pixel rectangle. */
export class Rect {
  constructor(
    readonly left: number,
    readonly top: number,
    readonly right: number,
    readonly bottom: number,
  ) {}

  width(): number {
    return this.right + 1 - this.left;
  }

  height(): number {
    return this.bottom + 1 - this.top;
  }
}

/** Most threshold blocks in a {@link LocalThreshold} (128 × 128). */
const MAX_SIDE_BLOCKS = 128;

/**
 * Per-block thresholds, after zxing's HybridBinarizer: each block's threshold
 * is the mean of the average luminance of the 5 × 5 blocks around it, so
 * uneven lighting does not shift dark and light. Blocks are 8 pixels square,
 * larger for images over 1024 pixels so the table stays 128 × 128.
 */
export class LocalThreshold {
  readonly thresholds: Uint8Array;
  readonly block: number;
  readonly cols: number;

  /**
   * With `negated`, thresholds of the negated image, for light-on-dark
   * symbols. Negating before thresholding, rather than swapping the result,
   * keeps flat background blocks light.
   */
  constructor(
    img: ImageView,
    readonly negated: boolean,
  ) {
    const stride = checkImage(img);
    const { width: w, height: h, data } = img;
    const block = Math.max(Math.ceil(Math.max(w, h) / MAX_SIDE_BLOCKS), 8);
    const cols = Math.ceil(w / block);
    const rows = Math.ceil(h / block);
    const flip = negated ? 0xff : 0;
    const avg = new Uint8Array(cols * rows);
    for (let by = 0; by < rows; by++) {
      for (let bx = 0; bx < cols; bx++) {
        let lo = 255;
        let hi = 0;
        let sum = 0;
        let n = 0;
        for (let y = by * block; y < Math.min((by + 1) * block, h); y++) {
          for (let x = bx * block; x < Math.min((bx + 1) * block, w); x++) {
            const v = data[y * stride + x] ^ flip;
            if (v < lo) lo = v;
            if (v > hi) hi = v;
            sum += v;
            n++;
          }
        }
        let a = Math.floor(sum / Math.max(n, 1));
        if (hi - lo <= MIN_CONTRAST) {
          // A flat block: light unless its neighbours say it lies inside a
          // dark area.
          a = lo >> 1;
          if (bx > 0 && by > 0) {
            const i = by * cols + bx;
            const around = Math.floor((avg[i - cols] + 2 * avg[i - 1] + avg[i - cols - 1]) / 4);
            if (lo < around) a = around;
          }
        }
        avg[by * cols + bx] = a;
      }
    }
    const thresholds = new Uint8Array(cols * rows);
    for (let by = 0; by < rows; by++) {
      for (let bx = 0; bx < cols; bx++) {
        let sum = 0;
        let n = 0;
        for (let y = Math.max(by - 2, 0); y < Math.min(by + 3, rows); y++) {
          for (let x = Math.max(bx - 2, 0); x < Math.min(bx + 3, cols); x++) {
            sum += avg[y * cols + x];
            n++;
          }
        }
        thresholds[by * cols + bx] = Math.floor(sum / n);
      }
    }
    this.thresholds = thresholds;
    this.block = block;
    this.cols = cols;
  }

  get(x: number, y: number): number {
    return this.thresholds[Math.floor(y / this.block) * this.cols + Math.floor(x / this.block)];
  }
}

/**
 * A thresholded view of an image, optionally turned by quarter turns. The
 * dark pixels of the upright image are computed once and shared by the turned
 * views.
 */
export class Binary {
  private constructor(
    private readonly bits: Uint8Array,
    private readonly iw: number,
    private readonly ih: number,
    /** Quarter turns clockwise. */
    private readonly turns: number,
  ) {}

  /** Thresholds `img` with Otsu's method over its histogram. */
  static global(img: ImageView): Binary {
    const stride = checkImage(img);
    const { width: w, height: h, data } = img;
    const hist = new Float64Array(256);
    // Every pixel up to about a million, then a regular subsample.
    const step = Math.max(Math.floor((w * h) / 1_000_000), 1);
    const total = w * h;
    for (let i = 0; i < total; i += step) hist[data[Math.floor(i / w) * stride + (i % w)]]++;
    let lo = 0;
    while (lo < 255 && hist[lo] === 0) lo++;
    let hi = 255;
    while (hi > 0 && hist[hi] === 0) hi--;
    if (hi - lo < MIN_CONTRAST) throw DecodeError.notFound();
    let n = 0;
    let sum = 0;
    for (let v = 0; v < 256; v++) {
      n += hist[v];
      sum += v * hist[v];
    }
    let w0 = 0;
    let sum0 = 0;
    let best = -1;
    let threshold = lo + 1;
    for (let t = 0; t < hi; t++) {
      w0 += hist[t];
      sum0 += t * hist[t];
      const w1 = n - w0;
      if (w0 === 0 || w1 === 0) continue;
      const d = sum0 / w0 - (sum - sum0) / w1;
      const between = w0 * w1 * d * d;
      if (between > best) {
        best = between;
        threshold = t + 1;
      }
    }
    const bits = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) bits[y * w + x] = data[y * stride + x] < threshold ? 1 : 0;
    }
    return new Binary(bits, w, h, 0);
  }

  /** Thresholds `img` with per-block thresholds. */
  static local(img: ImageView, t: LocalThreshold): Binary {
    const stride = checkImage(img);
    const { width: w, height: h, data } = img;
    const flip = t.negated ? 0xff : 0;
    const bits = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        bits[y * w + x] = (data[y * stride + x] ^ flip) <= t.get(x, y) ? 1 : 0;
      }
    }
    return new Binary(bits, w, h, 0);
  }

  /** The same image turned `turns` quarter turns clockwise. */
  turned(turns: number): Binary {
    return new Binary(this.bits, this.iw, this.ih, turns % 4);
  }

  get width(): number {
    return this.turns % 2 === 0 ? this.iw : this.ih;
  }

  get height(): number {
    return this.turns % 2 === 0 ? this.ih : this.iw;
  }

  dark(x: number, y: number): boolean {
    const { iw: w, ih: h } = this;
    switch (this.turns) {
      case 0:
        return this.bits[y * w + x] === 1;
      case 1:
        return this.bits[(h - 1 - x) * w + y] === 1;
      case 2:
        return this.bits[(h - 1 - y) * w + (w - 1 - x)] === 1;
      default:
        return this.bits[x * w + (w - 1 - y)] === 1;
    }
  }

  /** The pixel containing point (`x`, `y`); outside the image is light. */
  darkAt(x: number, y: number): boolean {
    return (
      x >= 0 &&
      y >= 0 &&
      Math.trunc(x) < this.width &&
      Math.trunc(y) < this.height &&
      this.dark(Math.trunc(x), Math.trunc(y))
    );
  }

  /** The bounding box of the dark pixels inside `r`. */
  boundingBoxWithin(r: Rect): Rect | undefined {
    const darkRow = (y: number) => {
      for (let x = r.left; x <= r.right; x++) if (this.dark(x, y)) return true;
      return false;
    };
    let top = r.top;
    while (top <= r.bottom && !darkRow(top)) top++;
    if (top > r.bottom) return undefined;
    let bottom = r.bottom;
    while (!darkRow(bottom)) bottom--;
    const darkCol = (x: number) => {
      for (let y = top; y <= bottom; y++) if (this.dark(x, y)) return true;
      return false;
    };
    let left = r.left;
    while (!darkCol(left)) left++;
    let right = r.right;
    while (!darkCol(right)) right--;
    return new Rect(left, top, right, bottom);
  }

  /** The bounding box of the dark pixels. */
  boundingBox(): Rect | undefined {
    return this.boundingBoxWithin(new Rect(0, 0, this.width - 1, this.height - 1));
  }

  /**
   * Runs along row `y` from `x0` to `x1` (inclusive), from the first dark
   * pixel to the last. Returns the runs and the x of the first dark pixel.
   */
  rowRuns(y: number, x0: number, x1: number): [number[], number] {
    return runsAlong((i) => this.dark(x0 + i, y), x1 + 1 - x0, x0);
  }

  /** Runs along column `x` from `y0` to `y1` (inclusive), like `rowRuns`. */
  colRuns(x: number, y0: number, y1: number): [number[], number] {
    return runsAlong((i) => this.dark(x, y0 + i), y1 + 1 - y0, y0);
  }

  /**
   * Samples a `cols` × `rows` grid of modules of size `mx` × `my` whose top
   * left corner is (`x0`, `y0`), at the module centres.
   */
  sample(x0: number, y0: number, mx: number, my: number, cols: number, rows: number): boolean[][] {
    const grid: boolean[][] = [];
    for (let r = 0; r < rows; r++) {
      const row: boolean[] = [];
      for (let c = 0; c < cols; c++)
        row.push(this.darkAt(x0 + (c + 0.5) * mx, y0 + (r + 0.5) * my));
      grid.push(row);
    }
    return grid;
  }

  /**
   * Like `sample`, but keeps a sampled row only when it differs from the row
   * kept before it, for symbols whose rows span several modules (PDF417,
   * stacked DataBar). Returns `undefined` when a row would take the kept
   * cells past `limit` (the fixed buffer size of the Rust version).
   */
  sampleDistinctRows(
    x0: number,
    y0: number,
    mx: number,
    my: number,
    cols: number,
    rows: number,
    limit = Infinity,
  ): boolean[][] | undefined {
    const kept: boolean[][] = [];
    for (let r = 0; r < rows; r++) {
      if ((kept.length + 1) * cols > limit) return undefined;
      const y = y0 + (r + 0.5) * my;
      const row: boolean[] = [];
      for (let c = 0; c < cols; c++) row.push(this.darkAt(x0 + (c + 0.5) * mx, y));
      const last = kept[kept.length - 1];
      if (!last || last.some((v, i) => v !== row[i])) kept.push(row);
    }
    return kept;
  }

  /**
   * Samples a `cols` × `rows` module grid through `t`, which maps module
   * coordinates (the grid's top left corner at (0, 0)) to pixels, at
   * `offset` (in modules) from the module centres.
   */
  sampleMapped(
    t: Perspective,
    cols: number,
    rows: number,
    offset: readonly [number, number] = [0, 0],
  ): boolean[][] {
    const [ox, oy] = [offset[0] + 0.5, offset[1] + 0.5];
    const grid: boolean[][] = [];
    for (let r = 0; r < rows; r++) {
      const row: boolean[] = [];
      for (let c = 0; c < cols; c++) {
        const [x, y] = t.map(c + ox, r + oy);
        row.push(this.darkAt(x, y));
      }
      grid.push(row);
    }
    return grid;
  }
}

/** A point in pixels or modules. */
export type Point = [number, number];

/**
 * A projective map between two quadrilaterals (after ZXing's
 * PerspectiveTransform), used to sample a module grid from a symbol seen at
 * an angle.
 */
export class Perspective {
  private constructor(private readonly a: readonly number[]) {}

  private static squareToQuad(q: readonly Point[]): Perspective | undefined {
    const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q;
    const dx3 = x0 - x1 + x2 - x3;
    const dy3 = y0 - y1 + y2 - y3;
    if (dx3 === 0 && dy3 === 0) {
      return new Perspective([x1 - x0, y1 - y0, 0, x2 - x1, y2 - y1, 0, x0, y0, 1]);
    }
    const dx1 = x1 - x2;
    const dx2 = x3 - x2;
    const dy1 = y1 - y2;
    const dy2 = y3 - y2;
    const den = dx1 * dy2 - dx2 * dy1;
    if (den === 0) return undefined;
    const a13 = (dx3 * dy2 - dx2 * dy3) / den;
    const a23 = (dx1 * dy3 - dx3 * dy1) / den;
    return new Perspective([
      x1 - x0 + a13 * x1,
      y1 - y0 + a13 * y1,
      a13,
      x3 - x0 + a23 * x3,
      y3 - y0 + a23 * y3,
      a23,
      x0,
      y0,
      1,
    ]);
  }

  private adjoint(): Perspective {
    const [a11, a12, a13, a21, a22, a23, a31, a32, a33] = this.a;
    return new Perspective([
      a22 * a33 - a23 * a32,
      a23 * a31 - a21 * a33,
      a21 * a32 - a22 * a31,
      a13 * a32 - a12 * a33,
      a11 * a33 - a13 * a31,
      a12 * a31 - a11 * a32,
      a12 * a23 - a13 * a22,
      a13 * a21 - a11 * a23,
      a11 * a22 - a12 * a21,
    ]).transposed();
  }

  private transposed(): Perspective {
    const a = this.a;
    return new Perspective([a[0], a[3], a[6], a[1], a[4], a[7], a[2], a[5], a[8]]);
  }

  private times(o: Perspective): Perspective {
    const c = new Array<number>(9).fill(0);
    for (let r = 0; r < 3; r++) {
      for (let col = 0; col < 3; col++) {
        let s = 0;
        for (let k = 0; k < 3; k++) s += this.a[r * 3 + k] * o.a[k * 3 + col];
        c[r * 3 + col] = s;
      }
    }
    return new Perspective(c);
  }

  /**
   * The map taking corners `from` to `to`, both in order top left, top right,
   * bottom right, bottom left.
   */
  static quadToQuad(from: readonly Point[], to: readonly Point[]): Perspective | undefined {
    const q2s = Perspective.squareToQuad(from)?.adjoint();
    const s2q = Perspective.squareToQuad(to);
    return q2s && s2q ? q2s.times(s2q) : undefined;
  }

  /**
   * The map that best takes each of `from` to the same index of `to` (least
   * squares over the projective equations, with both point sets shifted and
   * scaled to unit size first so the system is well conditioned). Needs at
   * least 4 pairs.
   */
  static fit(from: readonly Point[], to: readonly Point[]): Perspective | undefined {
    const n = Math.min(from.length, to.length);
    if (n < 4) return undefined;
    const norm = (pts: readonly Point[]): [number, number, number] => {
      let mx = 0;
      let my = 0;
      for (let i = 0; i < n; i++) {
        mx += pts[i][0];
        my += pts[i][1];
      }
      mx /= n;
      my /= n;
      let d = 0;
      for (let i = 0; i < n; i++) d += Math.abs(pts[i][0] - mx) + Math.abs(pts[i][1] - my);
      return [mx, my, d > 0 ? (2 * n) / d : 1];
    };
    const [fx, fy, fs] = norm(from);
    const [tx, ty, ts] = norm(to);
    // Normal equations A^T A h = A^T b for h = (h11 h12 h13 h21 h22 h23 h31 h32).
    const m = Array.from({ length: 8 }, () => new Array<number>(9).fill(0));
    for (let i = 0; i < n; i++) {
      const x = (from[i][0] - fx) * fs;
      const y = (from[i][1] - fy) * fs;
      const u = (to[i][0] - tx) * ts;
      const v = (to[i][1] - ty) * ts;
      const eqs: [number[], number][] = [
        [[x, y, 1, 0, 0, 0, -u * x, -u * y], u],
        [[0, 0, 0, x, y, 1, -v * x, -v * y], v],
      ];
      for (const [row, rhs] of eqs) {
        for (let r = 0; r < 8; r++) {
          for (let c = 0; c < 8; c++) m[r][c] += row[r] * row[c];
          m[r][8] += row[r] * rhs;
        }
      }
    }
    // Gaussian elimination with partial pivoting.
    for (let col = 0; col < 8; col++) {
      let piv = col;
      for (let r = col + 1; r < 8; r++) if (Math.abs(m[r][col]) >= Math.abs(m[piv][col])) piv = r;
      if (Math.abs(m[piv][col]) < 1e-12) return undefined;
      [m[col], m[piv]] = [m[piv], m[col]];
      for (let r = 0; r < 8; r++) {
        if (r === col) continue;
        const f = m[r][col] / m[col][col];
        for (let c = col; c < 9; c++) m[r][c] -= f * m[col][c];
      }
    }
    const h = m.map((row, i) => row[8] / row[i]);
    // Undo the normalisation: T = N_to^-1 · H · N_from, written for row
    // vectors as below.
    const nf = new Perspective([fs, 0, 0, 0, fs, 0, -fx * fs, -fy * fs, 1]);
    const hm = new Perspective([h[0], h[3], h[6], h[1], h[4], h[7], h[2], h[5], 1]);
    const ntInv = new Perspective([1 / ts, 0, 0, 0, 1 / ts, 0, tx, ty, 1]);
    return nf.times(hm).times(ntInv);
  }

  /** Maps point (`x`, `y`). */
  map(x: number, y: number): Point {
    const [a11, a12, a13, a21, a22, a23, a31, a32, a33] = this.a;
    const den = a13 * x + a23 * y + a33;
    return [(a11 * x + a21 * y + a31) / den, (a12 * x + a22 * y + a32) / den];
  }
}

/**
 * Runs of a concentric pattern through (`x`, `y`) along direction (`dx`,
 * `dy`): the dark run containing the point is run `n / 2`, and the runs on
 * either side alternate light and dark outwards. A run longer than `max`
 * pixels fails. Returns the run lengths and how far the middle of the centre
 * run lies from the point, in steps along the direction.
 */
export function crossCheck(
  bin: Binary,
  x: number,
  y: number,
  dx: number,
  dy: number,
  max: number,
  n: number,
): [number[], number] | undefined {
  if (!bin.dark(x, y)) return undefined;
  const c = n >> 1;
  const counts = new Array<number>(n).fill(0);
  counts[c] = 1;
  const centre = [0, 0];
  const sides = [-1, 1];
  for (let k = 0; k < 2; k++) {
    const side = sides[k];
    const last = side < 0 ? 0 : n - 1;
    let px = x;
    let py = y;
    let idx = c;
    let colour = true;
    for (;;) {
      px += side * dx;
      py += side * dy;
      if (px < 0 || py < 0 || px >= bin.width || py >= bin.height) {
        // The outermost run may end at the image edge.
        if (idx === last) break;
        return undefined;
      }
      if (bin.dark(px, py) === colour) {
        counts[idx]++;
        if (idx === c) centre[k]++;
        if (counts[idx] > max) return undefined;
      } else {
        if (idx === last) break;
        idx += side;
        colour = !colour;
        counts[idx] = 1;
      }
    }
  }
  return [counts, (centre[1] - centre[0]) / 2];
}

/**
 * The module size if `counts` match `pattern` (widths in modules): every run
 * within half a module per module of its expected width.
 */
export function patternModule(
  counts: readonly number[],
  pattern: readonly number[],
): number | undefined {
  const total = counts.reduce((a, b) => a + b, 0);
  const modules = pattern.reduce((a, b) => a + b, 0);
  const m = total / modules;
  if (m < 0.75) return undefined;
  for (let i = 0; i < Math.min(counts.length, pattern.length); i++) {
    if (Math.abs(counts[i] - pattern[i] * m) > 0.5 * m * pattern[i] + 0.5) return undefined;
  }
  return m;
}

function runsAlong(dark: (i: number) => boolean, len: number, origin: number): [number[], number] {
  let start = 0;
  while (start < len && !dark(start)) start++;
  if (start === len) return [[], origin];
  let end = len - 1;
  while (end > start && !dark(end)) end--;
  end++;
  const runs: number[] = [];
  let i = start;
  while (i < end) {
    const d = dark(i);
    const s = i;
    while (i < end && dark(i) === d) i++;
    if (runs.length === MAX_RUNS) return [[], origin];
    runs.push(Math.min(i - s, 0xffff));
  }
  return [runs, origin + start];
}

export function dist(a: Point, b: Point): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

/**
 * Fits a line through `pts` (total least squares). Returns a point on it and
 * its direction.
 */
export function fitLine(pts: readonly Point[]): [Point, Point] | undefined {
  if (pts.length < 3) return undefined;
  const n = pts.length;
  let mx = 0;
  let my = 0;
  for (const p of pts) {
    mx += p[0];
    my += p[1];
  }
  mx /= n;
  my /= n;
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (const p of pts) {
    const dx = p[0] - mx;
    const dy = p[1] - my;
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
  }
  // Principal direction of the 2 × 2 covariance.
  const tr = sxx + syy;
  const det = sxx * syy - sxy * sxy;
  const l = tr / 2 + Math.sqrt(Math.max((tr * tr) / 4 - det, 0));
  let dx: number;
  let dy: number;
  if (Math.abs(sxy) > 1e-6) [dx, dy] = [l - syy, sxy];
  else if (sxx >= syy) [dx, dy] = [1, 0];
  else [dx, dy] = [0, 1];
  const len = Math.hypot(dx, dy);
  return [
    [mx, my],
    [dx / len, dy / len],
  ];
}

export function intersect(a: [Point, Point], b: [Point, Point]): Point | undefined {
  const [[px, py], [dx, dy]] = a;
  const [[qx, qy], [ex, ey]] = b;
  const den = dx * ey - dy * ex;
  if (Math.abs(den) < 1e-6) return undefined;
  const t = ((qx - px) * ey - (qy - py) * ex) / den;
  return [px + t * dx, py + t * dy];
}

/**
 * The number of modules `runs` most likely spans. The narrowest elements give
 * a first module size (the runs up to 1.6 times the narrowest, which absorbs
 * a pixel of edge error), then the count near it whose module size fits best
 * is chosen. The fit uses the sums of neighbouring runs (edge to similar edge,
 * as zxing-cpp does), which cancel the bars coming out wider or narrower than
 * the spaces after thresholding.
 */
export function moduleCount(runs: readonly number[]): number | undefined {
  const n = runs.length;
  if (n === 0) return undefined;
  const total = runs.reduce((a, b) => a + b, 0);
  const min = Math.min(...runs);
  let sum = 0;
  let cnt = 0;
  for (const r of runs) {
    if (r <= 1.6 * min) {
      sum += r;
      cnt++;
    }
  }
  const estimate = total / (sum / cnt);
  const lo = Math.max(toIndex(0.6 * estimate), n);
  const hi = Math.min(toIndex(1.5 * estimate) + 1, total);
  const pairs = Math.max(n - 1, 1);
  const err = (k: number) => {
    const scale = k / total;
    let e = 0;
    for (let i = 0; i + 1 < n; i++) {
      const m = (runs[i] + runs[i + 1]) * scale;
      const d = m < 1.5 ? 2 - m : m - round(m);
      e += d * d;
    }
    return e / pairs;
  };
  const argmin = (a: number, b: number): [number, number] => {
    let best: [number, number] = [Number.MAX_VALUE, 0];
    for (let k = Math.max(a, lo); k <= Math.min(b, hi); k++) {
      const e = err(k);
      if (e < best[0]) best = [e, k];
    }
    return best;
  };
  let [best, k] = argmin(lo, hi);
  if (best >= 0.08) return undefined;
  // A multiple of the module size (one module read as 1.5 or 2) can fit
  // nearly as well; the count it divides then wins.
  for (const div of [2, 1.5]) {
    const c = k / div;
    const [e, k2] = argmin(toIndex(Math.max(c - 2, 0)), toIndex(c + 2));
    if (k2 > 0 && e <= best * 1.3 + 0.005) [best, k] = [e, k2];
  }
  return k;
}

/**
 * The mean amount by which the bars of `runs` (every other run, starting with
 * the first) exceed whole modules of size `m`.
 */
export function barBias(runs: readonly number[], m: number): number {
  let excess = 0;
  let bars = 0;
  for (let i = 0; i < runs.length; i += 2) {
    excess += runs[i] - Math.max(round(runs[i] / m), 1) * m;
    bars++;
  }
  return excess / Math.max(bars, 1);
}

/**
 * Fits a module grid to `runs` (starting and ending with a bar, the first at
 * pixel `origin`) spanning `k` modules. The module size comes from the sums
 * of neighbouring runs and the grid position from the bar centres, neither of
 * which moves when thresholding makes bars wider or narrower. Returns the
 * module size and the x of the first bar's left edge.
 */
export function fitModules(
  runs: readonly number[],
  origin: number,
  k: number,
): [number, number] | undefined {
  const cells = runsToModules(runs, k);
  if (!cells) return undefined;
  // Module count of each run, read back from the converted cells.
  const modules: number[] = [];
  let at = 0;
  for (let i = 0; i < runs.length; i++) {
    const start = at;
    // Cells past the converted ones count as light, as in a zeroed buffer.
    while (at < k && (cells[at] ?? false) === (i % 2 === 0)) at++;
    modules.push(Math.min(at - start, 255));
  }
  let px = 0;
  let mods = 0;
  for (let i = 0; i + 1 < runs.length; i++) {
    px += runs[i] + runs[i + 1];
    mods += modules[i] + modules[i + 1];
  }
  if (mods === 0) return undefined;
  const m = px / mods;
  let sum = 0;
  let bars = 0;
  let pos = origin;
  let p = 0;
  for (let i = 0; i < runs.length; i++) {
    if (i % 2 === 0) {
      sum += pos + runs[i] / 2 - (p + modules[i] / 2) * m;
      bars++;
    }
    pos += runs[i];
    p += modules[i];
  }
  return [m, sum / bars];
}

/**
 * Converts `runs` (starting with a dark one) spanning `k` modules into
 * modules. The mean amount by which bars exceed whole modules is taken off
 * the bars and given to the spaces, then the run edges are rounded.
 */
export function runsToModules(runs: readonly number[], k: number): boolean[] | undefined {
  const total = runs.reduce((a, b) => a + b, 0);
  const m = total / k;
  const bias = barBias(runs, m);
  const out: boolean[] = [];
  let pos = 0;
  for (let i = 0; i < runs.length; i++) {
    const bar = i % 2 === 0;
    pos += runs[i] + (bar ? -bias : bias);
    const edge = Math.max(round(Math.max(pos, 0) / m), out.length + 1);
    if (edge > MAX_LINEAR_MODULES) return undefined;
    while (out.length < edge) out.push(bar);
  }
  return out;
}

/**
 * All runs of row `y`, whatever colour the row starts with. Returns the runs
 * and whether the first run is dark.
 */
export function allRuns(bin: Binary, y: number): [number[], boolean] {
  const w = bin.width;
  const first = bin.dark(0, y);
  const runs: number[] = [];
  let x = 0;
  while (x < w && runs.length < MAX_RUNS) {
    const d = bin.dark(x, y);
    const s = x;
    while (x < w && bin.dark(x, y) === d) x++;
    runs.push(Math.min(x - s, 0xffff));
  }
  return [runs, first];
}

/** Whether run `i` is wider than `ratio` times the runs around it. */
function isWideGap(runs: readonly number[], i: number, ratio: number): boolean {
  let sum = 0;
  let cnt = 0;
  for (let j = Math.max(i - 4, 0); j < i; j++) {
    sum += runs[j];
    cnt++;
  }
  for (let j = i + 1; j < Math.min(i + 5, runs.length); j++) {
    sum += runs[j];
    cnt++;
  }
  return runs[i] * cnt > ratio * sum;
}

/**
 * The area of the most barcode-like row segment and the rows above and below
 * it that keep at least a third of its colour changes: where a stacked or
 * 4-state symbol is, apart from the rest of the image. Segments are runs
 * between separators (runs over 5 times wider than the ones around them).
 */
export function barcodeRegion(bin: Binary): Rect | undefined {
  const h = bin.height;
  // [runs, y, x start, x end]
  let best = [0, 0, 0, 0];
  for (let y = 0; y < h; y += Math.max(Math.floor(h / 64), 1)) {
    const [runs, firstDark] = allRuns(bin, y);
    const n = runs.length;
    const dark = (i: number) => (i % 2 === 0) === firstDark;
    const gap = (i: number) => (i === 0 || i + 1 === n ? !dark(i) : isWideGap(runs, i, 5));
    let start: number | undefined;
    let x = 0;
    let segX = 0;
    // The loop runs one past the last run to close the final segment.
    for (let i = 0; i <= n; i++) {
      if (i === n || gap(i)) {
        if (start !== undefined) {
          const count = i - start;
          if (count > best[0]) best = [count, y, segX, x];
          start = undefined;
        }
      } else if (start === undefined && dark(i)) {
        start = i;
        segX = x;
      }
      if (i < n) x += runs[i];
    }
  }
  const [count, y, x0, x1] = best;
  if (count < 20 || x1 <= x0) return undefined;
  const keep = (yy: number) => {
    let changes = 0;
    for (let x = x0 + 1; x < x1; x++) if (bin.dark(x, yy) !== bin.dark(x - 1, yy)) changes++;
    return changes * 3 >= count;
  };
  let top = y;
  let bottom = y;
  while (top > 0 && keep(top - 1)) top--;
  while (bottom + 1 < h && keep(bottom + 1)) bottom++;
  return bin.boundingBoxWithin(new Rect(x0, top, x1 - 1, bottom));
}

/**
 * Keeps the first result that is not {@link DecodeError} "NotFound": returns
 * a decoded result, otherwise records a more specific error in `state`.
 */
export class Outcome {
  error: DecodeError = DecodeError.notFound();

  /** Returns `r` if it decoded; records any error other than NotFound. */
  keep(r: Decoded | DecodeError): Decoded | undefined {
    if (!(r instanceof DecodeError)) return r;
    if (r.kind !== "NotFound") this.error = r;
    return undefined;
  }
}

/**
 * Runs `read` on `img` thresholded globally, locally, and locally after
 * negation (light-on-dark symbols), each in the four quarter turns, until one
 * decodes. Other errors than NotFound are kept and reported if nothing
 * decodes.
 */
export function eachView(img: ImageView, read: (bin: Binary) => Decoded): Decoded {
  const out = new Outcome();
  const global = Binary.global(img);
  for (let turns = 0; turns < 4; turns++) {
    const d = out.keep(attempt(() => read(global.turned(turns))));
    if (d) return d;
  }
  for (const negated of [false, true]) {
    const local = Binary.local(img, new LocalThreshold(img, negated));
    for (let turns = 0; turns < 4; turns++) {
      const d = out.keep(attempt(() => read(local.turned(turns))));
      if (d) return d;
    }
  }
  throw out.error;
}

/**
 * A linear symbology for the image readers: its module decoder and the number
 * of runs (bars and spaces, from the first bar to the last) a symbol can
 * have, so row segments of other lengths are skipped.
 */
export interface Linear {
  decode: ModuleDecoder;
  runs: [number, number];
}

/**
 * Decodes a linear symbol: first as a pure image (rows across the bounding
 * box of the dark pixels), then by scanning rows across the whole image with
 * a global and a local threshold, dark on light and light on dark,
 * horizontally and vertically.
 */
export function decodeLinear(img: ImageView, sym: Linear): Decoded {
  const global = Binary.global(img);
  const out = new Outcome();
  const pure = out.keep(attempt(() => pureLinear(global, sym)));
  if (pure) return pure;
  const local = Binary.local(img, new LocalThreshold(img, false));
  for (const bin of [local, global]) {
    for (const turns of [0, 1]) {
      const d = out.keep(attempt(() => scanLinear(bin.turned(turns), sym)));
      if (d) return d;
    }
  }
  const negated = Binary.local(img, new LocalThreshold(img, true));
  for (const turns of [0, 1]) {
    const d = out.keep(attempt(() => scanLinear(negated.turned(turns), sym)));
    if (d) return d;
  }
  throw out.error;
}

/** Tries `decode` on `modules` forwards and reversed. */
function tryBothWays(modules: boolean[], sym: Linear): Decoded {
  let error = DecodeError.notFound();
  for (const reversed of [false, true]) {
    const bars = reversed ? modules.slice().reverse() : modules;
    const r = attempt(() => sym.decode({ kind: "linear", bars, height: 1 }));
    if (!(r instanceof DecodeError)) return r;
    if (r.kind !== "NotFound") error = r;
  }
  throw error;
}

/** Converts `seg` (runs starting and ending with a bar) to modules and tries `decode` both ways. */
function decodeRuns(seg: readonly number[], sym: Linear): Decoded {
  const k = moduleCount(seg);
  if (k === undefined) throw DecodeError.notFound();
  const modules = runsToModules(seg, k);
  if (!modules) throw DecodeError.notFound();
  return tryBothWays(modules, sym);
}

/**
 * Rows across the bounding box of the dark pixels. Each row is tried whole
 * and, split at light gaps wider than 7 narrow elements (quiet zones inside
 * an ITF-14 bearer box, for example), in parts.
 */
function pureLinear(bin: Binary, sym: Linear): Decoded {
  const bbox = bin.boundingBox();
  if (!bbox) throw DecodeError.notFound();
  const out = new Outcome();
  for (const frac of [5, 4, 6, 3, 7, 2, 8, 1, 9]) {
    const y = bbox.top + Math.floor((bbox.height() * frac) / 10);
    const [runs] = bin.rowRuns(y, bbox.left, bbox.right);
    const n = runs.length;
    if (n < 3) continue;
    const narrow = Math.min(...runs);
    // The whole row first, then the parts between wide light gaps.
    const parts: [number, number][] = [[0, n]];
    let start = 0;
    for (let i = 1; i < n; i += 2) {
      if (runs[i] > 7 * narrow && parts.length < 63) {
        parts.push([start, i]);
        start = i + 1;
      }
    }
    if (parts.length > 1) parts.push([start, n]);
    for (const [a, b] of parts) {
      if (b - a < 3) continue;
      const d = out.keep(attempt(() => decodeRuns(runs.slice(a, b), sym)));
      if (d) return d;
    }
  }
  throw out.error;
}

/**
 * Tries `seg` (runs starting and ending with a bar) whole, then in parts split
 * at light runs wider than 7 of its narrowest elements (the quiet zones inside
 * an ITF-14 bearer box).
 */
function decodeSegment(seg: readonly number[], sym: Linear, out: Outcome): Decoded | undefined {
  const tryPart = (part: readonly number[]) => {
    if (part.length < sym.runs[0] || part.length > sym.runs[1]) return undefined;
    return out.keep(attempt(() => decodeRuns(part, sym)));
  };
  const whole = tryPart(seg);
  if (whole) return whole;
  if (seg.length === 0) return undefined;
  const narrow = Math.min(...seg);
  let start = 0;
  let split = false;
  for (let i = 1; i < seg.length; i += 2) {
    if (seg[i] > 7 * narrow) {
      const d = tryPart(seg.slice(start, i));
      if (d) return d;
      start = i + 1;
      split = true;
    }
  }
  return split ? tryPart(seg.slice(start)) : undefined;
}

/**
 * Decodes the candidate symbols on row `y`: runs between separators, trimmed
 * to start and end with a bar. A separator is a run more than `ratio` times
 * wider than the runs around it: a quiet zone, or a dark area beside the
 * margin of a light-on-dark symbol. Ratios 5 and 10 are tried, since DataBar
 * has light elements 8 modules wide.
 */
function decodeRow(bin: Binary, y: number, sym: Linear, out: Outcome): Decoded | undefined {
  const [runs, firstDark] = allRuns(bin, y);
  const n = runs.length;
  const dark = (i: number) => (i % 2 === 0) === firstDark;
  for (const ratio of [5, 10]) {
    const isGap = (i: number) => (i === 0 || i + 1 === n ? !dark(i) : isWideGap(runs, i, ratio));
    let start: number | undefined;
    for (let i = 0; i <= n; i++) {
      if (i === n || isGap(i)) {
        if (start !== undefined) {
          const a = start;
          start = undefined;
          // Runs a..e, trimmed to end with a bar.
          const e = dark(i - 1) ? i : i - 1;
          if (e > a) {
            const d = decodeSegment(runs.slice(a, e), sym, out);
            if (d) return d;
          }
        }
      } else if (start === undefined && dark(i)) {
        start = i;
      }
    }
  }
  return undefined;
}

const sameDecoded = (a: Decoded, b: Decoded) =>
  a.identifier === b.identifier &&
  a.bytes.length === b.bytes.length &&
  a.bytes.every((v, i) => v === b.bytes[i]);

/**
 * Scans rows from the middle of `bin` outwards. A result counts once two rows
 * give the same data, as zxing requires, so noise that happens to decode on
 * one row is not reported.
 */
function scanLinear(bin: Binary, sym: Linear): Decoded {
  const h = bin.height;
  // zxing's spacing when trying harder: a long symbol tilted by some degrees
  // is crossed whole only by a narrow band of rows.
  const step = Math.max(Math.floor(h / 256), 1);
  const out = new Outcome();
  let found: Decoded | undefined;
  const rows = Math.floor(h / step);
  let i = 0;
  let checks: number[] = [];
  while (i < rows || checks.length > 0) {
    let y: number;
    if (checks.length > 0) {
      y = checks.pop() as number;
    } else {
      const k = Math.ceil(i / 2) * step;
      i++;
      y = i % 2 === 0 ? Math.floor(h / 2) + k : Math.floor(h / 2) - k;
    }
    if (y < 0 || y >= h) continue;
    const d = decodeRow(bin, y, sym, out);
    if (!d) continue;
    if (!found) {
      found = d;
      // Check the rows just around this one first.
      checks = [y + 1, y - 1, y + 2, y - 2];
    } else if (sameDecoded(found, d)) {
      return found;
    } else if (d.bytes.length <= 1024) {
      found = d;
    }
  }
  throw out.error;
}
