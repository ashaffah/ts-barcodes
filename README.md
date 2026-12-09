# @ashaffah/barcodes

A universal bar/QR code library for TypeScript and JavaScript: encoders and
decoders for 28 symbologies, GS1 variants included. Zero runtime dependencies,
works in the browser, Node and Deno. A port of the Rust
[`barcodes`](https://crates.io/crates/barcodes) crate 0.3.1.

## Features

- Linear, 2D and postal symbologies, with GS1-128, GS1 DataBar, GS1 QR Code,
  GS1 DataMatrix and GS1 Aztec Code
- Decoders for every symbology, from module data or from grayscale images
- GS1 element strings: parse and write, with or without parentheses
- SVG output built in (`toSVG()`); raw module data for custom rendering
- ESM + CJS, fully typed
- Zero runtime dependencies

## Install

```sh
npm install @ashaffah/barcodes
```

## Usage

Every encoder exposes a static `encode()` that returns a `Barcode`:

```ts
import { Ean13, QrCode } from "@ashaffah/barcodes";

// Linear
const ean = Ean13.encode("5901234123457");
const svg = ean.toSVG(); // -> "<svg ...>...</svg>"
console.log(ean.data.kind); // "linear"

// QR (auto numeric/alphanumeric/byte selection)
const qr = QrCode.encode("https://example.com");
console.log(qr.data.kind); // "matrix"
```

### CommonJS

The package ships both an ESM build (`import`) and a CommonJS build (`require`),
each with its own type declarations.

```js
const { Ean13, QrCode } = require("@ashaffah/barcodes");

const svg = QrCode.encode("https://example.com").toSVG();
console.log(Ean13.encode("5901234123457").data.kind); // "linear"
```

### Raw modules

`Barcode.data` is a discriminated union you can render however you like:

```ts
const qr = QrCode.encode("HELLO");
if (qr.data.kind === "matrix") {
  const { modules, width, height } = qr.data; // modules[y][x] === true → dark
}

const bc = Ean13.encode("5901234123457");
if (bc.data.kind === "linear") {
  const { bars, height } = bc.data; // bars[i] === true → dark bar
}
```

Stacked DataBar, ITF-14 (with its bearer bars) and the postal symbols return a
matrix.

### SVG options

```ts
ean.toSVG({ moduleSize: 6, foreground: "#111", background: "#fff", linearQuiet: 20 });
```

`linearQuiet` (in pixels) defaults to 11 modules, 11 × `barWidth`, on every side of a
linear symbol.

### QR options

`QrCode.encode()` uses sensible defaults (ECC Medium, automatic version and
mask). For control, pass options or use the native API:

```ts
import { QrCode, Ecc } from "@ashaffah/barcodes";

QrCode.encode("payload", { ecl: Ecc.HIGH, minVersion: 5, mask: 3 });

// Native API with getModule():
const q = QrCode.encodeText("payload", { ecl: Ecc.QUARTILE });
q.getModule(0, 0); // boolean
q.version; // 1..40
```

### Data Matrix and DataBar Expanded Stacked options

```ts
import { DataMatrix, DataBarExpandedStacked } from "@ashaffah/barcodes";

DataMatrix.encode("Hello DM"); // smallest square symbol (the default)
DataMatrix.encode("Hello DM", { shape: "rectangle" }); // 8×18 to 16×48
DataMatrix.encode("Hello DM", { shape: "any" }); // the smaller of the two

DataBarExpandedStacked.encode("(01)12345678901231(10)ABC123", { columns: 3 }); // 1 to 11, default 2
```

Data Matrix covers every ECC 200 size up to 144×144. Bytes above 127 (UTF-8
text) are written with Upper Shift, without an ECI, as are the bytes of QR
Code, Aztec Code and PDF417.

## GS1

The GS1 encoders take parenthesized input such as
`"(01)12345678901231(10)ABC123"`, or AI segments through `encodeSegments()`.
Each AI must be known, predefined-length AIs must have exactly their data
length, and data must be printable ASCII.

```ts
import { Gs1_128, Gs1DataMatrix, Gs1QrCode, Gs1Aztec } from "@ashaffah/barcodes";

Gs1_128.encode("(01)12345678901231(17)291031(10)ABC123");
Gs1DataMatrix.encode("(01)12345678901231(10)ABC123");
Gs1QrCode.encode("(01)12345678901231(10)ABC123");
Gs1Aztec.encode("(01)12345678901231(10)ABC123");
```

### Element strings

A scanner delivers GS1 data as a raw element string: AIs without parentheses
and a GS character (`\x1d`) after each variable-length AI except the last.

```ts
import { parseElementString, writeElementString, Gs1DataMatrix } from "@ashaffah/barcodes";

const segments = parseElementString("011234567890123110ABC123\x1d21SN1");
// [{ ai: "01", data: "12345678901231" }, { ai: "10", data: "ABC123" }, { ai: "21", data: "SN1" }]

writeElementString(segments); // "011234567890123110ABC123\x1d21SN1"
Gs1DataMatrix.encodeSegments(segments);
```

`parseParenthesized()` reads the `(01)...(10)...` form, and `aiLength()` and
`fixedDataLength()` look up the AI tables (GS1 Barcode Syntax Dictionary).

## Decoding

Every encoder class also has a static `decode()`, which reads a symbol back
from its modules (a `Barcode`, or its `data`):

```ts
import { Gs1DataMatrix } from "@ashaffah/barcodes";

const symbol = Gs1DataMatrix.encode("(01)12345678901231(10)ABC123");
const decoded = Gs1DataMatrix.decode(symbol);
decoded.identifier; // "]d2"
decoded.text; // "011234567890123110ABC123"
decoded.bytes; // Uint8Array of the same data
```

The result carries the AIM symbology identifier (ISO/IEC 15424), such as `]E0`
for EAN-13 or `]d2` for GS1 DataMatrix. GS1 data uses GS (`\x1d`) as the
separator, so `parseElementString(decoded.text)` splits it. QR Code, Data
Matrix, Aztec Code and PDF417 correct damaged codewords with Reed-Solomon.
Data after an ECI is returned as raw bytes; `text` reads the bytes as UTF-8.

### From images

`decodeImage()` reads a symbol from an 8-bit grayscale image. `grayscale()`
converts RGBA pixels, such as a canvas `ImageData`:

```ts
import { Ean13, QrCode, grayscale } from "@ashaffah/barcodes";

const ctx = canvas.getContext("2d")!;
const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
const image = grayscale(data, width, height);

QrCode.decodeImage(image).text;
Ean13.decodeImage(image).text;

// Grayscale pixels you already have: one byte per pixel, row by row.
QrCode.decodeImage({ data: pixels, width, height });
```

The symbol can be anywhere in the image, dark on light or light on dark, with
uneven lighting. One symbol is decoded per call; `DecodeError` with kind
`"NotFound"` means none was found. How each kind of symbol is found is listed
in the table below.

The image decoders follow the Rust crate step by step, but compute in double
precision where the Rust crate uses single precision, so on a borderline image
the two can differ. On the 2,362 test images used for this port (renders and
photo-like scenes), the results were the same except for two photos that this
port read and the Rust crate did not.

## Supported symbologies

| Symbology                           | Class                    | Found in images             |
| ----------------------------------- | ------------------------ | --------------------------- |
| EAN-13                              | `Ean13`                  | rows and columns            |
| EAN-8                               | `Ean8`                   | rows and columns            |
| UPC-A                               | `UpcA`                   | rows and columns            |
| UPC-E                               | `UpcE`                   | rows and columns            |
| EAN-2 and EAN-5 add-ons             | `Ean2`, `Ean5`           | rows and columns            |
| Code 128 (A/B/C)                    | `Code128`                | rows and columns            |
| GS1-128                             | `Gs1_128`                | rows and columns            |
| Code 39                             | `Code39`                 | rows and columns            |
| Code 93                             | `Code93`                 | rows and columns            |
| Codabar                             | `Codabar`                | rows and columns            |
| ITF (Interleaved 2 of 5)            | `Itf`                    | rows and columns            |
| ITF-14                              | `Itf14`                  | rows and columns            |
| GS1 DataBar Omnidirectional         | `DataBar`                | rows and columns            |
| GS1 DataBar Stacked                 | `DataBarStacked`         | near any quarter turn       |
| GS1 DataBar Stacked Omnidirectional | `DataBarStackedOmni`     | near any quarter turn       |
| GS1 DataBar Limited                 | `DataBarLimited`         | rows and columns            |
| GS1 DataBar Expanded                | `DataBarExpanded`        | rows and columns            |
| GS1 DataBar Expanded Stacked        | `DataBarExpandedStacked` | near any quarter turn       |
| QR Code (Model 2)                   | `QrCode`                 | any angle, some perspective |
| GS1 QR Code                         | `Gs1QrCode`              | any angle, some perspective |
| Data Matrix (ECC 200)               | `DataMatrix`             | any angle, some perspective |
| GS1 DataMatrix                      | `Gs1DataMatrix`          | any angle, some perspective |
| Aztec Code                          | `Aztec`                  | any angle, some perspective |
| GS1 Aztec Code                      | `Gs1Aztec`               | any angle, some perspective |
| PDF417                              | `Pdf417`                 | near any quarter turn       |
| USPS Intelligent Mail (IMb)         | `Imb`                    | near any quarter turn, ±6°  |
| Royal Mail RM4SCC                   | `Rm4scc`                 | near any quarter turn, ±6°  |

Linear symbols are read along image rows and columns; a long symbol tilted by
more than a few degrees is not crossed whole by any row. Stacked DataBar is
read on a plain background.

Each encoder and decoder was compared with the Rust crate 0.3.0 on random
inputs (encoders module for module, decoders on clean and damaged symbols, and
the Data Matrix, Aztec Code and PDF417 decoders also on zint symbols) and gave
the same result in every case. The Rust crate's
symbols are read back with ZXingReader; see its README for details.

## Input notes

- EAN/UPC: pass with or without the trailing check digit; it is computed and
  validated automatically.
- UPC-E: 6 digits (number system 0), 7 digits (the number system, 0 or 1, and
  the 6 digits) or 8 digits (with the check digit). Input that is not the
  zero-suppressed form of a UPC-A number is rejected.
- Codabar: `A`/`B` start/stop guards are added automatically; pass bare data.
  The decoder returns the data with its start and stop characters.
- DataBar Omnidirectional, Stacked and Limited: 13- or 14-digit GTIN. DataBar
  Expanded: parenthesized GS1 input.
- ITF-14: 13 or 14 digits.
- IMb: `Imb.encode("01234567094987654321-01234567891")` (20-digit tracker,
  optional `-` and a 0/5/9/11-digit routing code). Postal 4-state codes render
  as a 3-row matrix (ascender, tracker, descender).

## Errors

Encoders throw `EncodeError` (with a `.kind` of `"InvalidInput"`,
`"InvalidCharacter"` or `"DataTooLong"`) on invalid input. Decoders throw
`DecodeError` (`.kind` of `"NotFound"`, `"Checksum"`, `"Format"` or
`"TooManyErrors"`).

## License

MIT
