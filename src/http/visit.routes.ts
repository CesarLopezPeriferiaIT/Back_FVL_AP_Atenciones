/**
 * Routes that list active visits and return visit snapshots.
 *
 * @author Jhon E. Perez Y. <jhonperez@cbit-online.com>
 * @version 1.0.0
 */
import { Router } from "express";
import { listActiveVisits } from "../application/list-active-visits.js";
import { getVisitSnapshot } from "../application/get-visit-snapshot.js";
import { isUuidValue } from "../contracts/attention-operation.js";
import { AttentionError, integrationUnavailable } from "../domain/errors.js";
import { authenticateHttpRequest } from "../identity/http-authentication.js";
import type { AttentionRouteDeps } from "./attention-route-deps.js";
import { setRequestContext } from "./request-context.js";

export function createVisitRoutes(deps: AttentionRouteDeps): Router {
  const routes = Router();
  routes.get("/ap/visits/active", async (request, response, next) => {
    setRequestContext(response);
    try {
      const session = await authenticateHttpRequest(request, deps.identity, deps.validationTimeoutMs);
      const siteId = queryString(request.query.siteId);
      if (!siteId || siteId.length > 64) {
        throw new AttentionError(400, "INVALID_ENVELOPE", "Parámetros de consulta inválidos");
      }
      const cursorValue = request.query.cursor;
      const cursor = cursorValue === undefined ? null : queryString(cursorValue);
      if (cursorValue !== undefined && (!cursor || cursor.length > 1024)) {
        throw new AttentionError(400, "INVALID_ENVELOPE", "Cursor inválido");
      }
      if (!deps.cursors) throw integrationUnavailable();
      const page = await listActiveVisits({
        store: deps.store,
        cursors: deps.cursors,
        session,
        siteId,
        cursor,
        pageSize: deps.activeVisitsPageSize,
      });
      response.status(200).json({
        message: "Visitas activas disponibles",
        error: false,
        code: "OK",
        data: page,
      });
    } catch (error) {
      next(error);
    }
  });

  routes.get("/ap/visits/:visitId/snapshot", async (request, response, next) => {
    setRequestContext(response);
    try {
      const session = await authenticateHttpRequest(request, deps.identity, deps.validationTimeoutMs);
      const siteId = queryString(request.query.siteId);
      const visitId = request.params.visitId;
      if (!siteId || siteId.length > 64 || !isUuidValue(visitId)) {
        throw new AttentionError(400, "INVALID_ENVELOPE", "Parámetros de consulta inválidos");
      }
      const snapshot = await getVisitSnapshot({
        store: deps.store,
        session,
        siteId,
        visitId,
      });
      response.status(200).json(snapshot);
    } catch (error) {
      next(error);
    }
  });
  return routes;
}

function queryString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}
