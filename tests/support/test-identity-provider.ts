import type {
  IdentityPort,
  VerifiedSession,
} from "../../src/identity/identity-port.js";

export const testSession: VerifiedSession = {
  subject: "cuenta-prueba",
  installationId: "instalacion-prueba",
  activeSiteId: "sede-prueba",
};

export function createTestIdentityProvider(
  session: VerifiedSession = testSession,
): IdentityPort {
  return {
    async validateSession({ accessToken, apiKey }) {
      if (accessToken !== "token-prueba") return { kind: "unauthenticated" };
      if (apiKey === "instalacion-revocada")
        return { kind: "installation-revoked" };
      if (apiKey !== "llave-prueba") return { kind: "forbidden" };
      return { kind: "verified", session };
    },
  };
}
