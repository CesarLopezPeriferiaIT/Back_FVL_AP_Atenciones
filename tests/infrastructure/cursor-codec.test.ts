import assert from "node:assert/strict";
import { test } from "node:test";
import { AesGcmCursorCodec, createCursorCodec } from "../../src/infrastructure/cursor/aes-gcm-cursor-codec.js";

const position = {
  updatedAt: "2026-01-02T03:04:05.123Z",
  visitId: "7fdc62ec-35c1-4b79-9a1d-1ed036dff9c2",
};

test("encrypts cursor state and binds decryption to its access scope", () => {
  const codec = new AesGcmCursorCodec(Buffer.alloc(32, 4));
  const token = codec.encode(position, "scope-a");
  assert.ok(!token.includes(position.visitId));
  assert.deepEqual(codec.decode(token, "scope-a"), position);
  assert.equal(codec.decode(token, "scope-b"), null);
  assert.equal(codec.decode(`${token.slice(0, -2)}aa`, "scope-a"), null);
});

test("rejects missing, malformed and non-256-bit cursor keys", () => {
  assert.equal(createCursorCodec(undefined), null);
  assert.equal(createCursorCodec("not-base64"), null);
  assert.equal(createCursorCodec(Buffer.alloc(31).toString("base64")), null);
});
