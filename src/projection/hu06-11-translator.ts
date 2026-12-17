/**
 * Traductor de HU-06 a HU-11: tamizaje de emergencias (P-06), evaluación ginecológica (P-04),
 * clasificación obstétrica con criterios de remisión (P-07) y hemorragia anteparto con su
 * remisión (P-09), hacia las tablas `mat_*` de FVL (plan persistencia-mat-hu06-11, 2026-12-17).
 *
 * Decisiones del usuario (2026-12-17):
 * - G-05: los 23 criterios de Variables clínicas v3 se agregan al catálogo `mat_opcion`
 *   (db/atenciones/catalogos/ap_rem_v3.sql) y se guardan todos en `mat_seleccion`.
 * - G-11: la app envía la conducta y las alertas del motor con cada paso.
 * - G-22: la app no captura el destino de la remisión; se usa un destino estándar.
 */
import { deterministicUuid } from "./deterministic-id.js";
import {
  event,
  isRecord,
  optionalDate,
  optionalInteger,
  optionalNumber,
  type StepPayload,
  type StepTranslator,
} from "./hu01-05-translator.js";
import {
  type ProjectedAlert,
  type ProjectedEvent,
  type ProjectedReferralState,
  type ProjectedSelection,
  ProjectionMappingError,
} from "./projection-model.js";

/** G-11: conducta cuando el motor no definió ninguna (operaciones anteriores o regla pendiente). */
export const PENDING_CONDUCT = "Pendiente de regla aprobada";
/** G-22: la app no captura el destino de la remisión. */
export const STANDARD_REFERRAL_DESTINATION = "Mayor nivel de complejidad (destino no registrado en la app)";
export const BLEEDING_REFERRAL_REASON =
  "Hemorragia anteparto: traslado urgente a mayor nivel de complejidad (protocolo P-09)";

/**
 * G-05: criterios de remisión de P-07 (Variables clínicas v3) → dominio y código de `mat_opcion`.
 * Reutiliza los códigos de FVL que significan lo mismo; los demás los agrega el script del catálogo.
 */
export const REFERRAL_CRITERIA: Readonly<Record<string, readonly [string, string]>> = {
  remision_base_ninguno: ["AP_REM_BASE", "NINGUNO"],
  remision_base_cardiaca: ["AP_REM_BASE", "CARDIOPATIA"],
  remision_base_hipertension: ["AP_REM_BASE", "HIPERTENSION"],
  remision_base_asma: ["AP_REM_BASE", "ASMA"],
  remision_base_fibrosis: ["AP_REM_BASE", "FIBROSIS_QUISTICA"],
  remision_base_conectivo: ["AP_REM_BASE", "TEJIDO_CONECTIVO"],
  remision_base_tiroides: ["AP_REM_BASE", "TIROIDES"],
  remision_base_diabetes: ["AP_REM_BASE", "DIABETES"],
  remision_base_renal: ["AP_REM_BASE", "ENFERMEDAD_RENAL_CRONICA"],
  remision_base_otras: ["AP_REM_BASE", "OTRAS_ENFERMEDADES_BASE"],
  remision_base_psiquiatrica: ["AP_REM_BASE", "ENFERMEDAD_PSIQUIATRICA"],
  remision_hematologicas_ninguno: ["AP_REM_HEMO", "NINGUNO"],
  remision_hematologicas_anemia: ["AP_REM_HEMO", "ANEMIA_O_HEMOGLOBINOPATIA"],
  remision_hematologicas_coagulacion: ["AP_REM_HEMO", "TRASTORNO_COAGULACION"],
  remision_hematologicas_anticuerpos: ["AP_REM_HEMO", "ANTICUERPOS_EHRN"],
  remision_hematologicas_infecciones: ["AP_REM_HEMO", "INFECCIONES"],
  remision_antecedentes_ninguno: ["AP_REM_OBS", "NINGUNO"],
  remision_antecedentes_partos: ["AP_REM_OBS", "CUATRO_PARTOS_O_MAS"],
  remision_antecedentes_imc: ["AP_REM_OBS", "IMC_MAYOR_30"],
  remision_antecedentes_hemorragia: ["AP_REM_OBS", "HEMORRAGIA_ANTEPARTO_DESCONOCIDA"],
  remision_antecedentes_actual: ["AP_REM_OBS", "COMPLICACIONES_EMBARAZO_ACTUAL"],
  remision_antecedentes_previos: ["AP_REM_OBS", "ANTECEDENTES_OBSTETRICOS_GINECOLOGICOS"],
  remision_sociales_ninguno: ["AP_REM_SOCIAL", "NINGUNO"],
  remision_sociales_edad: ["AP_REM_SOCIAL", "EDAD_MENOR_15_MAYOR_38"],
  remision_sociales_control: ["AP_REM_SOCIAL", "SIN_CONTROL_PRENATAL"],
  remision_sociales_apoyo: ["AP_REM_SOCIAL", "SIN_RED_APOYO"],
  remision_sociales_consumo: ["AP_REM_SOCIAL", "CONSUMO_DROGAS_ALCOHOL"],
};

function optionalBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function text(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed.slice(0, max);
}

/** «Urgente» → URGENTE; el nivel del motor va como gravedad de `mat_alerta`. */
function severity(value: unknown): string | null {
  const code = text(value, 40);
  return code === null ? null : code.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase();
}

/** Alertas del motor que la app envía con el paso; sin duplicar códigos. */
export function alertsOf(eventId: string, payload: StepPayload): ProjectedAlert[] {
  if (!Array.isArray(payload.alerts)) return [];
  const seen = new Set<string>();
  const alerts: ProjectedAlert[] = [];
  for (const item of payload.alerts) {
    if (!isRecord(item)) continue;
    const codigo = text(item.code, 70);
    if (codigo === null || seen.has(codigo)) continue;
    seen.add(codigo);
    alerts.push({
      id: deterministicUuid(`alerta:${eventId}:${codigo}`),
      codigo,
      gravedad: severity(item.level),
    });
  }
  return alerts;
}

/** G-11: conducta del motor; sin ella, el texto estándar de regla pendiente. */
export function conductOf(payload: StepPayload): string {
  const parts = Array.isArray(payload.guidance)
    ? payload.guidance.map((item) => text(item, 300)).filter((item): item is string => item !== null)
    : [];
  const joined = [...new Set(parts)].join(" ");
  return joined === "" ? PENDING_CONDUCT : joined.slice(0, 300);
}

function withAlerts(evento: ProjectedEvent, payload: StepPayload): ProjectedEvent {
  const alertas = alertsOf(evento.id, payload);
  return alertas.length ? { ...evento, alertas } : evento;
}

/** HU-06 · P-06: el DDL exige los dos resultados (G-10). */
const screeningEvents: StepTranslator = (source, fields, payload) => {
  const sangrado = optionalBoolean(fields.sangrado_tamizaje);
  const prolapso = optionalBoolean(fields.prolapso_tamizaje);
  if (sangrado === null || prolapso === null) {
    throw new ProjectionMappingError(
      "Tamizaje parcial: mat_ap_tamizaje exige los dos resultados (G-10, pendiente de FVL)",
    );
  }
  return [
    withAlerts(
      event(source, "AP_TAMIZAJE", "P-06", source.capturedAt, "mat_ap_tamizaje", false, [
        { column: "sangrado_vaginal", type: "bit", value: sangrado },
        { column: "sospecha_prolapso", type: "bit", value: prolapso },
      ]),
      payload,
    ),
  ];
};

/** HU-07 · P-04. G-08: el borramiento va como texto «70 %»; G-06: membranas sin columna. */
const gynecologyEvents: StepTranslator = (source, fields, payload) => {
  const dilatacion = optionalNumber(fields.dilatacion);
  const borramiento = optionalInteger(fields.borramiento);
  return [
    withAlerts(
      event(
        source,
        "AP_GINECO",
        "P-04",
        optionalDate(fields.fecha_valoracion_parto) ?? source.capturedAt,
        "mat_ap_ginecologia",
        false,
        [
          { column: "contracciones_10min", type: "smallint", value: optionalInteger(fields.contracciones_10) },
          { column: "duracion_seg", type: "smallint", value: optionalInteger(fields.duracion_contracciones) },
          { column: "dilatacion_cm", type: "decimal5_2", value: dilatacion },
          { column: "borramiento_rango", type: "nvarchar", value: borramiento === null ? null : `${borramiento} %` },
          // La dilatación solo se registra con tacto vaginal.
          { column: "tacto_realizado", type: "bit", value: dilatacion === null ? null : true },
        ],
      ),
      payload,
    ),
  ];
};

/** HU-08 · P-07: semáforo, conducta (G-11), criterios (G-05) y alertas. */
const classificationEvents: StepTranslator = (source, fields, payload) => {
  const semaforo = fields.clasificacion === "Verde"
    ? "VERDE"
    : fields.clasificacion === "Amarillo"
      ? "AMARILLO"
      : fields.clasificacion === "Rojo"
        ? "ROJO"
        : null;
  if (!semaforo) throw new ProjectionMappingError("Clasificación sin semáforo (Verde, Amarillo o Rojo)");
  const selecciones: ProjectedSelection[] = [];
  for (const [campo, [dominio, codigo]] of Object.entries(REFERRAL_CRITERIA)) {
    const respuesta = optionalBoolean(fields[campo]);
    if (respuesta !== null) selecciones.push({ dominio, codigo, respuesta });
  }
  const evento = withAlerts(
    event(source, "AP_CLASIF", "P-07", source.capturedAt, "mat_ap_clasificacion", false, [
      { column: "semaforo", type: "varchar", value: semaforo },
      { column: "conducta", type: "nvarchar", value: conductOf(payload) },
    ]),
    payload,
  );
  return [selecciones.length ? { ...evento, selecciones } : evento];
};

/** Rh de la madre: Negativo → 1, Positivo → 0, Desconocido → NULL. */
function rhNegative(value: unknown): boolean | null {
  if (value === "Negativo") return true;
  if (value === "Positivo") return false;
  return null;
}

/** HU-09/HU-10 · P-09 y HU-11: emergencia de hemorragia anteparto y su remisión (G-22). */
const bleedingEvents: StepTranslator = (source, fields, payload) => {
  const emergencia = withAlerts(
    event(source, "AP_EMERGENCIA", "P-09", source.capturedAt, "mat_ap_emergencia", false, [
      { column: "protocolo", type: "varchar", value: "HEMORRAGIA_ANTEPARTO" },
      { column: "placenta", type: "nvarchar", value: text(fields.ecografia_placenta, 50) },
      { column: "dolor_abdominal", type: "bit", value: optionalBoolean(fields.dolor_abdominal) },
      { column: "rh_negativo", type: "bit", value: rhNegative(fields.rh_materno) },
    ]),
    payload,
  );
  const remision = event(source, "REMISION", "P-09", source.capturedAt, "mat_remision", true, [
    { column: "destino_txt", type: "nvarchar", value: STANDARD_REFERRAL_DESTINATION },
    { column: "motivo", type: "nvarchar", value: BLEEDING_REFERRAL_REASON },
  ]);
  const estados: ProjectedReferralState[] = [{
    id: deterministicUuid(`remision-estado:${remision.id}:INDICADA`),
    orden: 1,
    estado: "INDICADA",
    ocurridoEn: source.capturedAt,
    detalle: "Traslado urgente indicado por el protocolo de hemorragia anteparto",
  }];
  const salida = optionalDate(fields.hora_salida_traslado);
  if (salida) {
    estados.push({
      id: deterministicUuid(`remision-estado:${remision.id}:TRASLADADA`),
      orden: 2,
      estado: "TRASLADADA",
      ocurridoEn: salida,
      detalle: "Hora de salida del traslado registrada en la app",
    });
  }
  return [emergencia, { ...remision, remisionEstados: estados }];
};

/** Pantallas de HU-06 a HU-11. */
export const HU06_11_STEPS: Readonly<Record<string, StepTranslator>> = {
  "P-04": gynecologyEvents,
  "P-06": screeningEvents,
  "P-07": classificationEvents,
  "P-09": bleedingEvents,
};
