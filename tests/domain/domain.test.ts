import assert from "node:assert/strict";
import { test } from "node:test";
import { parseProtectedPayload, serializeProtectedPayload } from "../../src/domain/protected-payload.js";
import { nextVersion, parseVersion } from "../../src/domain/version.js";

test("accepts and increments supported decimal server versions", () => {
  assert.equal(parseVersion(null), null);
  assert.equal(parseVersion("0"), 0n);
  assert.equal(nextVersion(null), "1");
  assert.equal(nextVersion(9n), "10");
  assert.equal(parseVersion("-1"), null);
  assert.equal(parseVersion("01"), null);
  assert.equal(parseVersion("9223372036854775808"), null);
});

test("round-trips opaque payload metadata and rejects extra stored fields", () => {
  const payload = {
    profile: "test-profile",
    mediaType: "application/octet-stream",
    encoding: "base64" as const,
    keyId: null,
    value: "AQID",
  };
  assert.deepEqual(parseProtectedPayload(serializeProtectedPayload(payload)), payload);
  assert.equal(parseProtectedPayload('{"profile":"x","extra":"value"}'), null);
  assert.equal(parseProtectedPayload("not-json"), null);
});
