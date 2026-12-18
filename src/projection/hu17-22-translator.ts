/**
 * Traductor de HU-17 a HU-22: confirmación del trabajo de parto y fase (P-04, P-14, P-15), Bishop e
 * inducción (P-16), conducción con oxitocina (P-17) y partograma con sus tomas (P-18), hacia las
 * tablas `mat_*` de FVL (plan persistencia-mat-hu17-22, 2026-12-17).
 *
 * Brechas resueltas con la propuesta del análisis global (delegación del usuario, 2026-12-17):
 * - G-06: membranas «Íntegras» → ESTABLES y «Rotas» → ROTAS en la toma.
 * - G-13: la toma no tiene columna de variabilidad y el descenso fetal no se captura (NULL).
 * - G-15: la rectificación de una toma corrige su revisión anterior con un motivo estándar.
 * - G-17: la oxitocina queda activa solo con una velocidad registrada.
 * Las actuaciones de la fase latente (`mat_actuacion` AP_LATENTE) no se proyectan: la app no las captura.
 */
import { deterministicUuid } from "./deterministic-id.js";
import {
  catalogCode,
  event,
  type Fields,
  isRecord,
  optionalDate,
  optionalInteger,
  optionalNumber,
  type StepPayload,
  type StepTranslator,
} from "./hu01-05-translator.js";
import { HU06_11_STEPS } from "./hu06-11-translator.js";
import { tryReadPlainPart } from "./plain-payload.js";
import {
  type DetailColumn,
  type ProjectedEvent,
  type ProjectionSource,
  ProjectionMappingError,
} from "./projection-model.js";

/** G-15: motivo de la rectificación de una toma mientras la app no lo pide. */
export const TAKE_CORRECTION_REASON = "Rectificación de la toma en la app";
/** Unidad de la dosis de oxitocina que captura la toma. */
export const OXYTOCIN_UNIT = "mUI/min";

type Phase = "SIN_TRABAJO" | "LATENTE" | "ACTIVA" | "EXPULSIVO";

function optionalBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

/** Conducta del motor si la app la envió; estas columnas aceptan NULL. */
function guidanceOf(payload: StepPayload): string | null {
  if (!Array.isArray(payload.guidance)) return null;
  const parts = payload.guidance
    .filter((item): item is string => typeof item === "string" && item.trim() !== "")
    .map((item) => item.trim());
  return parts.length ? [...new Set(parts)].join(" ") : null;
}

/** Foto de la visita que viaja con la operación (partograma, contracciones). */
function snapshotOf(source: ProjectionSource): { readonly fields: Fields; readonly partogramId: string | null } {
  const snapshot = tryReadPlainPart(source.protectedSnapshot);
  const fields = isRecord(snapshot) && isRecord(snapshot.fields) ? snapshot.fields : {};
  const partogram = isRecord(snapshot) && isRecord(snapshot.partogram) ? snapshot.partogram : null;
  const partogramId = partogram && typeof partogram.id === "string" && partogram.id !== "" ? partogram.id : null;
  return { fields, partogramId };
}

/** Fase según la confirmación y la dilatación del flujograma (5 cm activa, 10 cm expulsivo). */
export function phaseOf(confirmed: boolean, dilatation: number | null): Phase {
  if (!confirmed) return "SIN_TRABAJO";
  if (dilatation === null) throw new ProjectionMappingError("Trabajo de parto confirmado sin dilatación");
  if (dilatation >= 10) return "EXPULSIVO";
  return dilatation >= 5 ? "ACTIVA" : "LATENTE";
}

/** Las fases, la inducción y la oxitocina se repiten en la visita: cada registro es una observación nueva. */
function repeated(
  source: ProjectionSource,
  clase: ProjectedEvent["clase"],
  pantalla: string,
  sucedidoEn: Date,
  table: string,
  includesVisitId: boolean,
  columns: readonly DetailColumn[],
  id?: string,
): ProjectedEvent {
  const base = event(source, clase, pantalla, sucedidoEn, table, includesVisitId, columns);
  return { ...base, ...(id ? { id } : {}), corrigeAnterior: false };
}

function phaseEvents(
  source: ProjectionSource,
  fields: Fields,
  payload: StepPayload,
  pantalla: string,
  confirmed: boolean | null,
): ProjectedEvent[] {
  if (confirmed === null) return [];
  return [
    repeated(
      source,
      "AP_FASE",
      pantalla,
      optionalDate(fields.fecha_valoracion_parto) ?? source.capturedAt,
      "mat_ap_fase",
      false,
      [
        { column: "fase", type: "varchar", value: phaseOf(confirmed, optionalNumber(fields.dilatacion)) },
        { column: "trabajo_confirmado", type: "bit", value: confirmed },
        { column: "conducta", type: "nvarchar", value: guidanceOf(payload)?.slice(0, 300) ?? null },
      ],
    ),
  ];
}

/** HU-17 · P-04: la evaluación ginecológica de HU-07 más la fase si se confirmó el trabajo de parto. */
const gynecologyWithPhase: StepTranslator = (source, fields, payload) => [
  ...HU06_11_STEPS["P-04"]!(source, fields, payload),
  ...phaseEvents(source, fields, payload, "P-04", optionalBoolean(fields.trabajo_parto_confirmado)),
];

/** HU-17 · P-14: confirmación del trabajo de parto. */
const laborConfirmation: StepTranslator = (source, fields, payload) =>
  phaseEvents(source, fields, payload, "P-14", optionalBoolean(fields.trabajo_parto_confirmado));

/** HU-18 · P-15: nueva dilatación en la fase latente → tacto y fase vigente. */
const latentReassessment: StepTranslator = (source, fields, payload) => {
  const dilatacion = optionalNumber(fields.dilatacion);
  if (dilatacion === null) return [];
  return [
    repeated(source, "AP_GINECO", "P-15", source.capturedAt, "mat_ap_ginecologia", false, [
      { column: "dilatacion_cm", type: "decimal5_2", value: dilatacion },
      { column: "tacto_realizado", type: "bit", value: true },
    ]),
    ...phaseEvents(source, fields, payload, "P-15", true),
  ];
};

/** HU-21 · P-16: puntaje de Bishop y condiciones para inducir. */
function inductionEvents(source: ProjectionSource, fields: Fields, payload: StepPayload): ProjectedEvent[] {
  const bishop = optionalInteger(fields.bishop);
  if (bishop === null) return [];
  return [
    repeated(source, "AP_INDUCCION", "P-16", source.capturedAt, "mat_ap_induccion", false, [
      { column: "bishop", type: "smallint", value: bishop },
      { column: "condiciones_inducir", type: "bit", value: optionalBoolean(fields.condiciones_induccion) },
      { column: "conducta", type: "nvarchar", value: guidanceOf(payload)?.slice(0, 250) ?? null },
    ]),
  ];
}

/**
 * HU-22 · P-17: actividad uterina y oxitocina. G-17: «disponible» no es infusión activa; la
 * infusión queda activa solo con la velocidad registrada (ml/h).
 */
function oxytocinEvents(source: ProjectionSource, fields: Fields): ProjectedEvent[] {
  const recorded = Object.hasOwn(fields, "velocidad_oxitocina_registrada");
  const rate = optionalNumber(fields.velocidad_oxitocina_registrada);
  const contractions = optionalInteger(fields.contracciones_10)
    ?? optionalInteger(snapshotOf(source).fields.contracciones_10);
  if (!recorded && contractions === null) return [];
  return [
    repeated(source, "AP_OXITOCINA", "P-17", source.capturedAt, "mat_ap_oxitocina", false, [
      { column: "activa", type: "bit", value: rate !== null && rate > 0 },
      { column: "caudal_ml_h", type: "decimal12_3", value: rate !== null && rate > 0 ? rate : null },
      { column: "contracciones_10min", type: "smallint", value: contractions },
    ]),
  ];
}

/** Paso del trabajo de parto (`AP_LABOR_STEP`): solo los registros con dato clínico generan filas. */
const laborStep: StepTranslator = (source, fields, payload) => {
  if (Object.hasOwn(fields, "bishop")) return inductionEvents(source, fields, payload);
  if (Object.hasOwn(fields, "velocidad_oxitocina_registrada")) return oxytocinEvents(source, fields);
  // Navegación entre pantallas, preparación de observación o reinicio de la evaluación: sin dato clínico.
  return [];
};

function partogramEventId(source: ProjectionSource): string {
  const { partogramId } = snapshotOf(source);
  if (!partogramId) throw new ProjectionMappingError("La foto de la visita no trae el partograma");
  return deterministicUuid(`partograma:${source.visitId.toLowerCase()}:${partogramId}`);
}

function takeEventId(source: ProjectionSource, takeId: string, revision: number): string {
  return deterministicUuid(`toma:${source.visitId.toLowerCase()}:${takeId}:${revision}`);
}

/** G-06: Íntegras → ESTABLES (a confirmar con FVL), Rotas → ROTAS. */
export function membranesCode(value: unknown): string | null {
  if (value === "Rotas") return "ROTAS";
  if (value === "Íntegras") return "ESTABLES";
  return null;
}

function oneOf(value: unknown, allowed: readonly string[]): string | null {
  const code = catalogCode(value);
  return code !== null && allowed.includes(code) ? code : null;
}

/** HU-20: una toma del partograma; la rectificación corrige su revisión anterior (G-15). */
function takeEvent(source: ProjectionSource, fields: Fields, partogramaId: string): ProjectedEvent {
  const takeId = typeof fields.toma_id === "string" && fields.toma_id !== "" ? fields.toma_id : null;
  if (!takeId) throw new ProjectionMappingError("Toma del partograma sin identificador");
  const revision = optionalInteger(fields.revision_toma) ?? 1;
  const dose = optionalNumber(fields.dosis_oxitocina);
  const tacto = optionalBoolean(fields.tacto);
  const periodo = tacto === true ? oneOf(fields.periodo, ["DILATACION", "EXPULSIVO"]) : null;
  const base = repeated(
    source,
    "AP_TOMA",
    "P-18",
    optionalDate(fields.hora_toma) ?? source.capturedAt,
    "mat_ap_partograma_toma",
    true,
    [
      { column: "partograma_id", type: "uuid", value: partogramaId },
      { column: "membranas", type: "varchar", value: membranesCode(fields.membranas) },
      { column: "fcf_lpm", type: "decimal12_3", value: optionalNumber(fields.fcf) },
      {
        column: "desaceleraciones",
        type: "varchar",
        value: oneOf(fields.desaceleraciones, ["NINGUNA", "TEMPRANAS", "TARDIAS", "VARIABLES", "PROLONGADAS"]),
      },
      { column: "liquido_amniotico", type: "varchar", value: catalogCode(fields.liquido_amniotico) },
      { column: "tas", type: "smallint", value: optionalInteger(fields.tas) },
      { column: "tad", type: "smallint", value: optionalInteger(fields.tad) },
      { column: "fc", type: "smallint", value: optionalInteger(fields.fc_materna) },
      { column: "temperatura", type: "decimal5_2", value: optionalNumber(fields.temperatura) },
      { column: "dilatacion_cm", type: "decimal5_2", value: optionalNumber(fields.dilatacion) },
      { column: "contracciones_10min", type: "smallint", value: optionalInteger(fields.contracciones_10) },
      { column: "duracion_seg", type: "smallint", value: optionalInteger(fields.duracion_contracciones) },
      { column: "borramiento_pct", type: "tinyint", value: optionalInteger(fields.borramiento) },
      { column: "tacto_realizado", type: "bit", value: tacto },
      { column: "periodo", type: "varchar", value: periodo },
      { column: "orino", type: "bit", value: optionalBoolean(fields.orino) },
      { column: "infusion_activa", type: "bit", value: optionalBoolean(fields.infusion_uterotonica_activa) },
      { column: "oxitocina_dosis", type: "decimal12_3", value: dose },
      { column: "oxitocina_unidad", type: "nvarchar", value: dose === null ? null : OXYTOCIN_UNIT },
      { column: "cambio_clinico", type: "bit", value: optionalBoolean(fields.cambio_clinico) },
    ],
    takeEventId(source, takeId, revision),
  );
  return revision > 1
    ? { ...base, corrige: { eventoId: takeEventId(source, takeId, revision - 1), motivo: TAKE_CORRECTION_REASON } }
    : base;
}

/** HU-19 · apertura del partograma con su primera toma. */
const partogramOpened: StepTranslator = (source, fields) => {
  const partogramaId = partogramEventId(source);
  return [
    repeated(source, "AP_PARTOGRAMA", "P-18", source.capturedAt, "mat_ap_partograma", true, [
      { column: "justificacion", type: "nvarchar", value: null },
    ], partogramaId),
    takeEvent(source, fields, partogramaId),
  ];
};

/** HU-20 · toma nueva o rectificada. */
const takeRecorded: StepTranslator = (source, fields) => [takeEvent(source, fields, partogramEventId(source))];

/** Pantallas de HU-17 a HU-22 (P-04 reemplaza la de HU-06 para sumar la fase). */
export const HU17_22_STEPS: Readonly<Record<string, StepTranslator>> = {
  "P-04": gynecologyWithPhase,
  "P-14": laborConfirmation,
  "P-15": latentReassessment,
  "P-16": inductionEvents,
  "P-17": oxytocinEvents,
  // Verificación de acceso al partograma: sin dato clínico propio.
  "P-18": () => [],
};

/** Tipos de evento del trabajo de parto y del partograma. */
export const HU17_22_EVENTS: Readonly<Record<string, StepTranslator>> = {
  AP_LABOR_STEP: laborStep,
  AP_PARTOGRAM_OPENED: partogramOpened,
  AP_TAKE_RECORDED: takeRecorded,
  AP_TAKE_RECTIFIED: takeRecorded,
};
