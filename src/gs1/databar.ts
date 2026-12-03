/**
 * GS1 DataBar Omnidirectional, Stacked, Stacked Omnidirectional and Limited
 * encoders (ISO/IEC 24724).
 *
 * Each encodes a 13- or 14-digit GTIN. Tables and the combinatorial width
 * algorithm follow the standard (via zint), as in the Rust barcodes crate.
 */

import { Barcode, linear, matrix } from "../common/barcode.js";
import { EncodeError } from "../common/types.js";
import { type DecodeInput, type Decoded, type ImageView } from "../common/decode.js";
import {
  decodeDataBar,
  decodeDataBarLimited,
  decodeDataBarStacked,
  decodeDataBarStackedOmni,
  decodeDataBarImage,
  decodeDataBarLimitedImage,
  decodeDataBarStackedImage,
  decodeDataBarStackedOmniImage,
} from "./databar-decode.js";

const COMBINS: readonly number[][] = [
  [1, 1, 1, 1, 1, 1],
  [1, 1, 1, 1, 1, 1],
  [1, 2, 1, 1, 1, 1],
  [1, 3, 3, 1, 1, 1],
  [1, 4, 6, 4, 1, 1],
  [1, 5, 10, 10, 5, 1],
  [1, 6, 15, 20, 15, 6],
  [1, 7, 21, 35, 35, 21],
  [1, 8, 28, 56, 70, 56],
  [1, 9, 36, 84, 126, 126],
  [1, 10, 45, 120, 210, 252],
  [1, 11, 55, 165, 330, 462],
  [1, 12, 66, 220, 495, 792],
  [1, 13, 78, 286, 715, 1287],
  [1, 14, 91, 364, 1001, 2002],
  [1, 15, 105, 455, 1365, 3003],
  [1, 16, 120, 560, 1820, 4368],
  [1, 17, 136, 680, 2380, 6188],
];

export const G_SUM = [0, 161, 961, 2015, 2715, 0, 336, 1036, 1516];
export const T_EVEN_ODD = [1, 10, 34, 70, 126, 4, 20, 48, 81];
export const MODULES = [12, 10, 8, 6, 4, 5, 7, 9, 11, 4, 6, 8, 10, 12, 10, 8, 6, 4];
export const WIDEST = [8, 6, 4, 3, 1, 2, 4, 6, 8];
export const CHECKSUM_WEIGHT: readonly number[][] = [
  [1, 3, 9, 27, 2, 6, 18, 54],
  [4, 12, 36, 29, 8, 24, 72, 58],
  [16, 48, 65, 37, 32, 17, 51, 74],
  [64, 34, 23, 69, 49, 68, 46, 59],
];
export const FINDER: readonly number[][] = [
  [3, 8, 2, 1, 1],
  [3, 5, 5, 1, 1],
  [3, 3, 7, 1, 1],
  [3, 1, 9, 1, 1],
  [2, 7, 4, 1, 1],
  [2, 5, 6, 1, 1],
  [2, 3, 8, 1, 1],
  [1, 5, 7, 1, 1],
  [1, 3, 9, 1, 1],
];

// DataBar Limited (ISO/IEC 24724 Table 6, Table 7 and Annex C, via zint).
export const LTD_G_SUM = [0, 183064, 820064, 1000776, 1491021, 1979845, 1996939];
export const LTD_T_EVEN = [28, 728, 6454, 203, 2408, 1, 16632];
export const LTD_MODULES = [17, 13, 9, 15, 11, 19, 7];
export const LTD_WIDEST = [6, 5, 3, 5, 4, 8, 1];
export const LTD_CHECKSUM_WEIGHT: readonly number[][] = [
  [1, 3, 9, 27, 81, 65, 17, 51, 64, 14, 42, 37, 22, 66],
  [20, 60, 2, 6, 18, 54, 73, 41, 34, 13, 39, 28, 84, 74],
];
export const LTD_FINDER: readonly number[][] = [
  [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 3, 3, 1, 1],
  [1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 3, 2, 1, 1],
  [1, 1, 1, 1, 1, 1, 1, 1, 1, 3, 3, 1, 1, 1],
  [1, 1, 1, 1, 1, 1, 1, 2, 1, 1, 3, 2, 1, 1],
  [1, 1, 1, 1, 1, 1, 1, 2, 1, 2, 3, 1, 1, 1],
  [1, 1, 1, 1, 1, 1, 1, 3, 1, 1, 3, 1, 1, 1],
  [1, 1, 1, 1, 1, 2, 1, 1, 1, 1, 3, 2, 1, 1],
  [1, 1, 1, 1, 1, 2, 1, 1, 1, 2, 3, 1, 1, 1],
  [1, 1, 1, 1, 1, 2, 1, 2, 1, 1, 3, 1, 1, 1],
  [1, 1, 1, 1, 1, 3, 1, 1, 1, 1, 3, 1, 1, 1],
  [1, 1, 1, 2, 1, 1, 1, 1, 1, 1, 3, 2, 1, 1],
  [1, 1, 1, 2, 1, 1, 1, 1, 1, 2, 3, 1, 1, 1],
  [1, 1, 1, 2, 1, 1, 1, 2, 1, 1, 3, 1, 1, 1],
  [1, 1, 1, 2, 1, 2, 1, 1, 1, 1, 3, 1, 1, 1],
  [1, 1, 1, 3, 1, 1, 1, 1, 1, 1, 3, 1, 1, 1],
  [1, 2, 1, 1, 1, 1, 1, 1, 1, 1, 3, 2, 1, 1],
  [1, 2, 1, 1, 1, 1, 1, 1, 1, 2, 3, 1, 1, 1],
  [1, 2, 1, 1, 1, 1, 1, 2, 1, 1, 3, 1, 1, 1],
  [1, 2, 1, 1, 1, 2, 1, 1, 1, 1, 3, 1, 1, 1],
  [1, 2, 1, 2, 1, 1, 1, 1, 1, 1, 3, 1, 1, 1],
  [1, 3, 1, 1, 1, 1, 1, 1, 1, 1, 3, 1, 1, 1],
  [1, 1, 1, 1, 1, 1, 1, 1, 2, 1, 2, 3, 1, 1],
  [1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 1, 1],
  [1, 1, 1, 1, 1, 1, 1, 1, 2, 3, 2, 1, 1, 1],
  [1, 1, 1, 1, 1, 1, 1, 2, 2, 1, 2, 2, 1, 1],
  [1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 1, 1, 1],
  [1, 1, 1, 1, 1, 1, 1, 3, 2, 1, 2, 1, 1, 1],
  [1, 1, 1, 1, 1, 2, 1, 1, 2, 1, 2, 2, 1, 1],
  [1, 1, 1, 1, 1, 2, 1, 1, 2, 2, 2, 1, 1, 1],
  [1, 1, 1, 1, 1, 2, 1, 2, 2, 1, 2, 1, 1, 1],
  [1, 1, 1, 1, 1, 3, 1, 1, 2, 1, 2, 1, 1, 1],
  [1, 1, 1, 2, 1, 1, 1, 1, 2, 1, 2, 2, 1, 1],
  [1, 1, 1, 2, 1, 1, 1, 1, 2, 2, 2, 1, 1, 1],
  [1, 1, 1, 2, 1, 1, 1, 2, 2, 1, 2, 1, 1, 1],
  [1, 1, 1, 2, 1, 2, 1, 1, 2, 1, 2, 1, 1, 1],
  [1, 1, 1, 3, 1, 1, 1, 1, 2, 1, 2, 1, 1, 1],
  [1, 2, 1, 1, 1, 1, 1, 1, 2, 1, 2, 2, 1, 1],
  [1, 2, 1, 1, 1, 1, 1, 1, 2, 2, 2, 1, 1, 1],
  [1, 2, 1, 1, 1, 1, 1, 2, 2, 1, 2, 1, 1, 1],
  [1, 2, 1, 1, 1, 2, 1, 1, 2, 1, 2, 1, 1, 1],
  [1, 2, 1, 2, 1, 1, 1, 1, 2, 1, 2, 1, 1, 1],
  [1, 3, 1, 1, 1, 1, 1, 1, 2, 1, 2, 1, 1, 1],
  [1, 1, 1, 1, 1, 1, 1, 1, 3, 1, 1, 3, 1, 1],
  [1, 1, 1, 1, 1, 1, 1, 1, 3, 2, 1, 2, 1, 1],
  [1, 1, 1, 1, 1, 1, 1, 2, 3, 1, 1, 2, 1, 1],
  [1, 1, 1, 2, 1, 1, 1, 1, 3, 1, 1, 2, 1, 1],
  [1, 2, 1, 1, 1, 1, 1, 1, 3, 1, 1, 2, 1, 1],
  [1, 1, 1, 1, 1, 1, 2, 1, 1, 1, 2, 3, 1, 1],
  [1, 1, 1, 1, 1, 1, 2, 1, 1, 2, 2, 2, 1, 1],
  [1, 1, 1, 1, 1, 1, 2, 1, 1, 3, 2, 1, 1, 1],
  [1, 1, 1, 1, 1, 1, 2, 2, 1, 1, 2, 2, 1, 1],
  [1, 1, 1, 2, 1, 1, 2, 1, 1, 1, 2, 2, 1, 1],
  [1, 1, 1, 2, 1, 1, 2, 1, 1, 2, 2, 1, 1, 1],
  [1, 1, 1, 2, 1, 1, 2, 2, 1, 1, 2, 1, 1, 1],
  [1, 1, 1, 2, 1, 2, 2, 1, 1, 1, 2, 1, 1, 1],
  [1, 1, 1, 3, 1, 1, 2, 1, 1, 1, 2, 1, 1, 1],
  [1, 2, 1, 1, 1, 1, 2, 1, 1, 1, 2, 2, 1, 1],
  [1, 2, 1, 1, 1, 1, 2, 1, 1, 2, 2, 1, 1, 1],
  [1, 2, 1, 2, 1, 1, 2, 1, 1, 1, 2, 1, 1, 1],
  [1, 1, 1, 1, 2, 1, 1, 1, 1, 1, 2, 3, 1, 1],
  [1, 1, 1, 1, 2, 1, 1, 1, 1, 2, 2, 2, 1, 1],
  [1, 1, 1, 1, 2, 1, 1, 1, 1, 3, 2, 1, 1, 1],
  [1, 1, 1, 1, 2, 1, 1, 2, 1, 1, 2, 2, 1, 1],
  [1, 1, 1, 1, 2, 1, 1, 2, 1, 2, 2, 1, 1, 1],
  [1, 1, 1, 1, 2, 2, 1, 1, 1, 1, 2, 2, 1, 1],
  [1, 2, 1, 1, 2, 1, 1, 1, 1, 1, 2, 2, 1, 1],
  [1, 2, 1, 1, 2, 1, 1, 1, 1, 2, 2, 1, 1, 1],
  [1, 2, 1, 1, 2, 1, 1, 2, 1, 1, 2, 1, 1, 1],
  [1, 2, 1, 1, 2, 2, 1, 1, 1, 1, 2, 1, 1, 1],
  [1, 2, 1, 2, 2, 1, 1, 1, 1, 1, 2, 1, 1, 1],
  [1, 3, 1, 1, 2, 1, 1, 1, 1, 1, 2, 1, 1, 1],
  [1, 1, 2, 1, 1, 1, 1, 1, 1, 1, 2, 3, 1, 1],
  [1, 1, 2, 1, 1, 1, 1, 1, 1, 2, 2, 2, 1, 1],
  [1, 1, 2, 1, 1, 1, 1, 1, 1, 3, 2, 1, 1, 1],
  [1, 1, 2, 1, 1, 1, 1, 2, 1, 1, 2, 2, 1, 1],
  [1, 1, 2, 1, 1, 1, 1, 2, 1, 2, 2, 1, 1, 1],
  [1, 1, 2, 1, 1, 1, 1, 3, 1, 1, 2, 1, 1, 1],
  [1, 1, 2, 1, 1, 2, 1, 1, 1, 1, 2, 2, 1, 1],
  [1, 1, 2, 1, 1, 2, 1, 1, 1, 2, 2, 1, 1, 1],
  [1, 1, 2, 2, 1, 1, 1, 1, 1, 1, 2, 2, 1, 1],
  [2, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 1, 1],
  [2, 1, 1, 1, 1, 1, 1, 1, 1, 3, 2, 1, 1, 1],
  [2, 1, 1, 1, 1, 1, 1, 2, 1, 1, 2, 2, 1, 1],
  [2, 1, 1, 1, 1, 1, 1, 2, 1, 2, 2, 1, 1, 1],
  [2, 1, 1, 1, 1, 1, 1, 3, 1, 1, 2, 1, 1, 1],
  [2, 1, 1, 1, 1, 2, 1, 1, 1, 2, 2, 1, 1, 1],
  [2, 1, 1, 1, 1, 2, 1, 2, 1, 1, 2, 1, 1, 1],
  [2, 1, 1, 2, 1, 1, 1, 1, 1, 2, 2, 1, 1, 1],
  [2, 1, 1, 1, 1, 1, 1, 1, 2, 2, 1, 2, 1, 1],
];

export function combins(n: number, r: number): number {
  if (n < 0 || n >= 18 || r < 0 || r >= 6) return 0;
  return COMBINS[n][r];
}

function getWidths(
  widths: number[],
  val: number,
  n: number,
  maxWidth: number,
  noNarrow: boolean,
): void {
  const elements = widths.length;
  let narrowMask = 0;
  let bar = 0;
  while (bar < elements - 1) {
    let elmWidth = 1;
    narrowMask |= 1 << bar;
    let subVal: number;
    for (;;) {
      subVal = combins(n - elmWidth - 1, elements - bar - 2);
      if (
        noNarrow &&
        narrowMask === 0 &&
        n - elmWidth - (elements - bar - 1) >= elements - bar - 1
      ) {
        subVal -= combins(n - elmWidth - (elements - bar), elements - bar - 2);
      }
      if (elements - bar - 1 > 1) {
        let lessVal = 0;
        let mxw = n - elmWidth - (elements - bar - 2);
        while (mxw > maxWidth) {
          lessVal += combins(n - elmWidth - mxw - 1, elements - bar - 3);
          mxw--;
        }
        subVal -= lessVal * (elements - 1 - bar);
      } else if (n - elmWidth > maxWidth) {
        subVal -= 1;
      }
      val -= subVal;
      if (val < 0) break;
      elmWidth++;
      narrowMask &= ~(1 << bar);
    }
    val += subVal;
    n -= elmWidth;
    widths[bar] = elmWidth;
    bar++;
  }
  widths[bar] = n;
}

/** Odd and even element widths of a character, interleaved into `ret`. */
export function interleave(
  ret: number[],
  vOdd: number,
  vEven: number,
  nOdd: number,
  nEven: number,
  maxWidth: number,
  noNarrow: boolean,
): void {
  const elements = ret.length / 2;
  const odd = new Array<number>(elements).fill(0);
  const even = new Array<number>(elements).fill(0);
  getWidths(odd, vOdd, nOdd, maxWidth, noNarrow);
  getWidths(even, vEven, nEven, 9 - maxWidth, !noNarrow);
  for (let i = 0; i < elements; i++) {
    ret[i << 1] = odd[i];
    ret[(i << 1) + 1] = even[i];
  }
}

function group(val: number, outside: boolean): number {
  const end = outside ? 4 : 8;
  let i = outside ? 0 : 5;
  while (i < end) {
    if (val < G_SUM[i + 1]) return i;
    i++;
  }
  return i;
}

/** Runs of `widths`, alternating from `dark`, as modules. */
function runs(widths: readonly number[], dark: boolean): boolean[] {
  const bars: boolean[] = [];
  for (const w of widths) {
    for (let k = 0; k < w; k++) bars.push(dark);
    dark = !dark;
  }
  return bars;
}

export class DataBar {
  static readonly symbology = "GS1 DataBar";

  /** Encode a 13- or 14-digit GTIN into a DataBar Omnidirectional barcode. */
  static encode(input: string): Barcode {
    const { tw } = omniWidths(input);
    // Alternating light and dark, starting light (96 modules).
    return linear(DataBar.symbology, runs(tw, false), 33);
  }

  /** Decode the element string (01) and GTIN-14. */
  static decode(input: DecodeInput): Decoded {
    return decodeDataBar(input);
  }

  /** Find and decode the symbol in a grayscale image (see grayscale() for RGBA input). */
  static decodeImage(image: ImageView): Decoded {
    return decodeDataBarImage(image);
  }
}

/** The 46 element widths of an Omnidirectional symbol and the right check character. */
function omniWidths(input: string): { tw: number[]; cRight: number } {
  const val = parse(input);
  // Left/right pair and four data characters.
  const leftPair = Math.floor(val / 4537077);
  const rightPair = val % 4537077;
  const dataChar = [
    Math.floor(leftPair / 1597),
    leftPair % 1597,
    Math.floor(rightPair / 1597),
    rightPair % 1597,
  ];

  const dataWidths = [0, 1, 2, 3].map(() => new Array<number>(8).fill(0));
  for (let i = 0; i < 4; i++) {
    const outside = i % 2 === 0;
    const g = group(dataChar[i], outside);
    const v = dataChar[i] - G_SUM[g];
    const vDiv = Math.floor(v / T_EVEN_ODD[g]);
    const vMod = v % T_EVEN_ODD[g];
    const [vOdd, vEven] = outside ? [vDiv, vMod] : [vMod, vDiv];
    interleave(dataWidths[i], vOdd, vEven, MODULES[g], MODULES[g + 9], WIDEST[g], !outside);
  }

  // The checksum gives two check characters, which select the finders.
  let checksum = 0;
  for (let i = 0; i < 4; i++)
    for (let j = 0; j < 8; j++) checksum += CHECKSUM_WEIGHT[i][j] * dataWidths[i][j];
  checksum %= 79;
  if (checksum >= 8) checksum++;
  if (checksum >= 72) checksum++;
  const cLeft = Math.floor(checksum / 9);
  const cRight = checksum % 9;

  // The 46 element widths: guards, data characters, finders.
  const tw = new Array<number>(46).fill(0);
  tw[0] = 1;
  tw[1] = 1;
  tw[44] = 1;
  tw[45] = 1;
  for (let i = 0; i < 8; i++) {
    tw[i + 2] = dataWidths[0][i];
    tw[i + 15] = dataWidths[1][7 - i];
    tw[i + 23] = dataWidths[3][i];
    tw[i + 36] = dataWidths[2][7 - i];
  }
  for (let i = 0; i < 5; i++) {
    tw[i + 10] = FINDER[cLeft][i];
    tw[i + 31] = FINDER[cRight][4 - i];
  }
  return { tw, cRight };
}

/**
 * Rows of a multi-row symbol, each a number of module rows high; drawn row
 * by row, then expanded into the module matrix.
 */
export class Grid {
  private readonly rows: boolean[][];

  constructor(
    readonly width: number,
    private readonly heights: readonly number[],
  ) {
    this.rows = heights.map(() => new Array<boolean>(width).fill(false));
  }

  set(row: number, x: number, dark: boolean): void {
    this.rows[row][x] = dark;
  }

  get(row: number, x: number): boolean {
    return this.rows[row][x];
  }

  /** Draws `widths` alternating from `dark` on `row` from `x`; returns the end. */
  expand(row: number, x: number, dark: boolean, widths: readonly number[]): number {
    for (const w of widths) {
      for (let k = 0; k < w; k++) this.set(row, x++, dark);
      dark = !dark;
    }
    return x;
  }

  /** The module matrix, each row repeated for its height. */
  modules(): boolean[][] {
    const out: boolean[][] = [];
    this.rows.forEach((r, i) => {
      for (let k = 0; k < this.heights[i]; k++) out.push(r.slice());
    });
    return out;
  }
}

function omniFinderAdjust(g: Grid, sep: number, moduleRow: number, finderStart: number): void {
  let latch = true;
  for (let i = finderStart; i < finderStart + 13; i++) {
    if (!g.get(moduleRow, i)) {
      g.set(sep, i, latch);
      latch = !latch;
    } else {
      g.set(sep, i, false);
      latch = true;
    }
  }
}

function omniSeparator(
  g: Grid,
  width: number,
  sep: number,
  moduleRow: number,
  finderStart: number,
  bottomFinderValue3: boolean,
): void {
  for (let i = 4; i < width - 4; i++) {
    if (!g.get(moduleRow, i)) g.set(sep, i, true);
  }
  if (bottomFinderValue3) {
    // The dark module over finder value 3 moves one module right, over the
    // start of the three-module finder bar.
    for (let i = finderStart; i < finderStart + 13; i++) g.set(sep, i, i === finderStart + 10);
  } else {
    omniFinderAdjust(g, sep, moduleRow, finderStart);
  }
}

function drawOmniHalves(g: Grid, tw: readonly number[], top: number, bottom: number): void {
  const x = g.expand(top, 0, false, tw.slice(0, 23));
  g.set(top, x, true);
  g.set(top, x + 1, false);
  g.set(bottom, 0, true);
  g.set(bottom, 1, false);
  g.expand(bottom, 2, true, tw.slice(23));
}

export class DataBarStacked {
  static readonly symbology = "GS1 DataBar Stacked";

  /**
   * Encode a 13- or 14-digit GTIN into a DataBar Stacked symbol: two rows of
   * 5 and 7 modules (ISO/IEC 24724 5.3.2.1) with a separator row.
   */
  static encode(input: string): Barcode {
    const { tw } = omniWidths(input);
    const g = new Grid(50, [5, 1, 7]);
    drawOmniHalves(g, tw, 0, 2);
    // Separator: dark where both rows are light, and where they differ
    // unless the module to the left is already dark.
    for (let i = 1; i < 46; i++) {
      const dark = g.get(0, i) === g.get(2, i) ? !g.get(0, i) : !g.get(1, i - 1);
      if (dark) g.set(1, i, true);
    }
    for (let i = 1; i < 4; i++) g.set(1, i, false);
    return matrix(DataBarStacked.symbology, g.modules());
  }

  /** Decode the element string (01) and GTIN-14. */
  static decode(input: DecodeInput): Decoded {
    return decodeDataBarStacked(input);
  }

  /** Find and decode the symbol in a grayscale image (see grayscale() for RGBA input). */
  static decodeImage(image: ImageView): Decoded {
    return decodeDataBarStackedImage(image);
  }
}

export class DataBarStackedOmni {
  static readonly symbology = "GS1 DataBar Stacked Omnidirectional";

  /**
   * Encode a 13- or 14-digit GTIN into a DataBar Stacked Omnidirectional
   * symbol: two 33-module rows (ISO/IEC 24724 5.3.2.2) with three separator
   * rows.
   */
  static encode(input: string): Barcode {
    const { tw, cRight } = omniWidths(input);
    const g = new Grid(50, [33, 1, 1, 1, 33]);
    drawOmniHalves(g, tw, 0, 4);
    for (let i = 5; i < 46; i += 2) g.set(2, i, true);
    omniSeparator(g, 50, 1, 0, 18, false);
    // 19 = 2 (guard) + 15 (inner character) + 2 (finder elements 4 and 5,
    // which read right to left on this row).
    omniSeparator(g, 50, 3, 4, 19, cRight === 3);
    return matrix(DataBarStackedOmni.symbology, g.modules());
  }

  /** Decode the element string (01) and GTIN-14. */
  static decode(input: DecodeInput): Decoded {
    return decodeDataBarStackedOmni(input);
  }

  /** Find and decode the symbol in a grayscale image (see grayscale() for RGBA input). */
  static decodeImage(image: ImageView): Decoded {
    return decodeDataBarStackedOmniImage(image);
  }
}

export class DataBarLimited {
  static readonly symbology = "GS1 DataBar Limited";

  /** Encode a 13- or 14-digit GTIN with indicator digit 0 or 1 into a DataBar Limited barcode. */
  static encode(input: string): Barcode {
    const val = parse(input);
    if (val > 1999999999999)
      throw EncodeError.invalidInput("GS1 DataBar Limited needs indicator digit 0 or 1");
    const pairVals = [Math.floor(val / 2013571), val % 2013571];
    const pairWidths = [new Array<number>(14).fill(0), new Array<number>(14).fill(0)];
    pairVals.forEach((pv, k) => {
      let g = 6;
      while (g > 0 && pv < LTD_G_SUM[g]) g--;
      const v = pv - LTD_G_SUM[g];
      interleave(
        pairWidths[k],
        Math.floor(v / LTD_T_EVEN[g]),
        v % LTD_T_EVEN[g],
        LTD_MODULES[g],
        26 - LTD_MODULES[g],
        LTD_WIDEST[g],
        false,
      );
    });
    let checksum = 0;
    for (let i = 0; i < 14; i++) {
      checksum += LTD_CHECKSUM_WEIGHT[0][i] * pairWidths[0][i];
      checksum += LTD_CHECKSUM_WEIGHT[1][i] * pairWidths[1][i];
    }
    const finder = LTD_FINDER[checksum % 89];
    const tw = new Array<number>(47).fill(0);
    tw[0] = 1;
    tw[1] = 1;
    tw[44] = 1;
    tw[45] = 1;
    tw[46] = 5;
    for (let i = 0; i < 14; i++) {
      tw[i + 2] = pairWidths[0][i];
      tw[i + 16] = finder[i];
      tw[i + 30] = pairWidths[1][i];
    }
    // ISO/IEC 24724 6.2: 10X minimum height, also used as the default.
    return linear(DataBarLimited.symbology, runs(tw, false), 10);
  }

  /** Decode the element string (01) and GTIN-14. */
  static decode(input: DecodeInput): Decoded {
    return decodeDataBarLimited(input);
  }

  /** Find and decode the symbol in a grayscale image (see grayscale() for RGBA input). */
  static decodeImage(image: ImageView): Decoded {
    return decodeDataBarLimitedImage(image);
  }
}

/** GS1 mod-10 check digit of `digits` (weights 3 and 1 from the right). */
export function gs1CheckDigit(digits: readonly number[]): number {
  let sum = 0;
  for (let i = 0; i < digits.length; i++)
    sum += digits[digits.length - 1 - i] * (i % 2 === 0 ? 3 : 1);
  return (10 - (sum % 10)) % 10;
}

function parse(input: string): number {
  const t = input.trim();
  if (!/^[0-9]*$/.test(t))
    throw EncodeError.invalidInput("GS1 DataBar input must contain digits only");
  if (t.length === 14) {
    const d = Array.from(t, (c) => c.charCodeAt(0) - 48);
    if (gs1CheckDigit(d.slice(0, 13)) !== d[13])
      throw EncodeError.invalidInput("GS1 DataBar check digit mismatch");
  } else if (t.length !== 13) {
    throw EncodeError.invalidInput("GS1 DataBar input must be 13 or 14 digits");
  }
  // At most 10^13, exact in a double.
  return Number(t.slice(0, 13));
}
