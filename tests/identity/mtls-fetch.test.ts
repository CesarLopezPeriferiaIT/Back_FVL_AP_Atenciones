import assert from "node:assert/strict";
import test from "node:test";
import { createMutualTlsFetch } from "../../src/identity/mtls-fetch.js";

test("requires mounted client certificate, private key and CA paths", () => {
  assert.throws(
    () => createMutualTlsFetch({ certificatePath: "", privateKeyPath: "", caCertificatePath: "" }),
    /certificado, llave y CA/,
  );
});
