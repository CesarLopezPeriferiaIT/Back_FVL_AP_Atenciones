/**
 * Use case that applies an opaque visit operation idempotently and returns its receipt.
 *
 * @author Jhon E. Perez Y. <jhonperez@cbit-online.com>
 * @version 1.0.0
 */
import { createHash } from "node:crypto";
import type { AttentionOperation } from "../domain/attention-operation.js";
import { AttentionError } from "../domain/errors.js";
import { parseVersion } from "../domain/version.js";
import { hasValidSessionContext } from "../identity/authorization-policy.js";
import type { VerifiedSession } from "../identity/identity-port.js";
import type { AttentionStore } from "./ports.js";

export function digestRequest(rawBody: Uint8Array): string {
  return createHash("sha256").update(rawBody).digest("hex");
}

export async function submitAttentionOperation(input: {
  readonly store: AttentionStore;
  readonly session: VerifiedSession;
  readonly operation: AttentionOperation;
  readonly rawBody: Uint8Array;
}): Promise<Awaited<ReturnType<AttentionStore["submit"]>>> {
  const { session, operation } = input;
  const siteId = session.activeSiteId;
  if (!hasValidSessionContext(session, siteId)) {
    throw new AttentionError(403, "FORBIDDEN", "Acceso denegado");
  }
  if (parseVersion(operation.baseServerVersion) === null && operation.baseServerVersion !== null) {
    throw new AttentionError(422, "OPERATION_NOT_ADMITTED", "Versión base no admitida");
  }
  return input.store.submit({
    session,
    siteId,
    operation,
    requestDigest: digestRequest(input.rawBody),
  });
}
