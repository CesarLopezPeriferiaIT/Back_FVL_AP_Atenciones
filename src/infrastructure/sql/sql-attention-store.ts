/**
 * SQL Server store for attention operations, receipts and visit snapshots.
 *
 * @author Jhon E. Perez Y. <jhonperez@cbit-online.com>
 * @version 1.0.0
 */
import { randomUUID } from "node:crypto";
import sql from "mssql";
import type { AttentionStore, CursorPosition } from "../../application/ports.js";
import type { AttentionOperation } from "../../domain/attention-operation.js";
import { AttentionError, conflict, unavailable } from "../../domain/errors.js";
import type { OperationReceipt } from "../../domain/operation-receipt.js";
import { parseProtectedPayload, serializeProtectedPayload } from "../../domain/protected-payload.js";
import type { ActiveVisitItem, VisitRecord } from "../../domain/visit.js";
import { nextVersion, parseVersion } from "../../domain/version.js";
import type { VerifiedSession } from "../../identity/identity-port.js";

export interface SqlAttentionStoreConfig {
  readonly server: string;
  readonly database: string;
  readonly user: string;
  readonly password: string;
  readonly port: number;
  readonly encrypt: boolean;
  readonly trustServerCertificate: boolean;
}

export interface SqlRequestPort {
  input(name: string, type: unknown, value: unknown): SqlRequestPort;
  query<T = Record<string, unknown>>(statement: string): Promise<{ readonly recordset: T[] }>;
}

export interface SqlPoolPort {
  request(): SqlRequestPort;
  close(): Promise<void>;
}

export interface SqlTransactionPort {
  begin(isolation: number): Promise<void>;
  request(): SqlRequestPort;
  commit(): Promise<void>;
  rollback(): Promise<void>;
}

export interface SqlTypeRegistry {
  readonly NVarChar: (length: number) => unknown;
  readonly UniqueIdentifier: unknown;
  readonly BigInt: unknown;
  readonly DateTime2: (scale: number) => unknown;
  readonly DateTimeOffset: (scale: number) => unknown;
  readonly VarBinary: (length: number) => unknown;
  readonly Int: unknown;
  readonly Bit: unknown;
  readonly MAX: number;
}

export interface SqlDriverPort {
  readonly types: SqlTypeRegistry;
  readonly serializable: number;
  connect(config: SqlAttentionStoreConfig): Promise<SqlPoolPort>;
  transaction(pool: SqlPoolPort): SqlTransactionPort;
}

interface MssqlClientPort extends SqlTypeRegistry {
  readonly ISOLATION_LEVEL: { readonly SERIALIZABLE: number };
  readonly ConnectionPool: new (config: unknown) => { connect(): Promise<unknown> };
  readonly Transaction: new (pool: unknown) => unknown;
}

export function createMssqlDriver(client: MssqlClientPort): SqlDriverPort {
  return {
    types: {
      NVarChar: (length) => client.NVarChar(length),
      UniqueIdentifier: client.UniqueIdentifier,
      BigInt: client.BigInt,
      DateTime2: (scale) => client.DateTime2(scale),
      DateTimeOffset: (scale) => client.DateTimeOffset(scale),
      VarBinary: (length) => client.VarBinary(length),
      Int: client.Int,
      Bit: client.Bit,
      MAX: client.MAX,
    },
    serializable: client.ISOLATION_LEVEL.SERIALIZABLE,
    async connect(config) {
    const mssqlConfig: sql.config = {
      server: config.server,
      database: config.database,
      user: config.user,
      password: config.password,
      port: config.port,
      options: {
        encrypt: config.encrypt,
        trustServerCertificate: config.trustServerCertificate,
      },
    };
      const pool = await new client.ConnectionPool(mssqlConfig).connect();
    return pool as unknown as SqlPoolPort;
    },
    transaction(pool) {
      return new client.Transaction(pool as unknown as sql.ConnectionPool) as SqlTransactionPort;
    },
  };
}

export const mssqlDriver = createMssqlDriver(sql as unknown as MssqlClientPort);

interface VisitRow {
  visit_id: string;
  episode_id: string;
  site_id: string;
  owner_subject_id: string;
  status: "active" | "closed";
  server_version: string;
  updated_at: Date;
  protected_snapshot: string;
  protected_summary: string;
}

interface OperationRow {
  operation_id: string;
  visit_id: string;
  site_id: string;
  request_digest: Buffer;
  base_server_version: string | null;
  result_server_version: string;
  receipt_id: string;
  acknowledged_at: Date;
}

export class SqlAttentionStore implements AttentionStore {
  private poolPromise: Promise<SqlPoolPort> | null = null;

  constructor(
    private readonly config: SqlAttentionStoreConfig,
    private readonly driver: SqlDriverPort = mssqlDriver,
  ) {}

  async isReady(): Promise<boolean> {
    try {
      const pool = await this.pool();
      await pool.request().query("SELECT TOP (0) visit_id, owner_subject_id FROM dbo.ap_atencion_visita");
      await pool.request().query("SELECT TOP (0) operation_id FROM dbo.ap_atencion_operacion");
      return true;
    } catch {
      await this.resetPool();
      return false;
    }
  }

  async submit(input: {
    readonly session: VerifiedSession;
    readonly siteId: string;
    readonly operation: AttentionOperation;
    readonly requestDigest: string;
  }): Promise<OperationReceipt> {
    const digest = Buffer.from(input.requestDigest, "hex");
    if (digest.byteLength !== 32) throw new AttentionError(400, "INVALID_ENVELOPE", "Digest inválido");
    const operation = input.operation;
    const baseVersion = parseVersion(operation.baseServerVersion);
    if (operation.baseServerVersion !== null && baseVersion === null) {
      throw new AttentionError(422, "OPERATION_NOT_ADMITTED", "Versión base no admitida");
    }

    const pool = await this.pool();
    const transaction = this.driver.transaction(pool);
    try {
      await transaction.begin(this.driver.serializable);
      const duplicate = await transaction
        .request()
        .input("installation_id", this.driver.types.NVarChar(128), input.session.installationId)
        .input("subject_id", this.driver.types.NVarChar(128), input.session.subject)
        .input("operation_id", this.driver.types.UniqueIdentifier, operation.operationId)
        .query<OperationRow>(`
          SELECT operation_id, visit_id, site_id, request_digest,
                 CONVERT(varchar(20), base_server_version) AS base_server_version,
                 CONVERT(varchar(20), result_server_version) AS result_server_version,
                 receipt_id, acknowledged_at
          FROM dbo.ap_atencion_operacion WITH (UPDLOCK, HOLDLOCK)
          WHERE installation_id = @installation_id
            AND subject_id = @subject_id
            AND operation_id = @operation_id`);
      const previous = duplicate.recordset[0];
      if (previous) {
        const sameDigest = Buffer.isBuffer(previous.request_digest) && previous.request_digest.equals(digest);
        const sameVisit = previous.visit_id.toLowerCase() === operation.visitId.toLowerCase();
        const sameBase = (previous.base_server_version ?? null) === operation.baseServerVersion;
        if (sameDigest && sameVisit && sameBase) {
          await transaction.commit();
          return this.toReceipt(previous);
        }
        throw conflict("OPERATION_ID_REUSED", operation.operationId, operation.visitId, null);
      }

      const visitResult = await transaction
        .request()
        .input("visit_id", this.driver.types.UniqueIdentifier, operation.visitId)
        .query<VisitRow>(`
          SELECT visit_id, episode_id, site_id, owner_subject_id, status,
                 CONVERT(varchar(20), server_version) AS server_version,
                 updated_at, protected_snapshot, protected_summary
          FROM dbo.ap_atencion_visita WITH (UPDLOCK, HOLDLOCK)
          WHERE visit_id = @visit_id`);
      const current = visitResult.recordset[0];
      if (current && current.owner_subject_id !== input.session.subject) {
        throw new AttentionError(404, "RESOURCE_NOT_FOUND", "Visita no disponible");
      }
      const visitSiteId = current?.site_id ?? input.siteId;
      const currentVersion = current ? BigInt(current.server_version) : null;
      if (current?.status === "closed") {
        throw new AttentionError(422, "OPERATION_NOT_ADMITTED", "La visita no admite nuevas operaciones");
      }
      if (current && current.episode_id !== operation.episodeId) {
        throw new AttentionError(422, "OPERATION_NOT_ADMITTED", "La visita no admite cambiar de episodio");
      }
      if (currentVersion !== baseVersion) {
        throw conflict(
          "VERSION_CONFLICT",
          operation.operationId,
          operation.visitId,
          currentVersion?.toString() ?? null,
        );
      }

      const resultVersion = nextVersion(currentVersion);
      const receiptId = randomUUID();
      const snapshot = serializeProtectedPayload(operation.protectedSnapshot);
      const summary = serializeProtectedPayload(operation.protectedSummary);
      const capturedAt = new Date(operation.capturedAt);
      const visitRequest = transaction
        .request()
        .input("visit_id", this.driver.types.UniqueIdentifier, operation.visitId)
        .input("episode_id", this.driver.types.NVarChar(128), operation.episodeId)
        .input("site_id", this.driver.types.NVarChar(64), visitSiteId)
        .input("owner_subject_id", this.driver.types.NVarChar(128), current?.owner_subject_id ?? input.session.subject)
        .input("server_version", this.driver.types.BigInt, resultVersion)
        .input("visit_status", this.driver.types.NVarChar(10), operation.eventType === "VISIT_CLOSED" ? "closed" : "active")
        .input("protected_snapshot", this.driver.types.NVarChar(this.driver.types.MAX), snapshot)
        .input("protected_summary", this.driver.types.NVarChar(this.driver.types.MAX), summary);
      if (!current) {
        await visitRequest.query(`
          INSERT dbo.ap_atencion_visita
             (visit_id, episode_id, site_id, owner_subject_id, status, server_version, updated_at,
             protected_snapshot, protected_summary)
          VALUES
            (@visit_id, @episode_id, @site_id, @owner_subject_id, @visit_status, @server_version, SYSUTCDATETIME(),
             @protected_snapshot, @protected_summary)`);
      } else {
        await visitRequest.query(`
          UPDATE dbo.ap_atencion_visita
          SET status = @visit_status, server_version = @server_version, updated_at = SYSUTCDATETIME(),
              protected_snapshot = @protected_snapshot,
              protected_summary = @protected_summary
          WHERE visit_id = @visit_id AND owner_subject_id = @owner_subject_id AND status = 'active'`);
      }

      const inserted = await transaction
        .request()
        .input("installation_id", this.driver.types.NVarChar(128), input.session.installationId)
        .input("subject_id", this.driver.types.NVarChar(128), input.session.subject)
        .input("site_id", this.driver.types.NVarChar(64), visitSiteId)
        .input("operation_id", this.driver.types.UniqueIdentifier, operation.operationId)
        .input("visit_id", this.driver.types.UniqueIdentifier, operation.visitId)
        .input("episode_id", this.driver.types.NVarChar(128), operation.episodeId)
        .input("event_type", this.driver.types.NVarChar(64), operation.eventType)
        .input("captured_at", this.driver.types.DateTimeOffset(3), capturedAt)
        .input("base_server_version", this.driver.types.BigInt, baseVersion?.toString() ?? null)
        .input("result_server_version", this.driver.types.BigInt, resultVersion)
        .input("request_digest", this.driver.types.VarBinary(32), digest)
        .input("protected_payload", this.driver.types.NVarChar(this.driver.types.MAX), serializeProtectedPayload(operation.protectedPayload))
        .input("receipt_id", this.driver.types.UniqueIdentifier, receiptId)
        .query<Pick<OperationRow, "acknowledged_at">>(`
          INSERT dbo.ap_atencion_operacion
            (installation_id, subject_id, site_id, operation_id, visit_id, episode_id,
             event_type, captured_at, base_server_version, result_server_version,
             request_digest, protected_payload, receipt_id)
          OUTPUT INSERTED.acknowledged_at
          VALUES
            (@installation_id, @subject_id, @site_id, @operation_id, @visit_id, @episode_id,
             @event_type, @captured_at, @base_server_version, @result_server_version,
             @request_digest, @protected_payload, @receipt_id)`);
      const acknowledgedAt = inserted.recordset[0]?.acknowledged_at;
      if (!acknowledgedAt) throw new Error("Commit acknowledgement was not returned");
      await transaction.commit();
      return {
        operationId: operation.operationId.toLowerCase(),
        visitId: operation.visitId.toLowerCase(),
        status: "APPLIED",
        receiptId,
        acknowledgedAt: acknowledgedAt.toISOString(),
        serverVersion: resultVersion,
      };
    } catch (error) {
      await transaction.rollback().catch(() => undefined);
      if (error instanceof AttentionError) throw error;
      await this.resetPool();
      throw unavailable();
    }
  }

  async listActive(input: {
    readonly subjectId: string;
    readonly position: CursorPosition | null;
    readonly pageSize: number;
  }): Promise<{ readonly items: readonly ActiveVisitItem[]; readonly hasMore: boolean }> {
    try {
      const pool = await this.pool();
      const request = pool
        .request()
        .input("subject_id", this.driver.types.NVarChar(128), input.subjectId)
        .input("take", this.driver.types.Int, input.pageSize + 1)
        .input("has_cursor", this.driver.types.Bit, input.position !== null)
        .input("cursor_updated_at", this.driver.types.DateTime2(3), input.position ? new Date(input.position.updatedAt) : null)
        .input("cursor_visit_id", this.driver.types.UniqueIdentifier, input.position?.visitId ?? null);
      const result = await request.query<VisitRow>(`
        SELECT TOP (@take) v.visit_id, v.episode_id, v.site_id, v.status,
               CONVERT(varchar(20), v.server_version) AS server_version,
               v.updated_at, v.protected_snapshot, v.protected_summary
        FROM dbo.ap_atencion_visita AS v
        WHERE v.owner_subject_id = @subject_id AND v.status = 'active'
          AND (@has_cursor = 0 OR v.updated_at < @cursor_updated_at
               OR (v.updated_at = @cursor_updated_at AND v.visit_id > @cursor_visit_id))
        ORDER BY v.updated_at DESC, v.visit_id ASC`);
      const rows = result.recordset;
      const hasMore = rows.length > input.pageSize;
      const items = rows.slice(0, input.pageSize).map((row) => {
        const protectedSummary = parseProtectedPayload(row.protected_summary);
        if (!protectedSummary) throw new Error("Stored summary is malformed");
        return {
          visitId: row.visit_id.toLowerCase(),
          serverVersion: row.server_version,
          updatedAt: row.updated_at.toISOString(),
          protectedSummary,
        };
      });
      return { items, hasMore };
    } catch (error) {
      if (error instanceof AttentionError) throw error;
      await this.resetPool();
      throw unavailable();
    }
  }

  async getVisit(input: { readonly visitId: string; readonly subjectId: string }): Promise<VisitRecord | null> {
    try {
      const pool = await this.pool();
      const result = await pool
        .request()
        .input("subject_id", this.driver.types.NVarChar(128), input.subjectId)
        .input("visit_id", this.driver.types.UniqueIdentifier, input.visitId)
        .query<VisitRow>(`
          SELECT visit_id, episode_id, site_id, owner_subject_id, status,
                 CONVERT(varchar(20), server_version) AS server_version,
                 updated_at, protected_snapshot, protected_summary
          FROM dbo.ap_atencion_visita
          WHERE owner_subject_id = @subject_id AND visit_id = @visit_id`);
      const row = result.recordset[0];
      if (!row) return null;
      const protectedSnapshot = parseProtectedPayload(row.protected_snapshot);
      const protectedSummary = parseProtectedPayload(row.protected_summary);
      if (!protectedSnapshot || !protectedSummary) throw new Error("Stored protected visit data is malformed");
      return {
        visitId: row.visit_id.toLowerCase(),
        episodeId: row.episode_id,
        siteId: row.site_id,
        status: row.status,
        serverVersion: row.server_version,
        updatedAt: row.updated_at.toISOString(),
        protectedSnapshot,
        protectedSummary,
      };
    } catch (error) {
      if (error instanceof AttentionError) throw error;
      await this.resetPool();
      throw unavailable();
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

  private toReceipt(row: OperationRow): OperationReceipt {
    return {
      operationId: row.operation_id.toLowerCase(),
      visitId: row.visit_id.toLowerCase(),
      status: "APPLIED",
      receiptId: row.receipt_id.toLowerCase(),
      acknowledgedAt: row.acknowledged_at.toISOString(),
      serverVersion: row.result_server_version,
    };
  }
}

/** Configuración SQL de Atenciones (AP_SQL_*); `null` si falta algún dato. */
export function readSqlAttentionConfig(
  env: NodeJS.ProcessEnv = process.env,
): SqlAttentionStoreConfig | null {
  const { AP_SQL_SERVER, AP_SQL_DATABASE, AP_SQL_USER, AP_SQL_PASSWORD, AP_SQL_PORT } = env;
  const port = Number(AP_SQL_PORT);
  if (
    !AP_SQL_SERVER ||
    !AP_SQL_DATABASE ||
    !AP_SQL_USER ||
    !AP_SQL_PASSWORD ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  ) {
    return null;
  }
  return {
    server: AP_SQL_SERVER,
    database: AP_SQL_DATABASE,
    user: AP_SQL_USER,
    password: AP_SQL_PASSWORD,
    port,
    encrypt: env.AP_SQL_ENCRYPT !== "false",
    trustServerCertificate: env.AP_SQL_TRUST_SERVER_CERTIFICATE === "true",
  };
}

export function createSqlAttentionStore(
  env: NodeJS.ProcessEnv = process.env,
): SqlAttentionStore | null {
  const config = readSqlAttentionConfig(env);
  return config ? new SqlAttentionStore(config) : null;
}
