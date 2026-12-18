/**
 * Traductor de HU-23 a HU-28: hechos clínicos con hora del trabajo de parto (amniotomía, analgesia,
 * dinámica, expulsivo, nacimiento, decisiones de remisión), monitoría y reanimación fetal, y prolapso
 * de cordón, hacia las tablas `mat_*` de FVL (plan persistencia-mat-hu23-28, 2026-12-18).
 *
 * Decisiones (delegación del usuario, 2026-12-18), marcadas en el plan:
 * - Cada hecho y cada medida es un evento; la rectificación de un hecho corrige su revisión anterior
 *   con «Rectificación del hecho en la app» (G-15).
 * - La monitoría de la reanimación se toma de la última toma del partograma (la app no la captura
 *   aparte); la categoría calculada sigue pendiente de validación (V-15) y queda NULL.
 * - La reanimación es una cadena: inicio (sin resultado) y cada reevaluación corrige la anterior.
 * - Vía del nacimiento NULL hasta el egreso (G-16); un recién nacido (la elegibilidad excluye gemelares).
 * - Las medidas usan los códigos del catálogo inicial de FVL; db/atenciones/catalogos/ap_actuaciones_hu23_28.sql
 *   asegura que existan.
 * - Destino de la remisión estándar (G-22) y motivo según el origen de la decisión.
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
  type StepTranslator,
} from "./hu01-05-translator.js";
import { STANDARD_REFERRAL_DESTINATION } from "./hu06-11-translator.js";
import { tryReadPlainPart } from "./plain-payload.js";
import {
  type DetailColumn,
  type EventClass,
  type ProjectedEvent,
  type ProjectionSource,
  ProjectionMappingError,
} from "./projection-model.js";

/** G-15: motivo de la rectificación de un hecho mientras la app no lo pide. */
export const FACT_CORRECTION_REASON = "Rectificación del hecho en la app";
export const REASSESSMENT_REASON = "Reevaluación de la reanimación fetal";

/** Medida de la app → dominio y código de `mat_opcion`, con su dosis si la etiqueta la trae. */
export interface Measure {
  readonly dominio: string;
  readonly codigo: string;
  readonly dosis?: number;
  readonly unidad?: string;
  readonly via?: string;
}

export const MEASURES: Readonly<Record<string, Readonly<Record<string, Measure>>>> = {
  medida_expulsivo: {
    "Incentivar pujo": { dominio: "AP_PARTO", codigo: "INCENTIVAR_PUJO" },
    "Verificar dinámica uterina": { dominio: "AP_PARTO", codigo: "VERIFICAR_DINAMICA_UTERINA" },
    "Vaciar vejiga": { dominio: "AP_PARTO", codigo: "VACIAR_VEJIGA" },
  },
  medida_reanimacion: {
    "Decúbito lateral": { dominio: "REANIMACION_FETAL", codigo: "DECUBITO_LATERAL" },
    "Bolo 1000 cc cristaloides": { dominio: "REANIMACION_FETAL", codigo: "CRISTALOIDES", dosis: 1000, unidad: "mL" },
    "Suspender oxitocina": { dominio: "REANIMACION_FETAL", codigo: "SUSPENDER_OXITOCINA" },
    O2: { dominio: "REANIMACION_FETAL", codigo: "OXIGENO" },
    "Nitroglicerina 400 mcg": { dominio: "REANIMACION_FETAL", codigo: "NITROGLICERINA", dosis: 400, unidad: "mcg" },
    "Amnioinfusión": { dominio: "REANIMACION_FETAL", codigo: "AMNIOINFUSION" },
    Fenilefrina: { dominio: "REANIMACION_FETAL", codigo: "FENILEFRINA" },
  },
  medida_prolapso: {
    "Elevar la presentación": { dominio: "AP_EMERGENCIA", codigo: "ELEVAR_LA_PRESENTACION" },
    "Llenado vesical 500-700 mL": { dominio: "AP_EMERGENCIA", codigo: "LLENADO_VESICAL" },
    "Posición genupectoral": { dominio: "AP_EMERGENCIA", codigo: "POSICION_GENUPECTORAL" },
    Trendelenburg: { dominio: "AP_EMERGENCIA", codigo: "TRENDELENBURG" },
    "Decúbito lateral izquierdo": { dominio: "AP_EMERGENCIA", codigo: "DECUBITO_LATERAL_IZQUIERDO" },
    "Oxígeno": { dominio: "AP_EMERGENCIA", codigo: "OXIGENO" },
    "Vía IV": { dominio: "AP_EMERGENCIA", codigo: "VIA_IV" },
    "Signos vitales": { dominio: "AP_EMERGENCIA", codigo: "SIGNOS_VITALES" },
    "FCF verificada": { dominio: "AP_EMERGENCIA", codigo: "FCF_VERIFICADA" },
    "Terbutalina 0,25 mg SC": { dominio: "AP_EMERGENCIA", codigo: "TERBUTALINA", dosis: 0.25, unidad: "mg", via: "SC" },
  },
};

/** Motivo de la remisión según dónde se decidió (G-22: el destino es estándar). */
export const REFERRAL_REASONS: Readonly<Record<string, string>> = {
  detencion: "Detención de la fase activa del trabajo de parto",
  expulsivo: "Expulsivo prolongado o sin progreso",
  protocolo: "Protocolo de emergencia obstétrica activo",
  prolapso: "Prolapso de cordón confirmado",
  fallo_reanimacion: "Fallo de la reanimación fetal intrauterina",
};

function optionalBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

export interface Fact {
  readonly id: string;
  readonly type: string;
  readonly revision: number;
  readonly clinicalAt: Date;
  readonly fields: Fields;
  /** Pantalla de la app donde se registró el hecho. */
  readonly screen: string;
}

export function factOf(source: ProjectionSource, fields: Fields, screen: string): Fact {
  const id = typeof fields.hecho_id === "string" && fields.hecho_id !== "" ? fields.hecho_id : null;
  const type = typeof fields.hecho_tipo === "string" ? fields.hecho_tipo : null;
  if (!id || !type) throw new ProjectionMappingError("Hecho clínico sin identificador o sin tipo");
  return {
    id,
    type,
    revision: optionalInteger(fields.revision_hecho) ?? 1,
    clinicalAt: optionalDate(fields.hora_clinica) ?? source.capturedAt,
    fields,
    screen,
  };
}

export function factEventId(source: ProjectionSource, fact: Pick<Fact, "id" | "revision">, clase: EventClass, revision = fact.revision): string {
  return deterministicUuid(`hecho:${source.visitId.toLowerCase()}:${fact.id}:${revision}:${clase}`);
}

/** Evento de un hecho; la revisión 2 o posterior corrige la anterior del mismo hecho y clase. */
export function factEvent(
  source: ProjectionSource,
  fact: Fact,
  clase: EventClass,
  table: string,
  includesVisitId: boolean,
  columns: readonly DetailColumn[],
  sucedidoEn: Date = fact.clinicalAt,
): ProjectedEvent {
  const base = event(source, clase, fact.screen, sucedidoEn, table, includesVisitId, columns);
  const withId: ProjectedEvent = { ...base, id: factEventId(source, fact, clase), corrigeAnterior: false };
  return fact.revision > 1
    ? { ...withId, corrige: { eventoId: factEventId(source, fact, clase, fact.revision - 1), motivo: FACT_CORRECTION_REASON } }
    : withId;
}

export function actuation(source: ProjectionSource, fact: Fact, measure: Measure, realizada: boolean, detalle: string): ProjectedEvent {
  return {
    ...factEvent(source, fact, "ACTUACION", "mat_actuacion", false, [
      { column: "dominio", type: "varchar", value: measure.dominio },
      { column: "codigo", type: "varchar", value: measure.codigo },
      { column: "realizada", type: "bit", value: realizada },
      { column: "dosis", type: "decimal12_3", value: realizada ? measure.dosis ?? null : null },
      { column: "unidad", type: "nvarchar", value: realizada ? measure.unidad ?? null : null },
      { column: "via", type: "nvarchar", value: measure.via ?? null },
      { column: "detalle", type: "nvarchar", value: detalle.slice(0, 500) },
      { column: "app", type: "varchar", value: "AP" },
    ]),
    opciones: [{ dominio: measure.dominio, codigo: measure.codigo }],
  };
}

function phase(
  source: ProjectionSource,
  fact: Fact,
  fase: "ACTIVA" | "EXPULSIVO",
  extra: readonly DetailColumn[],
  sucedidoEn?: Date,
): ProjectedEvent {
  return factEvent(source, fact, "AP_FASE", "mat_ap_fase", false, [
    { column: "fase", type: "varchar", value: fase },
    { column: "trabajo_confirmado", type: "bit", value: true },
    ...extra,
  ], sucedidoEn);
}

function referral(source: ProjectionSource, fact: Fact, origin: string): ProjectedEvent {
  const motivo = REFERRAL_REASONS[origin];
  if (!motivo) throw new ProjectionMappingError(`Origen de remisión desconocido: ${origin}`);
  const remision = factEvent(source, fact, "REMISION", "mat_remision", true, [
    { column: "destino_txt", type: "nvarchar", value: STANDARD_REFERRAL_DESTINATION },
    { column: "motivo", type: "nvarchar", value: motivo },
  ]);
  return {
    ...remision,
    remisionEstados: [{
      id: deterministicUuid(`remision-estado:${remision.id}:INDICADA`),
      orden: 1,
      estado: "INDICADA",
      ocurridoEn: fact.clinicalAt,
      detalle: `Remisión decidida en ${fact.screen}`,
    }],
  };
}

/** Foto de la visita: tomas vigentes del partograma y protocolos. */
interface Snapshot {
  readonly entries: readonly { readonly capturedAt: Date; readonly fields: Fields }[];
  readonly protocols: readonly { readonly id: string; readonly type: string; readonly startedAt: Date }[];
}

export function snapshotOf(source: ProjectionSource): Snapshot {
  const snapshot = tryReadPlainPart(source.protectedSnapshot);
  const partogram = isRecord(snapshot) && isRecord(snapshot.partogram) ? snapshot.partogram : null;
  const latest = new Map<string, { revision: number; capturedAt: Date; fields: Fields }>();
  for (const item of partogram && Array.isArray(partogram.entries) ? partogram.entries : []) {
    if (!isRecord(item) || typeof item.id !== "string" || !isRecord(item.fields)) continue;
    const capturedAt = optionalDate(item.capturedAt);
    const revision = optionalInteger(item.revision) ?? 1;
    const previous = latest.get(item.id);
    if (capturedAt && (!previous || previous.revision < revision)) latest.set(item.id, { revision, capturedAt, fields: item.fields });
  }
  const protocols = (isRecord(snapshot) && Array.isArray(snapshot.protocols) ? snapshot.protocols : [])
    .flatMap((item) => {
      if (!isRecord(item) || typeof item.id !== "string" || typeof item.type !== "string") return [];
      const startedAt = optionalDate(item.startedAt);
      return startedAt ? [{ id: item.id, type: item.type, startedAt }] : [];
    });
  return {
    entries: [...latest.values()].sort((a, b) => a.capturedAt.getTime() - b.capturedAt.getTime()),
    protocols,
  };
}

function resuscitationProtocol(source: ProjectionSource, at: Date): { readonly id: string } {
  const protocol = snapshotOf(source).protocols
    .filter((item) => item.type === "reanimacion_fetal" && item.startedAt.getTime() <= at.getTime())
    .at(-1);
  if (!protocol) throw new ProjectionMappingError("Reevaluación sin protocolo de reanimación en la foto de la visita");
  return protocol;
}

/**
 * Monitoría a partir de la última toma del partograma (HU-26) registrada hasta la hora de la reanimación
 * (HU-27). La foto que usa el proyector es la más reciente de la visita: sin este límite, una toma posterior
 * cambiaría la monitoría de una reanimación anterior (hallazgo de la prueba E2E del 2026-12-18).
 */
function monitoring(source: ProjectionSource, id: string, sucedidoEn: Date): ProjectedEvent {
  const take = snapshotOf(source).entries.filter((entry) => entry.capturedAt.getTime() <= sucedidoEn.getTime()).at(-1)?.fields ?? {};
  const desaceleraciones = catalogCode(take.desaceleraciones);
  return {
    ...event(source, "MONITORIA", "P-21", sucedidoEn, "mat_monitoria_fetal", true, [
      { column: "fcf_lpm", type: "decimal12_3", value: optionalNumber(take.fcf) },
      { column: "variabilidad", type: "varchar", value: catalogCode(take.variabilidad) },
      {
        column: "desaceleraciones",
        type: "varchar",
        value: desaceleraciones && ["NINGUNA", "TEMPRANAS", "TARDIAS", "VARIABLES", "PROLONGADAS"].includes(desaceleraciones)
          ? desaceleraciones
          : null,
      },
    ]),
    id,
    corrigeAnterior: false,
  };
}

const monitoringId = (source: ProjectionSource, key: string) =>
  deterministicUuid(`monitoria-reanimacion:${source.visitId.toLowerCase()}:${key}`);
const resuscitationId = (source: ProjectionSource, key: string) =>
  deterministicUuid(`reanimacion:${source.visitId.toLowerCase()}:${key}`);

/** HU-27 · inicio de la reanimación: monitoría inicial y reanimación sin resultado. */
const protocolStarted: StepTranslator = (source, fields) => {
  if (fields.protocolo_tipo !== "reanimacion_fetal") return [];
  const protocolId = typeof fields.protocolo_id === "string" && fields.protocolo_id !== "" ? fields.protocolo_id : null;
  if (!protocolId) throw new ProjectionMappingError("Protocolo de reanimación sin identificador");
  const at = optionalDate(fields.protocolo_inicio) ?? source.capturedAt;
  const inicial = monitoringId(source, `${protocolId}:inicio`);
  return [
    monitoring(source, inicial, at),
    {
      ...event(source, "REANIMACION_FETAL", "P-21", at, "mat_reanimacion_fetal", true, [
        { column: "monitoria_inicial_id", type: "uuid", value: inicial },
        { column: "monitoria_control_id", type: "uuid", value: null },
        { column: "fallo", type: "bit", value: null },
        { column: "reevaluada_en", type: "datetimeoffset", value: null },
      ]),
      id: resuscitationId(source, `${protocolId}:inicio`),
      corrigeAnterior: false,
    },
  ];
};

/** HU-27 · reevaluación: monitoría de control y reanimación con su resultado (corrige la anterior). */
function reassessment(source: ProjectionSource, fact: Fact): ProjectedEvent[] {
  const protocol = resuscitationProtocol(source, fact.clinicalAt);
  const control = monitoringId(source, `${protocol.id}:${fact.id}`);
  return [
    monitoring(source, control, fact.clinicalAt),
    {
      ...event(source, "REANIMACION_FETAL", "P-21", fact.clinicalAt, "mat_reanimacion_fetal", true, [
        { column: "monitoria_inicial_id", type: "uuid", value: monitoringId(source, `${protocol.id}:inicio`) },
        { column: "monitoria_control_id", type: "uuid", value: control },
        { column: "fallo", type: "bit", value: optionalBoolean(fact.fields.fallo) },
        { column: "reevaluada_en", type: "datetimeoffset", value: fact.clinicalAt },
      ]),
      id: resuscitationId(source, `${protocol.id}:${fact.id}:${fact.revision}`),
      corrigeAnterior: false,
      corrige: { motivo: REASSESSMENT_REASON },
    },
  ];
}

function measureEvents(source: ProjectionSource, fact: Fact): ProjectedEvent[] {
  const label = typeof fact.fields.medida === "string" ? fact.fields.medida : "";
  const measure = MEASURES[fact.type]?.[label];
  if (!measure) throw new ProjectionMappingError(`Medida sin código en mat_opcion: ${label}`);
  return [actuation(source, fact, measure, true, label)];
}

/** Hechos clínicos (`AP_FACT_RECORDED` · `AP_FACT_RECTIFIED`). */
export const factRecorded: StepTranslator = (source, fields, payload) => {
  const fact = factOf(source, fields, payload.screenId);
  const value = fact.fields;
  switch (fact.type) {
    case "amniotomia":
      return [actuation(source, fact, { dominio: "AP_PARTO", codigo: "AMNIOTOMIA" }, value.realizada !== false, "Amniotomía")];
    case "analgesia": {
      const tipo = typeof value.tipo === "string" ? value.tipo : "Ninguna";
      return [actuation(source, fact, { dominio: "AP_PARTO", codigo: "ANALGESIA_OBSTETRICA" }, tipo !== "Ninguna", `Analgesia: ${tipo}`)];
    }
    case "dinamica_adecuada":
      return [actuation(
        source,
        fact,
        { dominio: "AP_PARTO", codigo: "VERIFICAR_DINAMICA_UTERINA" },
        true,
        value.adecuada === true ? "Dinámica uterina adecuada" : value.adecuada === false ? "Dinámica uterina no adecuada" : "Dinámica uterina verificada",
      )];
    case "inicio_expulsivo":
      return [phase(source, fact, "EXPULSIVO", [], optionalDate(value.hora) ?? fact.clinicalAt)];
    case "medida_expulsivo":
    case "medida_reanimacion":
    case "medida_prolapso":
      return measureEvents(source, fact);
    case "nacimiento": {
      const logrado = value.logrado === true;
      const hora = optionalDate(value.hora) ?? fact.clinicalAt;
      const fase = phase(source, fact, "EXPULSIVO", [{ column: "parto_logrado", type: "bit", value: logrado }], hora);
      if (!logrado) return [fase];
      const nacimiento = factEvent(source, fact, "AP_NACIMIENTO", "mat_ap_nacimiento", true, [
        // G-16: la vía se conoce en el egreso.
        { column: "via", type: "nvarchar", value: null },
      ], hora);
      return [
        { ...nacimiento, recienNacidos: [{ id: deterministicUuid(`recien-nacido:${nacimiento.id}:1`), ordinal: 1, nacidoEn: hora }] },
        fase,
      ];
    }
    case "decision_remision": {
      const origin = typeof value.origen === "string" ? value.origen : "";
      const events = [referral(source, fact, origin)];
      return origin === "detencion"
        ? [phase(source, fact, "ACTIVA", [{ column: "detencion", type: "bit", value: true }]), ...events]
        : events;
    }
    case "decision_fallo":
      // Parto inmediato no tiene tabla propia: el fallo ya quedó en la reanimación.
      return value.decision === "traslado" ? [referral(source, fact, "fallo_reanimacion")] : [];
    case "reevaluacion_reanimacion":
      return reassessment(source, fact);
    case "confirmacion_prolapso":
      return [factEvent(source, fact, "AP_EMERGENCIA", "mat_ap_emergencia", false, [
        { column: "protocolo", type: "varchar", value: "PROLAPSO_CORDON" },
        { column: "prolapso_confirmado", type: "bit", value: optionalBoolean(value.confirmado) },
      ])];
    default:
      throw new ProjectionMappingError(`Hecho clínico sin traductor: ${fact.type}`);
  }
};

/** Tipos de evento de HU-23 a HU-28. */
export const HU23_28_EVENTS: Readonly<Record<string, StepTranslator>> = {
  AP_FACT_RECORDED: factRecorded,
  AP_FACT_RECTIFIED: factRecorded,
  AP_PROTOCOL_STARTED: protocolStarted,
};
