/**
 * Authentication of HTTP requests with bearer token and installation API key.
 *
 * @author Jhon E. Perez Y. <jhonperez@cbit-online.com>
 * @version 1.0.0
 */
import type { Request } from "express";
import { AttentionError } from "../domain/errors.js";
import { validateWithinDeadline, type IdentityPort } from "./identity-port.js";

export async function authenticateHttpRequest(
  request: Request,
  identity: IdentityPort,
  timeoutMs: number,
) {
  const token = /^Bearer ([^\s,]+)$/i.exec(request.get("Authorization") ?? "")?.[1];
  if (!token) throw new AttentionError(401, "AUTH_REQUIRED", "Se requiere iniciar sesión");
  const apiKey = request.get("X-API-Key");
  if (!apiKey || /[\s,]/.test(apiKey)) {
    throw new AttentionError(403, "FORBIDDEN", "Acceso denegado");
  }
  const result = await validateWithinDeadline(
    identity,
    { accessToken: token, apiKey },
    timeoutMs,
  );
  if (result.kind === "verified") return result.session;
  if (result.kind === "unauthenticated") {
    throw new AttentionError(401, "AUTH_REQUIRED", "Se requiere iniciar sesión");
  }
  if (result.kind === "installation-revoked") {
    throw new AttentionError(403, "INSTALLATION_KEY_REVOKED", "Instalación revocada");
  }
  if (result.kind === "forbidden") {
    throw new AttentionError(403, "FORBIDDEN", "Acceso denegado");
  }
  throw new AttentionError(
    503,
    "IDENTITY_UNAVAILABLE",
    "Validación de identidad temporalmente indisponible",
    { retryAfterSeconds: 5 },
  );
}
