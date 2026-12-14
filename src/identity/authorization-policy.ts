/**
 * Capabilities and authorization rules for AP session and attention access.
 *
 * @author Jhon E. Perez Y. <jhonperez@cbit-online.com>
 * @version 1.0.0
 */
import { createHash } from "node:crypto";
import type { VerifiedSession } from "./identity-port.js";

export const SESSION_CONTEXT_CAPABILITY = "ap:session:read";
// These capabilities are the same for every authenticated AP professional; they are not role/site grants.
export const ATTENTION_READ_CAPABILITY = "ap:visit:read";
export const ATTENTION_WRITE_CAPABILITY = "ap:visit:write";

export interface ApSessionContext {
  readonly subject: string;
  readonly siteId: string;
  readonly capabilities: readonly string[];
  readonly scopeHash: string;
  readonly compatibility: { readonly sessionContractVersion: 1 };
}

export function hasValidSessionContext(
  session: VerifiedSession,
  siteId: string,
): boolean {
  return Boolean(session.subject && session.installationId && session.activeSiteId && siteId.trim());
}

export function resolveSessionContext(
  session: VerifiedSession,
): ApSessionContext | null {
  const siteId = session.activeSiteId;
  if (!session.subject || !session.installationId || !siteId) return null;
  const capabilities = [
    SESSION_CONTEXT_CAPABILITY,
    ATTENTION_READ_CAPABILITY,
    ATTENTION_WRITE_CAPABILITY,
    "ap:sync:read",
    "ap:sync:write",
    "ap:rules:read",
    "ap:content:read",
  ];
  const scope = [
    session.subject,
    session.installationId,
    siteId,
  ];
  const scopeHash = createHash("sha256")
    .update(JSON.stringify(scope))
    .digest("hex");

  return {
    subject: session.subject,
    siteId,
    capabilities,
    scopeHash,
    compatibility: { sessionContractVersion: 1 },
  };
}
