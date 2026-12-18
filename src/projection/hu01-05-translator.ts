/**
 * Traductor de HU-01 a HU-05: elegibilidad (P-01), admisión (P-02), signos vitales (P-03),
 * bienestar fetal (P-05) y estados de la visita, hacia las tablas `mat_*` de FVL.
 *
 * Las brechas con el DDL de FVL se resuelven con la propuesta del análisis global y quedan
 * marcadas para confirmación (G-04, G-07, G-09, G-15, G-18 a G-21).
 */
import { deterministicUuid, isUuid } from "./deterministic-id.js";
import { readPlainPart, tryReadPlainPart } from "./plain-payload.js";
import {
  type DetailColumn,
  type ProjectedEvent,
  type ProjectedState,
  type ProjectionPlan,
  type ProjectionSource,
  ProjectionMappingError,
} from "./projection-model.js";

/** Texto estándar de corrección mientras la app no pide un motivo (G-15). */
export const CORRECTION_REASON = "Edición del paso en la app";

export type Fields = Readonly<Record<string, unknown>>;

export interface StepPayload {
  readonly episodeId: string;
  readonly openedAt: string;
  readonly screenId: string;
  readonly fields: Fields;
  readonly ruleSetId: string;
  /** Conducta del motor para el paso (desde HU-06; las operaciones anteriores no la traen). */
  readonly guidance?: unknown;
  /** Alertas del motor con código y nivel (desde HU-06). */
  readonly alerts?: unknown;
}

/** Traduce los campos de una pantalla a los eventos de `mat_*`. */
export type StepTranslator = (
  source: ProjectionSource,
  fields: Fields,
  payload: StepPayload,
) => ProjectedEvent[];

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function readStepPayload(source: ProjectionSource): StepPayload {
  const value = readPlainPart(source.protectedPayload);
  if (
    !isRecord(value) ||
    typeof value.episodeId !== "string" ||
    typeof value.openedAt !== "string" ||
    typeof value.screenId !== "string" ||
    typeof value.ruleSetId !== "string" ||
    !isRecord(value.fields)
  ) {
    throw new ProjectionMappingError("Contenido de la operación incompleto");
  }
  return value as unknown as StepPayload;
}

function parseDate(value: unknown, label: string): Date {
  const parsed = typeof value === "string" ? new Date(value) : null;
  if (!parsed || !Number.isFinite(parsed.getTime())) {
    throw new ProjectionMappingError(`${label}: fecha inválida`);
  }
  return parsed;
}

export function optionalDate(value: unknown): Date | null {
  if (typeof value !== "string") return null;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

export function optionalNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return null;
}

function requiredNumber(fields: Fields, name: string): number {
  const value = optionalNumber(fields[name]);
  if (value === null) throw new ProjectionMappingError(`Falta el dato ${name}`);
  return value;
}

export function optionalInteger(value: unknown): number | null {
  const number = optionalNumber(value);
  return number !== null && Number.isInteger(number) ? number : null;
}

function requiredBoolean(fields: Fields, name: string): boolean {
  const value = fields[name];
  if (typeof value !== "boolean") throw new ProjectionMappingError(`Falta el dato ${name}`);
  return value;
}

/** Mayúsculas sin tildes: «Tardías» → TARDIAS, «Mínima» → MINIMA. */
export function catalogCode(value: unknown): string | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "_");
}

function oneOf(value: unknown, allowed: readonly string[]): string | null {
  const code = catalogCode(value);
  return code !== null && allowed.includes(code) ? code : null;
}

/** G-18: el municipio viaja como etiqueta «Nombre · Departamento (76001)». */
export function municipioCode(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = /\((\d{5})\)\s*$/.exec(value);
  return match ? match[1]! : null;
}

/** G-04: I/II/III → 1/2/3; «Sin monitoría (solo auscultación)» no tiene código → NULL. */
export function fetalCategory(value: unknown): number | null {
  if (value === "I") return 1;
  if (value === "II") return 2;
  if (value === "III") return 3;
  return null;
}

export function event(
  source: ProjectionSource,
  clase: ProjectedEvent["clase"],
  pantalla: string,
  sucedidoEn: Date,
  table: string,
  includesVisitId: boolean,
  columns: readonly DetailColumn[],
  municipioCodigo?: string | null,
): ProjectedEvent {
  return {
    id: deterministicUuid(`evento:${source.operationId.toLowerCase()}:${clase}`),
    clase,
    pantalla,
    corrigeAnterior: true,
    sucedidoEn,
    table,
    includesVisitId,
    columns,
    ...(municipioCodigo === undefined ? {} : { municipioCodigo }),
  };
}

function eligibilityEvents(source: ProjectionSource, fields: Fields): ProjectedEvent[] {
  const presentacion = oneOf(fields.presentacion, ["CEFALICA", "PODALICA", "TRANSVERSA"]);
  if (!presentacion) throw new ProjectionMappingError("Presentación fetal no reconocida");
  const resultado = fields.elegibilidad;
  if (resultado !== "Elegible" && resultado !== "No elegible") {
    throw new ProjectionMappingError("Falta el resultado de elegibilidad");
  }
  return [
    event(source, "AP_ELEG", "P-01", source.capturedAt, "mat_ap_elegibilidad", false, [
      { column: "eg_semanas", type: "smallint", value: requiredNumber(fields, "eg_semanas") },
      { column: "eg_dias", type: "tinyint", value: requiredNumber(fields, "eg_dias") },
      { column: "gemelar", type: "bit", value: requiredBoolean(fields, "embarazo_gemelar") },
      { column: "cesarea_previa", type: "bit", value: requiredBoolean(fields, "cesarea_previa") },
      { column: "presentacion", type: "varchar", value: presentacion },
      { column: "elegible", type: "bit", value: resultado === "Elegible" },
    ]),
  ];
}

function admissionEvents(source: ProjectionSource, fields: Fields): ProjectedEvent[] {
  const nacimiento = fields.fecha_nacimiento;
  if (
    typeof nacimiento !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(nacimiento) ||
    !Number.isFinite(Date.parse(`${nacimiento}T00:00:00.000Z`))
  ) {
    throw new ProjectionMappingError("Falta la fecha de nacimiento");
  }
  // G-07: la hora de ingreso no tiene columna; es la hora clínica del evento de admisión.
  const ingreso = optionalDate(fields.fecha_ingreso) ?? source.capturedAt;
  const municipio = municipioCode(fields.municipio);
  const tipo = fields.tipo_paciente === "Embarazada"
    ? "EMBARAZADA"
    : fields.tipo_paciente === "Puérpera"
      ? "PUERPERA"
      : null;
  return [
    event(
      source,
      "AP_ADMISION",
      "P-02",
      ingreso,
      "mat_ap_admision",
      false,
      [
        // Fecha sin hora: se envía como medianoche UTC para que SQL Server guarde el mismo día.
        { column: "nacimiento_fecha", type: "date", value: new Date(`${nacimiento}T00:00:00.000Z`) },
        { column: "municipio_codigo", type: "varchar", value: municipio },
        { column: "tipo_paciente", type: "varchar", value: tipo },
      ],
      municipio,
    ),
    event(source, "ANTECEDENTE", "P-02", ingreso, "mat_antecedente_obstetrico", false, [
      { column: "gestaciones", type: "smallint", value: optionalInteger(fields.gestaciones) },
      { column: "partos", type: "smallint", value: optionalInteger(fields.partos) },
      { column: "cesareas", type: "smallint", value: optionalInteger(fields.cesareas) },
      { column: "abortos", type: "smallint", value: optionalInteger(fields.abortos) },
      { column: "nacidos_vivos", type: "smallint", value: optionalInteger(fields.nacidos_vivos) },
    ]),
  ];
}

function vitalSignsEvents(source: ProjectionSource, fields: Fields): ProjectedEvent[] {
  const sinPulsioximetro = fields.sin_pulsioximetro === true;
  const ambos = fields.peso_talla_no_disponibles === true;
  const sinPeso = ambos || fields.peso_no_disponible === true;
  const sinTalla = ambos || fields.talla_no_disponible === true;
  return [
    event(source, "SIGNOS", "P-03", source.capturedAt, "mat_signos", true, [
      { column: "tas", type: "smallint", value: optionalInteger(fields.tas) },
      { column: "tad", type: "smallint", value: optionalInteger(fields.tad) },
      { column: "fc", type: "smallint", value: optionalInteger(fields.fc_materna) },
      { column: "fr", type: "smallint", value: optionalInteger(fields.fr) },
      { column: "temperatura", type: "decimal5_2", value: optionalNumber(fields.temperatura) },
      {
        column: "spo2",
        type: "decimal5_2",
        value: sinPulsioximetro ? null : optionalNumber(fields.spo2),
      },
      { column: "peso_kg", type: "decimal12_3", value: sinPeso ? null : optionalNumber(fields.peso_kg) },
      { column: "talla_cm", type: "decimal12_3", value: sinTalla ? null : optionalNumber(fields.talla_cm) },
      { column: "sin_pulsioximetro", type: "bit", value: sinPulsioximetro },
      // G-09: el DDL tiene un solo indicador; vale 1 solo si faltan el peso y la talla.
      { column: "sin_peso_talla", type: "bit", value: sinPeso && sinTalla },
    ]),
  ];
}

function fetalWellbeingEvents(source: ProjectionSource, fields: Fields): ProjectedEvent[] {
  return [
    event(source, "MONITORIA", "P-05", source.capturedAt, "mat_monitoria_fetal", true, [
      { column: "fcf_lpm", type: "decimal12_3", value: optionalNumber(fields.fcf) },
      { column: "variabilidad", type: "varchar", value: catalogCode(fields.variabilidad) },
      { column: "aceleraciones", type: "varchar", value: oneOf(fields.aceleraciones, ["PRESENTES", "AUSENTES"]) },
      {
        column: "desaceleraciones",
        type: "varchar",
        value: oneOf(fields.desaceleraciones, ["NINGUNA", "TEMPRANAS", "TARDIAS", "VARIABLES", "PROLONGADAS"]),
      },
      { column: "categoria_profesional", type: "tinyint", value: fetalCategory(fields.categoria_fetal) },
    ]),
  ];
}

/** Pantallas de HU-01 a HU-05; las ramas siguientes suman las suyas (ver `translator.ts`). */
export const HU01_05_STEPS: Readonly<Record<string, StepTranslator>> = {
  "P-01": eligibilityEvents,
  "P-02": admissionEvents,
  "P-03": vitalSignsEvents,
  "P-05": fetalWellbeingEvents,
};

function stateId(source: ProjectionSource): string {
  return deterministicUuid(`estado:${source.operationId.toLowerCase()}`);
}

/** Cambios de estado de la visita: siempre generan su estado, aunque otra rama sume eventos. */
const LIFECYCLE_EVENTS: readonly string[] = ["CONTINUITY_CONFIRMED", "VISIT_CLOSURE_PENDING", "VISIT_CLOSED"];

function lifecycle(
  source: ProjectionSource,
  fields: Fields,
): { estados: ProjectedState[]; cierre: ProjectionPlan["cierre"] } {
  switch (source.eventType) {
    case "CONTINUITY_CONFIRMED":
      return {
        estados: [{
          id: stateId(source),
          estado: "REANUDADA",
          ocurridoEn: optionalDate(fields.fecha_confirmacion_continuidad) ?? source.capturedAt,
          motivo: "La paciente sigue en atención",
          continuaAtencion: true,
        }],
        cierre: null,
      };
    case "VISIT_CLOSURE_PENDING":
      return {
        estados: [{
          id: stateId(source),
          estado: "PAUSADA",
          ocurridoEn: optionalDate(fields.fecha_pregunta_cierre) ?? source.capturedAt,
          motivo: "La paciente no sigue en atención; cierre pendiente",
          continuaAtencion: false,
        }],
        cierre: null,
      };
    case "VISIT_CLOSED": {
      const finEn = optionalDate(fields.fecha_cierre) ?? source.capturedAt;
      const desenlace = typeof fields.desenlace === "string" ? fields.desenlace : null;
      return {
        estados: [{
          id: stateId(source),
          estado: "CERRADA",
          ocurridoEn: finEn,
          motivo: desenlace ? `Desenlace: ${desenlace}`.slice(0, 350) : null,
          continuaAtencion: false,
        }],
        cierre: { finEn },
      };
    }
    default:
      throw new ProjectionMappingError(`Evento ${source.eventType} sin traductor todavía`);
  }
}

function currentScreen(source: ProjectionSource, fallback: string): string | null {
  const snapshot = tryReadPlainPart(source.protectedSnapshot);
  const screen = isRecord(snapshot) && typeof snapshot.screen === "string" ? snapshot.screen : fallback;
  return screen.length <= 40 ? screen : null;
}

/** Traduce una operación recibida al plan de escritura en las tablas `mat_*`. */
export function translateHu01To05(
  source: ProjectionSource,
  steps: Readonly<Record<string, StepTranslator>> = HU01_05_STEPS,
  /** Tipos de evento propios de otras ramas (partograma, trabajo de parto, ...). */
  events: Readonly<Record<string, StepTranslator>> = {},
): ProjectionPlan {
  const payload = readStepPayload(source);
  if (!isUuid(source.subjectId)) {
    throw new ProjectionMappingError("El usuario de la sesión no es un UUID de usuario");
  }
  if (!isUuid(payload.episodeId) || !isUuid(source.visitId)) {
    throw new ProjectionMappingError("Episodio o visita sin UUID");
  }
  if (payload.ruleSetId.length === 0 || payload.ruleSetId.length > 40) {
    throw new ProjectionMappingError("Paquete de reglas sin identificador válido");
  }
  const openedAt = parseDate(payload.openedAt, "Apertura de la visita");

  let eventos: ProjectedEvent[] = [];
  let estados: ProjectedState[] = [];
  let cierre: ProjectionPlan["cierre"] = null;
  const eventTranslator = events[source.eventType];
  const isLifecycle = LIFECYCLE_EVENTS.includes(source.eventType);
  if (eventTranslator && !isLifecycle) {
    eventos = eventTranslator(source, payload.fields, payload);
  } else if (source.eventType === "AP_STEP_SAVED" || source.eventType === "CREATE_VISIT" || source.eventType === "RECORD_EVENTS") {
    const translate = steps[payload.screenId];
    if (!translate) {
      throw new ProjectionMappingError(`Pantalla ${payload.screenId} sin traductor todavía`);
    }
    eventos = translate(source, payload.fields, payload);
  } else {
    ({ estados, cierre } = lifecycle(source, payload.fields));
    // Las ramas posteriores suman datos al cambio de estado (por ejemplo, el desenlace al cerrar, HU-32).
    if (eventTranslator) eventos = eventTranslator(source, payload.fields, payload);
  }

  const visitId = source.visitId.toLowerCase();
  return {
    operationId: source.operationId.toLowerCase(),
    usuarioId: source.subjectId.toLowerCase(),
    // G-19/HU-PROP-005: la instalación se guarda como UUID; si no lo es, se deriva de forma estable.
    instalacionId: isUuid(source.installationId)
      ? source.installationId.toLowerCase()
      : deterministicUuid(`instalacion:${source.installationId}`),
    episodio: { id: payload.episodeId.toLowerCase(), abiertoEn: openedAt },
    visita: {
      id: visitId,
      inicioEn: openedAt,
      abiertaId: deterministicUuid(`estado:${visitId}:ABIERTA`),
      pasoActual: currentScreen(source, payload.screenId),
    },
    // G-03: una fila de mat_parametro_version por paquete de reglas (identificador por huella).
    parametroVersion: {
      id: deterministicUuid(`parametro:AP:${payload.ruleSetId}`),
      version: payload.ruleSetId,
      fuente: `motor_reglas_ap · paquete ${payload.ruleSetId} (BD_CONTROL_PRENATAL, AP.REGLAS.PAQUETE)`,
    },
    eventos,
    estados,
    cierre,
    sync: {
      huella: source.requestDigest,
      versionBase: source.baseServerVersion,
      versionResultado: source.resultServerVersion,
    },
  };
}
