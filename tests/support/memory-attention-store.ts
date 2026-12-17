import type { AttentionStore } from "../../src/application/ports.js";
import { conflict } from "../../src/domain/errors.js";
import type { AttentionOperation } from "../../src/domain/attention-operation.js";
import type { OperationReceipt } from "../../src/domain/operation-receipt.js";
import type { ActiveVisitItem, VisitRecord } from "../../src/domain/visit.js";
import { nextVersion, parseVersion } from "../../src/domain/version.js";
import type { VerifiedSession } from "../../src/identity/identity-port.js";
import { AttentionError } from "../../src/domain/errors.js";

interface StoredOperation {
  readonly digest: string;
  readonly baseVersion: string | null;
  readonly siteId: string;
  readonly receipt: OperationReceipt;
}

export class MemoryAttentionStore implements AttentionStore {
  private readonly operations = new Map<string, StoredOperation>();
  private readonly visits = new Map<string, { readonly ownerSubjectId: string; readonly record: VisitRecord }>();

  async isReady(): Promise<boolean> {
    return true;
  }

  async submit(input: {
    readonly session: VerifiedSession;
    readonly siteId: string;
    readonly operation: AttentionOperation;
    readonly requestDigest: string;
  }): Promise<OperationReceipt> {
    const operation = input.operation;
    const key = `${input.session.installationId}|${input.session.subject}|${operation.operationId}`;
    const previous = this.operations.get(key);
    if (previous) {
      if (
        previous.digest === input.requestDigest &&
        previous.baseVersion === operation.baseServerVersion &&
        previous.receipt.visitId === operation.visitId
      ) {
        return previous.receipt;
      }
      throw conflict("OPERATION_ID_REUSED", operation.operationId, operation.visitId, null);
    }
    const stored = this.visits.get(operation.visitId);
    if (stored && stored.ownerSubjectId !== input.session.subject) {
      throw new AttentionError(404, "RESOURCE_NOT_FOUND", "Visita no disponible");
    }
    const current = stored?.record;
    if (current?.status === "closed") {
      throw new AttentionError(422, "OPERATION_NOT_ADMITTED", "La visita no admite nuevas operaciones");
    }
    const currentVersion = current ? parseVersion(current.serverVersion) : null;
    if (currentVersion !== parseVersion(operation.baseServerVersion)) {
      throw conflict(
        "VERSION_CONFLICT",
        operation.operationId,
        operation.visitId,
        current?.serverVersion ?? null,
      );
    }
    const serverVersion = nextVersion(currentVersion);
    const now = new Date().toISOString();
    const receipt: OperationReceipt = {
      operationId: operation.operationId,
      visitId: operation.visitId,
      status: "APPLIED",
      receiptId: "f4dc62ec-35c1-4b79-9a1d-1ed036dff9c1",
      acknowledgedAt: now,
      serverVersion,
    };
    this.visits.set(operation.visitId, {
      ownerSubjectId: stored?.ownerSubjectId ?? input.session.subject,
      record: {
        visitId: operation.visitId,
        episodeId: operation.episodeId,
        siteId: current?.siteId ?? input.siteId,
        status: operation.eventType === "VISIT_CLOSED" ? "closed" : "active",
        serverVersion,
        updatedAt: now,
        protectedSnapshot: operation.protectedSnapshot,
        protectedSummary: operation.protectedSummary,
      },
    });
    this.operations.set(key, {
      digest: input.requestDigest,
      baseVersion: operation.baseServerVersion,
      siteId: input.siteId,
      receipt,
    });
    return receipt;
  }

  async listActive(input: {
    readonly subjectId: string;
    readonly position: { readonly updatedAt: string; readonly visitId: string } | null;
    readonly pageSize: number;
  }): Promise<{ readonly items: readonly ActiveVisitItem[]; readonly hasMore: boolean }> {
    const rows = [...this.visits.values()]
      .filter(({ ownerSubjectId, record }) => ownerSubjectId === input.subjectId && record.status === "active")
      .map(({ record }) => record)
      .filter((visit) => !input.position ||
        visit.updatedAt < input.position.updatedAt ||
        (visit.updatedAt === input.position.updatedAt && visit.visitId > input.position.visitId))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.visitId.localeCompare(b.visitId));
    const items = rows.slice(0, input.pageSize + 1).map((visit) => ({
      visitId: visit.visitId,
      serverVersion: visit.serverVersion,
      updatedAt: visit.updatedAt,
      protectedSummary: visit.protectedSummary,
    }));
    return { items: items.slice(0, input.pageSize), hasMore: items.length > input.pageSize };
  }

  async getVisit(input: { readonly visitId: string; readonly subjectId: string }): Promise<VisitRecord | null> {
    const visit = this.visits.get(input.visitId);
    return visit?.ownerSubjectId === input.subjectId ? visit.record : null;
  }
}
