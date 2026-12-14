/**
 * Ports between the attention use cases and their storage, cursor and identity adapters.
 *
 * @author Jhon E. Perez Y. <jhonperez@cbit-online.com>
 * @version 1.0.0
 */
import type { AttentionOperation } from "../domain/attention-operation.js";
import type { OperationReceipt } from "../domain/operation-receipt.js";
import type { ActiveVisitItem, VisitRecord } from "../domain/visit.js";
import type { VerifiedSession } from "../identity/identity-port.js";

export interface CursorPosition {
  readonly updatedAt: string;
  readonly visitId: string;
}

export interface CursorPort {
  encode(position: CursorPosition, scope: string): string;
  decode(token: string, scope: string): CursorPosition | null;
}

export interface AttentionStore {
  isReady(): Promise<boolean>;
  submit(input: {
    readonly session: VerifiedSession;
    readonly siteId: string;
    readonly operation: AttentionOperation;
    readonly requestDigest: string;
  }): Promise<OperationReceipt>;
  listActive(input: {
    /** Server-derived owner from the verified session; never supplied by the client. */
    readonly subjectId: string;
    readonly position: CursorPosition | null;
    readonly pageSize: number;
  }): Promise<{ readonly items: readonly ActiveVisitItem[]; readonly hasMore: boolean }>;
  getVisit(input: {
    readonly visitId: string;
    /** Server-derived owner from the verified session; never supplied by the client. */
    readonly subjectId: string;
  }): Promise<VisitRecord | null>;
}

export interface RequestIdentity {
  readonly session: VerifiedSession;
  readonly siteId: string;
}
