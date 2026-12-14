/**
 * JSON schema validation for incoming attention operation envelopes.
 *
 * @author Jhon E. Perez Y. <jhonperez@cbit-online.com>
 * @version 1.0.0
 */
import { type AnySchema } from "ajv";
import { Ajv2020 } from "ajv/dist/2020.js";
import type { AttentionOperation } from "../domain/attention-operation.js";
import type { ProtectedPayload } from "../domain/protected-payload.js";

export type { AttentionOperation } from "../domain/attention-operation.js";
export type { ProtectedPayload } from "../domain/protected-payload.js";

const protectedPayloadSchema = {
  type: "object",
  additionalProperties: false,
  required: ["profile", "mediaType", "encoding", "value"],
  properties: {
    profile: { type: "string" },
    mediaType: { type: "string" },
    encoding: { type: "string", const: "base64" },
    keyId: { type: ["string", "null"] },
    value: { type: "string" },
  },
} satisfies AnySchema;

const attentionOperationSchema = {
  type: "object",
  additionalProperties: false,
  required: [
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
  properties: {
    schemaVersion: { type: "string", const: "1.0" },
    operationId: { type: "string" },
    visitId: { type: "string" },
    episodeId: { type: "string", minLength: 1, maxLength: 128 },
    eventType: { type: "string", minLength: 1, maxLength: 64 },
    capturedAt: { type: "string" },
    baseServerVersion: { type: ["string", "null"] },
    resourceVersions: {
      type: "object",
      additionalProperties: false,
      required: ["ruleSetId"],
      properties: {
        ruleSetId: { type: "string" },
        contentBundleId: { type: ["string", "null"] },
      },
    },
    protectedPayload: protectedPayloadSchema,
    protectedSnapshot: protectedPayloadSchema,
    protectedSummary: protectedPayloadSchema,
  },
} satisfies AnySchema;

const ajv = new Ajv2020({ allErrors: true, strict: false, validateFormats: false });
const validateSchema = ajv.compile(attentionOperationSchema);

export type OperationValidation =
  | { readonly valid: true; readonly value: AttentionOperation }
  | { readonly valid: false; readonly issue: string };

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const isoDateTimePattern =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const canonicalBase64Pattern = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function isUuid(value: string): boolean {
  return uuidPattern.test(value);
}

function isDateTime(value: string): boolean {
  return isoDateTimePattern.test(value) && Number.isFinite(Date.parse(value));
}

function isCanonicalPayload(payload: ProtectedPayload): boolean {
  if (!canonicalBase64Pattern.test(payload.value)) return false;
  return Buffer.from(payload.value, "base64").toString("base64") === payload.value;
}

export function validateAttentionOperation(input: unknown): OperationValidation {
  if (!validateSchema(input)) return { valid: false, issue: "INVALID_ENVELOPE" };
  const operation = input as unknown as AttentionOperation;
  if (
    !isUuid(operation.operationId) ||
    !isUuid(operation.visitId) ||
    !isDateTime(operation.capturedAt)
  ) {
    return { valid: false, issue: "INVALID_ENVELOPE" };
  }
  if (
    !isCanonicalPayload(operation.protectedPayload) ||
    !isCanonicalPayload(operation.protectedSnapshot) ||
    !isCanonicalPayload(operation.protectedSummary)
  ) {
    return { valid: false, issue: "INVALID_PROTECTED_PAYLOAD" };
  }
  return { valid: true, value: operation };
}

export function isUuidValue(value: string): boolean {
  return isUuid(value);
}
