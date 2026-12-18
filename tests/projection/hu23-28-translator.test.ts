import assert from "node:assert/strict";
import { test } from "node:test";
import { deterministicUuid } from "../../src/projection/deterministic-id.js";
import { STANDARD_REFERRAL_DESTINATION } from "../../src/projection/hu06-11-translator.js";
import {
  FACT_CORRECTION_REASON,
  MEASURES,
  REASSESSMENT_REASON,
  REFERRAL_REASONS,
  snapshotOf,
} from "../../src/projection/hu23-28-translator.js";
import type { ProjectionPlan } from "../../src/projection/projection-model.js";
import { buildProjectionBatch, OPTION_NOT_IN_CATALOG } from "../../src/projection/sql-batch.js";
import { PROJECTION_EVENTS, translateOperation } from "../../src/projection/translator.js";
import { plainPart, stepSource, visitId } from "../support/projection-fixtures.js";

const columns = (plan: ProjectionPlan, index = 0) =>
  Object.fromEntries(plan.eventos[index]!.columns.map((column) => [column.column, column.value]));
const t0 = "2026-12-18T10:00:00.000Z";
const take = (id: string, capturedAt: string, revision: number, fields: Record<string, unknown>) => ({ id, capturedAt, recordedAt: capturedAt, revision, fields });
const snapshot = {
  partogram: {
    id: "parto-1",
    entries: [
      take("t1", "2026-12-18T09:00:00.000Z", 1, { fcf: 150, variabilidad: "Normal", desaceleraciones: "Ninguna" }),
      take("t2", "2026-12-18T09:30:00.000Z", 1, { fcf: 100, variabilidad: "Mínima", desaceleraciones: "Tardías" }),
      take("t2", "2026-12-18T09:30:00.000Z", 2, { fcf: 98, variabilidad: "Ausente", desaceleraciones: "Tardías" }),
      { id: 3 },
    ],
  },
  protocols: [
    { id: "rea-1", type: "reanimacion_fetal", startedAt: "2026-12-18T09:40:00.000Z", endedAt: null },
    { id: "pro-1", type: "prolapso", startedAt: "2026-12-18T09:45:00.000Z", endedAt: null },
    { type: "x" },
  ],
};
const record = (
  type: string,
  value: Record<string, unknown>,
  options: { revision?: number; screen?: string; id?: string; snap?: Record<string, unknown> } = {},
) => {
  const eventType = (options.revision ?? 1) > 1 ? "AP_FACT_RECTIFIED" : "AP_FACT_RECORDED";
  return translateOperation(stepSource(options.screen ?? "P-18", {
    hecho_id: options.id ?? `h-${type}`,
    hecho_tipo: type,
    hora_clinica: t0,
    revision_hecho: options.revision ?? 1,
    ...value,
  }, { eventType, protectedSnapshot: plainPart({ id: visitId, screen: "P-18", ...(options.snap ?? snapshot) }) }, { eventType }));
};
const factId = (id: string, revision: number, clase: string) => deterministicUuid(`hecho:${visitId}:${id}:${revision}:${clase}`);

test("los tipos de evento de HU-23 a HU-28 están en el traductor combinado", () => {
  for (const type of ["AP_FACT_RECORDED", "AP_FACT_RECTIFIED", "AP_PROTOCOL_STARTED"]) assert.ok(Object.hasOwn(PROJECTION_EVENTS, type), type);
  assert.equal(Object.keys(MEASURES.medida_reanimacion!).length, 7);
  assert.equal(Object.keys(MEASURES.medida_prolapso!).length, 10);
});

test("amniotomía, analgesia y dinámica uterina → mat_actuacion (AP_PARTO) con su opción validada", () => {
  const amnio = record("amniotomia", { realizada: true });
  assert.equal(amnio.eventos[0]!.clase, "ACTUACION");
  assert.equal(amnio.eventos[0]!.id, factId("h-amniotomia", 1, "ACTUACION"));
  assert.deepEqual(columns(amnio), {
    dominio: "AP_PARTO", codigo: "AMNIOTOMIA", realizada: true, dosis: null, unidad: null, via: null, detalle: "Amniotomía", app: "AP",
  });
  assert.deepEqual(amnio.eventos[0]!.opciones, [{ dominio: "AP_PARTO", codigo: "AMNIOTOMIA" }]);
  assert.equal(columns(record("amniotomia", { realizada: false })).realizada, false);
  assert.deepEqual([columns(record("analgesia", { tipo: "Epidural" })).realizada, columns(record("analgesia", { tipo: "Epidural" })).detalle], [true, "Analgesia: Epidural"]);
  assert.equal(columns(record("analgesia", { tipo: "Ninguna" })).realizada, false);
  assert.equal(columns(record("analgesia", {})).detalle, "Analgesia: Ninguna");
  assert.equal(columns(record("dinamica_adecuada", { adecuada: true })).detalle, "Dinámica uterina adecuada");
  assert.equal(columns(record("dinamica_adecuada", { adecuada: false })).detalle, "Dinámica uterina no adecuada");
  assert.equal(columns(record("dinamica_adecuada", {})).detalle, "Dinámica uterina verificada");
});

test("medidas del expulsivo, la reanimación y el prolapso con dosis y vía", () => {
  const bolus = record("medida_reanimacion", { medida: "Bolo 1000 cc cristaloides" });
  assert.deepEqual(columns(bolus), {
    dominio: "REANIMACION_FETAL", codigo: "CRISTALOIDES", realizada: true, dosis: 1000, unidad: "mL", via: null,
    detalle: "Bolo 1000 cc cristaloides", app: "AP",
  });
  const terbutaline = record("medida_prolapso", { medida: "Terbutalina 0,25 mg SC" }, { screen: "P-22" });
  assert.deepEqual([columns(terbutaline).codigo, columns(terbutaline).dosis, columns(terbutaline).unidad, columns(terbutaline).via], ["TERBUTALINA", 0.25, "mg", "SC"]);
  assert.equal(terbutaline.eventos[0]!.pantalla, "P-22");
  assert.equal(columns(record("medida_expulsivo", { medida: "Vaciar vejiga" })).codigo, "VACIAR_VEJIGA");
  assert.throws(() => record("medida_prolapso", { medida: "Otra" }), /sin código/);
  assert.throws(() => record("medida_expulsivo", {}), /sin código/);
});

test("inicio del expulsivo y nacimiento: fase, nacimiento con recién nacido y vía pendiente (G-16)", () => {
  const start = record("inicio_expulsivo", { hora: "2026-12-18T09:55:00.000Z" });
  assert.deepEqual(columns(start), { fase: "EXPULSIVO", trabajo_confirmado: true });
  assert.deepEqual(start.eventos[0]!.sucedidoEn, new Date("2026-12-18T09:55:00.000Z"));
  assert.deepEqual(record("inicio_expulsivo", {}).eventos[0]!.sucedidoEn, new Date(t0));

  const birth = record("nacimiento", { logrado: true, hora: "2026-12-18T10:20:00.000Z" }, { screen: "P-20" });
  assert.deepEqual(birth.eventos.map((e) => e.clase), ["AP_NACIMIENTO", "AP_FASE"]);
  assert.deepEqual(columns(birth, 0), { via: null });
  assert.equal(birth.eventos[0]!.includesVisitId, true);
  assert.deepEqual(birth.eventos[0]!.recienNacidos, [{
    id: deterministicUuid(`recien-nacido:${factId("h-nacimiento", 1, "AP_NACIMIENTO")}:1`),
    ordinal: 1,
    nacidoEn: new Date("2026-12-18T10:20:00.000Z"),
  }]);
  assert.deepEqual(columns(birth, 1), { fase: "EXPULSIVO", trabajo_confirmado: true, parto_logrado: true });
  const failed = record("nacimiento", { logrado: false, hora: null }, { screen: "P-20" });
  assert.deepEqual(failed.eventos.map((e) => e.clase), ["AP_FASE"]);
  assert.equal(columns(failed).parto_logrado, false);
});

test("decisiones de remisión: motivo por origen, destino estándar y detención de la fase activa", () => {
  const arrest = record("decision_remision", { origen: "detencion" });
  assert.deepEqual(arrest.eventos.map((e) => e.clase), ["AP_FASE", "REMISION"]);
  assert.deepEqual(columns(arrest, 0), { fase: "ACTIVA", trabajo_confirmado: true, detencion: true });
  assert.deepEqual(columns(arrest, 1), { destino_txt: STANDARD_REFERRAL_DESTINATION, motivo: REFERRAL_REASONS.detencion });
  assert.deepEqual(arrest.eventos[1]!.remisionEstados?.map((s) => [s.estado, s.detalle]), [["INDICADA", "Remisión decidida en P-18"]]);
  assert.deepEqual(record("decision_remision", { origen: "prolapso" }, { screen: "P-22" }).eventos.map((e) => e.clase), ["REMISION"]);
  assert.throws(() => record("decision_remision", { origen: "x" }), /Origen de remisión desconocido/);
  assert.equal(columns(record("decision_fallo", { decision: "traslado" })).motivo, REFERRAL_REASONS.fallo_reanimacion);
  assert.deepEqual(record("decision_fallo", { decision: "parto_inmediato" }).eventos, []);
});

test("reanimación: inicio con monitoría de la última toma y reevaluación que corrige la anterior", () => {
  assert.deepEqual(snapshotOf(stepSource("P-21", {})).entries, []);
  const start = translateOperation(stepSource("P-21", {
    protocolo_id: "rea-1", protocolo_tipo: "reanimacion_fetal", protocolo_inicio: "2026-12-18T09:40:00.000Z",
  }, { eventType: "AP_PROTOCOL_STARTED", protectedSnapshot: plainPart({ id: visitId, screen: "P-21", ...snapshot }) }, { eventType: "AP_PROTOCOL_STARTED" }));
  const inicial = deterministicUuid(`monitoria-reanimacion:${visitId}:rea-1:inicio`);
  assert.deepEqual(start.eventos.map((e) => [e.clase, e.id]), [
    ["MONITORIA", inicial],
    ["REANIMACION_FETAL", deterministicUuid(`reanimacion:${visitId}:rea-1:inicio`)],
  ]);
  // La toma t2 vigente es su revisión 2.
  assert.deepEqual(columns(start, 0), { fcf_lpm: 98, variabilidad: "AUSENTE", desaceleraciones: "TARDIAS" });
  assert.deepEqual(columns(start, 1), { monitoria_inicial_id: inicial, monitoria_control_id: null, fallo: null, reevaluada_en: null });

  const reassess = record("reevaluacion_reanimacion", { fallo: true }, { screen: "P-21", id: "re-1" });
  const control = deterministicUuid(`monitoria-reanimacion:${visitId}:rea-1:re-1`);
  assert.equal(reassess.eventos[0]!.id, control);
  assert.deepEqual(columns(reassess, 1), { monitoria_inicial_id: inicial, monitoria_control_id: control, fallo: true, reevaluada_en: new Date(t0) });
  assert.deepEqual(reassess.eventos[1]!.corrige, { motivo: REASSESSMENT_REASON });

  const noTakes = translateOperation(stepSource("P-21", { protocolo_id: "rea-2", protocolo_tipo: "reanimacion_fetal" }, { eventType: "AP_PROTOCOL_STARTED" }, { eventType: "AP_PROTOCOL_STARTED" }));
  assert.deepEqual(columns(noTakes, 0), { fcf_lpm: null, variabilidad: null, desaceleraciones: null });
  assert.deepEqual(translateOperation(stepSource("P-22", { protocolo_id: "p", protocolo_tipo: "prolapso" }, { eventType: "AP_PROTOCOL_STARTED" }, { eventType: "AP_PROTOCOL_STARTED" })).eventos, []);
  assert.throws(() => translateOperation(stepSource("P-21", { protocolo_tipo: "reanimacion_fetal" }, { eventType: "AP_PROTOCOL_STARTED" }, { eventType: "AP_PROTOCOL_STARTED" })), /sin identificador/);
  assert.throws(() => record("reevaluacion_reanimacion", { fallo: false }, { snap: { protocols: [] } }), /sin protocolo/);
  // Una toma posterior a la reanimación no cambia su monitoría (la foto del proyector es la más reciente).
  const later = { ...snapshot, partogram: { ...snapshot.partogram, entries: [...snapshot.partogram.entries, take("t3", "2026-12-18T10:30:00.000Z", 1, { fcf: 118, variabilidad: "Mínima", desaceleraciones: "Variables" })] } };
  const laterStart = translateOperation(stepSource("P-21", {
    protocolo_id: "rea-1", protocolo_tipo: "reanimacion_fetal", protocolo_inicio: "2026-12-18T09:40:00.000Z",
  }, { eventType: "AP_PROTOCOL_STARTED", protectedSnapshot: plainPart({ id: visitId, screen: "P-21", ...later }) }, { eventType: "AP_PROTOCOL_STARTED" }));
  assert.deepEqual(columns(laterStart, 0), { fcf_lpm: 98, variabilidad: "AUSENTE", desaceleraciones: "TARDIAS" });
  const beforeAnyTake = translateOperation(stepSource("P-21", {
    protocolo_id: "rea-0", protocolo_tipo: "reanimacion_fetal", protocolo_inicio: "2026-12-18T08:00:00.000Z",
  }, { eventType: "AP_PROTOCOL_STARTED", protectedSnapshot: plainPart({ id: visitId, screen: "P-21", ...snapshot }) }, { eventType: "AP_PROTOCOL_STARTED" }));
  assert.deepEqual(columns(beforeAnyTake, 0), { fcf_lpm: null, variabilidad: null, desaceleraciones: null });
  const odd = record("reevaluacion_reanimacion", { fallo: false }, { snap: { partogram: { entries: [take("t", t0, 1, { desaceleraciones: "Raras" })] }, protocols: snapshot.protocols } });
  assert.equal(columns(odd, 0).desaceleraciones, null);
});

test("prolapso: confirmación como emergencia PROLAPSO_CORDON", () => {
  const plan = record("confirmacion_prolapso", { confirmado: true }, { screen: "P-22" });
  assert.deepEqual(columns(plan), { protocolo: "PROLAPSO_CORDON", prolapso_confirmado: true });
  assert.equal(columns(record("confirmacion_prolapso", {}, { screen: "P-22" })).prolapso_confirmado, null);
});

test("rectificación de un hecho: corrige su revisión anterior en cada clase (G-15)", () => {
  const plan = record("nacimiento", { logrado: true, hora: t0 }, { revision: 2, screen: "P-20" });
  assert.deepEqual(plan.eventos.map((e) => e.corrige), [
    { eventoId: factId("h-nacimiento", 1, "AP_NACIMIENTO"), motivo: FACT_CORRECTION_REASON },
    { eventoId: factId("h-nacimiento", 1, "AP_FASE"), motivo: FACT_CORRECTION_REASON },
  ]);
  assert.throws(() => translateOperation(stepSource("P-18", { hecho_tipo: "amniotomia" }, { eventType: "AP_FACT_RECORDED" }, { eventType: "AP_FACT_RECORDED" })), /sin identificador/);
  assert.throws(() => record("desconocido", {}), /sin traductor/);
});

test("lote SQL: actuación validada contra mat_opcion, recién nacido y corrección por la última de la clase", () => {
  const measure = buildProjectionBatch(record("medida_prolapso", { medida: "Terbutalina 0,25 mg SC" }, { screen: "P-22" }));
  assert.match(measure.statement, new RegExp(`THROW ${OPTION_NOT_IN_CATALOG}, N'Actuación fuera de mat_opcion`));
  assert.match(measure.statement, /INSERT dbo\.mat_actuacion \(evento_id, dominio, codigo, realizada, dosis, unidad, via, detalle, app\)/);

  const birth = buildProjectionBatch(record("nacimiento", { logrado: true, hora: t0 }, { screen: "P-20" }));
  assert.match(birth.statement, /INSERT dbo\.mat_recien_nacido \(id, evento_id, ordinal, nacido_en, app, clase\)\n {4}VALUES \(@e0_rn0_id, @e0_id, @e0_rn0_ordinal, @e0_rn0_nacido, 'AP', @e0_clase\);/);
  assert.match(birth.statement, /INSERT dbo\.mat_ap_nacimiento \(evento_id, via, visita_id\)/);

  const reassess = buildProjectionBatch(record("reevaluacion_reanimacion", { fallo: false }, { screen: "P-21" }));
  assert.match(reassess.statement, /DECLARE @e1_prev uniqueidentifier = \(SELECT TOP \(1\) id FROM dbo\.mat_evento WITH \(UPDLOCK, HOLDLOCK\)\n {4}WHERE visita_id = @visita_id AND clase = @e1_clase ORDER BY recibido_en DESC, id DESC\);/);
  assert.match(reassess.statement, /CASE WHEN @e1_prev IS NULL THEN NULL ELSE @e1_motivo END/);
  assert.equal(reassess.params.find((p) => p.name === "e1_motivo")?.value, REASSESSMENT_REASON);
  assert.equal(reassess.params.some((p) => p.name === "e1_corrige"), false);
  assert.match(reassess.statement, /INSERT dbo\.mat_reanimacion_fetal \(evento_id, monitoria_inicial_id, monitoria_control_id, fallo, reevaluada_en, visita_id\)/);
});
