/**
 * Routes that expose the AP session context and the offline permit.
 *
 * @author Jhon E. Perez Y. <jhonperez@cbit-online.com>
 * @version 1.0.0
 */
import { randomUUID } from "node:crypto";
import { Router } from "express";
import { resolveSessionContext } from "../identity/authorization-policy.js";
import type { IssueOfflinePermit } from "../identity/offline-permit.js";
import {
  validateWithinDeadline,
  type IdentityPort,
} from "../identity/identity-port.js";

const errors = {
  unauthenticated: {
    status: 401,
    code: "AUTH_REQUIRED",
    message: "Se requiere iniciar sesión",
  },
  forbidden: { status: 403, code: "FORBIDDEN", message: "Acceso denegado" },
  "installation-revoked": {
    status: 403,
    code: "INSTALLATION_KEY_REVOKED",
    message: "Instalación revocada",
  },
  unavailable: {
    status: 503,
    code: "SERVICE_UNAVAILABLE",
    message: "Validación temporalmente indisponible",
  },
} as const;

export interface SessionDiagnostic {
  readonly requestId: string;
  readonly route: "/ap/session";
  readonly status: number;
  readonly code: "OK" | (typeof errors)[keyof typeof errors]["code"];
  readonly durationMs: number;
  readonly identityDurationMs?: number;
}

export interface SessionRouteDeps {
  readonly identity: IdentityPort;
  readonly issueOfflinePermit?: IssueOfflinePermit;
  readonly validationTimeoutMs: number;
  readonly recordDiagnostic?: (event: SessionDiagnostic) => void;
}

export function createSessionRoutes({
  identity,
  issueOfflinePermit,
  validationTimeoutMs,
  recordDiagnostic,
}: SessionRouteDeps): Router {
  const routes = Router();
  routes.get("/ap/session", async (request, response) => {
    const startedAt = performance.now();
    const requestId = randomUUID();
    let identityDurationMs: number | undefined;
    response.set({ "X-Request-Id": requestId, "Cache-Control": "no-store" });
    const record = (status: number, code: SessionDiagnostic["code"]): void => {
      recordDiagnostic?.({
        requestId,
        status,
        code,
        route: "/ap/session",
        durationMs: performance.now() - startedAt,
        ...(identityDurationMs === undefined ? {} : { identityDurationMs }),
      });
    };
    const deny = (kind: keyof typeof errors): void => {
      const { status, code, message } = errors[kind];
      response.status(status).json({ message, error: true, code, data: null });
      record(status, code);
    };

    const token = /^Bearer ([^\s,]+)$/i.exec(
      request.get("Authorization") ?? "",
    )?.[1];
    if (!token) {
      deny("unauthenticated");
      return;
    }
    const apiKey = request.get("X-API-Key");
    if (!apiKey || /[\s,]/.test(apiKey)) {
      deny("forbidden");
      return;
    }

    const identityStartedAt = performance.now();
    const result = await validateWithinDeadline(
      identity,
      { accessToken: token, apiKey },
      validationTimeoutMs,
    );
    identityDurationMs = performance.now() - identityStartedAt;
    if (result.kind !== "verified") {
      deny(result.kind);
      return;
    }
    const context = resolveSessionContext(result.session);
    if (!context) {
      deny("forbidden");
      return;
    }
    response.json({
      message: "Contexto AP disponible",
      error: false,
      code: "OK",
      data: issueOfflinePermit
        ? { ...context, offlinePermit: issueOfflinePermit(context, apiKey) }
        : context,
    });
    record(200, "OK");
  });
  return routes;
}
