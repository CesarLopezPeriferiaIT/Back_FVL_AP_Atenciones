/**
 * Proyector: lee las operaciones ya recibidas y las escribe en las tablas `mat_*`.
 *
 * Corre en el mismo servicio, en segundo plano, para no bloquear la cola del celular: la
 * recepción responde el recibo y el proyector materializa la operación segundos después.
 * Lo que no se puede guardar queda como intento fallido en `mat_auditoria`, con el motivo en el
 * log del servicio, y se reintenta más tarde.
 */
import { translateHu01To05 } from "./hu01-05-translator.js";
import {
  type ProjectionPlan,
  type ProjectionSource,
  ProjectionMappingError,
  UnreadablePayloadError,
} from "./projection-model.js";
import { buildProjectionBatch, type SqlBatch } from "./sql-batch.js";

export type ProjectionState = "PENDIENTE" | "PROYECTADA" | "PENDIENTE_MAPEO" | "NO_LEGIBLE";

export interface ProjectionStore {
  /** Operaciones sin recibo en `mat_sync_operacion`, fuera del plazo de reintento, en orden de llegada. */
  listCandidates(take: number, retryMinutes: number): Promise<readonly ProjectionSource[]>;
  /** Escribe el lote (incluido el recibo en `mat_sync_operacion`) en una sola transacción. */
  apply(source: ProjectionSource, batch: SqlBatch): Promise<void>;
  /** Registra que la operación no se pudo guardar. */
  mark(source: ProjectionSource, state: Exclude<ProjectionState, "PROYECTADA">, reason: string): Promise<void>;
}

/** Error de la base que indica dato o catálogo inválido (no de conectividad). */
export class ProjectionDataError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProjectionDataError";
  }
}

export interface ProjectorOptions {
  readonly batchSize: number;
  readonly intervalMs: number;
  readonly retryMinutes: number;
  readonly translate?: (source: ProjectionSource) => ProjectionPlan;
  readonly log?: (event: Record<string, unknown>) => void;
}

export interface ProjectionRunResult {
  readonly projected: number;
  readonly pendingMapping: number;
  readonly unreadable: number;
  readonly failed: number;
}

const REASON_LIMIT = 500;

export class Projector {
  private running: Promise<ProjectionRunResult> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private wakeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly store: ProjectionStore,
    private readonly options: ProjectorOptions,
  ) {}

  /** Una pasada sobre la bandeja; si ya hay una en curso, devuelve esa misma. */
  runOnce(): Promise<ProjectionRunResult> {
    this.running ??= this.process().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.runOnce().catch(() => undefined), this.options.intervalMs);
    this.timer.unref?.();
    this.wake();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.wakeTimer) clearTimeout(this.wakeTimer);
    this.timer = null;
    this.wakeTimer = null;
  }

  /** Adelanta la próxima pasada (por ejemplo, justo después de recibir una operación). */
  wake(): void {
    if (this.wakeTimer) return;
    this.wakeTimer = setTimeout(() => {
      this.wakeTimer = null;
      void this.runOnce().catch(() => undefined);
    }, 0);
    this.wakeTimer.unref?.();
  }

  private async process(): Promise<ProjectionRunResult> {
    const translate = this.options.translate ?? translateHu01To05;
    const result = { projected: 0, pendingMapping: 0, unreadable: 0, failed: 0 };
    let candidates: readonly ProjectionSource[];
    try {
      candidates = await this.store.listCandidates(this.options.batchSize, this.options.retryMinutes);
    } catch {
      this.options.log?.({ event: "ap-projection-unavailable" });
      return { ...result, failed: 1 };
    }
    for (const source of candidates) {
      try {
        await this.store.apply(source, buildProjectionBatch(translate(source)));
        result.projected += 1;
      } catch (error) {
        const outcome = await this.handleFailure(source, error);
        result[outcome] += 1;
      }
    }
    if (candidates.length > 0) this.options.log?.({ event: "ap-projection-run", ...result });
    return result;
  }

  private async handleFailure(
    source: ProjectionSource,
    error: unknown,
  ): Promise<"pendingMapping" | "unreadable" | "failed"> {
    const reason = error instanceof Error ? error.message.slice(0, REASON_LIMIT) : "Error desconocido";
    try {
      if (error instanceof UnreadablePayloadError) {
        this.logFailure(source, "NO_LEGIBLE", reason);
        await this.store.mark(source, "NO_LEGIBLE", reason);
        return "unreadable";
      }
      if (error instanceof ProjectionMappingError || error instanceof ProjectionDataError) {
        this.logFailure(source, "PENDIENTE_MAPEO", reason);
        await this.store.mark(source, "PENDIENTE_MAPEO", reason);
        return "pendingMapping";
      }
    } catch {
      return "failed";
    }
    // Conectividad u otro fallo transitorio: la operación sigue pendiente para la próxima pasada.
    return "failed";
  }

  /** El motivo no contiene datos clínicos: pantalla, regla de catálogo o error de restricción. */
  private logFailure(source: ProjectionSource, state: ProjectionState, reason: string): void {
    this.options.log?.({
      event: "ap-projection-pending",
      operationId: source.operationId,
      visitId: source.visitId,
      state,
      reason,
    });
  }
}
