/**
 * Attention operation entity received from the mobile app.
 *
 * @author Jhon E. Perez Y. <jhonperez@cbit-online.com>
 * @version 1.0.0
 */
import type { ProtectedPayload } from "./protected-payload.js";

export interface AttentionOperation {
  readonly schemaVersion: "1.0";
  readonly operationId: string;
  readonly visitId: string;
  readonly episodeId: string;
  readonly eventType: string;
  readonly capturedAt: string;
  readonly baseServerVersion: string | null;
  readonly resourceVersions: {
    readonly ruleSetId: string;
    readonly contentBundleId?: string | null;
  };
  readonly protectedPayload: ProtectedPayload;
  readonly protectedSnapshot: ProtectedPayload;
  readonly protectedSummary: ProtectedPayload;
}
