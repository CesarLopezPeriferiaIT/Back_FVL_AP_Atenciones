/**
 * Express application for the AP attention service: health checks, JSON limits and routes.
 *
 * @author Jhon E. Perez Y. <jhonperez@cbit-online.com>
 * @version 1.0.0
 */
import express, { type Express } from "express";
import type { Request } from "express";
import { createOperationRoutes } from "./http/operation.routes.js";
import { errorHandler } from "./http/error-handler.js";
import {
  createSessionRoutes,
  type SessionRouteDeps,
} from "./http/session.routes.js";
import type { AttentionRouteDeps } from "./http/attention-route-deps.js";
import { createVisitRoutes } from "./http/visit.routes.js";

export interface AppDeps extends SessionRouteDeps {
  readonly attention?: AttentionRouteDeps;
}

export function createApp(deps: AppDeps): Express {
  if (
    !Number.isSafeInteger(deps.validationTimeoutMs) ||
    deps.validationTimeoutMs < 1 ||
    deps.validationTimeoutMs > 2_147_483_647
  ) {
    throw new RangeError("Invalid identity validation timeout");
  }
  const app = express();
  app.disable("x-powered-by");
  app.get("/health/live", (_request, response) => {
    response.status(200).json({ status: "UP" });
  });
  app.get("/health/ready", async (_request, response) => {
    const attention = deps.attention;
    const storeReady = attention ? await attention.store.isReady() : false;
    const ready = Boolean(attention?.identityConfigured && attention.cursors && storeReady &&
      (await attention.identityReady?.() ?? true));
    response.status(ready ? 200 : 503).json({ status: ready ? "READY" : "NOT_READY" });
  });
  if (deps.attention) {
    const { maxOperationBytes } = deps.attention;
    if (!Number.isSafeInteger(maxOperationBytes) || maxOperationBytes < 1) {
      throw new RangeError("Invalid AP_MAX_OPERATION_BYTES");
    }
    app.use(
      express.json({
        limit: maxOperationBytes,
        inflate: false,
        verify(request, _response, buffer) {
          (request as Request & { rawBody?: Buffer }).rawBody = Buffer.from(buffer);
        },
      }),
    );
  }
  app.use(createSessionRoutes(deps));
  if (deps.attention) {
    app.use(createOperationRoutes(deps.attention));
    app.use(createVisitRoutes(deps.attention));
  }
  app.use((_request, response) => {
    response.status(404).json({ message: "Recurso no disponible", error: true, code: "NOT_FOUND", data: null });
  });
  app.use(errorHandler);
  return app;
}
