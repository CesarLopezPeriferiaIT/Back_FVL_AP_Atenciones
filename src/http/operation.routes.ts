/**
 * Routes that receive visit operations from the mobile sync queue.
 *
 * @author Jhon E. Perez Y. <jhonperez@cbit-online.com>
 * @version 1.0.0
 */
import { Router } from "express";
import { submitAttentionOperation } from "../application/submit-attention-operation.js";
import { isUuidValue, validateAttentionOperation } from "../contracts/attention-operation.js";
import { AttentionError } from "../domain/errors.js";
import { receiptEnvelope } from "../domain/operation-receipt.js";
import { authenticateHttpRequest } from "../identity/http-authentication.js";
import type { AttentionRouteDeps } from "./attention-route-deps.js";
import { setRequestContext } from "./request-context.js";

export function createOperationRoutes(deps: AttentionRouteDeps): Router {
  const routes = Router();
  routes.post("/ap/sync/operations", async (request, response, next) => {
    const requestedCorrelationId = request.get("X-Correlation-ID");
    const correlationId = requestedCorrelationId && isUuidValue(requestedCorrelationId)
      ? requestedCorrelationId
      : undefined;
    setRequestContext(response, correlationId);
    try {
      const session = await authenticateHttpRequest(request, deps.identity, deps.validationTimeoutMs);
      const rawBody = (request as typeof request & { rawBody?: Buffer }).rawBody;
      if (!rawBody || rawBody.byteLength === 0 || rawBody.byteLength > deps.maxOperationBytes) {
        throw new AttentionError(400, "INVALID_ENVELOPE", "Estructura de operación inválida");
      }
      const validation = validateAttentionOperation(request.body);
      if (!validation.valid) {
        throw new AttentionError(
          400,
          validation.issue === "INVALID_PROTECTED_PAYLOAD"
            ? "INVALID_PROTECTED_PAYLOAD"
            : "INVALID_ENVELOPE",
          validation.issue === "INVALID_PROTECTED_PAYLOAD"
            ? "Sobre protegido inválido"
            : "Estructura de operación inválida",
        );
      }
      const receipt = await submitAttentionOperation({
        store: deps.store,
        session,
        operation: validation.value,
        rawBody,
      });
      response.status(200).json(receiptEnvelope(receipt));
      deps.onOperationAccepted?.();
    } catch (error) {
      next(error);
    }
  });
  return routes;
}
