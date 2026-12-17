import { createHash } from "node:crypto";

/** Espacio de nombres fijo de AP para los identificadores derivados (UUID v5, RFC 9562). */
const AP_NAMESPACE = Buffer.from("5f2d8f0c1b7a4e3b9c6d0e1f2a3b4c5d", "hex");

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

/**
 * UUID v5 determinista: el mismo nombre produce siempre el mismo identificador. Así,
 * reprocesar una operación no duplica filas en las tablas `mat_*`.
 */
export function deterministicUuid(name: string): string {
  const hash = createHash("sha1").update(AP_NAMESPACE).update(name, "utf8").digest();
  const bytes = Buffer.from(hash.subarray(0, 16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
