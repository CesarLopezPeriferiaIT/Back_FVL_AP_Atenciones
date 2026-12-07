import assert from "node:assert/strict";
import { test } from "node:test";
import {
  validateAttentionOperation,
} from "../../src/contracts/attention-operation.js";
import type { AttentionOperation } from "../../src/domain/attention-operation.js";

const opaque = {
  profile: "profile-test",
  mediaType: "application/octet-stream",
  encoding: "base64" as const,
  value: "AQID",
};

const operation: AttentionOperation = {
  schemaVersion: "1.0",
  operationId: "6fdc62ec-35c1-4b79-9a1d-1ed036dff9c1",
  visitId: "7fdc62ec-35c1-4b79-9a1d-1ed036dff9c2",
  episodeId: "episode-test",
  eventType: "AP_EVENT_TEST",
  capturedAt: "2026-01-02T03:04:05.000Z",
  baseServerVersion: null,
  resourceVersions: { ruleSetId: "rules-test", contentBundleId: null },
  protectedPayload: opaque,
  protectedSnapshot: opaque,
  protectedSummary: opaque,
};

test("accepts a structurally valid operation with opaque base64 payloads", () => {
  assert.deepEqual(validateAttentionOperation(operation), {
    valid: true,
    value: operation,
  });
});

test("rejects undeclared fields and malformed identifiers", () => {
  assert.equal(
    validateAttentionOperation({ ...operation, patientName: "fixture" }).valid,
    false,
  );
  assert.equal(
    validateAttentionOperation({ ...operation, operationId: "not-a-uuid" }).valid,
    false,
  );
});

test("rejects malformed dates and noncanonical protected data", () => {
  assert.equal(
    validateAttentionOperation({ ...operation, capturedAt: "not-a-date" }).valid,
    false,
  );
  assert.equal(
    validateAttentionOperation({
      ...operation,
      protectedPayload: { ...opaque, value: "A===" },
    }).valid,
    false,
  );
});
