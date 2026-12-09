# Changelog

## [0.2.1] - 2026-12-09

### Fixed

- QR Code image decoding reads symbols whose logo hides more modules than error
  correction repairs, when the logo's ink still covers part of those modules
  (QR styling tools that hide the dots under the logo make these). When the data
  of the best located symbol has too many errors at the module centres, it is
  sampled again at 8 positions a quarter module off-centre. Reed-Solomon still
  checks each result. Symbols that read at the centres are not affected. Same
  change as in the Rust crate `barcodes`.

## [0.2.0] - 2026-12-03

A port of the Rust crate `barcodes` 0.3.0: its new encoders, its decoders and
its fixes.

### Breaking

- UPC-E: 7-digit input is now the number system (0 or 1) followed by the 6
  digits, as in Zint and ZXing. It used to be the 6 digits followed by the check
  digit. Input whose 6 digits are not the zero-suppressed form of a UPC-A number
  (for example `541009`) is now rejected.
- GS1-128 validates AIs like the GS1 2D encoders: an unknown AI, or
  predefined-length data of the wrong length, throws `InvalidInput`; data
  outside printable ASCII throws `InvalidCharacter`.
- Code 128 throws `InvalidCharacter` for characters above 127 (it threw
  `InvalidInput`).

### Added

- GS1 element strings: `parseElementString` (raw form from a scanner, GS after
  variable-length AIs, one extra GS tolerated as GS1 General Specifications
  7.8.6.3 requires), `writeElementString`, `parseParenthesized`, `aiLength`,
  `fixedDataLength`, `AiSegment` and `MAX_SEGMENTS`.
- `Gs1DataMatrix`, `Gs1QrCode` and `Gs1Aztec`. Like `Gs1_128`, which gains
  `encodeSegments` too, they take parenthesized input through `encode()` or
  segments through `encodeSegments()`.
- `DataBarStacked`, `DataBarStackedOmni`, `DataBarLimited`, `DataBarExpanded`
  and `DataBarExpandedStacked` (1 to 11 columns per row, option `columns`).
- `Itf14`, returned as a matrix with the bearer bar box and 10-module quiet
  zones.
- `Ean2` and `Ean5` add-on symbols.
- Data Matrix in every ECC 200 size: square up to 144×144 and the six
  rectangular sizes (option `shape`). 144×144 symbols use the rotated error
  correction block layout that Zint writes.
- Aztec Code up to 32 full-range layers (151×151); it stopped at 12 layers.
- PDF417 chooses text, numeric and byte compaction automatically, as ZXing
  does, so text and digits give smaller symbols.
- Decoders: every encoder class has a static `decode()`, which reads a symbol
  back from its modules and returns its bytes, text and AIM symbology
  identifier. QR Code, Data Matrix, Aztec Code and PDF417 correct errors with
  Reed-Solomon. `DecodeError` reports failures.
- Image decoding: every encoder class has a static `decodeImage()`, which
  reads a symbol from an 8-bit grayscale image (`ImageView`); `grayscale()`
  converts RGBA pixels such as a canvas `ImageData`. QR Code, Data Matrix and
  Aztec Code are found at any angle and with moderate perspective; linear
  symbols on image rows and columns; PDF417, the postal symbols and stacked
  DataBar near any quarter turn.
- `npm test` (node:test through tsx).

### Changed

The same input can give a different symbol than in 0.1.x. Each encoder's
output was compared module for module with the Rust crate 0.3.0 on random
inputs and was the same.

- Code 128 switches between subsets A, B and C for the shortest symbol. Text
  mixing control characters and lower case is now accepted. GS1-128 uses the
  same encoder, so digits are packed in subset C.
- PDF417 symbols are smaller for text and digits (see Added).
- Linear symbols in SVG have an 11-module quiet zone by default
  (`linearQuiet` = 11 × `barWidth` pixels; it was 20 pixels).

### Fixed

- Linear SVG bars were half their height: `height` was drawn as pixels while a
  module is `barWidth` pixels wide. Bars are now `height` modules high.
- Codabar stored the B and C start/stop patterns swapped, so symbols documented
  as A...B were A...C.
- Data Matrix encodes bytes 128 to 255 with Upper Shift. Before, non-ASCII text
  was encoded wrongly.
- Code 128 encoded DEL (0x7F) with the subset A value for US (0x1F); DEL now
  uses subset B.
- GS1-128 no longer inserts an FNC1 after the predefined-length AIs 31nn to
  36nn and 41n.
