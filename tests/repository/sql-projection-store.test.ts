import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  SqlAttentionStoreConfig,
  SqlDriverPort,
  SqlPoolPort,
  SqlRequestPort,
  SqlTransactionPort,
} from "../../src/infrastructure/sql/sql-attention-store.js";
import { AUDIT_ACTIONS, isDataError, mssqlTypes, SqlProjectionStore } from "../../src/infrastructure/sql/sql-projection-store.js";
import { translateHu01To05 } from "../../src/projection/hu01-05-translator.js";
import type { SqlParamType } from "../../src/projection/projection-model.js";
import { ProjectionDataError } from "../../src/projection/projector.js";
import { buildProjectionBatch } from "../../src/projection/sql-batch.js";
import { eligibilityFields, stepSource } from "../support/projection-fixtures.js";

const config: SqlAttentionStoreConfig = {
  server: "sql.test.invalid", database: "BD_CONTROL_PRENATAL", user: "u", password: "p",
  port: 1433, encrypt: true, trustServerCertificate: false,
};

interface Executed {
  readonly statement: string;
  readonly values: Map<string, unknown>;
  readonly inTransaction: boolean;
}

class Recorder {
  executed: Executed[] = [];
  rows: Record<string, unknown>[] = [];
  failWith: ((statement: string) => unknown) | null = null;
  failConnect = false;
  begun = 0;
  committed = 0;
  rolledBack = 0;
  closed = 0;
}

class FakeRequest implements SqlRequestPort {
  private readonly values = new Map<string, unknown>();
  constructor(private readonly recorder: Recorder, private readonly inTransaction: boolean) {}
  input(name: string, _type: unknown, value: unknown): SqlRequestPort {
    this.values.set(name, value);
    return this;
  }
  async query<T>(statement: string): Promise<{ readonly recordset: T[] }> {
    const failure = this.recorder.failWith?.(statement);
    if (failure) throw failure;
    this.recorder.executed.push({ statement, values: this.values, inTransaction: this.inTransaction });
    return { recordset: (statement.includes("SELECT TOP (@take)") ? this.recorder.rows : []) as T[] };
  }
}

class FakeDriver implements SqlDriverPort {
  readonly types = {
    NVarChar: () => "nvarchar", UniqueIdentifier: "uuid", BigInt: "bigint", DateTime2: () => "dt2",
    DateTimeOffset: () => "dto", VarBinary: () => "varbinary", Int: "int", Bit: "bit", MAX: -1,
  };
  readonly serializable = 4;
  constructor(readonly recorder = new Recorder()) {}
  async connect(): Promise<SqlPoolPort> {
    if (this.recorder.failConnect) throw new Error("connect");
    const recorder = this.recorder;
    return {
      request: () => new FakeRequest(recorder, false),
      close: async () => {
        recorder.closed += 1;
      },
    };
  }
  transaction(): SqlTransactionPort {
    const recorder = this.recorder;
    return {
      begin: async () => {
        recorder.begun += 1;
      },
      request: () => new FakeRequest(recorder, true),
      commit: async () => {
        recorder.committed += 1;
      },
      rollback: async () => {
        recorder.rolledBack += 1;
      },
    };
  }
}

const types = (type: SqlParamType) => `type:${type}`;
const source = stepSource("P-01", eligibilityFields);
const sqlError = (number: number) => Object.assign(new Error(`violación ${number}`), { number, code: "EREQUEST" });

test("lista las operaciones sin recibo en mat_sync_operacion, fuera del plazo de reintento", async () => {
  const driver = new FakeDriver();
  driver.recorder.rows = [{
    installation_id: "inst", subject_id: "sub", operation_id: "ABC", visit_id: "DEF", episode_id: "ep",
    event_type: "AP_STEP_SAVED", captured_at: new Date("2026-12-17T15:00:00Z"), base_server_version: null,
    result_server_version: "1", request_digest: Buffer.alloc(32), protected_payload: "{}", protected_snapshot: "{}",
  }];
  const store = new SqlProjectionStore(config, driver, types);
  const [candidate] = await store.listCandidates(25, 15);
  assert.equal(candidate?.operationId, "abc");
  assert.equal(candidate?.visitId, "def");
  assert.equal(candidate?.resultServerVersion, "1");
  const executed = driver.recorder.executed[0]!;
  assert.match(executed.statement, /NOT EXISTS \(SELECT 1 FROM dbo\.mat_sync_operacion AS s WHERE s\.id = o\.operation_id\)/);
  assert.match(executed.statement, /a\.accion = 'PROYECCION_NO_LEGIBLE'/);
  assert.match(executed.statement, /a\.accion = 'PROYECCION_PENDIENTE'/);
  assert.ok(!executed.statement.includes("ap_atencion_proyeccion"));
  assert.deepEqual([executed.values.get("take"), executed.values.get("retry_minutes")], [25, 15]);
});

test("escribe el lote, con su recibo de mat_sync_operacion, en una transacción", async () => {
  const driver = new FakeDriver();
  const batch = buildProjectionBatch(translateHu01To05(source));
  await new SqlProjectionStore(config, driver, types).apply(source, batch);
  assert.deepEqual([driver.recorder.begun, driver.recorder.committed, driver.recorder.rolledBack], [1, 1, 0]);
  const executed = driver.recorder.executed[0]!;
  assert.equal(executed.inTransaction, true);
  assert.ok(executed.statement.startsWith("SET XACT_ABORT ON;"));
  assert.ok(executed.statement.includes("INSERT dbo.mat_ap_elegibilidad"));
  assert.ok(executed.statement.includes("INSERT dbo.mat_sync_operacion"));
  assert.equal(executed.values.get("e0_presentacion"), "CEFALICA");
  assert.equal(executed.values.get("operation_id"), source.operationId);
});

test("un error de dato de SQL Server pasa a la bandeja; uno de conexión se reintenta", async () => {
  const driver = new FakeDriver();
  const store = new SqlProjectionStore(config, driver, types);
  const batch = buildProjectionBatch(translateHu01To05(source));
  driver.recorder.failWith = () => sqlError(547);
  await assert.rejects(store.apply(source, batch), (error: unknown) =>
    error instanceof ProjectionDataError && /SQL 547/.test(error.message));
  assert.equal(driver.recorder.rolledBack, 1);
  assert.equal(driver.recorder.closed, 0);
  driver.recorder.failWith = () => Object.assign(new Error("socket"), { code: "ESOCKET" });
  await assert.rejects(store.apply(source, batch), /socket/);
  assert.equal(driver.recorder.closed, 1);
  assert.deepEqual([isDataError(sqlError(2627)), isDataError(new Error("x")), isDataError(null)], [true, false, false]);
});

test("registra el intento fallido en mat_auditoria, sin tablas propias", async () => {
  const driver = new FakeDriver();
  const store = new SqlProjectionStore(config, driver, types);
  await store.mark(source, "PENDIENTE_MAPEO", "motivo");
  await store.mark(source, "NO_LEGIBLE", "motivo");
  await store.mark(source, "PENDIENTE", "motivo");
  assert.equal(driver.recorder.executed.length, 2);
  const [pending, unreadable] = driver.recorder.executed;
  assert.equal(pending!.inTransaction, false);
  assert.match(pending!.statement, /INSERT dbo\.mat_auditoria/);
  assert.match(pending!.statement, /LEFT JOIN dbo\.mat_visita/);
  assert.equal(pending!.values.get("p_accion"), AUDIT_ACTIONS.PENDIENTE_MAPEO);
  assert.equal(unreadable!.values.get("p_accion"), AUDIT_ACTIONS.NO_LEGIBLE);
  assert.equal(pending!.values.get("p_operation_id"), source.operationId);
  driver.recorder.failWith = () => new Error("caída");
  await assert.rejects(store.mark(source, "NO_LEGIBLE", "x"), /caída/);
  await assert.rejects(store.listCandidates(1, 1), /caída/);
  assert.equal(driver.recorder.closed, 2);
});

test("sin conexión, la siguiente llamada vuelve a intentar conectar", async () => {
  const driver = new FakeDriver();
  driver.recorder.failConnect = true;
  const store = new SqlProjectionStore(config, driver, types);
  await assert.rejects(store.listCandidates(1, 1), /connect/);
  driver.recorder.failConnect = false;
  assert.deepEqual(await store.listCandidates(1, 1), []);
});

test("cada tipo de parámetro tiene su tipo de mssql", () => {
  for (const type of ["uuid", "nvarchar", "varchar", "smallint", "tinyint", "int", "bigint", "decimal5_2", "decimal12_3", "bit", "date", "datetimeoffset", "binary32"] as const) {
    assert.ok(mssqlTypes(type), type);
  }
});
