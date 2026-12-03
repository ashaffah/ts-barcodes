import { test } from "node:test";
import assert from "node:assert/strict";
import * as lib from "../src/index.js";
import { DecodeError, type Barcode, type Decoded } from "../src/index.js";

// Expected identifiers and data are what the Rust barcodes 0.3.0 decoder
// returns for the same symbols.

const GS1 = "(01)12345678901231(10)ABC123";
const GS1_TEXT = "011234567890123110ABC123";

interface Codec {
  encode(input: string): Barcode;
  decode(input: Barcode): Decoded;
}

const cases: [string, string, string, string][] = [
  ["Ean13", "5901234123457", "]E0", "5901234123457"],
  ["Ean8", "96385074", "]E4", "96385074"],
  ["UpcA", "036000291452", "]E0", "036000291452"],
  ["UpcE", "0123456", "]E0", "01234565"],
  ["Ean2", "12", "]E1", "12"],
  ["Ean5", "52495", "]E2", "52495"],
  ["Code128", "Hello, World!", "]C0", "Hello, World!"],
  ["Gs1_128", GS1, "]C1", GS1_TEXT],
  ["Code39", "CODE 39", "]A0", "CODE 39"],
  ["Code93", "CODE-93 $/+%", "]G0", "CODE-93 $/+%"],
  ["Codabar", "40156", "]F0", "A40156B"],
  ["Itf", "12345678", "]I0", "12345678"],
  ["Itf14", "1234567890123", "]I1", "12345678901231"],
  ["DataBar", "0123456789012", "]e0", "0101234567890128"],
  ["DataBarStacked", "0123456789012", "]e0", "0101234567890128"],
  ["DataBarStackedOmni", "0123456789012", "]e0", "0101234567890128"],
  ["DataBarLimited", "0123456789012", "]e0", "0101234567890128"],
  ["DataBarExpanded", GS1, "]e0", GS1_TEXT],
  ["DataBarExpandedStacked", GS1, "]e0", GS1_TEXT],
  ["Imb", "01234567094987654321-01234567891", "]X0", "01234567094987654321-01234567891"],
  ["Rm4scc", "SN34RD1A", "]X0", "SN34RD1A"],
  ["QrCode", "https://example.com", "]Q1", "https://example.com"],
  ["Gs1QrCode", GS1, "]Q3", GS1_TEXT],
  ["DataMatrix", "Café", "]d1", "Café"],
  ["Gs1DataMatrix", GS1, "]d2", GS1_TEXT],
  ["Aztec", "AZTEC", "]z0", "AZTEC"],
  ["Gs1Aztec", GS1, "]z1", GS1_TEXT],
  ["Pdf417", "PDF417 test 1234567890123", "]L2", "PDF417 test 1234567890123"],
];

for (const [name, input, identifier, text] of cases) {
  test(`${name} decodes what it encodes`, () => {
    const codec = (lib as unknown as Record<string, Codec>)[name];
    const d = codec.decode(codec.encode(input));
    assert.equal(d.identifier, identifier);
    assert.equal(d.text, text);
    assert.deepEqual(d.bytes, new TextEncoder().encode(text));
  });
}

test("GS1 decoders write separators as GS", () => {
  const d = lib.Gs1DataMatrix.decode(lib.Gs1DataMatrix.encode("(10)ABC(21)XYZ"));
  assert.equal(d.text, "10ABC\x1d21XYZ");
  assert.deepEqual(lib.parseElementString(d.text), [
    { ai: "10", data: "ABC" },
    { ai: "21", data: "XYZ" },
  ]);
});

test("a decoder rejects another symbology", () => {
  const kind = (k: string) => (e: unknown) => e instanceof DecodeError && e.kind === k;
  assert.throws(() => lib.Ean8.decode(lib.Ean13.encode("5901234123457")), kind("NotFound"));
  assert.throws(() => lib.Gs1_128.decode(lib.Code128.encode("ABC")), kind("NotFound"));
  assert.throws(() => lib.QrCode.decode(lib.Ean13.encode("5901234123457")), kind("NotFound"));
});

test("Reed-Solomon corrects damaged 2D symbols", () => {
  const qr = lib.QrCode.encode("error correction");
  if (qr.data.kind !== "matrix") throw new Error("matrix expected");
  const modules = qr.data.modules.map((row) => row.slice());
  for (const [x, y] of [
    [10, 10],
    [11, 12],
    [12, 14],
  ]) {
    modules[y][x] = !modules[y][x];
  }
  const d = lib.QrCode.decode({ ...qr.data, modules });
  assert.equal(d.text, "error correction");
});
