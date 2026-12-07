import assert from "node:assert/strict";
import { once } from "node:events";
import { test, type TestContext } from "node:test";
import { createApp } from "../../src/app.js";

const identity = { validateSession: async () => ({ kind: "unavailable" as const }) };

async function listen(app: ReturnType<typeof createApp>, t: TestContext) {
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return `http://127.0.0.1:${address.port}`;
}

test("rejects invalid identity timeouts and body limits", () => {
  for (const validationTimeoutMs of [0, -1, 2_147_483_648, Number.NaN]) {
    assert.throws(
      () => createApp({ identity, validationTimeoutMs }),
      RangeError,
    );
  }
  for (const maxOperationBytes of [0, -1, Number.NaN]) {
    assert.throws(() => createApp({
      identity,
      validationTimeoutMs: 1000,
      attention: {
        identity,
        store: { isReady: async () => false } as never,
        cursors: null,
        validationTimeoutMs: 1000,
        maxOperationBytes,
        activeVisitsPageSize: 10,
        identityConfigured: false,
      },
    }), RangeError);
  }
});

test("keeps liveness and not-found routes available without attention composition", async (t) => {
  const app = createApp({ identity, validationTimeoutMs: 1000 });
  const base = await listen(app, t);
  assert.deepEqual(await (await fetch(`${base}/health/live`)).json(), { status: "UP" });
  const readiness = await fetch(`${base}/health/ready`);
  assert.equal(readiness.status, 503);
  assert.deepEqual(await readiness.json(), { status: "NOT_READY" });
  const missing = await fetch(`${base}/unknown`);
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).code, "NOT_FOUND");
});
