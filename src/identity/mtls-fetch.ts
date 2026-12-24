/**
 * Fetch client with mutual TLS for calls to the authorization facade.
 *
 * @author Jhon E. Perez Y. <jhonperez@cbit-online.com>
 * @version 1.0.0
 */
import { readFileSync } from "node:fs";
import { request as httpsRequest, Agent } from "node:https";

export interface MutualTlsFiles {
  readonly certificatePath: string;
  readonly privateKeyPath: string;
  readonly caCertificatePath: string;
  /** Alternativa a cada ruta: el PEM codificado en base64 en una sola línea (runtimes que solo entregan variables). */
  readonly certificatePemBase64?: string;
  readonly privateKeyPemBase64?: string;
  readonly caCertificatePemBase64?: string;
}

/** Lee del entorno la configuración mTLS: por cada pieza, ruta montada (`*_PATH`) o PEM en base64 (`*_PEM_BASE64`). */
export function mutualTlsFromEnv(env: NodeJS.ProcessEnv = process.env): MutualTlsFiles {
  return {
    certificatePath: env.AP_IDENTITY_MTLS_CERT_PATH ?? "",
    privateKeyPath: env.AP_IDENTITY_MTLS_KEY_PATH ?? "",
    caCertificatePath: env.AP_IDENTITY_MTLS_CA_PATH ?? "",
    certificatePemBase64: env.AP_IDENTITY_MTLS_CERT_PEM_BASE64 ?? "",
    privateKeyPemBase64: env.AP_IDENTITY_MTLS_KEY_PEM_BASE64 ?? "",
    caCertificatePemBase64: env.AP_IDENTITY_MTLS_CA_PEM_BASE64 ?? "",
  };
}

const PIECES = [
  ["certificatePath", "certificatePemBase64", "AP_IDENTITY_MTLS_CERT"],
  ["privateKeyPath", "privateKeyPemBase64", "AP_IDENTITY_MTLS_KEY"],
  ["caCertificatePath", "caCertificatePemBase64", "AP_IDENTITY_MTLS_CA"],
] as const;

const inlineOf = (value: string | undefined): string => value?.replace(/\s+/g, "") ?? "";

/** True cuando el certificado, la llave y la CA tienen cada uno una ruta o un PEM en base64. */
export function isMutualTlsConfigured(files: MutualTlsFiles): boolean {
  return PIECES.every(([path, inline]) => Boolean(files[path]) || Boolean(inlineOf(files[inline])));
}

function material(files: MutualTlsFiles, [path, inline, name]: (typeof PIECES)[number]): Buffer {
  const encoded = inlineOf(files[inline]);
  if (files[path] && encoded) throw new Error(`Configure ${name}_PATH o ${name}_PEM_BASE64, no ambos`);
  if (!encoded) return readFileSync(files[path]);
  const pem = Buffer.from(encoded, "base64");
  if (!pem.toString("utf8").includes("-----BEGIN ")) throw new Error(`${name}_PEM_BASE64 no contiene un PEM en base64`);
  return pem;
}

/** Creates an HTTPS-only fetch transport with the client certificate and trust root (mounted files or inline PEM). */
export function createMutualTlsFetch(files: MutualTlsFiles): typeof fetch {
  if (!isMutualTlsConfigured(files)) {
    throw new Error("La identidad institucional requiere certificado, llave y CA (ruta o PEM en base64)");
  }

  const [cert, key, ca] = PIECES.map((piece) => material(files, piece));
  const agent = new Agent({ cert, key, ca, rejectUnauthorized: true });

  return async (input, init = {}) => {
    const requestUrl = input instanceof Request
      ? input.url
      : input instanceof URL
        ? input.href
        : input;
    const url = new URL(requestUrl);
    if (url.protocol !== "https:") throw new Error("La fachada institucional requiere HTTPS");

    const inheritedHeaders = input instanceof Request ? input.headers : undefined;
    const headers = new Headers(inheritedHeaders);
    new Headers(init.headers).forEach((value, key) => headers.set(key, value));

    return new Promise<Response>((resolve, reject) => {
      const request = httpsRequest(url, {
        method: init.method ?? (input instanceof Request ? input.method : "GET"),
        headers: Object.fromEntries(headers.entries()),
        agent,
        signal: init.signal ?? (input instanceof Request ? input.signal : undefined),
      }, (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer | string) => chunks.push(Buffer.from(chunk)));
        response.on("error", reject);
        response.on("end", () => {
          const responseHeaders = new Headers();
          for (const [name, value] of Object.entries(response.headers)) {
            if (Array.isArray(value)) value.forEach((item) => responseHeaders.append(name, item));
            else if (typeof value === "string") responseHeaders.set(name, value);
          }
          const status = response.statusCode ?? 502;
          const body = Buffer.concat(chunks);
          resolve(new Response(body.length ? body : null, {
            status,
            statusText: response.statusMessage,
            headers: responseHeaders,
          }));
        });
      });
      request.on("error", reject);
      if (init.body !== undefined && init.body !== null) {
        if (typeof init.body === "string" || Buffer.isBuffer(init.body)) request.write(init.body);
        else request.write(String(init.body));
      }
      request.end();
    });
  };
}
