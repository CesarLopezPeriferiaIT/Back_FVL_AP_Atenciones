/**
 * HTTP error middleware that maps failures to the message, error, code, data structure.
 *
 * @author Jhon E. Perez Y. <jhonperez@cbit-online.com>
 * @version 1.0.0
 */
import type { ErrorRequestHandler } from "express";
import { randomUUID } from "node:crypto";
import { AttentionError } from "../domain/errors.js";

export const errorHandler: ErrorRequestHandler = (error: unknown, _request, response, _next) => {
  const correlationId =
    typeof response.locals.correlationId === "string"
      ? response.locals.correlationId
      : randomUUID();
  if (!response.hasHeader("X-Request-Id")) response.set("X-Request-Id", correlationId);
  response.set("Cache-Control", "no-store");
  let status = 503;
  let code = "SERVICE_UNAVAILABLE";
  let message = "Servicio temporalmente indisponible";
  let retryAfterSeconds: number | undefined;
  let data: Record<string, unknown> | null = null;

  if (error instanceof AttentionError) {
    status = error.status;
    code = error.code;
    message = error.message;
    retryAfterSeconds = error.details?.retryAfterSeconds;
    if (status === 409 && error.details?.operationId && error.details.visitId) {
      data = {
        code,
        message,
        operationId: error.details.operationId,
        visitId: error.details.visitId,
        ...(error.details.currentServerVersion === undefined
          ? {}
          : { currentServerVersion: error.details.currentServerVersion }),
        correlationId,
      };
    }
  } else if (isRequestBodyError(error)) {
    status = 400;
    code = "INVALID_ENVELOPE";
    message = "Estructura de solicitud inválida";
  }

  if (retryAfterSeconds !== undefined) {
    response.set("Retry-After", String(retryAfterSeconds));
  }
  response.status(status).json({ message, error: true, code, data });
};

function isRequestBodyError(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const type = (value as { type?: unknown }).type;
  return type === "entity.too.large" || type === "entity.parse.failed" || type === "encoding.unsupported";
}
