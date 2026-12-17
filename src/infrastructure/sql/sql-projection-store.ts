/**
 * Lectura y escritura de la proyección en SQL Server (BD_CONTROL_PRENATAL), sin tablas propias:
 * - una operación ya guardada tiene su recibo en `mat_sync_operacion` (id = operationId);
 * - un intento fallido queda en `mat_auditoria` (`exito = 0`) y el motivo va al log del servicio;
 * - las pendientes se reintentan cuando pasa `retryMinutes` desde el último intento fallido.
 */
import sql from "mssql";
import type { ProjectionSource, SqlParamType } from "../../projection/projection-model.js";
import { ProjectionDataError, type ProjectionState, type ProjectionStore } from "../../projection/projector.js";
import type { SqlBatch } from "../../projection/sql-batch.js";
import {
  mssqlDriver,
  type SqlAttentionStoreConfig,
  type SqlDriverPort,
  type SqlPoolPort,
} from "./sql-attention-store.js";

export type SqlTypeResolver = (type: SqlParamType) => unknown;

/** Tipos de `mssql` para cada parámetro del lote. */
export const mssqlTypes: SqlTypeResolver = (type) => {
  switch (type) {
    case "uuid": return sql.UniqueIdentifier;
    case "nvarchar": return sql.NVarChar(sql.MAX);
    case "varchar": return sql.VarChar(40);
    case "smallint": return sql.SmallInt;
    case "tinyint": return sql.TinyInt;
    case "int": return sql.Int;
    case "bigint": return sql.BigInt;
    case "decimal5_2": return sql.Decimal(5, 2);
    case "decimal12_3": return sql.Decimal(12, 3);
    case "bit": return sql.Bit;
    case "date": return sql.Date;
    case "datetimeoffset": return sql.DateTimeOffset(3);
    case "binary32": return sql.VarBinary(32);
  }
};

interface CandidateRow {
  installation_id: string;
  subject_id: string;
  operation_id: string;
  visit_id: string;
  episode_id: string;
  event_type: string;
  captured_at: Date;
  base_server_version: string | null;
  result_server_version: string;
  request_digest: Buffer;
  protected_payload: string;
  protected_snapshot: string;
}

/** Acción de `mat_auditoria` para cada desenlace sin guardar. */
export const AUDIT_ACTIONS = {
  PENDIENTE_MAPEO: "PROYECCION_PENDIENTE",
  NO_LEGIBLE: "PROYECCION_NO_LEGIBLE",
} as const;

const FAILURE_STATEMENT = `
INSERT dbo.mat_auditoria (app, usuario_id, visita_id, ocurrido_en, accion, objeto_tipo, objeto_id, exito)
SELECT 'AP', NULL, v.id, SYSDATETIMEOFFSET(), @p_accion, 'OPERACION', @p_operation_id, 0
FROM (SELECT 1 AS uno) AS d
LEFT JOIN dbo.mat_visita AS v ON v.id = @p_visit_id AND v.app = 'AP';`;

/** Errores de SQL Server por dato o catálogo (restricción, FK, THROW de negocio), no de conexión. */
export function isDataError(error: unknown): boolean {
  const number = (error as { number?: unknown } | null)?.number;
  return typeof number === "number" && number > 0 && (error as { code?: unknown }).code === "EREQUEST";
}

export class SqlProjectionStore implements ProjectionStore {
  private poolPromise: Promise<SqlPoolPort> | null = null;

  constructor(
    private readonly config: SqlAttentionStoreConfig,
    private readonly driver: SqlDriverPort = mssqlDriver,
    private readonly types: SqlTypeResolver = mssqlTypes,
  ) {}

  async listCandidates(take: number, retryMinutes: number): Promise<readonly ProjectionSource[]> {
    const pool = await this.pool();
    try {
      const result = await pool
        .request()
        .input("take", this.types("int"), take)
        .input("retry_minutes", this.types("int"), retryMinutes)
        .query<CandidateRow>(`
          SELECT TOP (@take) o.installation_id, o.subject_id, o.operation_id, o.visit_id, o.episode_id,
                 o.event_type, o.captured_at,
                 CONVERT(varchar(20), o.base_server_version) AS base_server_version,
                 CONVERT(varchar(20), o.result_server_version) AS result_server_version,
                 o.request_digest, o.protected_payload, v.protected_snapshot
          FROM dbo.ap_atencion_operacion AS o
          JOIN dbo.ap_atencion_visita AS v ON v.visit_id = o.visit_id
          WHERE NOT EXISTS (SELECT 1 FROM dbo.mat_sync_operacion AS s WHERE s.id = o.operation_id)
            AND NOT EXISTS (
              SELECT 1 FROM dbo.mat_auditoria AS a
              WHERE a.app = 'AP' AND a.objeto_tipo = 'OPERACION' AND a.objeto_id = o.operation_id AND a.exito = 0
                AND (a.accion = 'PROYECCION_NO_LEGIBLE'
                     OR (a.accion = 'PROYECCION_PENDIENTE'
                         AND a.ocurrido_en > DATEADD(minute, -@retry_minutes, SYSDATETIMEOFFSET()))))
          ORDER BY o.acknowledged_at, o.result_server_version, o.operation_id`);
      return result.recordset.map((row) => ({
        installationId: row.installation_id,
        subjectId: row.subject_id,
        operationId: row.operation_id.toLowerCase(),
        visitId: row.visit_id.toLowerCase(),
        episodeId: row.episode_id,
        eventType: row.event_type,
        capturedAt: row.captured_at,
        baseServerVersion: row.base_server_version,
        resultServerVersion: row.result_server_version,
        requestDigest: row.request_digest,
        protectedPayload: row.protected_payload,
        protectedSnapshot: row.protected_snapshot,
      }));
    } catch (error) {
      await this.resetPool();
      throw error;
    }
  }

  async apply(_source: ProjectionSource, batch: SqlBatch): Promise<void> {
    const pool = await this.pool();
    const transaction = this.driver.transaction(pool);
    try {
      await transaction.begin(this.driver.serializable);
      let request = transaction.request();
      for (const param of batch.params) request = request.input(param.name, this.types(param.type), param.value);
      await request.query(`SET XACT_ABORT ON;\n${batch.statement}`);
      await transaction.commit();
    } catch (error) {
      await transaction.rollback().catch(() => undefined);
      if (isDataError(error)) {
        throw new ProjectionDataError(`SQL ${(error as { number: number }).number}: ${(error as Error).message}`);
      }
      await this.resetPool();
      throw error;
    }
  }

  /** Registra el intento fallido en `mat_auditoria`; el motivo lo registra el proyector en el log. */
  async mark(
    source: ProjectionSource,
    state: Exclude<ProjectionState, "PROYECTADA">,
    _reason: string,
  ): Promise<void> {
    if (state === "PENDIENTE") return;
    const pool = await this.pool();
    try {
      await pool
        .request()
        .input("p_operation_id", this.types("uuid"), source.operationId)
        .input("p_visit_id", this.types("uuid"), source.visitId)
        .input("p_accion", sql.VarChar(40), AUDIT_ACTIONS[state])
        .query(FAILURE_STATEMENT);
    } catch (error) {
      await this.resetPool();
      throw error;
    }
  }

  private async pool(): Promise<SqlPoolPort> {
    if (!this.poolPromise) {
      this.poolPromise = this.driver.connect(this.config).catch((error: unknown) => {
        this.poolPromise = null;
        throw error;
      });
    }
    return this.poolPromise;
  }

  private async resetPool(): Promise<void> {
    const current = this.poolPromise;
    this.poolPromise = null;
    if (!current) return;
    await current.then((pool) => pool.close()).catch(() => undefined);
  }
}
