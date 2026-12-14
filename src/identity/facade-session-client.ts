/**
 * Client that validates the user session against the Login authorization facade.
 *
 * @author Jhon E. Perez Y. <jhonperez@cbit-online.com>
 * @version 1.0.0
 */
import { randomUUID } from "node:crypto";
import type { IdentityPort, VerifiedSession } from "./identity-port.js";

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const nonBlank = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;
function session(value: unknown): VerifiedSession | null {
  if (!record(value) || !nonBlank(value.subject) || !nonBlank(value.installationId) ||
      !nonBlank(value.activeSiteId)) return null;
  return {
    subject: value.subject,
    installationId: value.installationId,
    activeSiteId: value.activeSiteId,
  };
}

export function createFacadeSessionClient(
  baseUrl: string,
  fetcher: typeof fetch = fetch,
): IdentityPort {
  const base = new URL(baseUrl);
  if (base.protocol !== "https:" || base.username || base.password || base.search || base.hash) {
    throw new Error("AP_IDENTITY_FACADE_URL requiere una base HTTPS sin credenciales, query ni fragmento");
  }
  const endpoint = new URL("authorization/session-context", base.href.endsWith("/") ? base : base.href + "/");
  return {
    async validateSession({ accessToken, apiKey }, signal) {
      try {
        const response = await fetcher(endpoint, {
          method: "POST",
          redirect: "error",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "X-API-Key": apiKey,
            "X-Request-Id": randomUUID(),
          },
          signal,
        });
        if (response.status === 401) return { kind: "unauthenticated" };
        if (response.status === 403) {
          const denied: unknown = await response.json().catch(() => null);
          return { kind: record(denied) && denied.code === "INSTALLATION_KEY_REVOKED"
            ? "installation-revoked" : "forbidden" };
        }
        if (response.status !== 200) return { kind: "unavailable" };
        const body: unknown = await response.json();
        const verified = session(body);
        return verified ? { kind: "verified", session: verified } : { kind: "unavailable" };
      } catch {
        return { kind: "unavailable" };
      }
    },
  };
}
