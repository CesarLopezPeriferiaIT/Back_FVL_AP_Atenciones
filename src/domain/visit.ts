/**
 * Visit record and active visit list entities.
 *
 * @author Jhon E. Perez Y. <jhonperez@cbit-online.com>
 * @version 1.0.0
 */
import type { ProtectedPayload } from "./protected-payload.js";

export type VisitStatus = "active" | "closed";

export interface VisitRecord {
  readonly visitId: string;
  readonly episodeId: string;
  readonly siteId: string;
  readonly status: VisitStatus;
  readonly serverVersion: string;
  readonly updatedAt: string;
  readonly protectedSnapshot: ProtectedPayload;
  readonly protectedSummary: ProtectedPayload;
}

export interface ActiveVisitItem {
  readonly visitId: string;
  readonly serverVersion: string;
  readonly updatedAt: string;
  readonly protectedSummary: ProtectedPayload;
}

export interface ActiveVisitEnvelope {
  readonly message: string;
  readonly error: false;
  readonly code: "OK";
  readonly data: {
    readonly items: readonly ActiveVisitItem[];
    readonly nextCursor: string | null;
  };
}

export interface VisitSnapshotEnvelope {
  readonly message: string;
  readonly error: false;
  readonly code: "OK";
  readonly data: {
    readonly visitId: string;
    readonly serverVersion: string;
    readonly protectedSnapshot: ProtectedPayload;
  };
}
