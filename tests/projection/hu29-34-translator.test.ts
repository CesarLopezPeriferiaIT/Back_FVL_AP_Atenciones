import assert from "node:assert/strict";
import { test } from "node:test";
import { deterministicUuid } from "../../src/projection/deterministic-id.js";
import { STANDARD_REFERRAL_DESTINATION } from "../../src/projection/hu06-11-translator.js";
import {
  CATEGORY_FIELDS,
  categoryOf,
  CHOSEN_METHOD_CODES,
  CLOSURE_REFERRAL_CORRECTION,
  DISCHARGE_REFERRAL_REASON,
  EDUCATION_CODES,
  OUTCOME_CODES,
} from "../../src/projection/hu29-34-translator.js";
import type { ProjectionPlan } from "../../src/projection/projection-model.js";
import { buildProjectionBatch } from "../../src/projection/sql-batch.js";
import { translateOperation } from "../../src/projection/translator.js";
import { plainPart, stepSource, visitId } from "../support/projection-fixtures.js";

const columns = (plan: ProjectionPlan, index = 0) =>
  Object.fromEntries(plan.eventos[index]!.columns.map((column) => [column.column, column.value]));
const t0 = "2026-12-18T11:00:00.000Z";
const fact = (id: string, type: string, revision: number, value: Record<string, unknown>, clinicalAt = t0) =>
  ({ id, type, clinicalAt, recordedAt: clinicalAt, revision, value });
const snapshot = {
  clinicalFacts: [
    fact("n1", "nacimiento", 1, { logrado: false }, "2026-12-18T10:00:00.000Z"),
    fact("n2", "nacimiento", 1, { logrado: true, hora: "2026-12-18T10:20:00.000Z" }, "2026-12-18T10:20:00.000Z"),
    fact("n2", "nacimiento", 2, { logrado: true, hora: "2026-12-18T10:21:00.000Z" }, "2026-12-18T10:21:00.000Z"),
    fact("u1", "uterotonico_alumbramiento", 1, { uterotonico: "Oxitocina 10 UI IM" }),
    { id: 7 },
  ],
};
const birthEvent = deterministicUuid(`hecho:${visitId}:n2:2:AP_NACIMIENTO`);
const placentaEvent = deterministicUuid(`hecho:${visitId}:u1:1:AP_ALUMBRAMIENTO`);
const record = (type: string, value: Record<string, unknown>, options: { id?: string; screen?: string; snap?: Record<string, unknown> } = {}) =>
  translateOperation(stepSource(options.screen ?? "P-23", {
    hecho_id: options.id ?? `h-${type}`,
    hecho_tipo: type,
    hora_clinica: t0,
    revision_hecho: 1,
    parametros_version: "AP-param-1.0.0",
    ...value,
  }, { eventType: "AP_FACT_RECORDED", capturedAt: new Date("2026-12-18T12:00:00.000Z"), protectedSnapshot: plainPart({ id: visitId, screen: "P-23", ...(options.snap ?? snapshot) }) }, { eventType: "AP_FACT_RECORDED" }));
const close = (fields: Record<string, unknown>) =>
  translateOperation(stepSource("P-25", { visita_cerrada: true, fecha_cierre: t0, ...fields }, { eventType: "VISIT_CLOSED" }, { eventType: "VISIT_CLOSED" }));

test("catálogos de HU-29 a HU-34: desenlaces, educación, métodos y categorías", () => {
  assert.deepEqual(Object.values(OUTCOME_CODES), ["PARTO", "REMISION", "OBSERVACION_ALTA", "SE_DESCONOCE"]);
  assert.equal(Object.keys(EDUCATION_CODES).length, 5);
  assert.equal(Object.keys(CHOSEN_METHOD_CODES).length, 7);
  assert.deepEqual(CATEGORY_FIELDS.categoria_diu, ["DIU_COBRE", "DIU_LEVONORGESTREL"]);
  assert.deepEqual(categoryOf("AOC", 3), { metodo: "AOC", categoria: 3, razon: null });
  assert.equal(categoryOf("AOC", "pendiente")?.razon, "Categoría pendiente de validación clínica");
  assert.match(categoryOf("AOC", "necesita-tev")!.razon!, /tromboembolismo/);
  for (const cell of [0, 5, 2.5, "x", null]) assert.equal(categoryOf("AOC", cell), null);
});

test("alumbramiento (HU-29): ligado al nacimiento vigente, con uterotónico y hora", () => {
  const plan = record("hora_alumbramiento", { uterotonico: "Oxitocina 10 UI IM", hora: "2026-12-18T10:40:00.000Z" }, { id: "h1" });
  assert.equal(plan.eventos[0]!.clase, "AP_ALUMBRAMIENTO");
  assert.equal(plan.eventos[0]!.id, placentaEvent);
  assert.deepEqual(columns(plan), { nacimiento_id: birthEvent, uterotonico: "Oxitocina 10 UI IM" });
  assert.deepEqual(plan.eventos[0]!.sucedidoEn, new Date("2026-12-18T10:40:00.000Z"));
  const onlyDrug = record("uterotonico_alumbramiento", { uterotonico: "No administrado" }, { id: "u9" });
  assert.equal(onlyDrug.eventos[0]!.id, deterministicUuid(`hecho:${visitId}:u9:1:AP_ALUMBRAMIENTO`));
  assert.throws(() => record("hora_alumbramiento", { hora: t0 }, { snap: { clinicalFacts: [] } }), /sin uterotónico/);
  assert.throws(() => record("uterotonico_alumbramiento", { uterotonico: "x" }, { snap: {} }), /no trae un nacimiento/);
});

test("el nacimiento vigente es el de la hora de la operación, no una rectificación posterior", () => {
  const later = { clinicalFacts: [...snapshot.clinicalFacts, { ...fact("n2", "nacimiento", 3, { logrado: true }), recordedAt: "2026-12-18T15:00:00.000Z" }] };
  const plan = record("control_posparto", { tono: "Blando" }, { snap: later });
  assert.equal(columns(plan).nacimiento_id, birthEvent);
});

test("control posparto (HU-30): tono, presión, dolor, sangrado y lactancia", () => {
  const plan = record("control_posparto", { tono: "Contraído", tas: 120, tad: 80, dolor: 3, sangrado_aumentado: false, lactancia: "Sí" });
  assert.equal(plan.eventos[0]!.clase, "AP_POSPARTO");
  assert.deepEqual(columns(plan), {
    nacimiento_id: birthEvent, tono_uterino: "CONTRAIDO", tas: 120, tad: 80, dolor: 3, sangrado_aumentado: false, lactancia_iniciada: true,
  });
  const soft = columns(record("control_posparto", { tono: "Blando", lactancia: "No" }));
  assert.deepEqual([soft.tono_uterino, soft.lactancia_iniciada, soft.tas], ["BLANDO", false, null]);
  assert.deepEqual([columns(record("control_posparto", { tono: "?", lactancia: null })).tono_uterino, columns(record("control_posparto", { lactancia: null })).lactancia_iniciada], [null, null]);
});

test("anticoncepción (HU-31): método elegido y categoría por método", () => {
  const plan = record("evaluacion_anticoncepcion", {
    sepsis: false, lactancia: true, tev: false, metodo_elegido: "Implante", categoria_metodo: 1,
    categoria_diu: 1, categoria_implante: 1, categoria_solo_progestina: 1, categoria_medroxiprogesterona: "pendiente", categoria_orales_combinados: "necesita-tev",
  }, { screen: "P-24" });
  assert.equal(plan.eventos[0]!.clase, "AP_ANTICONCEP");
  assert.deepEqual(columns(plan), {
    nacimiento_id: birthEvent, alumbramiento_id: placentaEvent, sepsis_puerperal: false, lactancia: true, riesgo_tev: false, metodo_elegido: "IMPLANTE",
  });
  assert.deepEqual(plan.eventos[0]!.categoriasMetodo?.map((c) => [c.metodo, c.categoria]), [
    ["DIU_COBRE", 1], ["DIU_LEVONORGESTREL", 1], ["IMPLANTE", 1], ["PILDORA_PROGESTINA", 1], ["MEDROXIPROGESTERONA", null], ["AOC", null],
  ]);
  const sepsis = record("evaluacion_anticoncepcion", { sepsis: true, lactancia: null, tev: null, metodo_elegido: null, categoria_diu: 4 }, { screen: "P-24", snap: {} });
  assert.deepEqual(columns(sepsis), { nacimiento_id: null, alumbramiento_id: null, sepsis_puerperal: true, lactancia: null, riesgo_tev: null, metodo_elegido: null });
  assert.deepEqual(sepsis.eventos[0]!.categoriasMetodo?.map((c) => c.categoria), [4, 4]);
  assert.equal(record("evaluacion_anticoncepcion", { metodo_elegido: "Otro" }, { screen: "P-24" }).eventos[0]!.categoriasMetodo, undefined);
  assert.equal(columns(record("evaluacion_anticoncepcion", { metodo_elegido: "Otro" }, { screen: "P-24" })).metodo_elegido, null);
});

test("intento de llamada al Hospital Padrino (HU-33): no acredita contacto", () => {
  const plan = record("intento_llamada", { motivo: "Remisión urgente", numero: "+57 602 331 9090", no_confirmatorio: true }, { screen: "P-26" });
  assert.equal(plan.eventos[0]!.clase, "CONTACTO");
  assert.deepEqual(columns(plan), { motivo: "Remisión urgente", resultado: "Intento de llamada al +57 602 331 9090; no confirma el contacto", realizado: false });
  assert.equal(columns(record("intento_llamada", {}, { screen: "P-26" })).resultado, "Intento de llamada; no confirma el contacto");
});

test("los hechos de HU-23 a HU-28 siguen traduciéndose a través de HU-29", () => {
  assert.equal(record("amniotomia", { realizada: true }, { screen: "P-18" }).eventos[0]!.clase, "ACTUACION");
});

test("egreso (HU-32): desenlace, educación entregada y estado CERRADA", () => {
  const plan = close({
    desenlace: "Parto y puerperio inmediato",
    educacion_entregada: "Educación; Signos de alarma; Otra",
    hecho_id: "eg-1",
    hecho_tipo: "egreso",
  });
  assert.deepEqual(plan.estados.map((s) => s.estado), ["CERRADA"]);
  assert.deepEqual(plan.eventos.map((e) => e.clase), ["DESENLACE", "ACTUACION", "ACTUACION"]);
  assert.deepEqual(columns(plan), { dominio: "AP_DESENLACE", codigo: "PARTO", estado_materno: null, detalle: "Parto y puerperio inmediato", app: "AP" });
  assert.deepEqual(plan.eventos[0]!.opciones, [{ dominio: "AP_DESENLACE", codigo: "PARTO" }]);
  assert.deepEqual([columns(plan, 1).dominio, columns(plan, 1).codigo, columns(plan, 2).codigo], ["AP_EGRESO", "EDUCACION", "SIGNOS_DE_ALARMA"]);
  assert.equal(plan.eventos[1]!.pantalla, "P-25");
  assert.equal(columns(close({ desenlace: "Se desconoce" })).codigo, "SE_DESCONOCE");
  assert.deepEqual(close({ desenlace: "No elegible" }).eventos, []);
  assert.deepEqual(close({}).eventos, []);
});

test("cierre con nacimiento (G-16): vía del parto y recién nacido", () => {
  const plan = close({ desenlace: "Parto y puerperio inmediato", tipo_resolucion: "Cesárea", fecha_hora_nacimiento: "2026-12-18T10:50:00.000Z" });
  assert.deepEqual(plan.eventos.map((e) => e.clase), ["AP_NACIMIENTO", "DESENLACE"]);
  assert.deepEqual(columns(plan), { via: "Cesárea" });
  assert.deepEqual(plan.eventos[0]!.recienNacidos?.map((r) => [r.ordinal, r.nacidoEn?.toISOString()]), [[1, "2026-12-18T10:50:00.000Z"]]);
  assert.equal(columns(plan, 1).detalle, "Parto y puerperio inmediato · Cesárea");
  assert.deepEqual(close({ tipo_resolucion: "Parto vaginal" }).eventos[0]!.sucedidoEn, new Date(t0));
});

test("cierre con remisión: destino real, estados y corrección de la remisión anterior", () => {
  const plan = close({
    desenlace: "Remisión",
    destino_motivo: "Hospital Universitario del Valle",
    fecha_hora_remision: "2026-12-18T10:55:00.000Z",
    hora_salida_traslado: "2026-12-18T10:58:00.000Z",
    hecho_id: "eg-2",
    hecho_tipo: "egreso",
    educacion_entregada: "",
  });
  const remision = plan.eventos.find((e) => e.clase === "REMISION")!;
  assert.deepEqual(Object.fromEntries(remision.columns.map((c) => [c.column, c.value])), { destino_txt: "Hospital Universitario del Valle", motivo: DISCHARGE_REFERRAL_REASON });
  assert.deepEqual(remision.corrige, { motivo: CLOSURE_REFERRAL_CORRECTION });
  assert.deepEqual(remision.remisionEstados?.map((s) => [s.orden, s.estado, s.ocurridoEn.toISOString()]), [
    [1, "INDICADA", "2026-12-18T10:55:00.000Z"],
    [2, "TRASLADADA", "2026-12-18T10:58:00.000Z"],
  ]);
  const plain = close({ desenlace: "Remisión" }).eventos.find((e) => e.clase === "REMISION")!;
  assert.equal(plain.columns[0]!.value, STANDARD_REFERRAL_DESTINATION);
  assert.equal(plain.remisionEstados?.length, 1);
});

test("lote SQL: categorías por método, desenlace validado y remisión que corrige", () => {
  const contraceptionBatch = buildProjectionBatch(record("evaluacion_anticoncepcion", { sepsis: true, categoria_diu: 4 }, { screen: "P-24" }));
  assert.match(contraceptionBatch.statement, /INSERT dbo\.mat_ap_categoria_metodo \(evaluacion_id, metodo, categoria, razon\)\n {4}VALUES \(@e0_id, @e0_cm0_metodo, @e0_cm0_categoria, @e0_cm0_razon\);/);
  assert.match(contraceptionBatch.statement, /INSERT dbo\.mat_ap_anticoncepcion \(evento_id, nacimiento_id, alumbramiento_id, sepsis_puerperal, lactancia, riesgo_tev, metodo_elegido, visita_id\)/);
  const closeBatch = buildProjectionBatch(close({ desenlace: "Remisión" }));
  assert.match(closeBatch.statement, /FROM dbo\.mat_opcion WHERE dominio = @e0_op0_dominio AND codigo = @e0_op0_codigo/);
  assert.match(closeBatch.statement, /INSERT dbo\.mat_desenlace \(evento_id, dominio, codigo, estado_materno, detalle, app\)/);
  assert.match(closeBatch.statement, /CASE WHEN @e1_prev IS NULL THEN NULL ELSE @e1_motivo END/);
  assert.match(closeBatch.statement, /UPDATE dbo\.mat_visita SET fin_en/);
});
