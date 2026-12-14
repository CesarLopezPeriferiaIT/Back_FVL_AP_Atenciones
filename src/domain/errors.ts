/**
 * Domain error codes and factories for the attention service.
 *
 * @author Jhon E. Perez Y. <jhonperez@cbit-online.com>
 * @version 1.0.0
 */

export type DomainErrorCode =
  | "AUTH_REQUIRED"
  | "FORBIDDEN"
  | "INSTALLATION_KEY_REVOKED"
  | "INVALID_ENVELOPE"
  | "INVALID_PROTECTED_PAYLOAD"
  | "OPERATION_ID_REUSED"
  | "VERSION_CONFLICT"
  | "OPERATION_NOT_ADMITTED"
  | "RESOURCE_NOT_FOUND"
  | "IDENTITY_UNAVAILABLE"
  | "INTEGRATION_UNAVAILABLE"
  | "PERSISTENCE_UNAVAILABLE"
  | "RATE_LIMITED";

export class AttentionError extends Error {
  constructor(
    readonly status: number,
    readonly code: DomainErrorCode,
    message: string,
    readonly details?: {
      readonly operationId?: string;
      readonly visitId?: string;
      readonly currentServerVersion?: string | null;
      readonly correlationId?: string;
      readonly retryAfterSeconds?: number;
    },
  ) {
    super(message);
    this.name = "AttentionError";
  }
}

export function conflict(
  code: "OPERATION_ID_REUSED" | "VERSION_CONFLICT",
  operationId: string,
  visitId: string,
  currentServerVersion: string | null,
): AttentionError {
  return new AttentionError(
    409,
    code,
    code === "VERSION_CONFLICT"
      ? "La versión remota cambió; conserve la operación pendiente para resolución explícita"
      : "El identificador de operación ya fue utilizado con otro contenido",
    { operationId, visitId, currentServerVersion },
  );
}

export const invalidEnvelope = () =>
  new AttentionError(400, "INVALID_ENVELOPE", "Estructura de operación inválida");

export const invalidProtectedPayload = () =>
  new AttentionError(
    400,
    "INVALID_PROTECTED_PAYLOAD",
    "Sobre protegido inválido",
  );

export const unavailable = () =>
  new AttentionError(
    503,
    "PERSISTENCE_UNAVAILABLE",
    "La persistencia institucional no está disponible",
    { retryAfterSeconds: 5 },
  );

export const integrationUnavailable = () =>
  new AttentionError(
    503,
    "INTEGRATION_UNAVAILABLE",
    "Falta una configuración institucional requerida",
    { retryAfterSeconds: 5 },
  );
