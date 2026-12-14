/**
 * Serialization rules for the protected payload, snapshot and summary of a visit.
 *
 * @author Jhon E. Perez Y. <jhonperez@cbit-online.com>
 * @version 1.0.0
 */

export interface ProtectedPayload {
  readonly profile: string;
  readonly mediaType: string;
  readonly encoding: "base64";
  readonly keyId?: string | null;
  readonly value: string;
}

export interface ProtectedVisitArtifacts {
  readonly snapshot: ProtectedPayload;
  readonly summary: ProtectedPayload;
}

export function serializeProtectedPayload(payload: ProtectedPayload): string {
  return JSON.stringify({
    profile: payload.profile,
    mediaType: payload.mediaType,
    encoding: payload.encoding,
    ...(payload.keyId === undefined ? {} : { keyId: payload.keyId }),
    value: payload.value,
  });
}

export function parseProtectedPayload(value: string): ProtectedPayload | null {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const payload = parsed as Record<string, unknown>;
    const keys = Object.keys(payload).sort();
    const expected = ["encoding", "keyId", "mediaType", "profile", "value"];
    const optionalKeyIdExpected = ["encoding", "mediaType", "profile", "value"];
    if (
      keys.join("|") !== expected.join("|") &&
      keys.join("|") !== optionalKeyIdExpected.join("|")
    ) {
      return null;
    }
    if (
      typeof payload.profile !== "string" ||
      typeof payload.mediaType !== "string" ||
      payload.encoding !== "base64" ||
      typeof payload.value !== "string" ||
      (payload.keyId !== undefined &&
        payload.keyId !== null &&
        typeof payload.keyId !== "string")
    ) {
      return null;
    }
    return {
      profile: payload.profile,
      mediaType: payload.mediaType,
      encoding: "base64",
      ...(payload.keyId === undefined
        ? {}
        : { keyId: payload.keyId as string | null }),
      value: payload.value,
    };
  } catch {
    return null;
  }
}
