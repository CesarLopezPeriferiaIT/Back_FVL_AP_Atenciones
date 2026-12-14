/**
 * AES-GCM codec for opaque pagination cursors.
 *
 * @author Jhon E. Perez Y. <jhonperez@cbit-online.com>
 * @version 1.0.0
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { CursorPort, CursorPosition } from "../../application/ports.js";
import { isUuidValue } from "../../contracts/attention-operation.js";

export class AesGcmCursorCodec implements CursorPort {
  constructor(private readonly key: Buffer) {
    if (key.byteLength !== 32) throw new RangeError("Cursor key must be 32 bytes");
  }

  encode(position: CursorPosition, scope: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    cipher.setAAD(Buffer.from(scope, "utf8"));
    const ciphertext = Buffer.concat([
      cipher.update(JSON.stringify(position), "utf8"),
      cipher.final(),
    ]);
    return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64url");
  }

  decode(token: string, scope: string): CursorPosition | null {
    try {
      const bytes = Buffer.from(token, "base64url");
      if (bytes.byteLength < 29 || bytes.toString("base64url") !== token) return null;
      const iv = bytes.subarray(0, 12);
      const tag = bytes.subarray(12, 28);
      const ciphertext = bytes.subarray(28);
      const decipher = createDecipheriv("aes-256-gcm", this.key, iv);
      decipher.setAAD(Buffer.from(scope, "utf8"));
      decipher.setAuthTag(tag);
      const clear = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      const value: unknown = JSON.parse(clear.toString("utf8"));
      if (!value || typeof value !== "object" || Array.isArray(value)) return null;
      const position = value as Record<string, unknown>;
      if (
        typeof position.updatedAt !== "string" ||
        !Number.isFinite(Date.parse(position.updatedAt)) ||
        typeof position.visitId !== "string" ||
        !isUuidValue(position.visitId) ||
        Object.keys(position).length !== 2
      ) {
        return null;
      }
      return { updatedAt: position.updatedAt, visitId: position.visitId };
    } catch {
      return null;
    }
  }
}

export function createCursorCodec(value: string | undefined): AesGcmCursorCodec | null {
  if (!value) return null;
  try {
    const key = Buffer.from(value, "base64");
    if (key.byteLength !== 32 || key.toString("base64") !== value) return null;
    return new AesGcmCursorCodec(key);
  } catch {
    return null;
  }
}
