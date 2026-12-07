import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createMssqlDriver,
  type SqlAttentionStoreConfig,
  type SqlPoolPort,
  type SqlTransactionPort,
} from "../../src/infrastructure/sql/sql-attention-store.js";

test("maps approved SQL settings and delegates transaction construction", async () => {
  const sentinels = {
    nVarChar: "NVARCHAR",
    uuid: "UNIQUEIDENTIFIER",
    bigint: "BIGINT",
    dateTime2: "DATETIME2",
    dateTimeOffset: "DATETIMEOFFSET",
    varBinary: "VARBINARY",
    int: "INT",
    bit: "BIT",
    max: -1,
  };
  let connectionConfig: unknown;
  let transactionPool: unknown;
  const pool = {
    request: () => ({ input: () => {}, query: async () => ({ recordset: [] }) }),
    close: async () => {},
  } as unknown as SqlPoolPort;
  const transaction = {
    begin: async () => {},
    request: () => pool.request(),
    commit: async () => {},
    rollback: async () => {},
  } as SqlTransactionPort;
  class FakeConnectionPool {
    constructor(config: unknown) { connectionConfig = config; }
    async connect() { return pool; }
  }
  class FakeTransaction {
    constructor(target: unknown) { transactionPool = target; }
  }
  const driver = createMssqlDriver({
    NVarChar: () => sentinels.nVarChar,
    UniqueIdentifier: sentinels.uuid,
    BigInt: sentinels.bigint,
    DateTime2: () => sentinels.dateTime2,
    DateTimeOffset: () => sentinels.dateTimeOffset,
    VarBinary: () => sentinels.varBinary,
    Int: sentinels.int,
    Bit: sentinels.bit,
    MAX: sentinels.max,
    ISOLATION_LEVEL: { SERIALIZABLE: 4 },
    ConnectionPool: FakeConnectionPool,
    Transaction: FakeTransaction,
  });
  const config: SqlAttentionStoreConfig = {
    server: "sql.test.invalid",
    database: "ap_test",
    user: "user-test",
    password: "password-test",
    port: 1444,
    encrypt: true,
    trustServerCertificate: false,
  };
  const connected = await driver.connect(config);
  assert.equal(connected, pool);
  assert.deepEqual(connectionConfig, {
    server: config.server,
    database: config.database,
    user: config.user,
    password: config.password,
    port: config.port,
    options: { encrypt: true, trustServerCertificate: false },
  });
  assert.equal(driver.types.NVarChar(20), sentinels.nVarChar);
  assert.equal(driver.types.UniqueIdentifier, sentinels.uuid);
  assert.equal(driver.types.BigInt, sentinels.bigint);
  assert.equal(driver.types.DateTime2(3), sentinels.dateTime2);
  assert.equal(driver.types.DateTimeOffset(3), sentinels.dateTimeOffset);
  assert.equal(driver.types.VarBinary(32), sentinels.varBinary);
  assert.equal(driver.types.Int, sentinels.int);
  assert.equal(driver.types.Bit, sentinels.bit);
  assert.equal(driver.types.MAX, sentinels.max);
  assert.equal(driver.serializable, 4);
  assert.ok(driver.transaction(pool));
  assert.equal(transactionPool, pool);
  assert.ok(transaction);
});
