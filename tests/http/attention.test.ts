import assert from "node:assert/strict";
import { once } from "node:events";
import { test, type TestContext } from "node:test";
import { AesGcmCursorCodec } from "../../src/infrastructure/cursor/aes-gcm-cursor-codec.js";
import { createApp } from "../../src/app.js";
import type { AttentionOperation } from "../../src/domain/attention-operation.js";
import type { VerifiedSession } from "../../src/identity/identity-port.js";
import type { IdentityResult } from "../../src/identity/identity-port.js";
import { MemoryAttentionStore } from "../support/memory-attention-store.js";

const visitId = "7fdc62ec-35c1-4b79-9a1d-1ed036dff9c2";
const operationId = "6fdc62ec-35c1-4b79-9a1d-1ed036dff9c1";
const session: VerifiedSession = {
  subject: "subject-test",
  installationId: "installation-test",
  activeSiteId: "site-test",
};
const operation: AttentionOperation = {
  schemaVersion: "1.0",
  operationId,
  visitId,
  episodeId: "episode-test",
  eventType: "AP_EVENT_TEST",
  capturedAt: "2026-01-02T03:04:05.000Z",
  baseServerVersion: null,
  resourceVersions: { ruleSetId: "rules-test", contentBundleId: null },
  protectedPayload: { profile: "test", mediaType: "application/octet-stream", encoding: "base64", value: "AQID" },
  protectedSnapshot: { profile: "test", mediaType: "application/octet-stream", encoding: "base64", value: "BAUG" },
  protectedSummary: { profile: "test", mediaType: "application/octet-stream", encoding: "base64", value: "BwgJ" },
};
const headers = { Authorization: "Bearer token-test", "X-API-Key": "key-test" };

async function start(t: TestContext, overrides: {
  readonly session?: VerifiedSession;
  readonly identityConfigured?: boolean;
  readonly activeVisitsPageSize?: number;
  readonly maxOperationBytes?: number;
  readonly cursorEnabled?: boolean;
  readonly identityResult?: IdentityResult;
} = {}) {
  const store = new MemoryAttentionStore();
  let currentSession = overrides.session ?? session;
  const identity = {
    validateSession: async () => overrides.identityResult ?? ({ kind: "verified", session: currentSession } as const),
  };
  const app = createApp({
    identity,
    validationTimeoutMs: 1000,
    attention: {
      identity,
      store,
      cursors: overrides.cursorEnabled === false ? null : new AesGcmCursorCodec(Buffer.alloc(32, 7)),
      validationTimeoutMs: 1000,
      maxOperationBytes: overrides.maxOperationBytes ?? 1024 * 1024,
      activeVisitsPageSize: overrides.activeVisitsPageSize ?? 10,
      identityConfigured: overrides.identityConfigured ?? true,
    },
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return {
    store,
    setSession: (value: VerifiedSession) => { currentSession = value; },
    request: (path: string, init: RequestInit = {}) =>
      fetch(`http://127.0.0.1:${address.port}${path}`, {
        ...init,
        headers: { ...headers, ...init.headers },
      }),
  };
}

test("persists operation and returns the identical receipt after a byte-identical retry", async (t) => {
  const { request } = await start(t);
  const body = JSON.stringify(operation);
  const first = await request("/ap/sync/operations", { method: "POST", headers: { "Content-Type": "application/json" }, body });
  const second = await request("/ap/sync/operations", { method: "POST", headers: { "Content-Type": "application/json" }, body });
  assert.equal(first.status, 200);
  assert.deepEqual(await second.json(), await first.json());
  assert.equal(first.headers.get("cache-control"), "no-store");
  assert.ok(first.headers.get("x-request-id"));
});

test("returns conflict when an operation identifier is reused with different bytes", async (t) => {
  const { request } = await start(t);
  const changed = { ...operation, eventType: "AP_EVENT_OTHER" };
  const send = (value: unknown) => request("/ap/sync/operations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(value),
  });
  await send(operation);
  const response = await request("/ap/sync/operations", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Correlation-ID": "a1dc62ec-35c1-4b79-9a1d-1ed036dff9c6" },
    body: JSON.stringify(changed),
  });
  assert.equal(response.status, 409);
  const conflictBody = await response.json();
  assert.equal(conflictBody.code, "OPERATION_ID_REUSED");
  assert.equal(conflictBody.data.correlationId, "a1dc62ec-35c1-4b79-9a1d-1ed036dff9c6");
});

test("keeps identity and resource failures closed", async (t) => {
  const { request } = await start(t);
  const unauthenticated = await request("/ap/visits/active?siteId=site-test", { headers: { Authorization: "", "X-API-Key": "" } });
  assert.equal(unauthenticated.status, 401);
  const hiddenVisit = await request("/ap/visits/7fdc62ec-35c1-4b79-9a1d-1ed036dff999/snapshot?siteId=site-test");
  assert.equal(hiddenVisit.status, 404);
});

test("returns only the authenticated user's visits and hides another user's data", async (t) => {
  const { request, setSession } = await start(t);
  const saved = await request("/ap/sync/operations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(operation),
  });
  assert.equal(saved.status, 200);
  const list = await request("/ap/visits/active?siteId=site-test");
  assert.equal(list.status, 200);
  const listing = await list.json();
  assert.equal(listing.data.items[0].visitId, visitId);
  assert.deepEqual(listing.data.items[0].protectedSummary, operation.protectedSummary);
  const snapshot = await request(`/ap/visits/${visitId}/snapshot?siteId=site-test`);
  assert.equal(snapshot.status, 200);
  assert.deepEqual((await snapshot.json()).data.protectedSnapshot, operation.protectedSnapshot);

  setSession({ ...session, subject: "another-user" });
  const otherList = await request("/ap/visits/active?siteId=site-test");
  assert.equal(otherList.status, 200);
  assert.deepEqual((await otherList.json()).data.items, []);
  const otherSnapshot = await request(`/ap/visits/${visitId}/snapshot?siteId=site-test`);
  assert.equal(otherSnapshot.status, 404);
  const attemptToUpdate = await request("/ap/sync/operations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...operation, operationId: "afd262ec-35c1-4b79-9a1d-1ed036dff9c5", baseServerVersion: "1" }),
  });
  assert.equal(attemptToUpdate.status, 404);
});

test("binds paginated active-visit cursors to the account and selected site context", async (t) => {
  const secondVisit = "8fdc62ec-35c1-4b79-9a1d-1ed036dff9c3";
  const secondOperationId = "8fdc62ec-35c1-4b79-9a1d-1ed036dff9c4";
  const scopedSession: VerifiedSession = { ...session };
  const { request } = await start(t, { session: scopedSession, activeVisitsPageSize: 1 });
  await request("/ap/sync/operations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(operation),
  });
  await request("/ap/sync/operations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...operation, operationId: secondOperationId, visitId: secondVisit }),
  });
  const firstPage = await request("/ap/visits/active?siteId=site-test");
  const page = await firstPage.json();
  assert.equal(page.data.items.length, 1);
  assert.equal(typeof page.data.nextCursor, "string");
  const secondPage = await request(`/ap/visits/active?siteId=site-test&cursor=${encodeURIComponent(page.data.nextCursor)}`);
  const next = await secondPage.json();
  assert.equal(next.data.items.length, 1);
  assert.notEqual(next.data.items[0].visitId, page.data.items[0].visitId);

  const differentSiteContext: VerifiedSession = {
    ...scopedSession,
    activeSiteId: "another-site",
  };
  const { request: requestInOtherContext } = await start(t, { session: differentSiteContext });
  const replay = await requestInOtherContext(`/ap/visits/active?siteId=another-site&cursor=${encodeURIComponent(page.data.nextCursor)}`);
  assert.equal(replay.status, 400);
});

test("returns a version conflict without changing the pending operation", async (t) => {
  const { request } = await start(t);
  const send = (value: AttentionOperation) => request("/ap/sync/operations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(value),
  });
  await send(operation);
  const stale: AttentionOperation = {
    ...operation,
    operationId: "9fdc62ec-35c1-4b79-9a1d-1ed036dff9c5",
    baseServerVersion: null,
  };
  const response = await send(stale);
  assert.equal(response.status, 409);
  assert.equal((await response.json()).code, "VERSION_CONFLICT");
});

test("requires the homologated identity adapter for readiness", async (t) => {
  const { request } = await start(t, { identityConfigured: false });
  const response = await request("/health/ready");
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { status: "NOT_READY" });
});

test("serves live/readiness probes only when all configured dependencies are ready", async (t) => {
  const { request } = await start(t);
  assert.equal((await request("/health/live")).status, 200);
  assert.equal((await request("/health/ready")).status, 200);
  const withoutCursor = await start(t, { cursorEnabled: false });
  assert.equal((await withoutCursor.request("/health/ready")).status, 503);
});

test("maps malformed, missing-byte and oversized operation requests to safe 400 responses", async (t) => {
  const { request } = await start(t);
  const withoutJsonParser = await request("/ap/sync/operations", {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: JSON.stringify(operation),
  });
  assert.equal(withoutJsonParser.status, 400);

  const malformed = await request("/ap/sync/operations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...operation, extra: "fixture" }),
  });
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.json()).code, "INVALID_ENVELOPE");

  const protectedPayloadError = await request("/ap/sync/operations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...operation, protectedPayload: { ...operation.protectedPayload, value: "bad!" } }),
  });
  assert.equal((await protectedPayloadError.json()).code, "INVALID_PROTECTED_PAYLOAD");

  const smallLimit = await start(t, { maxOperationBytes: 64 });
  const oversized = await smallLimit.request("/ap/sync/operations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(operation),
  });
  assert.equal(oversized.status, 400);
  assert.ok(oversized.headers.get("x-request-id"));
});

test("maps authorization outcomes and malformed query parameters without exposing visit data", async (t) => {
  const noApiKey = await start(t);
  assert.equal((await noApiKey.request("/ap/visits/active?siteId=site-test", {
    headers: { "X-API-Key": "" },
  })).status, 403);

  for (const [kind, status] of [
    ["unauthenticated", 401],
    ["forbidden", 403],
    ["installation-revoked", 403],
    ["unavailable", 503],
  ] as const) {
    const configured = await start(t, { identityResult: { kind } });
    const response = await configured.request("/ap/visits/active?siteId=site-test");
    assert.equal(response.status, status);
  }

  const { request } = await start(t);
  assert.equal((await request("/ap/visits/active?siteId=")).status, 400);
  assert.equal((await request("/ap/visits/active?siteId=site-test&cursor=a&cursor=b")).status, 400);
  assert.equal((await request("/ap/visits/active?siteId=site-test&cursor=" + "x".repeat(1025))).status, 400);
  assert.equal((await request("/ap/visits/not-a-uuid/snapshot?siteId=site-test")).status, 400);
  const noCursorKey = await start(t, { cursorEnabled: false });
  assert.equal((await noCursorKey.request("/ap/visits/active?siteId=site-test")).status, 503);
});

test("allows authenticated users to write features and rejects unsupported versions", async (t) => {
  const app = await start(t);
  const send = (requester: typeof app.request, value: AttentionOperation) => requester("/ap/sync/operations", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Correlation-ID": "bad-correlation" },
    body: JSON.stringify(value),
  });
  assert.equal((await send(app.request, operation)).status, 200);

  const invalidVersion = await send(app.request, { ...operation, baseServerVersion: "not-decimal" });
  assert.equal(invalidVersion.status, 422);
});


test("preserves clinical boolean true/false and list values in the opaque snapshot round trip", async (t) => {
  const { request } = await start(t);
  // Encoding fixture only; the runtime keeps its configured protection profile.
  const capture = {
    embarazo_gemelar: false,
    cesarea_previa: false,
    sin_pulsioximetro: true,
    peso_no_disponible: false,
    talla_no_disponible: true,
    sangrado_tamizaje: false,
    prolapso_tamizaje: false,
    presentacion: "Cefálica",
    membranas: "Íntegras",
  };
  const payload = {
    ...operation.protectedSnapshot,
    value: Buffer.from(JSON.stringify(capture), "utf8").toString("base64"),
  };
  const stored = await request("/ap/sync/operations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...operation, protectedSnapshot: payload }),
  });
  assert.equal(stored.status, 200);
  const response = await request(`/ap/visits/${visitId}/snapshot?siteId=site-test`);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual(result.data.protectedSnapshot, payload);
  const restored = JSON.parse(Buffer.from(result.data.protectedSnapshot.value, "base64").toString("utf8"));
  assert.deepEqual(restored, capture);
  for (const key of Object.keys(capture)) {
    if (typeof capture[key as keyof typeof capture] === "boolean") assert.equal(typeof restored[key as keyof typeof capture], "boolean");
  }
});
