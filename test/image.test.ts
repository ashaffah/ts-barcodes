import { test } from "node:test";
import assert from "node:assert/strict";
import * as lib from "../src/index.js";
import { type Barcode, type Decoded, type ImageView } from "../src/index.js";

// Symbols drawn at `scale` pixels per module with a light quiet zone stand in
// for scans. Expected data is what the module decoders return (see
// decode.test.ts).

const GS1 = "(01)12345678901231(10)ABC123";
const GS1_TEXT = "011234567890123110ABC123";

interface Codec {
  encode(input: string): Barcode;
  decodeImage(image: ImageView): Decoded;
}

/** Draws `bc` dark on light, optionally turned a quarter turn clockwise. */
function render(bc: Barcode, scale = 3, quiet = 12, turned = false): ImageView {
  const rows =
    bc.data.kind === "linear"
      ? Array.from({ length: 30 }, () => (bc.data as lib.LinearBarcode).bars)
      : bc.data.modules;
  const h = rows.length;
  const w = rows[0].length;
  const pw = (w + 2 * quiet) * scale;
  const ph = (h + 2 * quiet) * scale;
  const data = new Uint8Array(pw * ph).fill(255);
  for (let y = 0; y < ph; y++) {
    for (let x = 0; x < pw; x++) {
      const my = Math.floor(y / scale) - quiet;
      const mx = Math.floor(x / scale) - quiet;
      if (my >= 0 && my < h && mx >= 0 && mx < w && rows[my][mx]) data[y * pw + x] = 0;
    }
  }
  if (!turned) return { data, width: pw, height: ph };
  const out = new Uint8Array(pw * ph);
  for (let y = 0; y < ph; y++)
    for (let x = 0; x < pw; x++) out[x * ph + (ph - 1 - y)] = data[y * pw + x];
  return { data: out, width: ph, height: pw };
}

const cases: [string, string, string][] = [
  ["Ean13", "5901234123457", "5901234123457"],
  ["Ean8", "96385074", "96385074"],
  ["UpcA", "036000291452", "036000291452"],
  ["UpcE", "0123456", "01234565"],
  ["Ean5", "52495", "52495"],
  ["Code128", "Hello, World!", "Hello, World!"],
  ["Gs1_128", GS1, GS1_TEXT],
  ["Code39", "CODE 39", "CODE 39"],
  ["Code93", "CODE-93", "CODE-93"],
  ["Codabar", "40156", "A40156B"],
  ["Itf", "12345678", "12345678"],
  ["Itf14", "1234567890123", "12345678901231"],
  ["DataBar", "0123456789012", "0101234567890128"],
  ["DataBarStacked", "0123456789012", "0101234567890128"],
  ["DataBarLimited", "0123456789012", "0101234567890128"],
  ["DataBarExpanded", GS1, GS1_TEXT],
  ["Imb", "01234567094987654321-01234567891", "01234567094987654321-01234567891"],
  ["Rm4scc", "SN34RD1A", "SN34RD1A"],
  ["QrCode", "https://example.com", "https://example.com"],
  ["Gs1DataMatrix", GS1, GS1_TEXT],
  ["Aztec", "AZTEC", "AZTEC"],
  ["Pdf417", "PDF417 test", "PDF417 test"],
];

for (const [name, input, text] of cases) {
  test(`${name} reads its own render`, () => {
    const codec = (lib as unknown as Record<string, Codec>)[name];
    assert.equal(codec.decodeImage(render(codec.encode(input))).text, text);
  });
}

for (const name of ["QrCode", "DataMatrix", "Aztec", "Pdf417"]) {
  test(`${name} reads a render turned a quarter turn`, () => {
    const codec = (lib as unknown as Record<string, Codec>)[name];
    const image = render(codec.encode("quarter turn 123"), 3, 12, true);
    assert.equal(codec.decodeImage(image).text, "quarter turn 123");
  });
}

test("grayscale converts RGBA pixels", () => {
  const img = lib.grayscale([255, 255, 255, 255, 0, 0, 0, 255, 255, 0, 0, 255], 3, 1);
  assert.deepEqual(Array.from(img.data), [255, 0, 54]);
});

test("an image without a symbol throws NotFound", () => {
  const blank = { data: new Uint8Array(100 * 100).fill(200), width: 100, height: 100 };
  assert.throws(
    () => lib.QrCode.decodeImage(blank),
    (e: unknown) => e instanceof lib.DecodeError && e.kind === "NotFound",
  );
});
