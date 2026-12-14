/**
 * Identity port and verified session types.
 *
 * @author Jhon E. Perez Y. <jhonperez@cbit-online.com>
 * @version 1.0.0
 */

export interface IdentityCredentials {
  readonly accessToken: string;
  readonly apiKey: string;
}

export interface VerifiedSession {
  readonly subject: string;
  readonly installationId: string;
  /** Operational visit/resource context, never an authorization grant. */
  readonly activeSiteId: string;
}

export type IdentityResult =
  | { readonly kind: "verified"; readonly session: VerifiedSession }
  | {
      readonly kind:
        | "unauthenticated"
        | "forbidden"
        | "installation-revoked"
        | "unavailable";
    };

export interface IdentityPort {
  validateSession(
    credentials: IdentityCredentials,
    signal: AbortSignal,
  ): Promise<IdentityResult>;
}

export async function validateWithinDeadline(
  identity: IdentityPort,
  credentials: IdentityCredentials,
  timeoutMs: number,
): Promise<IdentityResult> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<IdentityResult>((resolve) => {
    timer = setTimeout(() => {
      resolve({ kind: "unavailable" });
      controller.abort();
    }, timeoutMs);
  });

  try {
    return await Promise.race([
      identity.validateSession(credentials, controller.signal),
      deadline,
    ]);
  } catch {
    return { kind: "unavailable" };
  } finally {
    clearTimeout(timer);
  }
}
