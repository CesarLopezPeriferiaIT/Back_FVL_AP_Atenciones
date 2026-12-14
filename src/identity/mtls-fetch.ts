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
}

/** Creates an HTTPS-only fetch transport whose client certificate and trust root are mounted by the runtime. */
export function createMutualTlsFetch(files: MutualTlsFiles): typeof fetch {
  if (!files.certificatePath || !files.privateKeyPath || !files.caCertificatePath) {
    throw new Error("La identidad institucional requiere rutas de certificado, llave y CA");
  }

  const agent = new Agent({
    cert: readFileSync(files.certificatePath),
    key: readFileSync(files.privateKeyPath),
    ca: readFileSync(files.caCertificatePath),
    rejectUnauthorized: true,
  });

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
