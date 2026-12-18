/**
 * Traductor de HU-29 a HU-34: alumbramiento (P-23), controles del posparto inmediato, anticoncepción
 * con categorías por método (P-24), egreso con desenlace, educación y remisión (P-25, `VISIT_CLOSED`)
 * e intentos de llamada al Hospital Padrino, hacia las tablas `mat_*` de FVL
 * (plan persistencia-mat-hu29-34, 2026-12-18).
 *
 * Decisiones (delegación del usuario, 2026-12-18), marcadas en el plan:
 * - G-12: «Se desconoce» se guarda con el código SE_DESCONOCE, que el catálogo ap_catalogo_hu29_34.sql agrega.
 * - G-16: la vía del nacimiento se guarda cuando el cierre la trae (parto vaginal o cesárea registrados al cerrar).
 * - El cierre con remisión corrige la remisión anterior de la visita con el destino real y el traslado.
 * - HU-33: el intento de llamada no acredita contacto (`realizado` = 0); sin institución de catálogo.
 * - HU-34: cada evento ya referencia el paquete de reglas, que incluye los parámetros clínicos versionados.
 */
import { deterministicUuid } from "./deterministic-id.js";
import {
  event,
  type Fields,
  isRecord,
  optionalDate,
  optionalInteger,
  type StepPayload,
  type StepTranslator,
} from "./hu01-05-translator.js";
import { STANDARD_REFERRAL_DESTINATION } from "./hu06-11-translator.js";
import { actuation, type Fact, factEvent, factEventId, factOf, factRecorded } from "./hu23-28-translator.js";
import { tryReadPlainPart } from "./plain-payload.js";
import {
  type DetailColumn,
  type ProjectedEvent,
  type ProjectedMethodCategory,
  type ProjectionSource,
  ProjectionMappingError,
} from "./projection-model.js";

export const DISCHARGE_REFERRAL_REASON = "Remisión registrada al cierre de la visita";
export const CLOSURE_REFERRAL_CORRECTION = "Destino y traslado registrados al cierre de la visita";

/** Desenlace de la app → código de `AP_DESENLACE` (G-12: SE_DESCONOCE lo agrega el catálogo). */
export const OUTCOME_CODES: Readonly<Record<string, string>> = {
  "Parto y puerperio inmediato": "PARTO",
  "Remisión": "REMISION",
  "Observación o alta con signos de alarma": "OBSERVACION_ALTA",
  "Se desconoce": "SE_DESCONOCE",
};

/** Educación del egreso → `AP_EGRESO`. */
export const EDUCATION_CODES: Readonly<Record<string, string>> = {
  "Educación": "EDUCACION",
  "Signos de alarma": "SIGNOS_DE_ALARMA",
  Controles: "CONTROLES",
  "Lactancia materna": "LACTANCIA_MATERNA",
  "Planificación postevento": "PLANIFICACION_POSTEVENTO",
};

/** Método elegido (P-24) → código del CHECK de `mat_ap_anticoncepcion`. */
export const CHOSEN_METHOD_CODES: Readonly<Record<string, string>> = {
  "DIU cobre": "DIU_COBRE",
  "DIU levonorgestrel": "DIU_LEVONORGESTREL",
  Implante: "IMPLANTE",
  "Píldora de solo progestina": "PILDORA_PROGESTINA",
  Medroxiprogesterona: "MEDROXIPROGESTERONA",
  "Anticonceptivos orales combinados": "AOC",
  Ninguno: "NINGUNO",
};

/** Categoría calculada por la app → métodos de `mat_ap_categoria_metodo` (el DIU aplica a los dos). */
export const CATEGORY_FIELDS: Readonly<Record<string, readonly string[]>> = {
  categoria_diu: ["DIU_COBRE", "DIU_LEVONORGESTREL"],
  categoria_implante: ["IMPLANTE"],
  categoria_solo_progestina: ["PILDORA_PROGESTINA"],
  categoria_medroxiprogesterona: ["MEDROXIPROGESTERONA"],
  categoria_orales_combinados: ["AOC"],
};

function optionalBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function text(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed.slice(0, max);
}

/** «Sí»/«No» o booleano → bit. */
function yesNo(value: unknown): boolean | null {
  if (value === true || value === "Sí") return true;
  if (value === false || value === "No") return false;
  return null;
}

/**
 * Último hecho vigente de un tipo en la foto de la visita, tal como estaba al registrar la operación: la foto
 * que usa el proyector es la más reciente, así que se ignoran las revisiones registradas después
 * (hallazgo de la prueba E2E del 2026-12-18).
 */
function latestFactOf(source: ProjectionSource, type: string, accept: (value: Fields) => boolean = () => true): Pick<Fact, "id" | "revision"> | null {
  const snapshot = tryReadPlainPart(source.protectedSnapshot);
  const facts = isRecord(snapshot) && Array.isArray(snapshot.clinicalFacts) ? snapshot.clinicalFacts : [];
  const latest = new Map<string, { id: string; revision: number; at: number; value: Fields }>();
  for (const item of facts) {
    if (!isRecord(item) || item.type !== type || typeof item.id !== "string") continue;
    const recordedAt = optionalDate(item.recordedAt);
    if (recordedAt && recordedAt.getTime() > source.capturedAt.getTime()) continue;
    const revision = optionalInteger(item.revision) ?? 1;
    const at = optionalDate(item.clinicalAt)?.getTime() ?? 0;
    const previous = latest.get(item.id);
    if (!previous || previous.revision < revision) latest.set(item.id, { id: item.id, revision, at, value: isRecord(item.value) ? item.value : {} });
  }
  const current = [...latest.values()].filter((item) => accept(item.value)).sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
  return current.at(-1) ?? null;
}

function birthEventId(source: ProjectionSource): string {
  const birth = latestFactOf(source, "nacimiento", (value) => value.logrado === true);
  if (!birth) throw new ProjectionMappingError("La foto de la visita no trae un nacimiento registrado");
  return factEventId(source, birth, "AP_NACIMIENTO");
}

/** El alumbramiento se identifica por su hecho de uterotónico, que siempre existe (RF-29.1). */
function placentaEventId(source: ProjectionSource, uterotonicFact?: Pick<Fact, "id" | "revision">): string | null {
  const fact = uterotonicFact ?? latestFactOf(source, "uterotonico_alumbramiento");
  return fact ? factEventId(source, fact, "AP_ALUMBRAMIENTO") : null;
}

/** HU-29 · uterotónico y hora del alumbramiento (llegan juntos en la misma operación). */
function placenta(source: ProjectionSource, fact: Fact): ProjectedEvent[] {
  const uterotonic = fact.type === "uterotonico_alumbramiento"
    ? { id: fact.id, revision: fact.revision }
    : latestFactOf(source, "uterotonico_alumbramiento");
  if (!uterotonic) throw new ProjectionMappingError("Alumbramiento sin uterotónico registrado");
  const base = factEvent(source, fact, "AP_ALUMBRAMIENTO", "mat_ap_alumbramiento", true, [
    { column: "nacimiento_id", type: "uuid", value: birthEventId(source) },
    { column: "uterotonico", type: "nvarchar", value: text(fact.fields.uterotonico, 80) },
  ], optionalDate(fact.fields.hora) ?? fact.clinicalAt);
  return [{ ...base, id: placentaEventId(source, uterotonic)! }];
}

/** HU-30 · control del posparto inmediato. */
function postpartumControl(source: ProjectionSource, fact: Fact): ProjectedEvent[] {
  const value = fact.fields;
  const tono = value.tono === "Contraído" ? "CONTRAIDO" : value.tono === "Blando" ? "BLANDO" : null;
  return [factEvent(source, fact, "AP_POSPARTO", "mat_ap_posparto", true, [
    { column: "nacimiento_id", type: "uuid", value: birthEventId(source) },
    { column: "tono_uterino", type: "varchar", value: tono },
    { column: "tas", type: "smallint", value: optionalInteger(value.tas) },
    { column: "tad", type: "smallint", value: optionalInteger(value.tad) },
    { column: "dolor", type: "tinyint", value: optionalInteger(value.dolor) },
    { column: "sangrado_aumentado", type: "bit", value: optionalBoolean(value.sangrado_aumentado) },
    { column: "lactancia_iniciada", type: "bit", value: yesNo(value.lactancia) },
  ])];
}

/** Celda calculada por la app: 1 a 4, «pendiente» o «necesita-tev». */
export function categoryOf(metodo: string, cell: unknown): ProjectedMethodCategory | null {
  if (typeof cell === "number" && Number.isInteger(cell) && cell >= 1 && cell <= 4) return { metodo, categoria: cell, razon: null };
  if (cell === "pendiente") return { metodo, categoria: null, razon: "Categoría pendiente de validación clínica" };
  if (cell === "necesita-tev") return { metodo, categoria: null, razon: "Requiere evaluar el riesgo de tromboembolismo venoso" };
  return null;
}

/** HU-31 · evaluación de anticoncepción con su categoría por método. */
function contraception(source: ProjectionSource, fact: Fact): ProjectedEvent[] {
  const value = fact.fields;
  const metodo = typeof value.metodo_elegido === "string" ? CHOSEN_METHOD_CODES[value.metodo_elegido] ?? null : null;
  const categorias: ProjectedMethodCategory[] = [];
  for (const [field, methods] of Object.entries(CATEGORY_FIELDS)) {
    for (const method of methods) {
      const category = categoryOf(method, value[field]);
      if (category) categorias.push(category);
    }
  }
  const evento = factEvent(source, fact, "AP_ANTICONCEP", "mat_ap_anticoncepcion", true, [
    { column: "nacimiento_id", type: "uuid", value: latestFactOf(source, "nacimiento", (v) => v.logrado === true) ? birthEventId(source) : null },
    { column: "alumbramiento_id", type: "uuid", value: placentaEventId(source) },
    { column: "sepsis_puerperal", type: "bit", value: optionalBoolean(value.sepsis) },
    { column: "lactancia", type: "bit", value: yesNo(value.lactancia) },
    { column: "riesgo_tev", type: "bit", value: yesNo(value.tev) },
    { column: "metodo_elegido", type: "varchar", value: metodo },
  ]);
  return [categorias.length ? { ...evento, categoriasMetodo: categorias } : evento];
}

/** HU-33 · intento de llamada al Hospital Padrino: no acredita contacto. */
function callAttempt(source: ProjectionSource, fact: Fact): ProjectedEvent[] {
  const numero = text(fact.fields.numero, 40);
  return [factEvent(source, fact, "CONTACTO", "mat_contacto", false, [
    { column: "motivo", type: "nvarchar", value: text(fact.fields.motivo, 250) },
    {
      column: "resultado",
      type: "nvarchar",
      value: `Intento de llamada${numero ? ` al ${numero}` : ""}; no confirma el contacto`.slice(0, 250),
    },
    { column: "realizado", type: "bit", value: false },
  ])];
}

const FACTS: Readonly<Record<string, (source: ProjectionSource, fact: Fact) => ProjectedEvent[]>> = {
  uterotonico_alumbramiento: placenta,
  hora_alumbramiento: placenta,
  control_posparto: postpartumControl,
  evaluacion_anticoncepcion: contraception,
  intento_llamada: callAttempt,
};

/** Hechos clínicos de HU-29 a HU-34; los demás los traduce HU-23 a HU-28. */
const facts: StepTranslator = (source, fields, payload) => {
  const translate = typeof fields.hecho_tipo === "string" ? FACTS[fields.hecho_tipo] : undefined;
  return translate ? translate(source, factOf(source, fields, payload.screenId)) : factRecorded(source, fields, payload);
};

function closureEvent(source: ProjectionSource, clase: ProjectedEvent["clase"], at: Date, table: string, includesVisitId: boolean, columns: readonly DetailColumn[]): ProjectedEvent {
  return { ...event(source, clase, "P-25", at, table, includesVisitId, columns), corrigeAnterior: false };
}

/** HU-32 · desenlace, vía del nacimiento, educación y remisión al cerrar la visita. */
function closure(source: ProjectionSource, fields: Fields, payload: StepPayload): ProjectedEvent[] {
  const at = optionalDate(fields.fecha_cierre) ?? source.capturedAt;
  const desenlace = typeof fields.desenlace === "string" ? fields.desenlace : null;
  const code = desenlace ? OUTCOME_CODES[desenlace] : undefined;
  const events: ProjectedEvent[] = [];
  const resolution = text(fields.tipo_resolucion, 60);
  if (resolution) {
    // G-16: el cierre trae la vía cuando el nacimiento se registra al cerrar (parto vaginal o cesárea).
    const born = optionalDate(fields.fecha_hora_nacimiento) ?? at;
    const nacimiento = closureEvent(source, "AP_NACIMIENTO", born, "mat_ap_nacimiento", true, [
      { column: "via", type: "nvarchar", value: resolution },
    ]);
    events.push({ ...nacimiento, recienNacidos: [{ id: deterministicUuid(`recien-nacido:${nacimiento.id}:1`), ordinal: 1, nacidoEn: born }] });
  }
  if (code) {
    events.push({
      ...closureEvent(source, "DESENLACE", at, "mat_desenlace", false, [
        { column: "dominio", type: "varchar", value: "AP_DESENLACE" },
        { column: "codigo", type: "varchar", value: code },
        { column: "estado_materno", type: "nvarchar", value: null },
        { column: "detalle", type: "nvarchar", value: [desenlace, resolution].filter(Boolean).join(" · ").slice(0, 500) },
        { column: "app", type: "varchar", value: "AP" },
      ]),
      opciones: [{ dominio: "AP_DESENLACE", codigo: code }],
    });
  }
  if (fields.hecho_tipo === "egreso" && typeof fields.hecho_id === "string") {
    const egreso: Fact = { id: fields.hecho_id, type: "egreso", revision: 1, clinicalAt: at, fields, screen: payload.screenId };
    const delivered = typeof fields.educacion_entregada === "string" ? fields.educacion_entregada.split(";").map((item) => item.trim()) : [];
    for (const label of delivered) {
      const educationCode = EDUCATION_CODES[label];
      if (!educationCode) continue;
      const item = actuation(source, { ...egreso, id: `${egreso.id}:${educationCode}` }, { dominio: "AP_EGRESO", codigo: educationCode }, true, label);
      events.push({ ...item, pantalla: "P-25" });
    }
  }
  if (desenlace === "Remisión") {
    const indicated = optionalDate(fields.fecha_hora_remision) ?? at;
    const moved = optionalDate(fields.hora_salida_traslado);
    const remision = {
      ...closureEvent(source, "REMISION", indicated, "mat_remision", true, [
        { column: "destino_txt", type: "nvarchar", value: text(fields.destino_motivo, 200) ?? STANDARD_REFERRAL_DESTINATION },
        { column: "motivo", type: "nvarchar", value: DISCHARGE_REFERRAL_REASON },
      ]),
      corrige: { motivo: CLOSURE_REFERRAL_CORRECTION },
    };
    events.push({
      ...remision,
      remisionEstados: [
        { id: deterministicUuid(`remision-estado:${remision.id}:INDICADA`), orden: 1, estado: "INDICADA", ocurridoEn: indicated, detalle: "Remisión al cierre de la visita" },
        ...(moved
          ? [{ id: deterministicUuid(`remision-estado:${remision.id}:TRASLADADA`), orden: 2, estado: "TRASLADADA" as const, ocurridoEn: moved, detalle: "Hora de salida del traslado registrada al cierre" }]
          : []),
      ],
    });
  }
  return events;
}

/** Tipos de evento de HU-29 a HU-34 (los hechos de HU-23 a HU-28 pasan por aquí y se delegan). */
export const HU29_34_EVENTS: Readonly<Record<string, StepTranslator>> = {
  AP_FACT_RECORDED: facts,
  AP_FACT_RECTIFIED: facts,
  VISIT_CLOSED: closure,
};
