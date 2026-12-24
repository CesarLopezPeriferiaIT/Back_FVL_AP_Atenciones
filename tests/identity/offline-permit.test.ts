import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, verify } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { configureOfflinePermit } from "../../src/identity/offline-permit.js";

const pem = (type: "ed25519" | "x25519" = "ed25519") => {
  const pair = type === "ed25519" ? generateKeyPairSync("ed25519") : generateKeyPairSync("x25519");
  return { ...pair, text: pair.privateKey.export({ format: "pem", type: "pkcs8" }).toString() };
};
const base64 = (text: string) => Buffer.from(text).toString("base64");
const base = { AP_OFFLINE_SIGNING_KEY_ID: "ap-offline-dev", AP_OFFLINE_ENVIRONMENT: "dev" };
const context = {
  subject: "medico-1", siteId: "fvl-dev", scopeHash: "a".repeat(64),
  capabilities: [], compatibility: { sessionContractVersion: 1 },
} as unknown as Parameters<NonNullable<ReturnType<typeof configureOfflinePermit>>>[0];

test("emite el permiso con la llave en base64 o desde archivo, con la vigencia pedida", () => {
  const { publicKey, text } = pem();
  const folder = mkdtempSync(join(tmpdir(), "ap-permit-"));
  try {
    const path = join(folder, "llave.pem");
    writeFileSync(path, text);
    for (const key of [{ AP_OFFLINE_SIGNING_KEY_PEM_BASE64: base64(text) }, { AP_OFFLINE_SIGNING_KEY_PATH: path }]) {
      const permit = configureOfflinePermit({ ...base, ...key, AP_OFFLINE_TTL_HOURS: "24" })!(context, "clave");
      const claims = JSON.stringify([
        "fvl.ap.offline.v1", "ap-offline-dev", "dev", context.subject, context.siteId, context.scopeHash,
        createHash("sha256").update("clave").digest("hex"), permit.issuedAt, permit.expiresAt,
      ]);
      assert.equal(permit.expiresAt - permit.issuedAt, 24 * 3_600_000);
      assert.equal(verify(null, Buffer.from(claims), publicKey, Buffer.from(permit.signature, "hex")), true);
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("sin configuración no emite; incompleta o inválida impide arrancar", () => {
  assert.equal(configureOfflinePermit({}), undefined);
  const key = { AP_OFFLINE_SIGNING_KEY_PEM_BASE64: base64(pem().text) };
  for (const env of [
    { ...base },
    { ...key },
    { ...base, ...key, AP_OFFLINE_ENVIRONMENT: "development" },
    { ...base, ...key, AP_OFFLINE_TTL_HOURS: "25" },
    { ...base, ...key, AP_OFFLINE_SIGNING_KEY_PATH: "/tmp/otra.pem" },
    { ...base, AP_OFFLINE_SIGNING_KEY_PEM_BASE64: base64("no es una llave") },
    { ...base, AP_OFFLINE_SIGNING_KEY_PEM_BASE64: base64(pem("x25519").text) },
  ]) {
    assert.throws(() => configureOfflinePermit(env));
  }
});
