import { test } from "node:test";
import assert from "node:assert/strict";
import {
  EncodeError,
  MAX_SEGMENTS,
  aiLength,
  fixedDataLength,
  parseElementString,
  parseParenthesized,
  writeElementString,
} from "../src/index.js";

const err = (message: string) => (e: unknown) =>
  e instanceof EncodeError && e.kind === "InvalidInput" && e.message === message;

test("parses the example from the request", () => {
  const segs = parseElementString("90NIE-CONTOH\x1d10B-CONTOH\x1d1729103121CONTOH-I-0111");
  assert.deepEqual(segs, [
    { ai: "90", data: "NIE-CONTOH" },
    { ai: "10", data: "B-CONTOH" },
    { ai: "17", data: "291031" },
    { ai: "21", data: "CONTOH-I-0111" },
  ]);
});

test("round trips through write", () => {
  for (const input of [
    "011234567890123110ABC123\x1d21SN1",
    "0112345678901231991234",
    "10A\x1d1729103121B",
    "3103000123",
  ]) {
    assert.equal(writeElementString(parseElementString(input)), input);
  }
});

test("both forms parse to the same segments", () => {
  assert.deepEqual(
    parseParenthesized("(01)12345678901231(10)ABC123(17)291031"),
    parseElementString("011234567890123110ABC123\x1d17291031"),
  );
});

test("one extra GS after an element string is skipped", () => {
  assert.deepEqual(parseElementString("17291031\x1d"), [{ ai: "17", data: "291031" }]);
  assert.deepEqual(parseElementString("242123456\x1d"), [{ ai: "242", data: "123456" }]);
});

test("errors", () => {
  assert.throws(() => parseElementString("05123"), err("unknown AI"));
  assert.throws(() => parseElementString("10A\x1d99B\x1d14123456"), err("unknown AI"));
  assert.throws(
    () => parseElementString("0112345"),
    err("AI data is shorter than its fixed length"),
  );
  assert.throws(() => parseElementString("\x1d10A"), err("unexpected GS separator"));
  assert.throws(() => parseElementString("10A\x1d\x1d21B"), err("unexpected GS separator"));
  assert.throws(() => parseElementString("10\x1d21B"), err("AI has no data"));
  assert.throws(() => parseElementString("10"), err("AI has no data"));
  assert.throws(() => parseElementString(""), err("no valid AIs found in input"));
  assert.throws(() => parseElementString("AB12"), err("expected AI digits"));
  assert.throws(() => parseElementString("10A\x1d1"), err("truncated AI"));
  assert.throws(() => parseElementString("310"), err("truncated AI"));
  assert.throws(() => parseElementString("31A3000123"), err("AI must contain only digits"));
  const many = "10A\x1d".repeat(MAX_SEGMENTS) + "10A";
  assert.throws(
    () => parseElementString(many),
    (e: unknown) => e instanceof EncodeError && e.kind === "DataTooLong",
  );
});

test("AI tables", () => {
  assert.equal(aiLength(""), undefined);
  assert.equal(aiLength("9"), undefined);
  assert.equal(aiLength("90"), 2);
  assert.equal(aiLength("7003"), 4);
  assert.equal(aiLength("710"), 3);
  assert.equal(fixedDataLength("01"), 14);
  assert.equal(fixedDataLength("04"), 16);
  assert.equal(fixedDataLength("20"), 2);
  assert.equal(fixedDataLength("410"), 13);
  assert.equal(fixedDataLength("23"), undefined);
  assert.equal(fixedDataLength("422"), undefined);
});
