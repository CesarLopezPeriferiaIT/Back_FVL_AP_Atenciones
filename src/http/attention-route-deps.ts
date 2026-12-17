/**
 * Dependencies required by the attention HTTP routes.
 *
 * @author Jhon E. Perez Y. <jhonperez@cbit-online.com>
 * @version 1.0.0
 */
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
  /** Avisa que se guardó una operación nueva (adelanta la proyección a las tablas mat_*). */
  readonly onOperationAccepted?: () => void;
}
