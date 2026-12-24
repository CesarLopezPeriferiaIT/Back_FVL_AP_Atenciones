/**
 * Issuer of signed offline permits for the mobile app.
 *
 * @author Jhon E. Perez Y. <jhonperez@cbit-online.com>
 * @version 1.0.0
 */
import { createHash, createPrivateKey, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import type { ApSessionContext } from "./authorization-policy.js";

export type IssueOfflinePermit = (context: ApSessionContext, apiKey: string) => {
  readonly keyId: string;
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly signature: string;
};

/** Llave privada desde una ruta montada (`*_PATH`) o como PEM en base64 de una línea (`*_PEM_BASE64`), nunca ambas. */
function signingKeyMaterial(path: string | undefined, encoded: string): Buffer {
  if (path && encoded) {
    throw new Error("Configure AP_OFFLINE_SIGNING_KEY_PATH o AP_OFFLINE_SIGNING_KEY_PEM_BASE64, no ambos");
  }
  if (path) return readFileSync(path);
  const pem = Buffer.from(encoded, "base64");
  if (!pem.toString("utf8").includes("-----BEGIN ")) {
    throw new Error("AP_OFFLINE_SIGNING_KEY_PEM_BASE64 no contiene un PEM en base64");
  }
  return pem;
}

export function configureOfflinePermit(env: NodeJS.ProcessEnv): IssueOfflinePermit | undefined {
  const { AP_OFFLINE_SIGNING_KEY_PATH: path, AP_OFFLINE_SIGNING_KEY_ID: keyId,
    AP_OFFLINE_ENVIRONMENT: environment, AP_OFFLINE_TTL_HOURS: hours } = env;
  const encoded = env.AP_OFFLINE_SIGNING_KEY_PEM_BASE64?.replace(/\s+/g, "") ?? "";
  if (!path && !encoded && !keyId && !environment && !hours) return undefined;
  const ttl = Number(hours ?? 24);
  if ((!path && !encoded) || !keyId || !/^[\w.-]{1,64}$/.test(keyId) ||
      !environment || !["dev", "qas", "prd"].includes(environment) ||
      !Number.isInteger(ttl) || ttl < 1 || ttl > 24) {
    throw new Error("Configuración inválida para emitir permisos offline de AP");
  }
  const key = createPrivateKey(signingKeyMaterial(path, encoded));
  if (key.asymmetricKeyType !== "ed25519") {
    throw new Error("La firma del permiso offline AP requiere Ed25519");
  }
  return (context, apiKey) => {
    const issuedAt = Date.now();
    const expiresAt = issuedAt + ttl * 3_600_000;
    const installationBinding = createHash("sha256").update(apiKey).digest("hex");
    const claims = JSON.stringify([
      "fvl.ap.offline.v1", keyId, environment, context.subject, context.siteId,
      context.scopeHash, installationBinding, issuedAt, expiresAt,
    ]).replace(/[\u007f-\uffff]/g, (char) => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"));
    return { keyId, issuedAt, expiresAt, signature: sign(null, Buffer.from(claims), key).toString("hex") };
  };
}
