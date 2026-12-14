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

export function configureOfflinePermit(env: NodeJS.ProcessEnv): IssueOfflinePermit | undefined {
  const { AP_OFFLINE_SIGNING_KEY_PATH: path, AP_OFFLINE_SIGNING_KEY_ID: keyId,
    AP_OFFLINE_ENVIRONMENT: environment, AP_OFFLINE_TTL_HOURS: hours } = env;
  if (!path && !keyId && !environment && !hours) return undefined;
  const ttl = Number(hours ?? 24);
  if (!path || !keyId || !/^[\w.-]{1,64}$/.test(keyId) ||
      !environment || !["dev", "qas", "prd"].includes(environment) ||
      !Number.isInteger(ttl) || ttl < 1 || ttl > 24) {
    throw new Error("Configuración inválida para emitir permisos offline de AP");
  }
  const key = createPrivateKey(readFileSync(path));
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
