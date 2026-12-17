import assert from "node:assert/strict";
import { test } from "node:test";
import { translateHu01To05 } from "../../src/projection/hu01-05-translator.js";
import type { ProjectionPlan, ProjectionSource } from "../../src/projection/projection-model.js";
import { ProjectionMappingError } from "../../src/projection/projection-model.js";
import {
  ProjectionDataError,
  Projector,
  type ProjectionState,
  type ProjectionStore,
} from "../../src/projection/projector.js";
import { buildProjectionBatch, MUNICIPIO_NOT_IN_CATALOG, type SqlBatch } from "../../src/projection/sql-batch.js";
import { eligibilityFields, plainPart, stepSource } from "../support/projection-fixtures.js";

test("lote SQL: idempotente, con versión de reglas, visita, evento, detalle, sincronización y auditoría", () => {
  const batch = buildProjectionBatch(translateHu01To05(stepSource("P-01", eligibilityFields)));
  assert.ok(batch.statement.startsWith("IF EXISTS (SELECT 1 FROM dbo.mat_sync_operacion WITH (UPDLOCK, HOLDLOCK) WHERE id = @operation_id) RETURN;"));
  assert.ok(!batch.statement.includes("ap_atencion_"));
  for (const fragment of [
    "INSERT dbo.mat_parametro_version",
    "IF NOT EXISTS (SELECT 1 FROM dbo.mat_episodio",
    "INSERT dbo.mat_visita (id, episodio_id, app, usuario_id, inicio_en, paso_actual)",
    "'ABIERTA'",
    "IF NOT EXISTS (SELECT 1 FROM dbo.mat_evento WHERE id = @e0_id)",
    "INSERT dbo.mat_ap_elegibilidad (evento_id, eg_semanas, eg_dias, gemelar, cesarea_previa, presentacion, elegible)",
    "SELECT TOP (1) id FROM dbo.mat_evento WITH (UPDLOCK, HOLDLOCK)",
    "corrige_evento_id",
    "CONVERT(binary(8), @version_resultado)",
    "'PROYECCION'",
  ]) {
    assert.ok(batch.statement.includes(fragment), fragment);
  }
  assert.ok(!batch.statement.includes("THROW"));
  assert.ok(!batch.statement.includes("fin_en = @fin_en"));
  const names = batch.params.map((param) => param.name);
  assert.equal(new Set(names).size, names.length);
  // Cada parámetro del texto tiene su valor.
  for (const used of batch.statement.match(/@[a-z0-9_]+/g) ?? []) {
    if (["@pv"].includes(used) || /^@(e|s)\d+_(prev|orden)$/.test(used)) continue;
    assert.ok(names.includes(used.slice(1)), used);
  }
});

test("lote SQL: municipio validado contra el catálogo, signos con visita y cierre de la visita", () => {
  const admission = buildProjectionBatch(translateHu01To05(stepSource("P-02", {
    fecha_nacimiento: "2000-05-10", municipio: "Cali · Valle del Cauca (76001)",
  })));
  assert.ok(admission.statement.includes(`THROW ${MUNICIPIO_NOT_IN_CATALOG}`));
  assert.ok(admission.statement.includes("INSERT dbo.mat_antecedente_obstetrico"));
  const signs = buildProjectionBatch(translateHu01To05(stepSource("P-03", { tas: 120, tad: 80 })));
  assert.ok(signs.statement.includes("sin_peso_talla, visita_id)"));
  const closed = buildProjectionBatch(translateHu01To05(stepSource("P-02", { fecha_cierre: "2026-12-17T21:00:00Z" }, { eventType: "VISIT_CLOSED" }, { eventType: "VISIT_CLOSED" })));
  assert.ok(closed.statement.includes("INSERT dbo.mat_estado_visita (id, visita_id, orden, estado, ocurrido_en, usuario_id, motivo, continua_atencion)"));
  assert.ok(closed.statement.includes("UPDATE dbo.mat_visita SET fin_en = @fin_en"));
  assert.ok(closed.statement.includes("UPDATE dbo.mat_episodio SET cerrado_en = @fin_en"));
  assert.ok(!closed.statement.includes("INSERT dbo.mat_evento"));
});

test("lote SQL: un evento repetible no busca un evento anterior que corregir", () => {
  const plan = translateHu01To05(stepSource("P-05", { fcf: 140 }));
  const batch = buildProjectionBatch({ ...plan, eventos: [{ ...plan.eventos[0]!, corrigeAnterior: false }] });
  assert.ok(batch.statement.includes("DECLARE @e0_prev uniqueidentifier = NULL;"));
  assert.ok(!batch.statement.includes("FROM dbo.mat_evento WITH"));
});

test("lote SQL: rechaza identificadores que no sean nombres de columna simples", () => {
  const plan = translateHu01To05(stepSource("P-01", eligibilityFields));
  const tampered: ProjectionPlan = {
    ...plan,
    eventos: [{ ...plan.eventos[0]!, columns: [{ column: "x; DROP TABLE y", type: "bit", value: true }] }],
  };
  assert.throws(() => buildProjectionBatch(tampered), /Identificador SQL no permitido/);
});

class FakeStore implements ProjectionStore {
  candidates: ProjectionSource[] = [];
  applied: { source: ProjectionSource; batch: SqlBatch }[] = [];
  marks: { operationId: string; state: Exclude<ProjectionState, "PROYECTADA">; reason: string }[] = [];
  applyError: (source: ProjectionSource) => Error | null = () => null;
  listError: Error | null = null;
  markError: Error | null = null;
  listCalls = 0;

  async listCandidates(): Promise<readonly ProjectionSource[]> {
    this.listCalls += 1;
    if (this.listError) throw this.listError;
    const list = this.candidates;
    this.candidates = [];
    return list;
  }
  async apply(source: ProjectionSource, batch: SqlBatch): Promise<void> {
    const error = this.applyError(source);
    if (error) throw error;
    this.applied.push({ source, batch });
  }
  async mark(source: ProjectionSource, state: Exclude<ProjectionState, "PROYECTADA">, reason: string): Promise<void> {
    if (this.markError) throw this.markError;
    this.marks.push({ operationId: source.operationId, state, reason });
  }
}

const options = { batchSize: 10, intervalMs: 1_000, retryMinutes: 15 };
const op = (id: string, screen: string, fields: Record<string, unknown>, overrides: Partial<ProjectionSource> = {}) =>
  stepSource(screen, fields, { operationId: `e1b2c3d4-0000-4000-8000-00000000000${id}`, ...overrides });

test("proyecta lo legible y deja en la bandeja lo que no se puede guardar, con su motivo", async () => {
  const store = new FakeStore();
  const logs: Record<string, unknown>[] = [];
  store.candidates = [
    op("1", "P-01", eligibilityFields),
    op("2", "P-06", {}),
    op("3", "P-01", eligibilityFields, { protectedPayload: plainPart({}, "aes-256-gcm-device-v1") }),
    op("4", "P-02", { fecha_nacimiento: "2000-05-10", municipio: "X (99999)" }),
    op("5", "P-03", { tas: 120, tad: 80 }),
  ];
  store.applyError = (source) => {
    if (source.operationId.endsWith("4")) return new ProjectionDataError(`SQL ${MUNICIPIO_NOT_IN_CATALOG}: municipio`);
    if (source.operationId.endsWith("5")) return new Error("ECONNRESET");
    return null;
  };
  const result = await new Projector(store, { ...options, log: (event) => logs.push(event) }).runOnce();
  assert.deepEqual(result, { projected: 1, pendingMapping: 2, unreadable: 1, failed: 1 });
  assert.equal(store.applied.length, 1);
  assert.deepEqual(store.marks.map((mark) => [mark.operationId.slice(-1), mark.state]), [
    ["2", "PENDIENTE_MAPEO"],
    ["3", "NO_LEGIBLE"],
    ["4", "PENDIENTE_MAPEO"],
  ]);
  assert.match(store.marks[0]!.reason, /fuera del alcance/);
  // El fallo de conexión no se marca: la operación sigue pendiente para la próxima pasada.
  assert.ok(!store.marks.some((mark) => mark.operationId.endsWith("5")));
  assert.deepEqual(logs.map((log) => [log.event, log.state]), [
    ["ap-projection-pending", "PENDIENTE_MAPEO"],
    ["ap-projection-pending", "NO_LEGIBLE"],
    ["ap-projection-pending", "PENDIENTE_MAPEO"],
    ["ap-projection-run", undefined],
  ]);
  assert.equal(logs[0]!.operationId, "e1b2c3d4-0000-4000-8000-000000000002");
  assert.match(String(logs[0]!.reason), /fuera del alcance/);
  assert.deepEqual(logs[3], { event: "ap-projection-run", projected: 1, pendingMapping: 2, unreadable: 1, failed: 1 });
});

test("sin base disponible o sin poder marcar, el proyector no se cae", async () => {
  const store = new FakeStore();
  const logs: Record<string, unknown>[] = [];
  store.listError = new Error("sin conexión");
  const projector = new Projector(store, { ...options, log: (event) => logs.push(event) });
  assert.deepEqual(await projector.runOnce(), { projected: 0, pendingMapping: 0, unreadable: 0, failed: 1 });
  assert.deepEqual(logs, [{ event: "ap-projection-unavailable" }]);
  store.listError = null;
  store.markError = new Error("sin conexión");
  store.candidates = [op("2", "P-06", {})];
  assert.deepEqual(await projector.runOnce(), { projected: 0, pendingMapping: 0, unreadable: 0, failed: 1 });
  // Sin candidatos no registra nada.
  assert.deepEqual(await new Projector(new FakeStore(), options).runOnce(), { projected: 0, pendingMapping: 0, unreadable: 0, failed: 0 });
});

test("una sola pasada a la vez, traductor configurable y arranque con despertar", async () => {
  const store = new FakeStore();
  store.candidates = [op("1", "P-01", eligibilityFields)];
  const projector = new Projector(store, {
    ...options,
    translate: (source) => {
      if (source.operationId.endsWith("9")) throw new ProjectionMappingError("otro traductor");
      return translateHu01To05(source);
    },
  });
  const [first, second] = [projector.runOnce(), projector.runOnce()];
  assert.equal(first, second);
  await first;
  assert.equal(store.listCalls, 1);
  store.candidates = [op("9", "P-01", eligibilityFields)];
  projector.start();
  projector.start();
  projector.wake();
  await new Promise((resolve) => setTimeout(resolve, 20));
  projector.stop();
  projector.stop();
  assert.equal(store.marks[0]?.reason, "otro traductor");
  assert.equal(store.applied.length, 1);
});
