import assert from "node:assert/strict";
import test from "node:test";
import { createFacadeSessionClient } from "../../src/identity/facade-session-client.js";
import { resolveSessionContext } from "../../src/identity/authorization-policy.js";

const credentials = { accessToken: "fixture-token", apiKey: "fixture-installation" };
const signal = new AbortController().signal;
const authorized = {
  subject: "subject-1", installationId: "installation-1", activeSiteId: "site-1",
};

test("validates identity and returns an operational site context without access grants", async () => {
  const identity = createFacadeSessionClient("https://facade.example/internal/v1", async (input, init) => {
    assert.equal(String(input), "https://facade.example/internal/v1/authorization/session-context");
    assert.equal(init?.method, "POST");
    assert.equal(init?.redirect, "error");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer fixture-token");
    assert.equal(init?.signal, signal);
    return Response.json(authorized);
  });
  const result = await identity.validateSession(credentials, signal);
  assert.equal(result.kind, "verified");
  assert.deepEqual(resolveSessionContext(result.session)?.capabilities, [
    "ap:session:read", "ap:visit:read", "ap:visit:write", "ap:sync:read", "ap:sync:write",
    "ap:rules:read", "ap:content:read",
  ]);
  assert.equal(resolveSessionContext({ ...result.session, activeSiteId: "site-3" })?.siteId, "site-3");
});

test("fails closed for invalid, revoked, denied and unavailable sessions", async () => {
  const cases = [
    [401, {}, "unauthenticated"],
    [403, { code: "INSTALLATION_KEY_REVOKED" }, "installation-revoked"],
    [403, {}, "forbidden"],
    [503, {}, "unavailable"],
    [200, { ...authorized, activeSiteId: " " }, "unavailable"],
  ] as const;
  for (const [status, body, kind] of cases) {
    const identity = createFacadeSessionClient("https://facade.example", async () => Response.json(body, { status }));
    assert.deepEqual(await identity.validateSession(credentials, signal), { kind });
  }
  assert.throws(() => createFacadeSessionClient("http://facade.example"), /HTTPS/);
});
