import assert from "node:assert/strict";
import test from "node:test";
import { createMutualTlsFetch, isMutualTlsConfigured, mutualTlsFromEnv } from "../../src/identity/mtls-fetch.js";

test("requires client certificate, private key and CA (path or inline PEM)", () => {
  assert.throws(
    () => createMutualTlsFetch({ certificatePath: "", privateKeyPath: "", caCertificatePath: "" }),
    /certificado, llave y CA/,
  );
});

const pem = (label: string): string => `-----BEGIN ${label}-----\nZmFrZQ==\n-----END ${label}-----\n`;
const b64 = (text: string): string => Buffer.from(text).toString("base64");
const inline = {
  certificatePath: "",
  privateKeyPath: "",
  caCertificatePath: "",
  certificatePemBase64: b64(pem("CERTIFICATE")),
  privateKeyPemBase64: b64(pem("PRIVATE KEY")),
  caCertificatePemBase64: b64(pem("CERTIFICATE")),
};

test("reads each piece from its mounted path or from its single-line base64 PEM", () => {
  const files = mutualTlsFromEnv({
    AP_IDENTITY_MTLS_CERT_PATH: "/run/ap-tls/client.crt",
    AP_IDENTITY_MTLS_KEY_PEM_BASE64: inline.privateKeyPemBase64,
    AP_IDENTITY_MTLS_CA_PEM_BASE64: inline.caCertificatePemBase64,
  });
  assert.equal(files.certificatePath, "/run/ap-tls/client.crt");
  assert.equal(files.privateKeyPemBase64, inline.privateKeyPemBase64);
  assert.equal(isMutualTlsConfigured(files), true);
  assert.equal(isMutualTlsConfigured({ ...files, caCertificatePemBase64: "" }), false);
});

test("builds the transport from inline PEM without reading files", () => {
  // Las rutas están vacías: si intentara leer un archivo fallaría con ENOENT.
  assert.equal(typeof createMutualTlsFetch(inline), "function");
  assert.equal(typeof createMutualTlsFetch({ ...inline, certificatePemBase64: ` ${inline.certificatePemBase64.slice(0, 10)}\n${inline.certificatePemBase64.slice(10)} ` }), "function");
});

test("rejects a piece configured both by path and by inline PEM", () => {
  assert.throws(() => createMutualTlsFetch({ ...inline, privateKeyPath: "/run/ap-tls/client.key" }), /AP_IDENTITY_MTLS_KEY_PATH o AP_IDENTITY_MTLS_KEY_PEM_BASE64, no ambos/);
});

test("rejects an inline value that does not decode to a PEM", () => {
  assert.throws(() => createMutualTlsFetch({ ...inline, caCertificatePemBase64: b64("no es un certificado") }), /AP_IDENTITY_MTLS_CA_PEM_BASE64 no contiene un PEM/);
});
