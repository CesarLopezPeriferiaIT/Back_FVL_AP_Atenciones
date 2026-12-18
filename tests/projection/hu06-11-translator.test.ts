import assert from "node:assert/strict";
import { test } from "node:test";
import { deterministicUuid } from "../../src/projection/deterministic-id.js";
import {
  alertsOf,
  BLEEDING_REFERRAL_REASON,
  conductOf,
  PENDING_CONDUCT,
  REFERRAL_CRITERIA,
  STANDARD_REFERRAL_DESTINATION,
} from "../../src/projection/hu06-11-translator.js";
import { translateHu01To05, type StepPayload } from "../../src/projection/hu01-05-translator.js";
import { ProjectionMappingError, type ProjectionPlan } from "../../src/projection/projection-model.js";
import { buildProjectionBatch, OPTION_NOT_IN_CATALOG } from "../../src/projection/sql-batch.js";
import { PROJECTION_STEPS, translateOperation } from "../../src/projection/translator.js";
import { stepSource } from "../support/projection-fixtures.js";

const columns = (plan: ProjectionPlan, index = 0) =>
  Object.fromEntries(plan.eventos[index]!.columns.map((column) => [column.column, column.value]));
const payload = (extra: Partial<StepPayload> = {}): StepPayload => ({
  episodeId: "e",
  openedAt: "2026-12-17T14:55:00.000Z",
  screenId: "P-07",
  fields: {},
  ruleSetId: "r",
  ...extra,
});

test("el traductor suma las pantallas de HU-01 a HU-05 y de HU-06 a HU-11", () => {
  for (const screen of ["P-01", "P-02", "P-03", "P-04", "P-05", "P-06", "P-07", "P-09"]) {
    assert.ok(Object.hasOwn(PROJECTION_STEPS, screen), screen);
  }
  assert.throws(() => translateOperation(stepSource("P-99", {})), /P-99 sin traductor/);
});

test("P-06 tamizaje → mat_ap_tamizaje con sus alertas; parcial queda pendiente (G-10)", () => {
  const plan = translateOperation(stepSource("P-06", { sangrado_tamizaje: false, prolapso_tamizaje: true }, {}, {
    alerts: [{ code: "MSG-10", level: "urgente" }],
  }));
  assert.equal(plan.eventos.length, 1);
  assert.equal(plan.eventos[0]!.clase, "AP_TAMIZAJE");
  assert.equal(plan.eventos[0]!.table, "mat_ap_tamizaje");
  assert.deepEqual(columns(plan), { sangrado_vaginal: false, sospecha_prolapso: true });
  assert.deepEqual(plan.eventos[0]!.alertas, [{
    id: deterministicUuid(`alerta:${plan.eventos[0]!.id}:MSG-10`),
    codigo: "MSG-10",
    gravedad: "URGENTE",
  }]);
  assert.throws(
    () => translateOperation(stepSource("P-06", { sangrado_tamizaje: true })),
    (error: unknown) => error instanceof ProjectionMappingError && /G-10/.test(error.message),
  );
  assert.equal(translateOperation(stepSource("P-06", { sangrado_tamizaje: true, prolapso_tamizaje: false })).eventos[0]!.alertas, undefined);
});

test("P-04 ginecología: borramiento como texto (G-08), tacto según la dilatación y hora de valoración", () => {
  const plan = translateOperation(stepSource("P-04", {
    contracciones_10: 3,
    duracion_contracciones: 40,
    dilatacion: 4,
    borramiento: 70,
    membranas: "Íntegras",
    fecha_valoracion_parto: "2026-12-17T14:58:00.000Z",
  }));
  assert.equal(plan.eventos[0]!.clase, "AP_GINECO");
  assert.deepEqual(columns(plan), {
    contracciones_10min: 3,
    duracion_seg: 40,
    dilatacion_cm: 4,
    borramiento_rango: "70 %",
    tacto_realizado: true,
  });
  assert.deepEqual(plan.eventos[0]!.sucedidoEn, new Date("2026-12-17T14:58:00.000Z"));
  const empty = translateOperation(stepSource("P-04", {}));
  assert.deepEqual(columns(empty), {
    contracciones_10min: null,
    duracion_seg: null,
    dilatacion_cm: null,
    borramiento_rango: null,
    tacto_realizado: null,
  });
  assert.deepEqual(empty.eventos[0]!.sucedidoEn, new Date("2026-12-17T15:00:00.000Z"));
});

test("P-07 clasificación: semáforo, conducta del motor (G-11), criterios v3 (G-05) y alertas", () => {
  const plan = translateOperation(stepSource("P-07", {
    clasificacion: "Rojo",
    criterio_remision: true,
    remision_base_cardiaca: true,
    remision_base_ninguno: false,
    remision_sociales_control: true,
    remision_hematologicas_anemia: "sí",
  }, {}, {
    guidance: ["Remitir a nivel II o superior y llamar a Hospital Padrino.", " ", 3, "Remitir a nivel II o superior y llamar a Hospital Padrino."],
    alerts: [{ code: "AP-016-A1", level: "alta" }, { code: "AP-016-A1", level: "alta" }, "x", { level: "alta" }],
  }));
  const [clasif] = plan.eventos;
  assert.equal(clasif!.clase, "AP_CLASIF");
  assert.deepEqual(columns(plan), {
    semaforo: "ROJO",
    conducta: "Remitir a nivel II o superior y llamar a Hospital Padrino.",
  });
  assert.deepEqual(clasif!.selecciones, [
    { dominio: "AP_REM_BASE", codigo: "NINGUNO", respuesta: false },
    { dominio: "AP_REM_BASE", codigo: "CARDIOPATIA", respuesta: true },
    { dominio: "AP_REM_SOCIAL", codigo: "SIN_CONTROL_PRENATAL", respuesta: true },
  ]);
  assert.deepEqual(clasif!.alertas?.map((alert) => [alert.codigo, alert.gravedad]), [["AP-016-A1", "ALTA"]]);
  for (const [value, expected] of [["Verde", "VERDE"], ["Amarillo", "AMARILLO"]] as const) {
    const other = translateOperation(stepSource("P-07", { clasificacion: value }));
    assert.equal(columns(other).semaforo, expected);
    assert.equal(columns(other).conducta, PENDING_CONDUCT);
    assert.equal(other.eventos[0]!.selecciones, undefined);
  }
  assert.throws(() => translateOperation(stepSource("P-07", { clasificacion: null })), /semáforo/);
});

test("criterios de remisión: 27 campos de la app, códigos de hasta 40 caracteres y un «Ninguno» por grupo", () => {
  const entries = Object.entries(REFERRAL_CRITERIA);
  assert.equal(entries.length, 27);
  assert.ok(entries.every(([campo, [dominio, codigo]]) =>
    campo.startsWith("remision_") && /^AP_REM_(BASE|HEMO|OBS|SOCIAL)$/.test(dominio) && /^[A-Z0-9_]{1,40}$/.test(codigo)));
  assert.equal(entries.filter(([, [, codigo]]) => codigo === "NINGUNO").length, 4);
  assert.equal(new Set(entries.map(([, [dominio, codigo]]) => `${dominio}.${codigo}`)).size, 27);
});

test("conducta y alertas: textos recortados, sin duplicados y con valores por defecto", () => {
  assert.equal(conductOf(payload()), PENDING_CONDUCT);
  assert.equal(conductOf(payload({ guidance: "texto" })), PENDING_CONDUCT);
  assert.equal(conductOf(payload({ guidance: ["a", "b"] })), "a b");
  assert.equal(conductOf(payload({ guidance: ["x".repeat(400)] })).length, 300);
  assert.deepEqual(alertsOf("e", payload({ alerts: "no" })), []);
  assert.deepEqual(
    alertsOf("e", payload({ alerts: [{ code: "MSG-12" }, { code: "MSG-11", level: "Informativa" }] })).map((a) => a.gravedad),
    [null, "INFORMATIVA"],
  );
});

test("P-09 hemorragia → mat_ap_emergencia y remisión con destino estándar (G-22) y estados", () => {
  const plan = translateOperation(stepSource("P-09", {
    ecografia_placenta: "Placenta previa",
    dolor_abdominal: true,
    rh_materno: "Negativo",
    hora_salida_traslado: "2026-12-17T15:20:00.000Z",
  }, {}, { alerts: [{ code: "MSG-12", level: "informativa" }] }));
  const [emergencia, remision] = plan.eventos;
  assert.equal(emergencia!.clase, "AP_EMERGENCIA");
  assert.deepEqual(columns(plan, 0), {
    protocolo: "HEMORRAGIA_ANTEPARTO",
    placenta: "Placenta previa",
    dolor_abdominal: true,
    rh_negativo: true,
  });
  assert.equal(emergencia!.alertas?.[0]!.codigo, "MSG-12");
  assert.equal(remision!.clase, "REMISION");
  assert.equal(remision!.includesVisitId, true);
  assert.deepEqual(columns(plan, 1), { destino_txt: STANDARD_REFERRAL_DESTINATION, motivo: BLEEDING_REFERRAL_REASON });
  assert.deepEqual(remision!.remisionEstados?.map((state) => [state.orden, state.estado, state.ocurridoEn.toISOString()]), [
    [1, "INDICADA", "2026-12-17T15:00:00.000Z"],
    [2, "TRASLADADA", "2026-12-17T15:20:00.000Z"],
  ]);
  for (const [rh, expected] of [["Positivo", false], ["Desconocido", null]] as const) {
    const other = translateOperation(stepSource("P-09", { rh_materno: rh }));
    assert.equal(columns(other, 0).rh_negativo, expected);
    assert.equal(columns(other, 0).placenta, null);
    assert.equal(other.eventos[1]!.remisionEstados?.length, 1);
  }
});

test("la versión de HU-01 a HU-05 por sí sola no traduce las pantallas de HU-06 a HU-11", () => {
  assert.throws(() => translateHu01To05(stepSource("P-07", { clasificacion: "Verde" })), /sin traductor/);
});

test("lote SQL: criterios validados contra mat_opcion, alertas y estados de remisión dentro del evento", () => {
  const classification = buildProjectionBatch(translateOperation(stepSource("P-07", {
    clasificacion: "Rojo",
    remision_base_cardiaca: true,
  }, {}, { guidance: ["Active el código."], alerts: [{ code: "AP-017-A1", level: "alta" }] })));
  assert.match(classification.statement, new RegExp(`THROW ${OPTION_NOT_IN_CATALOG}`));
  assert.match(classification.statement, /FROM dbo\.mat_opcion WHERE dominio = @e0_sel0_dominio AND codigo = @e0_sel0_codigo/);
  assert.match(classification.statement, /INSERT dbo\.mat_seleccion \(evento_id, dominio, opcion_codigo, respuesta, clase, app\)\n {4}VALUES \(@e0_id, @e0_sel0_dominio, @e0_sel0_codigo, @e0_sel0_respuesta, @e0_clase, 'AP'\);/);
  assert.match(classification.statement, /INSERT dbo\.mat_alerta \(id, evento_id, codigo, gravedad, visita_id\)\n {4}VALUES \(@e0_al0_id, @e0_id, @e0_al0_codigo, @e0_al0_gravedad, @visita_id\);/);
  assert.match(classification.statement, /INSERT dbo\.mat_ap_clasificacion \(evento_id, semaforo, conducta\)/);
  const check = classification.statement.indexOf("FROM dbo.mat_opcion");
  assert.ok(check > 0 && check < classification.statement.indexOf("INSERT dbo.mat_evento"));
  const param = (name: string) => classification.params.find((item) => item.name === name)?.value;
  assert.equal(param("e0_sel0_codigo"), "CARDIOPATIA");
  assert.equal(param("e0_al0_gravedad"), "ALTA");

  const bleeding = buildProjectionBatch(translateOperation(stepSource("P-09", { hora_salida_traslado: "2026-12-17T15:20:00.000Z" })));
  assert.match(bleeding.statement, /INSERT dbo\.mat_remision \(evento_id, destino_txt, motivo, visita_id\)/);
  assert.match(bleeding.statement, /INSERT dbo\.mat_remision_estado \(id, remision_id, orden, estado, ocurrido_en, usuario_id, detalle\)\n {4}VALUES \(@e1_re1_id, @e1_id, @e1_re1_orden, @e1_re1_estado, @e1_re1_ocurrido, @usuario_id, @e1_re1_detalle\);/);
  assert.equal(bleeding.params.find((item) => item.name === "e1_re1_estado")?.value, "TRASLADADA");
  // Cada bloque de evento sigue cerrado con END antes del siguiente.
  assert.equal((bleeding.statement.match(/^END$/gm) ?? []).length, 3);
});
