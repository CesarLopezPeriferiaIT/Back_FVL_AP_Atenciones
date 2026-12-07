import assert from "node:assert/strict";
import express from "express";
import { once } from "node:events";
import { test, type TestContext } from "node:test";
import { AttentionError } from "../../src/domain/errors.js";
import { errorHandler } from "../../src/http/error-handler.js";

async function start(t: TestContext) {
  const app = express();
  app.get("/conflict", (_request, response, next) => {
    response.locals.correlationId = "a1dc62ec-35c1-4b79-9a1d-1ed036dff9c6";
    response.set("X-Request-Id", "pre-set-request-id");
    next(new AttentionError(409, "VERSION_CONFLICT", "conflict", {
      operationId: "6fdc62ec-35c1-4b79-9a1d-1ed036dff9c1",
      visitId: "7fdc62ec-35c1-4b79-9a1d-1ed036dff9c2",
      currentServerVersion: "9",
    }));
  });
  app.get("/conflict-no-version", (_request, response, next) => {
    response.locals.correlationId = "a1dc62ec-35c1-4b79-9a1d-1ed036dff9c6";
    next(new AttentionError(409, "OPERATION_ID_REUSED", "conflict", {
      operationId: "6fdc62ec-35c1-4b79-9a1d-1ed036dff9c1",
      visitId: "7fdc62ec-35c1-4b79-9a1d-1ed036dff9c2",
    }));
  });
  app.get("/retry", (_request, _response, next) =>
    next(new AttentionError(503, "PERSISTENCE_UNAVAILABLE", "temporary", { retryAfterSeconds: 7 })),
  );
  app.get("/unauthorized", (_request, _response, next) =>
    next(new AttentionError(401, "AUTH_REQUIRED", "auth")),
  );
  for (const type of ["entity.too.large", "entity.parse.failed", "encoding.unsupported"] as const) {
    app.get(`/body/${type}`, (_request, _response, next) => next({ type }));
  }
  app.get("/body/other", (_request, _response, next) => next({ type: "other" }));
  app.get("/plain", (_request, _response, next) => next("invalid-error-shape"));
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return `http://127.0.0.1:${address.port}`;
}

test("formats conflicts, retryable errors and identity errors safely", async (t) => {
  const base = await start(t);
  const conflict = await fetch(`${base}/conflict`);
  assert.equal(conflict.status, 409);
  assert.equal(conflict.headers.get("x-request-id"), "pre-set-request-id");
  assert.equal((await conflict.json()).data.currentServerVersion, "9");

  const noVersion = await fetch(`${base}/conflict-no-version`);
  assert.equal(noVersion.status, 409);
  assert.equal((await noVersion.json()).data.currentServerVersion, undefined);

  const retry = await fetch(`${base}/retry`);
  assert.equal(retry.status, 503);
  assert.equal(retry.headers.get("retry-after"), "7");
  assert.equal(retry.headers.get("cache-control"), "no-store");

  assert.equal((await fetch(`${base}/unauthorized`)).status, 401);
});

test("normalizes body parser errors and hides unknown exceptions", async (t) => {
  const base = await start(t);
  for (const type of ["entity.too.large", "entity.parse.failed", "encoding.unsupported"]) {
    const response = await fetch(`${base}/body/${type}`);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, "INVALID_ENVELOPE");
  }
  const unknownBody = await (await fetch(`${base}/body/other`)).json();
  assert.equal(unknownBody.code, "SERVICE_UNAVAILABLE");
  assert.equal((await fetch(`${base}/plain`)).status, 503);
});
