/**
 * Use case that returns the protected snapshot of a visit owned by the caller.
 *
 * @author Jhon E. Perez Y. <jhonperez@cbit-online.com>
 * @version 1.0.0
 */
import { AttentionError } from "../domain/errors.js";
import type { VerifiedSession } from "../identity/identity-port.js";
import { hasValidSessionContext } from "../identity/authorization-policy.js";
import type { AttentionStore } from "./ports.js";

export async function getVisitSnapshot(input: {
  readonly store: AttentionStore;
  readonly session: VerifiedSession;
  readonly siteId: string;
  readonly visitId: string;
}) {
  if (!hasValidSessionContext(input.session, input.siteId)) {
    throw new AttentionError(404, "RESOURCE_NOT_FOUND", "Visita no disponible");
  }
  const visit = await input.store.getVisit({
    visitId: input.visitId,
    subjectId: input.session.subject,
  });
  if (!visit) throw new AttentionError(404, "RESOURCE_NOT_FOUND", "Visita no disponible");
  return {
    message: "Snapshot protegido disponible",
    error: false as const,
    code: "OK" as const,
    data: {
      visitId: visit.visitId,
      serverVersion: visit.serverVersion,
      protectedSnapshot: visit.protectedSnapshot,
    },
  };
}
