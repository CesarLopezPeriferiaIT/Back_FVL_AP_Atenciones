/**
 * Entry point that reads the configuration and starts the AP attention service.
 *
 * @author Jhon E. Perez Y. <jhonperez@cbit-online.com>
 * @version 1.0.0
 */
import { createApp } from "./app.js";
import { UnavailableAttentionStore } from "./application/unavailable-attention-store.js";
import { createCursorCodec } from "./infrastructure/cursor/aes-gcm-cursor-codec.js";
import { createSqlAttentionStore, readSqlAttentionConfig } from "./infrastructure/sql/sql-attention-store.js";
import { SqlProjectionStore } from "./infrastructure/sql/sql-projection-store.js";
import { Projector } from "./projection/projector.js";
import type { IdentityPort } from "./identity/identity-port.js";
import { createFacadeSessionClient } from "./identity/facade-session-client.js";
import { createMutualTlsFetch } from "./identity/mtls-fetch.js";
import { configureOfflinePermit } from "./identity/offline-permit.js";

const port = Number(process.env.AP_PORT ?? "3000");
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new RangeError("Invalid AP_PORT");
}

const facadeUrl = process.env.AP_IDENTITY_FACADE_URL;
const identityConfigured = process.env.AP_IDENTITY_FACADE_TRANSPORT_READY === "true";
if (identityConfigured && !facadeUrl) throw new Error("Falta AP_IDENTITY_FACADE_URL");
const mtlsFiles = {
  certificatePath: process.env.AP_IDENTITY_MTLS_CERT_PATH ?? "",
  privateKeyPath: process.env.AP_IDENTITY_MTLS_KEY_PATH ?? "",
  caCertificatePath: process.env.AP_IDENTITY_MTLS_CA_PATH ?? "",
};
if (identityConfigured && Object.values(mtlsFiles).some((path) => !path)) {
  throw new Error("Faltan las rutas de certificado, llave privada y CA para identidad mTLS");
}
const unavailableIdentity: IdentityPort = {
  validateSession: async () => ({ kind: "unavailable" }),
};
const mtlsFetch = identityConfigured ? createMutualTlsFetch(mtlsFiles) : undefined;
const identity = mtlsFetch && facadeUrl
  ? createFacadeSessionClient(facadeUrl, mtlsFetch)
  : unavailableIdentity;
const identityTimeout = Number(process.env.AP_IDENTITY_TIMEOUT_MS ?? "2000");
const positiveInteger = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
};
const sqlStore = createSqlAttentionStore();
// Proyección a las tablas mat_* de BD_CONTROL_PRENATAL (HU-01 a HU-05). Se apaga con AP_PROJECTION_ENABLED=false.
const sqlConfig = readSqlAttentionConfig();
const projector = sqlConfig && process.env.AP_PROJECTION_ENABLED !== "false"
  ? new Projector(new SqlProjectionStore(sqlConfig), {
      batchSize: positiveInteger(process.env.AP_PROJECTION_BATCH_SIZE, 50),
      intervalMs: positiveInteger(process.env.AP_PROJECTION_INTERVAL_MS, 5_000),
      retryMinutes: positiveInteger(process.env.AP_PROJECTION_RETRY_MINUTES, 15),
      log: (event) => console.info(JSON.stringify({ component: "Atenciones", ...event })),
    })
  : null;
const app = createApp({
  identity,
  issueOfflinePermit: configureOfflinePermit(process.env),
  validationTimeoutMs: identityTimeout,
  recordDiagnostic: (event) =>
    console.info(JSON.stringify({ component: "Atenciones", ...event })),
  attention: {
    identity,
    store: sqlStore ?? new UnavailableAttentionStore(),
    cursors: createCursorCodec(process.env.AP_CURSOR_KEY_BASE64),
    validationTimeoutMs: identityTimeout,
    maxOperationBytes: positiveInteger(process.env.AP_MAX_OPERATION_BYTES, 1_048_576),
    activeVisitsPageSize: positiveInteger(process.env.AP_ACTIVE_VISITS_PAGE_SIZE, 50),
    identityConfigured,
    ...(projector ? { onOperationAccepted: () => projector.wake() } : {}),
    ...(mtlsFetch && facadeUrl ? { identityReady: async () => {
      const endpoint = new URL("authorization/session-context", facadeUrl.endsWith("/") ? facadeUrl : facadeUrl + "/");
      try {
        const response = await mtlsFetch(endpoint, { method: "POST", signal: AbortSignal.timeout(identityTimeout) });
        return response.status === 401;
      } catch {
        return false;
      }
    } } : {}),
  },
});

app.listen(port, () => {
  projector?.start();
  console.info("Atenciones iniciado", { identityConfigured, projection: projector !== null });
});
