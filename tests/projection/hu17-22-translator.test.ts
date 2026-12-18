import assert from "node:assert/strict";
import { test } from "node:test";
import { deterministicUuid } from "../../src/projection/deterministic-id.js";
import {
  membranesCode,
  OXYTOCIN_UNIT,
  phaseOf,
  TAKE_CORRECTION_REASON,
} from "../../src/projection/hu17-22-translator.js";
import { ProjectionMappingError, type ProjectionPlan } from "../../src/projection/projection-model.js";
import { buildProjectionBatch } from "../../src/projection/sql-batch.js";
import { PROJECTION_EVENTS, translateOperation } from "../../src/projection/translator.js";
import { plainPart, stepSource, visitId } from "../support/projection-fixtures.js";

const columns = (plan: ProjectionPlan, index = 0) =>
  Object.fromEntries(plan.eventos[index]!.columns.map((column) => [column.column, column.value]));
const snapshot = (value: Record<string, unknown>) => ({ protectedSnapshot: plainPart({ id: visitId, screen: "P-18", ...value }) });
const labor = (eventType: string, screen: string, fields: Record<string, unknown>, snap: Record<string, unknown> = {}) =>
  translateOperation(stepSource(screen, fields, { eventType, ...snapshot(snap) }, { eventType }));
const partogramId = "parto-1";
const partogramEvent = deterministicUuid(`partograma:${visitId}:${partogramId}`);

test("fase según confirmación y dilatación", () => {
  assert.equal(phaseOf(false, null), "SIN_TRABAJO");
  assert.equal(phaseOf(true, 3), "LATENTE");
  assert.equal(phaseOf(true, 5), "ACTIVA");
  assert.equal(phaseOf(true, 9), "ACTIVA");
  assert.equal(phaseOf(true, 10), "EXPULSIVO");
  assert.throws(() => phaseOf(true, null), ProjectionMappingError);
  for (const type of ["AP_LABOR_STEP", "AP_PARTOGRAM_OPENED", "AP_TAKE_RECORDED", "AP_TAKE_RECTIFIED"]) {
    assert.ok(Object.hasOwn(PROJECTION_EVENTS, type), type);
  }
});

test("P-04 con trabajo de parto confirmado: ginecología de HU-07 más la fase (HU-17)", () => {
  const plan = translateOperation(stepSource("P-04", {
    contracciones_10: 3,
    duracion_contracciones: 40,
    dilatacion: 6,
    trabajo_parto_confirmado: true,
    fecha_valoracion_parto: "2026-12-17T14:59:00.000Z",
  }, {}, { guidance: ["Iniciar partograma."] }));
  assert.deepEqual(plan.eventos.map((e) => e.clase), ["AP_GINECO", "AP_FASE"]);
  assert.deepEqual(columns(plan, 1), { fase: "ACTIVA", trabajo_confirmado: true, conducta: "Iniciar partograma." });
  assert.equal(plan.eventos[1]!.corrigeAnterior, false);
  assert.deepEqual(plan.eventos[1]!.sucedidoEn, new Date("2026-12-17T14:59:00.000Z"));
  const sinTrabajo = translateOperation(stepSource("P-04", { dilatacion: 2, trabajo_parto_confirmado: false }));
  assert.deepEqual(columns(sinTrabajo, 1), { fase: "SIN_TRABAJO", trabajo_confirmado: false, conducta: null });
  assert.deepEqual(translateOperation(stepSource("P-04", { dilatacion: 2 })).eventos.map((e) => e.clase), ["AP_GINECO"]);
  assert.deepEqual(translateOperation(stepSource("P-14", {})).eventos, []);
  assert.equal(columns(translateOperation(stepSource("P-14", { trabajo_parto_confirmado: true, dilatacion: 3 }))).fase, "LATENTE");
});

test("P-15 fase latente: nueva dilatación como tacto y fase vigente (HU-18)", () => {
  const plan = translateOperation(stepSource("P-15", { dilatacion: 5 }));
  assert.deepEqual(plan.eventos.map((e) => [e.clase, e.corrigeAnterior]), [["AP_GINECO", false], ["AP_FASE", false]]);
  assert.deepEqual(columns(plan, 0), { dilatacion_cm: 5, tacto_realizado: true });
  assert.equal(columns(plan, 1).fase, "ACTIVA");
  assert.deepEqual(translateOperation(stepSource("P-15", {})).eventos, []);
});

test("Bishop e inducción (HU-21) por paso del motor o por registro del trabajo de parto", () => {
  const step = translateOperation(stepSource("P-16", { bishop: 7, condiciones_induccion: true }, {}, { guidance: ["Cuantificar actividad uterina."] }));
  assert.deepEqual(columns(step), { bishop: 7, condiciones_inducir: true, conducta: "Cuantificar actividad uterina." });
  const record = labor("AP_LABOR_STEP", "P-16", { bishop: 4, condiciones_induccion: null });
  assert.equal(record.eventos[0]!.clase, "AP_INDUCCION");
  assert.deepEqual(columns(record), { bishop: 4, condiciones_inducir: null, conducta: null });
  assert.deepEqual(translateOperation(stepSource("P-16", {})).eventos, []);
});

test("oxitocina (HU-22): activa solo con velocidad registrada (G-17) y contracciones de la foto", () => {
  const active = labor("AP_LABOR_STEP", "P-17", { oxitocina_disponible: true, velocidad_oxitocina_registrada: 24 }, { fields: { contracciones_10: 2 } });
  assert.equal(active.eventos[0]!.clase, "AP_OXITOCINA");
  assert.deepEqual(columns(active), { activa: true, caudal_ml_h: 24, contracciones_10min: 2 });
  const available = labor("AP_LABOR_STEP", "P-17", { oxitocina_disponible: true, velocidad_oxitocina_registrada: null });
  assert.deepEqual(columns(available), { activa: false, caudal_ml_h: null, contracciones_10min: null });
  const step = translateOperation(stepSource("P-17", { contracciones_10: 1, oxitocina_disponible: true }));
  assert.deepEqual(columns(step), { activa: false, caudal_ml_h: null, contracciones_10min: 1 });
  assert.deepEqual(translateOperation(stepSource("P-17", {})).eventos, []);
});

test("pasos del trabajo de parto sin dato clínico y verificación del partograma no generan filas", () => {
  assert.deepEqual(labor("AP_LABOR_STEP", "P-14", {}).eventos, []);
  assert.deepEqual(labor("AP_LABOR_STEP", "P-04", { clasificacion: null, trabajo_parto_confirmado: null }).eventos, []);
  const plan = translateOperation(stepSource("P-18", { etapa_partograma: "Verificar acceso" }));
  assert.deepEqual(plan.eventos, []);
  assert.equal(plan.visita.pasoActual, "P-02");
});

test("apertura del partograma (HU-19) con la primera toma ligada a él", () => {
  const plan = labor("AP_PARTOGRAM_OPENED", "P-18", {
    toma_id: "toma-1",
    hora_toma: "2026-12-17T14:58:00.000Z",
    dilatacion: 5,
    membranas: "Íntegras",
  }, { partogram: { id: partogramId } });
  const [partograma, toma] = plan.eventos;
  assert.equal(partograma!.clase, "AP_PARTOGRAMA");
  assert.equal(partograma!.id, partogramEvent);
  assert.equal(partograma!.includesVisitId, true);
  assert.equal(toma!.clase, "AP_TOMA");
  assert.equal(toma!.id, deterministicUuid(`toma:${visitId}:toma-1:1`));
  assert.equal(toma!.corrige, undefined);
  const values = columns(plan, 1);
  assert.equal(values.partograma_id, partogramEvent);
  assert.equal(values.membranas, "ESTABLES");
  assert.equal(values.dilatacion_cm, 5);
  assert.deepEqual(toma!.sucedidoEn, new Date("2026-12-17T14:58:00.000Z"));
  assert.throws(() => labor("AP_PARTOGRAM_OPENED", "P-18", { toma_id: "t" }), /no trae el partograma/);
  assert.throws(() => labor("AP_PARTOGRAM_OPENED", "P-18", {}, { partogram: { id: partogramId } }), /sin identificador/);
});

test("toma y rectificación (HU-20): columnas, catálogos y corrección de la revisión anterior (G-15)", () => {
  const fields = {
    toma_id: "toma-2",
    hora_toma: "2026-12-17T16:00:00.000Z",
    revision_toma: 1,
    fcf: 140,
    tas: 120,
    tad: 80,
    fc_materna: 88,
    temperatura: 37.1,
    dilatacion: 7,
    contracciones_10: 3,
    duracion_contracciones: 45,
    borramiento: 80,
    dosis_oxitocina: 6,
    membranas: "Rotas",
    desaceleraciones: "Tardías",
    liquido_amniotico: "Teñido",
    periodo: "Dilatación",
    tacto: true,
    orino: true,
    infusion_uterotonica_activa: true,
    cambio_clinico: false,
  };
  const recorded = labor("AP_TAKE_RECORDED", "P-18", fields, { partogram: { id: partogramId } });
  assert.deepEqual(columns(recorded), {
    partograma_id: partogramEvent,
    membranas: "ROTAS",
    fcf_lpm: 140,
    desaceleraciones: "TARDIAS",
    liquido_amniotico: "TENIDO",
    tas: 120,
    tad: 80,
    fc: 88,
    temperatura: 37.1,
    dilatacion_cm: 7,
    contracciones_10min: 3,
    duracion_seg: 45,
    borramiento_pct: 80,
    tacto_realizado: true,
    periodo: "DILATACION",
    orino: true,
    infusion_activa: true,
    oxitocina_dosis: 6,
    oxitocina_unidad: OXYTOCIN_UNIT,
    cambio_clinico: false,
  });
  const rectified = labor("AP_TAKE_RECTIFIED", "P-18", { ...fields, revision_toma: 2, tacto: false, periodo: "Expulsivo", dosis_oxitocina: null, membranas: "x" }, { partogram: { id: partogramId } });
  const toma = rectified.eventos[0]!;
  assert.equal(toma.id, deterministicUuid(`toma:${visitId}:toma-2:2`));
  assert.deepEqual(toma.corrige, { eventoId: deterministicUuid(`toma:${visitId}:toma-2:1`), motivo: TAKE_CORRECTION_REASON });
  assert.equal(columns(rectified).periodo, null);
  assert.equal(columns(rectified).oxitocina_unidad, null);
  assert.equal(columns(rectified).membranas, null);
  assert.equal(membranesCode(undefined), null);
});

test("lote SQL: la rectificación apunta a su revisión anterior con su propio motivo", () => {
  const batch = buildProjectionBatch(labor("AP_TAKE_RECTIFIED", "P-18", {
    toma_id: "toma-3",
    hora_toma: "2026-12-17T16:10:00.000Z",
    revision_toma: 2,
  }, { partogram: { id: partogramId } }));
  assert.match(batch.statement, /DECLARE @e0_prev uniqueidentifier = \(SELECT id FROM dbo\.mat_evento WITH \(UPDLOCK, HOLDLOCK\)\n {4}WHERE id = @e0_corrige AND visita_id = @visita_id AND clase = @e0_clase\);/);
  assert.match(batch.statement, /CASE WHEN @e0_prev IS NULL THEN NULL ELSE @e0_motivo END/);
  assert.match(batch.statement, /INSERT dbo\.mat_ap_partograma_toma \(evento_id, partograma_id, .*, visita_id\)/);
  const param = (name: string) => batch.params.find((item) => item.name === name)?.value;
  assert.equal(param("e0_corrige"), deterministicUuid(`toma:${visitId}:toma-3:1`));
  assert.equal(param("e0_motivo"), TAKE_CORRECTION_REASON);

  const repeatedPhase = buildProjectionBatch(translateOperation(stepSource("P-15", { dilatacion: 3 })));
  assert.match(repeatedPhase.statement, /DECLARE @e1_prev uniqueidentifier = NULL;/);
});
