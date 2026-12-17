import assert from "node:assert/strict";
import { test } from "node:test";
import { deterministicUuid, isUuid } from "../../src/projection/deterministic-id.js";
import {
  catalogCode,
  fetalCategory,
  municipioCode,
  translateHu01To05,
} from "../../src/projection/hu01-05-translator.js";
import { readPlainPart, tryReadPlainPart } from "../../src/projection/plain-payload.js";
import {
  ProjectionMappingError,
  UnreadablePayloadError,
  type ProjectionPlan,
} from "../../src/projection/projection-model.js";
import {
  eligibilityFields,
  episodeId,
  plainPart,
  ruleSetId,
  stepSource,
  subjectId,
  visitId,
} from "../support/projection-fixtures.js";

const columns = (plan: ProjectionPlan, index = 0) =>
  Object.fromEntries(plan.eventos[index]!.columns.map((column) => [column.column, column.value]));

test("UUID v5 determinista: mismo nombre, mismo identificador", () => {
  const first = deterministicUuid("evento:x:AP_ELEG");
  assert.equal(first, deterministicUuid("evento:x:AP_ELEG"));
  assert.notEqual(first, deterministicUuid("evento:x:SIGNOS"));
  assert.match(first, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(isUuid(first), true);
  assert.equal(isUuid("installation-test"), false);
});

test("lee el perfil plain-json-v1 y rechaza el cifrado del celular o un sobre dañado", () => {
  assert.deepEqual(readPlainPart(plainPart({ a: "Cefálica" })), { a: "Cefálica" });
  assert.throws(() => readPlainPart(plainPart({ a: 1 }, "aes-256-gcm-device-v1")), UnreadablePayloadError);
  assert.throws(() => readPlainPart("{}"), UnreadablePayloadError);
  const notJson = JSON.stringify({ profile: "plain-json-v1", mediaType: "application/json", encoding: "base64", value: "AQID" });
  assert.throws(() => readPlainPart(notJson), UnreadablePayloadError);
  assert.equal(tryReadPlainPart("{}"), null);
});

test("P-01 elegibilidad → mat_ap_elegibilidad con versión de reglas, visita y episodio", () => {
  const plan = translateHu01To05(stepSource("P-01", eligibilityFields));
  assert.equal(plan.usuarioId, subjectId);
  assert.equal(plan.episodio.id, episodeId);
  assert.equal(plan.visita.id, visitId);
  assert.equal(plan.visita.pasoActual, "P-02");
  assert.equal(plan.parametroVersion.version, ruleSetId);
  assert.equal(plan.parametroVersion.id, deterministicUuid(`parametro:AP:${ruleSetId}`));
  assert.equal(plan.eventos.length, 1);
  assert.equal(plan.eventos[0]!.clase, "AP_ELEG");
  assert.equal(plan.eventos[0]!.table, "mat_ap_elegibilidad");
  assert.deepEqual(columns(plan), {
    eg_semanas: 38, eg_dias: 2, gemelar: false, cesarea_previa: false, presentacion: "CEFALICA", elegible: true,
  });
  assert.equal(plan.estados.length, 0);
  assert.equal(plan.cierre, null);
  assert.deepEqual(plan.sync, { huella: Buffer.alloc(32, 7), versionBase: null, versionResultado: "1" });
  const noElegible = translateHu01To05(stepSource("P-01", { ...eligibilityFields, presentacion: "Podálica", elegibilidad: "No elegible" }));
  assert.deepEqual([columns(noElegible).presentacion, columns(noElegible).elegible], ["PODALICA", false]);
  // Identificadores estables: reprocesar no duplica.
  assert.equal(translateHu01To05(stepSource("P-01", eligibilityFields)).eventos[0]!.id, plan.eventos[0]!.id);
});

test("P-01 sin datos obligatorios no se proyecta", () => {
  for (const fields of [
    { ...eligibilityFields, presentacion: "Oblicua" },
    { ...eligibilityFields, elegibilidad: undefined },
    { ...eligibilityFields, eg_semanas: "x" },
    { ...eligibilityFields, embarazo_gemelar: "no" },
  ]) {
    assert.throws(() => translateHu01To05(stepSource("P-01", fields)), ProjectionMappingError);
  }
});

test("P-02 admisión → mat_ap_admision y mat_antecedente_obstetrico con la hora de ingreso (G-07, G-18)", () => {
  const plan = translateHu01To05(stepSource("P-02", {
    fecha_nacimiento: "2000-05-10",
    fecha_ingreso: "2026-12-17T08:00:00-05:00",
    municipio: "Cali · Valle del Cauca (76001)",
    gestaciones: 2, partos: 1, cesareas: 0, abortos: "0",
    tipo_paciente: "Embarazada",
  }));
  assert.deepEqual(plan.eventos.map((event) => event.clase), ["AP_ADMISION", "ANTECEDENTE"]);
  assert.equal(plan.eventos[0]!.sucedidoEn.toISOString(), "2026-12-17T13:00:00.000Z");
  assert.equal(plan.eventos[0]!.municipioCodigo, "76001");
  assert.deepEqual(columns(plan, 0), { nacimiento_fecha: new Date("2000-05-10T00:00:00.000Z"), municipio_codigo: "76001", tipo_paciente: "EMBARAZADA" });
  assert.deepEqual(columns(plan, 1), { gestaciones: 2, partos: 1, cesareas: 0, abortos: 0, nacidos_vivos: null });
  const sinMunicipio = translateHu01To05(stepSource("P-02", { fecha_nacimiento: "2000-05-10", tipo_paciente: "Puérpera" }));
  assert.equal(sinMunicipio.eventos[0]!.municipioCodigo, null);
  assert.equal(sinMunicipio.eventos[0]!.sucedidoEn.toISOString(), "2026-12-17T15:00:00.000Z");
  assert.equal(columns(sinMunicipio).tipo_paciente, "PUERPERA");
  assert.equal(translateHu01To05(stepSource("P-02", { fecha_nacimiento: "2000-05-10", tipo_paciente: "Otro" })).eventos[0]!.columns[2]!.value, null);
  assert.throws(() => translateHu01To05(stepSource("P-02", { fecha_nacimiento: "10/05/2000" })), ProjectionMappingError);
  assert.throws(() => translateHu01To05(stepSource("P-02", { fecha_nacimiento: "2000-13-45" })), ProjectionMappingError);
});

test("P-03 signos vitales: pulsioxímetro y peso/talla no disponibles (G-09)", () => {
  const complete = translateHu01To05(stepSource("P-03", {
    tas: 120, tad: 80, fc_materna: 80, fr: 18, temperatura: 36.6, spo2: 98, peso_kg: 64.5, talla_cm: 160,
  }));
  assert.equal(complete.eventos[0]!.includesVisitId, true);
  assert.deepEqual(columns(complete), {
    tas: 120, tad: 80, fc: 80, fr: 18, temperatura: 36.6, spo2: 98, peso_kg: 64.5, talla_cm: 160,
    sin_pulsioximetro: false, sin_peso_talla: false,
  });
  const sinNada = columns(translateHu01To05(stepSource("P-03", {
    tas: 120, tad: 80, sin_pulsioximetro: true, spo2: 97, peso_no_disponible: true, talla_no_disponible: true, peso_kg: 60,
  })));
  assert.deepEqual([sinNada.spo2, sinNada.sin_pulsioximetro, sinNada.peso_kg, sinNada.talla_cm, sinNada.sin_peso_talla], [null, true, null, null, true]);
  const soloPeso = columns(translateHu01To05(stepSource("P-03", { tas: 120, tad: 80, peso_no_disponible: true, peso_kg: 60, talla_cm: 158 })));
  assert.deepEqual([soloPeso.peso_kg, soloPeso.talla_cm, soloPeso.sin_peso_talla], [null, 158, false]);
  const anterior = columns(translateHu01To05(stepSource("P-03", { tas: 120, tad: 80, peso_talla_no_disponibles: true })));
  assert.equal(anterior.sin_peso_talla, true);
});

test("P-05 bienestar fetal: códigos de catálogo y «Sin monitoría» sin categoría (G-04)", () => {
  const plan = translateHu01To05(stepSource("P-05", {
    fcf: 140, variabilidad: "Mínima", aceleraciones: "Presentes", desaceleraciones: "Tardías", categoria_fetal: "II",
  }));
  assert.deepEqual(columns(plan), {
    fcf_lpm: 140, variabilidad: "MINIMA", aceleraciones: "PRESENTES", desaceleraciones: "TARDIAS", categoria_profesional: 2,
  });
  const sinMonitoria = columns(translateHu01To05(stepSource("P-05", {
    fcf: 140, aceleraciones: "Quizás", desaceleraciones: "Otra", categoria_fetal: "Sin monitoría (solo auscultación)",
  })));
  assert.deepEqual([sinMonitoria.aceleraciones, sinMonitoria.desaceleraciones, sinMonitoria.categoria_profesional, sinMonitoria.variabilidad], [null, null, null, null]);
  assert.deepEqual([fetalCategory("I"), fetalCategory("III"), fetalCategory(3)], [1, 3, null]);
  assert.deepEqual([catalogCode("  Ninguna "), catalogCode(""), catalogCode(4)], ["NINGUNA", null, null]);
  assert.deepEqual([municipioCode("Cali (7600)"), municipioCode(76001)], [null, null]);
});

test("estados de la visita: reanudada, pausada y cerrada con fin de visita", () => {
  const lifecycle = (eventType: string, fields: Record<string, unknown>) =>
    translateHu01To05(stepSource("P-02", fields, { eventType }, { eventType }));
  const reanudada = lifecycle("CONTINUITY_CONFIRMED", { fecha_confirmacion_continuidad: "2026-12-17T20:00:00.000Z" });
  assert.deepEqual(reanudada.eventos, []);
  assert.equal(reanudada.estados[0]!.estado, "REANUDADA");
  assert.equal(reanudada.estados[0]!.continuaAtencion, true);
  assert.equal(reanudada.estados[0]!.ocurridoEn.toISOString(), "2026-12-17T20:00:00.000Z");
  const pausada = lifecycle("VISIT_CLOSURE_PENDING", {});
  assert.deepEqual([pausada.estados[0]!.estado, pausada.estados[0]!.continuaAtencion], ["PAUSADA", false]);
  const cerrada = lifecycle("VISIT_CLOSED", { fecha_cierre: "2026-12-17T21:00:00.000Z", desenlace: "No elegible" });
  assert.equal(cerrada.estados[0]!.estado, "CERRADA");
  assert.equal(cerrada.estados[0]!.motivo, "Desenlace: No elegible");
  assert.equal(cerrada.cierre?.finEn.toISOString(), "2026-12-17T21:00:00.000Z");
  assert.equal(lifecycle("VISIT_CLOSED", {}).estados[0]!.motivo, null);
  assert.throws(() => lifecycle("AP_TAKE_RECORDED", {}), /sin traductor/);
});

test("no proyecta pantallas de otras historias, usuarios sin UUID ni contenido incompleto", () => {
  assert.throws(() => translateHu01To05(stepSource("P-06", {})), /fuera del alcance/);
  assert.throws(() => translateHu01To05(stepSource("P-01", eligibilityFields, { subjectId: "subject" })), /UUID de usuario/);
  assert.throws(() => translateHu01To05(stepSource("P-01", eligibilityFields, {}, { episodeId: "episode" })), /sin UUID/);
  assert.throws(() => translateHu01To05(stepSource("P-01", eligibilityFields, {}, { ruleSetId: "x".repeat(41) })), /reglas/);
  assert.throws(() => translateHu01To05(stepSource("P-01", eligibilityFields, {}, { openedAt: "ayer" })), /fecha inválida/);
  assert.throws(() => translateHu01To05(stepSource("P-01", eligibilityFields, { protectedPayload: plainPart([]) })), /incompleto/);
  assert.throws(
    () => translateHu01To05(stepSource("P-01", eligibilityFields, { protectedPayload: plainPart({}, "aes-256-gcm-device-v1") })),
    UnreadablePayloadError,
  );
});

test("instalación sin UUID y foto ilegible: identificador derivado y paso de la operación", () => {
  const plan = translateHu01To05(stepSource("P-01", eligibilityFields, {
    installationId: "installation-test",
    protectedSnapshot: plainPart({}, "aes-256-gcm-device-v1"),
  }));
  assert.equal(plan.instalacionId, deterministicUuid("instalacion:installation-test"));
  assert.equal(plan.visita.pasoActual, "P-01");
  const longScreen = translateHu01To05(stepSource("P-01", eligibilityFields, { protectedSnapshot: plainPart({ screen: "P".repeat(41) }) }));
  assert.equal(longScreen.visita.pasoActual, null);
});
