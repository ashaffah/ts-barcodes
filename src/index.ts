/**
 * ts-barcodes — universal bar/QR code generation for TypeScript & JavaScript.
 *
 * Every encoder exposes a static `encode()` returning a {@link Barcode} with
 * `.data` (raw modules) and `.toSVG()`. Zero runtime dependencies.
 */

// Core types & rendering
export { Barcode } from "./common/barcode.js";
export { EncodeError } from "./common/types.js";
export type { BarcodeData, LinearBarcode, MatrixBarcode, EncodeErrorKind } from "./common/types.js";
export { DecodeError } from "./common/decode.js";
export type { Decoded, DecodeErrorKind, DecodeInput } from "./common/decode.js";
export { grayscale } from "./common/scan.js";
export type { ImageView } from "./common/scan.js";
export { toSVG } from "./common/render.js";
export type { SvgOptions } from "./common/render.js";

// EAN / UPC
export { Ean13 } from "./ean-upc/ean13.js";
export { Ean8 } from "./ean-upc/ean8.js";
export { UpcA } from "./ean-upc/upca.js";
export { UpcE } from "./ean-upc/upce.js";
export { Ean2, Ean5 } from "./ean-upc/addon.js";

// Linear
export { Code128 } from "./linear/code128.js";
export { Code39 } from "./linear/code39.js";
export { Code93 } from "./linear/code93.js";
export { Codabar } from "./linear/codabar.js";
export { Itf, Itf14 } from "./linear/itf.js";

// GS1
export { Gs1_128 } from "./gs1/gs1-128.js";
export {
  MAX_SEGMENTS,
  aiLength,
  fixedDataLength,
  parseElementString,
  parseParenthesized,
  writeElementString,
} from "./gs1/element-string.js";
export type { AiSegment } from "./gs1/element-string.js";
export { DataBar, DataBarLimited, DataBarStacked, DataBarStackedOmni } from "./gs1/databar.js";
export { DataBarExpanded, DataBarExpandedStacked } from "./gs1/databar-expanded.js";
export type { ExpandedStackedOptions } from "./gs1/databar-expanded.js";

// 2D
export { QrCode, Gs1QrCode, Ecc } from "./twod/qrcode.js";
export type { QrOptions } from "./twod/qrcode.js";
export { DataMatrix, Gs1DataMatrix } from "./twod/datamatrix.js";
export type { DataMatrixOptions, Shape as DataMatrixShape } from "./twod/datamatrix.js";
export { Pdf417 } from "./twod/pdf417.js";
export { Aztec, Gs1Aztec } from "./twod/aztec.js";

// Postal
export { Imb } from "./postal/imb.js";
export { Rm4scc } from "./postal/rm4scc.js";
