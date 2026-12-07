import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";
import { parse } from "yaml";

const contractPath = fileURLToPath(
  new URL("../../aidlc-docs/construction/contracts/atenciones-v1.openapi.yaml", import.meta.url),
);
const document = parse(await readFile(contractPath, "utf8"));
assert.equal(document.openapi, "3.1.0");

const expectedOperations = [
  ["/ap/sync/operations", "post", "submitAttentionOperation"],
  ["/ap/visits/active", "get", "getActiveVisits"],
  ["/ap/visits/{visitId}/snapshot", "get", "getProtectedVisitSnapshot"],
];
for (const [path, method, operationId] of expectedOperations) {
  assert.equal(document.paths?.[path]?.[method]?.operationId, operationId);
}

const ajv = new Ajv2020({ allErrors: true, strict: false, validateFormats: false });
const schemas = document.components?.schemas ?? {};
const schemaBase = "https://contracts.fvl.invalid/atenciones-v1/";
const replaceSchemaRefs = (value) => {
  if (Array.isArray(value)) return value.map(replaceSchemaRefs);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      typeof item === "string" && item.startsWith("#/components/schemas/")
        ? `${schemaBase}${item.slice("#/components/schemas/".length)}`
        : replaceSchemaRefs(item),
    ]),
  );
};
for (const [name, schema] of Object.entries(schemas)) {
  ajv.addSchema({ ...replaceSchemaRefs(schema), $id: `${schemaBase}${name}` });
}
for (const name of Object.keys(schemas)) {
  assert.doesNotThrow(
    () => ajv.compile({ $ref: `${schemaBase}${name}` }),
    `Invalid schema: ${name}`,
  );
}

const operationSchema = schemas.AttentionOperation;
assert.deepEqual(
  operationSchema.required,
  [
    "schemaVersion",
    "operationId",
    "visitId",
    "episodeId",
    "eventType",
    "capturedAt",
    "baseServerVersion",
    "resourceVersions",
    "protectedPayload",
    "protectedSnapshot",
    "protectedSummary",
  ],
);
assert.equal(operationSchema.additionalProperties, false);
console.info("OpenAPI U-04: paths and component schemas structurally valid");
