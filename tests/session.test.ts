import assert from "node:assert/strict";
import { once } from "node:events";
import { test, type TestContext } from "node:test";
import { createApp } from "../src/app.js";
import type {
  SessionDiagnostic,
  SessionRouteDeps,
} from "../src/http/session.routes.js";
import {
  hasValidSessionContext,
  resolveSessionContext,
} from "../src/identity/authorization-policy.js";
import {
  createTestIdentityProvider,
  testSession,
} from "./support/test-identity-provider.js";

const validHeaders = {
  Authorization: "Bearer token-prueba",
  "X-API-Key": "llave-prueba",
};

async function start(
  t: TestContext,
  overrides: Partial<SessionRouteDeps> = {},
) {
  const app = createApp({
    identity: createTestIdentityProvider(),
    validationTimeoutMs: 1000,
    ...overrides,
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(
    () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  );
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return (headers: HeadersInit) =>
    fetch(`http://127.0.0.1:${address.port}/ap/session`, { headers });
}

test("returns the verified scope and records only allowed diagnostic fields", async (t) => {
  const diagnostics: SessionDiagnostic[] = [];
  const request = await start(t, {
    recordDiagnostic: (event) => diagnostics.push(event),
  });
  const response = await request(validHeaders);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.ok(response.headers.get("x-request-id"));
  assert.deepEqual(await response.json(), {
    message: "Contexto AP disponible",
    error: false,
    code: "OK",
    data: resolveSessionContext(testSession),
  });
  const durationMs = diagnostics[0]?.durationMs;
  const identityDurationMs = diagnostics[0]?.identityDurationMs;
  assert.ok(durationMs !== undefined && durationMs >= 0);
  assert.ok(
    identityDurationMs !== undefined &&
      identityDurationMs >= 0 &&
      identityDurationMs <= durationMs,
  );
  assert.deepEqual(diagnostics, [
    {
      requestId: response.headers.get("x-request-id"),
      status: 200,
      code: "OK",
      route: "/ap/session",
      durationMs,
      identityDurationMs,
    },
  ]);
});

test("distinguishes absent or expired sessions, revocation and an invalid installation", async (t) => {
  const request = await start(t);
  const cases: [HeadersInit, number, string][] = [
    [{}, 401, "AUTH_REQUIRED"],
    [
      { ...validHeaders, Authorization: "Bearer token-vencido" },
      401,
      "AUTH_REQUIRED",
    ],
    [
      { ...validHeaders, "X-API-Key": "instalacion-revocada" },
      403,
      "INSTALLATION_KEY_REVOKED",
    ],
    [{ ...validHeaders, "X-API-Key": "otra-llave" }, 403, "FORBIDDEN"],
  ];
  for (const [headers, status, code] of cases) {
    const response = await request(headers);
    assert.equal(response.status, status);
    const payload = await response.json();
    assert.equal(payload.code, code);
    assert.equal(payload.data, null);
  }
});

test("returns the AP context for another operational site without a role/site grant", async (t) => {
  const identity = createTestIdentityProvider({
    ...testSession,
    activeSiteId: "otra-sede",
  });
  const request = await start(t, { identity });
  const response = await request(validHeaders);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).data.siteId, "otra-sede");
});

test("bounds the validator deadline and reports a retryable response", async (t) => {
  let receivedSignal: AbortSignal | undefined;
  const request = await start(t, {
    validationTimeoutMs: 15,
    identity: {
      validateSession: (_, signal) => {
        receivedSignal = signal;
        return new Promise(() => {});
      },
    },
  });
  const response = await request(validHeaders);
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, "SERVICE_UNAVAILABLE");
  assert.equal(receivedSignal?.aborted, true);
});

test("uses the same AP capabilities for every authenticated user and site context", () => {
  assert.equal(hasValidSessionContext(testSession, "sede-prueba"), true);
  assert.equal(hasValidSessionContext(testSession, "otra-sede"), true);
  assert.equal(hasValidSessionContext(testSession, " "), false);
  const current = resolveSessionContext(testSession);
  const otherSite = resolveSessionContext({ ...testSession, activeSiteId: "otra-sede" });
  assert.ok(current && otherSite);
  assert.deepEqual(otherSite.capabilities, current.capabilities);
});

test("does not resolve AP context when verified identity fields are incomplete", () => {
  assert.equal(resolveSessionContext({ ...testSession, subject: "" }), null);
  assert.equal(resolveSessionContext({ ...testSession, installationId: "" }), null);
  assert.equal(resolveSessionContext({ ...testSession, activeSiteId: "" }), null);
  assert.equal(hasValidSessionContext({ ...testSession, subject: "" }, "sede-prueba"), false);
  assert.equal(hasValidSessionContext({ ...testSession, installationId: "" }, "sede-prueba"), false);
  assert.equal(hasValidSessionContext({ ...testSession, activeSiteId: "" }, "sede-prueba"), false);
});

test("changes the scope hash with operational context, not feature grants", () => {
  const context = resolveSessionContext(testSession);
  const updated = resolveSessionContext({ ...testSession, activeSiteId: "otra-sede" });
  assert.ok(context && updated);
  assert.notEqual(context.scopeHash, updated.scopeHash);
  assert.equal(updated.siteId, "otra-sede");
  assert.deepEqual(updated.capabilities, context.capabilities);
});
