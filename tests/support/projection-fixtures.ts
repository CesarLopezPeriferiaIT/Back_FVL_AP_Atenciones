import type { ProjectionSource } from "../../src/projection/projection-model.js";

export const subjectId = "a1b2c3d4-0000-4000-8000-000000000001";
export const visitId = "b1b2c3d4-0000-4000-8000-000000000002";
export const episodeId = "c1b2c3d4-0000-4000-8000-000000000003";
export const ruleSetId = "ap-reglas-59ece34cd23b3625";

export function plainPart(value: unknown, profile = "plain-json-v1"): string {
  return JSON.stringify({
    profile,
    mediaType: "application/json",
    encoding: "base64",
    keyId: null,
    value: Buffer.from(JSON.stringify(value), "utf8").toString("base64"),
  });
}

export function stepSource(
  screenId: string,
  fields: Record<string, unknown>,
  overrides: Partial<ProjectionSource> = {},
  payloadOverrides: Record<string, unknown> = {},
): ProjectionSource {
  return {
    installationId: "d1b2c3d4-0000-4000-8000-000000000004",
    subjectId,
    operationId: "e1b2c3d4-0000-4000-8000-000000000005",
    visitId,
    episodeId,
    eventType: "AP_STEP_SAVED",
    capturedAt: new Date("2026-12-17T15:00:00.000Z"),
    baseServerVersion: null,
    resultServerVersion: "1",
    requestDigest: Buffer.alloc(32, 7),
    protectedPayload: plainPart({
      episodeId,
      openedAt: "2026-12-17T14:55:00.000Z",
      screenId,
      fields,
      ruleSetId,
      eventType: "AP_STEP_SAVED",
      ...payloadOverrides,
    }),
    protectedSnapshot: plainPart({ id: visitId, screen: "P-02" }),
    ...overrides,
  };
}

export const eligibilityFields = {
  eg_semanas: 38,
  eg_dias: 2,
  embarazo_gemelar: false,
  cesarea_previa: false,
  presentacion: "Cefálica",
  elegibilidad: "Elegible",
};
