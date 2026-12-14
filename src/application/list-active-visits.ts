/**
 * Use case that lists the caller's active visits with cursor pagination.
 *
 * @author Jhon E. Perez Y. <jhonperez@cbit-online.com>
 * @version 1.0.0
 */
import { createHash } from "node:crypto";
import { AttentionError } from "../domain/errors.js";
import type { ActiveVisitItem } from "../domain/visit.js";
import { hasValidSessionContext } from "../identity/authorization-policy.js";
import type { VerifiedSession } from "../identity/identity-port.js";
import type { AttentionStore, CursorPort } from "./ports.js";

export async function listActiveVisits(input: {
  readonly store: AttentionStore;
  readonly cursors: CursorPort;
  readonly session: VerifiedSession;
  readonly siteId: string;
  readonly cursor: string | null;
  readonly pageSize: number;
}): Promise<{ readonly items: readonly ActiveVisitItem[]; readonly nextCursor: string | null }> {
  if (!hasValidSessionContext(input.session, input.siteId)) {
    throw new AttentionError(403, "FORBIDDEN", "Acceso denegado");
  }
  const scope = createHash("sha256")
    .update(JSON.stringify([input.session.subject, input.session.installationId, input.siteId]))
    .digest("hex");
  const position = input.cursor === null ? null : input.cursors.decode(input.cursor, scope);
  if (input.cursor !== null && position === null) {
    throw new AttentionError(400, "INVALID_ENVELOPE", "Cursor inválido");
  }
  const page = await input.store.listActive({
    subjectId: input.session.subject,
    position,
    pageSize: input.pageSize,
  });
  const last = page.items.at(-1);
  return {
    items: page.items,
    nextCursor:
      page.hasMore && last
        ? input.cursors.encode({ updatedAt: last.updatedAt, visitId: last.visitId }, scope)
        : null,
  };
}
