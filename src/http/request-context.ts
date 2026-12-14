/**
 * Request context helpers for identity and correlation data.
 *
 * @author Jhon E. Perez Y. <jhonperez@cbit-online.com>
 * @version 1.0.0
 */
import { randomUUID } from "node:crypto";
import type { Response } from "express";

export function setRequestContext(response: Response, correlationId?: string): string {
  const requestId = randomUUID();
  response.locals.requestId = requestId;
  response.locals.correlationId = correlationId ?? requestId;
  response.set({ "X-Request-Id": requestId, "Cache-Control": "no-store" });
  return requestId;
}
