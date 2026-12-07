import type { AttentionStore, CursorPort } from "../application/ports.js";
import type { IdentityPort } from "../identity/identity-port.js";

export interface AttentionRouteDeps {
  readonly identity: IdentityPort;
  readonly store: AttentionStore;
  readonly cursors: CursorPort | null;
  readonly validationTimeoutMs: number;
  readonly maxOperationBytes: number;
  readonly activeVisitsPageSize: number;
  readonly identityConfigured: boolean;
  readonly identityReady?: () => Promise<boolean>;
}
