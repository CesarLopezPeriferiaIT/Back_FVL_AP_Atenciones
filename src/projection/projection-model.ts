/**
 * Modelo de la proyección de operaciones recibidas a las tablas clínicas `mat_*` de
 * BD_CONTROL_PRENATAL (plan persistencia-mat-hu01-05, 2026-12-17).
 *
 * La recepción guarda la operación tal como llega (fuente de verdad). El proyector la lee
 * después, la traduce con estas estructuras y la escribe en una sola transacción. No usa tablas
 * propias: el recibo de `mat_sync_operacion` marca lo ya guardado y `mat_auditoria` los intentos fallidos.
 */

/** Operación ya recibida, tal como se lee de `ap_atencion_operacion` y `ap_atencion_visita`. */
export interface ProjectionSource {
  readonly installationId: string;
  readonly subjectId: string;
  readonly operationId: string;
  readonly visitId: string;
  readonly episodeId: string;
  readonly eventType: string;
  readonly capturedAt: Date;
  readonly baseServerVersion: string | null;
  readonly resultServerVersion: string;
  readonly requestDigest: Buffer;
  /** `ProtectedPayload` serializado de la operación. */
  readonly protectedPayload: string;
  /** `ProtectedPayload` serializado de la foto más reciente de la visita. */
  readonly protectedSnapshot: string;
}

/** Tipos de parámetro que entiende el escritor SQL. */
export type SqlParamType =
  | "uuid"
  | "nvarchar"
  | "varchar"
  | "smallint"
  | "tinyint"
  | "int"
  | "bigint"
  | "decimal5_2"
  | "decimal12_3"
  | "bit"
  | "date"
  | "datetimeoffset"
  | "binary32";

export interface SqlParam {
  readonly name: string;
  readonly type: SqlParamType;
  readonly value: string | number | boolean | Date | Buffer | null;
}

/** Columna de una tabla de detalle (`mat_ap_elegibilidad`, `mat_signos`, ...). */
export interface DetailColumn {
  readonly column: string;
  readonly type: SqlParamType;
  readonly value: string | number | boolean | Date | null;
}

export type EventClass =
  | "AP_ELEG"
  | "AP_ADMISION"
  | "ANTECEDENTE"
  | "SIGNOS"
  | "MONITORIA"
  | "AP_TAMIZAJE"
  | "AP_GINECO"
  | "AP_CLASIF"
  | "AP_EMERGENCIA"
  | "REMISION"
  | "AP_FASE"
  | "AP_INDUCCION"
  | "AP_OXITOCINA"
  | "AP_PARTOGRAMA"
  | "AP_TOMA"
  | "ACTUACION"
  | "AP_NACIMIENTO"
  | "REANIMACION_FETAL"
  | "AP_ALUMBRAMIENTO"
  | "AP_POSPARTO"
  | "AP_ANTICONCEP"
  | "DESENLACE"
  | "CONTACTO";

/** Categoría de elegibilidad de un método (`mat_ap_categoria_metodo`): número o razón. */
export interface ProjectedMethodCategory {
  readonly metodo: string;
  readonly categoria: number | null;
  readonly razon: string | null;
}

/** Recién nacido de un evento de nacimiento (`mat_recien_nacido`). */
export interface ProjectedNewborn {
  readonly id: string;
  readonly ordinal: number;
  readonly nacidoEn: Date | null;
}

/** Respuesta a un criterio del catálogo `mat_opcion`, guardada en `mat_seleccion`. */
export interface ProjectedSelection {
  readonly dominio: string;
  readonly codigo: string;
  readonly respuesta: boolean;
}

/** Alerta del motor asociada al evento, guardada en `mat_alerta`. */
export interface ProjectedAlert {
  readonly id: string;
  readonly codigo: string;
  readonly gravedad: string | null;
}

/** Estado de una remisión (`mat_remision_estado`); la remisión es el propio evento. */
export interface ProjectedReferralState {
  readonly id: string;
  readonly orden: number;
  readonly estado: "INDICADA" | "SOLICITADA" | "TRASLADADA" | "CANCELADA";
  readonly ocurridoEn: Date;
  readonly detalle: string | null;
}

export interface ProjectedEvent {
  readonly id: string;
  readonly clase: EventClass;
  /** Pantalla de la app que originó el evento. */
  readonly pantalla: string;
  /**
   * Si ya existe un evento de la misma clase en la visita, este lo corrige (edición de un paso ya
   * enviado). Vale para los pasos de ingreso, que solo se editan antes de pasar a las pantallas
   * siguientes; los eventos repetibles (por ejemplo, la monitoría intraparto) no lo usan.
   */
  readonly corrigeAnterior: boolean;
  /** Hora clínica del dato. */
  readonly sucedidoEn: Date;
  readonly table: string;
  /** La tabla de detalle repite `visita_id` (mat_signos, mat_monitoria_fetal). */
  readonly includesVisitId: boolean;
  readonly columns: readonly DetailColumn[];
  /** Código DANE a validar contra `catalogo_municipio` antes de insertar. */
  readonly municipioCodigo?: string | null;
  /** Criterios de `mat_seleccion` del evento (clasificación de P-07). */
  readonly selecciones?: readonly ProjectedSelection[];
  /** Alertas del motor en `mat_alerta`. */
  readonly alertas?: readonly ProjectedAlert[];
  /** Estados de `mat_remision_estado` cuando el evento es una remisión. */
  readonly remisionEstados?: readonly ProjectedReferralState[];
  /**
   * Evento concreto que este corrige (por ejemplo, la revisión anterior de una toma del partograma).
   * Tiene prioridad sobre `corrigeAnterior`; si ese evento no está guardado, se inserta sin corrección.
   */
  readonly corrige?: { readonly eventoId?: string; readonly motivo: string };
  /** Recién nacidos del evento de nacimiento. */
  readonly recienNacidos?: readonly ProjectedNewborn[];
  /** Categorías por método de la evaluación de anticoncepción. */
  readonly categoriasMetodo?: readonly ProjectedMethodCategory[];
  /** Opciones de `mat_opcion` que deben existir antes de insertar (actuaciones). */
  readonly opciones?: readonly { readonly dominio: string; readonly codigo: string }[];
}

export type VisitState = "ABIERTA" | "PAUSADA" | "REANUDADA" | "CERRADA";

export interface ProjectedState {
  readonly id: string;
  readonly estado: VisitState;
  readonly ocurridoEn: Date;
  readonly motivo: string | null;
  readonly continuaAtencion: boolean | null;
}

export interface ProjectionPlan {
  readonly operationId: string;
  readonly usuarioId: string;
  readonly instalacionId: string;
  readonly episodio: { readonly id: string; readonly abiertoEn: Date };
  readonly visita: {
    readonly id: string;
    readonly inicioEn: Date;
    readonly abiertaId: string;
    readonly pasoActual: string | null;
  };
  readonly parametroVersion: {
    readonly id: string;
    readonly version: string;
    readonly fuente: string;
  };
  readonly eventos: readonly ProjectedEvent[];
  readonly estados: readonly ProjectedState[];
  readonly cierre: { readonly finEn: Date } | null;
  readonly sync: {
    readonly huella: Buffer;
    readonly versionBase: string | null;
    readonly versionResultado: string;
  };
}

/** El dato no se puede guardar todavía (catálogo, dato inválido o historia fuera de alcance). */
export class ProjectionMappingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProjectionMappingError";
  }
}

/** El contenido no es legible por el servidor (enviado con el perfil cifrado del celular). */
export class UnreadablePayloadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnreadablePayloadError";
  }
}
