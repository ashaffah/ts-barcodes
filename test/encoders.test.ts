import { test } from "node:test";
import assert from "node:assert/strict";
import {
  Aztec,
  type Barcode,
  DataBarExpanded,
  DataBarLimited,
  DataBarStacked,
  DataMatrix,
  Ean2,
  Ean5,
  EncodeError,
  Gs1Aztec,
  Gs1DataMatrix,
  Gs1QrCode,
  Gs1_128,
  Itf14,
  Pdf417,
  UpcE,
} from "../src/index.js";

// Expected sizes come from the Rust barcodes 0.3.0 encoder for the same input.

const GS1 = "(01)12345678901231(17)291031(10)ABC123";

function size(bc: Barcode): [number, number] | number {
  return bc.data.kind === "linear" ? bc.data.bars.length : [bc.data.width, bc.data.height];
}

test("linear symbols have the Rust module count", () => {
  assert.equal(size(Gs1_128.encode(GS1)), 266);
  assert.equal(size(Ean5.encode("52495")), 47);
  assert.equal(size(Ean2.encode("12")), 20);
  assert.equal(size(UpcE.encode("0123456")), 51);
  assert.equal(size(DataBarLimited.encode("0123456789012")), 79);
  assert.equal(size(DataBarExpanded.encode(GS1)), 281);
});

test("matrix symbols have the Rust size", () => {
  assert.deepEqual(size(DataMatrix.encode("Hello DM", { shape: "rectangle" })), [32, 8]);
  assert.deepEqual(size(DataMatrix.encode("7".repeat(3116))), [144, 144]);
  assert.deepEqual(size(Gs1DataMatrix.encode(GS1)), [20, 20]);
  assert.deepEqual(size(Aztec.encode("x".repeat(2000))), [151, 151]);
  assert.deepEqual(size(Gs1Aztec.encode(GS1)), [23, 23]);
  assert.deepEqual(size(Gs1QrCode.encode(GS1)), [25, 25]);
  assert.deepEqual(size(Pdf417.encode("1".repeat(2400))), [562, 93]);
  assert.deepEqual(size(Itf14.encode("1234567890123")), [165, 60]);
  assert.deepEqual(size(DataBarStacked.encode("0123456789012")), [50, 13]);
});

test("capacity limits throw DataTooLong", () => {
  const tooLong = (e: unknown) => e instanceof EncodeError && e.kind === "DataTooLong";
  assert.throws(() => DataMatrix.encode("7".repeat(3117)), tooLong);
  assert.throws(() => Aztec.encode("x".repeat(4157)), tooLong);
  assert.throws(() => Pdf417.encode("ab".repeat(2000)), tooLong);
});

test("GS1 2D encoders validate AIs", () => {
  const kind = (k: string) => (e: unknown) => e instanceof EncodeError && e.kind === k;
  for (const enc of [Gs1DataMatrix, Gs1Aztec, Gs1QrCode]) {
    assert.throws(() => enc.encode("(05)123"), kind("InvalidInput"));
    assert.throws(() => enc.encode("(01)123"), kind("InvalidInput"));
    assert.throws(() => enc.encode("(10)ABé"), kind("InvalidCharacter"));
  }
});
