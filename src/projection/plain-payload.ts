import { parseProtectedPayload } from "../domain/protected-payload.js";
import { UnreadablePayloadError } from "./projection-model.js";

/** Perfil de la app que envía el contenido legible (decisión 2026-12-17, sin cifrado de aplicación). */
export const PLAIN_PROFILE = "plain-json-v1";

/** Lee una parte del sobre enviada con `plain-json-v1`: JSON UTF-8 en base64. */
export function readPlainPart(serialized: string): unknown {
  const payload = parseProtectedPayload(serialized);
  if (!payload) throw new UnreadablePayloadError("Sobre almacenado con formato inválido");
  if (payload.profile !== PLAIN_PROFILE) {
    throw new UnreadablePayloadError(
      `Contenido enviado con el perfil ${payload.profile}: el servidor no lo puede leer`,
    );
  }
  try {
    return JSON.parse(Buffer.from(payload.value, "base64").toString("utf8"));
  } catch {
    throw new UnreadablePayloadError("El contenido plain-json-v1 no es JSON válido");
  }
}

/** Igual que `readPlainPart`, pero devuelve `null` si la parte no es legible. */
export function tryReadPlainPart(serialized: string): unknown {
  try {
    return readPlainPart(serialized);
  } catch {
    return null;
  }
}
