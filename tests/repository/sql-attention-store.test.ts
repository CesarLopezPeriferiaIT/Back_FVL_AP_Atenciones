import assert from "node:assert/strict";
import { test } from "node:test";
import type { AttentionOperation } from "../../src/domain/attention-operation.js";
import { AttentionError } from "../../src/domain/errors.js";
import { serializeProtectedPayload } from "../../src/domain/protected-payload.js";
import {
  SqlAttentionStore,
  type SqlAttentionStoreConfig,
  type SqlDriverPort,
  type SqlPoolPort,
  type SqlRequestPort,
  type SqlTransactionPort,
} from "../../src/infrastructure/sql/sql-attention-store.js";
import type { VerifiedSession } from "../../src/identity/identity-port.js";

const visitId = "7fdc62ec-35c1-4b79-9a1d-1ed036dff9c2";
const operationId = "6fdc62ec-35c1-4b79-9a1d-1ed036dff9c1";
const session: VerifiedSession = {
  subject: "subject-test",
  installationId: "installation-test",
  activeSiteId: "site-test",
};
const payload = {
  profile: "test-profile",
  mediaType: "application/octet-stream",
  encoding: "base64" as const,
  value: "AQID",
};
const operation: AttentionOperation = {
  schemaVersion: "1.0",
  operationId,
  visitId,
  episodeId: "episode-test",
  eventType: "AP_EVENT_TEST",
  capturedAt: "2026-01-02T03:04:05.000Z",
  baseServerVersion: null,
  resourceVersions: { ruleSetId: "rules-test", contentBundleId: null },
  protectedPayload: payload,
  protectedSnapshot: payload,
  protectedSummary: payload,
};
const config: SqlAttentionStoreConfig = {
  server: "sql.test.invalid",
  database: "ap_test",
  user: "user-test",
  password: "secret-test",
  port: 1444,
  encrypt: true,
  trustServerCertificate: false,
};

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

class FakeDatabase {
  visits = new Map<string, VisitRow>();
  operations = new Map<string, OperationRow>();
  failQueryContaining: string | null = null;
  failConnect = false;
  closedPools = 0;
  committed = 0;
  rolledBack = 0;

  snapshot() {
    return {
      visits: new Map([...this.visits].map(([key, value]) => [key, structuredClone(value)])),
      operations: new Map([...this.operations].map(([key, value]) => [key, structuredClone(value)])),
    };
  }
}

class FakePool implements SqlPoolPort {
  constructor(private readonly database: FakeDatabase) {}
  request(): SqlRequestPort {
    return new FakeRequest(this.database);
  }
  async close(): Promise<void> {
    this.database.closedPools += 1;
  }
}

class FakeTransaction implements SqlTransactionPort {
  private before: ReturnType<FakeDatabase["snapshot"]> | null = null;
  constructor(private readonly database: FakeDatabase) {}
  async begin(): Promise<void> {
    this.before = this.database.snapshot();
  }
  request(): SqlRequestPort {
    return new FakeRequest(this.database);
  }
  async commit(): Promise<void> {
    this.database.committed += 1;
    this.before = null;
  }
  async rollback(): Promise<void> {
    this.database.rolledBack += 1;
    if (this.before) {
      this.database.visits = this.before.visits;
      this.database.operations = this.before.operations;
      this.before = null;
    }
  }
}

class FakeRequest implements SqlRequestPort {
  private readonly values = new Map<string, unknown>();
  constructor(private readonly database: FakeDatabase) {}
  input(name: string, _type: unknown, value: unknown): SqlRequestPort {
    this.values.set(name, value);
    return this;
  }
  async query<T>(statement: string): Promise<{ readonly recordset: T[] }> {
    if (this.database.failQueryContaining && statement.includes(this.database.failQueryContaining)) {
      throw new Error("test database query failure");
    }
    if (statement.includes("SELECT TOP (0)")) return { recordset: [] };
    if (statement.includes("FROM dbo.ap_atencion_operacion WITH")) {
      const key = operationKey(
        String(this.values.get("installation_id")),
        String(this.values.get("subject_id")),
        String(this.values.get("operation_id")),
      );
      const row = this.database.operations.get(key);
      return { recordset: (row ? [row] : []) as T[] };
    }
    if (statement.includes("FROM dbo.ap_atencion_visita WITH")) {
      const row = this.database.visits.get(String(this.values.get("visit_id")).toLowerCase());
      return { recordset: (row ? [row] : []) as T[] };
    }
    if (statement.includes("INSERT dbo.ap_atencion_visita")) {
      const row: VisitRow = {
        visit_id: String(this.values.get("visit_id")).toLowerCase(),
        episode_id: String(this.values.get("episode_id")),
        site_id: String(this.values.get("site_id")),
        owner_subject_id: String(this.values.get("owner_subject_id")),
        status: this.values.get("visit_status") as VisitRow["status"],
        server_version: String(this.values.get("server_version")),
        updated_at: new Date(),
        protected_snapshot: String(this.values.get("protected_snapshot")),
        protected_summary: String(this.values.get("protected_summary")),
      };
      this.database.visits.set(row.visit_id, row);
      return { recordset: [] };
    }
    if (statement.includes("UPDATE dbo.ap_atencion_visita")) {
      const key = String(this.values.get("visit_id")).toLowerCase();
      const row = this.database.visits.get(key);
      if (row) {
        this.database.visits.set(key, {
          ...row,
          status: this.values.get("visit_status") as VisitRow["status"],
          server_version: String(this.values.get("server_version")),
          updated_at: new Date(),
          protected_snapshot: String(this.values.get("protected_snapshot")),
          protected_summary: String(this.values.get("protected_summary")),
        });
      }
      return { recordset: [] };
    }
    if (statement.includes("INSERT dbo.ap_atencion_operacion")) {
      const row: OperationRow = {
        operation_id: String(this.values.get("operation_id")).toLowerCase(),
        visit_id: String(this.values.get("visit_id")).toLowerCase(),
        site_id: String(this.values.get("site_id")),
        request_digest: Buffer.from(this.values.get("request_digest") as Buffer),
        base_server_version: (this.values.get("base_server_version") as string | null) ?? null,
        result_server_version: String(this.values.get("result_server_version")),
        receipt_id: String(this.values.get("receipt_id")).toLowerCase(),
        acknowledged_at: new Date(),
      };
      this.database.operations.set(
        operationKey(
          String(this.values.get("installation_id")),
          String(this.values.get("subject_id")),
          row.operation_id,
        ),
        row,
      );
      return { recordset: [{ acknowledged_at: row.acknowledged_at } as T] };
    }
    if (statement.includes("SELECT TOP (@take)")) {
      const subjectId = String(this.values.get("subject_id"));
      const rows = [...this.database.visits.values()]
        .filter((row) => row.owner_subject_id === subjectId && row.status === "active")
        .filter((row) => {
          if (!this.values.get("has_cursor")) return true;
          const cursorAt = this.values.get("cursor_updated_at") as Date;
          const cursorId = String(this.values.get("cursor_visit_id")).toLowerCase();
          return row.updated_at < cursorAt || (row.updated_at.getTime() === cursorAt.getTime() && row.visit_id > cursorId);
        })
        .sort((left, right) => right.updated_at.getTime() - left.updated_at.getTime() || left.visit_id.localeCompare(right.visit_id));
      const take = Number(this.values.get("take"));
      return { recordset: rows.slice(0, take) as T[] };
    }
    if (statement.includes("FROM dbo.ap_atencion_visita")) {
      const visitIdValue = String(this.values.get("visit_id")).toLowerCase();
      const row = this.database.visits.get(visitIdValue);
      const subjectId = String(this.values.get("subject_id"));
      return { recordset: (row?.owner_subject_id === subjectId ? [row] : []) as T[] };
    }
    throw new Error(`Unhandled fake SQL statement: ${statement}`);
  }
}

class FakeSqlDriver implements SqlDriverPort {
  readonly types = {
    NVarChar: (length: number) => `nvarchar:${length}`,
    UniqueIdentifier: "uuid",
    BigInt: "bigint",
    DateTime2: (scale: number) => `datetime2:${scale}`,
    DateTimeOffset: (scale: number) => `datetimeoffset:${scale}`,
    VarBinary: (length: number) => `varbinary:${length}`,
    Int: "int",
    Bit: "bit",
    MAX: -1,
  };
  readonly serializable = 4;
  constructor(readonly database = new FakeDatabase()) {}
  async connect(_config: SqlAttentionStoreConfig): Promise<SqlPoolPort> {
    if (this.database.failConnect) throw new Error("test connection failure");
    return new FakePool(this.database);
  }
  transaction(_pool: SqlPoolPort): SqlTransactionPort {
    return new FakeTransaction(this.database);
  }
}

function operationKey(installation: string, subject: string, operation: string): string {
  return `${installation}|${subject}|${operation.toLowerCase()}`;
}

function storeFor(driver: FakeSqlDriver): SqlAttentionStore {
  return new SqlAttentionStore(config, driver);
}

function submitInput(overrides: Partial<{
  operation: AttentionOperation;
  requestDigest: string;
  siteId: string;
  session: VerifiedSession;
}> = {}) {
  return {
    session: overrides.session ?? session,
    siteId: overrides.siteId ?? "site-test",
    operation: overrides.operation ?? operation,
    requestDigest: overrides.requestDigest ?? "11".repeat(32),
  };
}

test("commits visit, opaque artifacts and durable idempotency receipt together", async () => {
  const driver = new FakeSqlDriver();
  const store = storeFor(driver);
  const receipt = await store.submit(submitInput());
  assert.equal(receipt.serverVersion, "1");
  assert.equal(receipt.status, "APPLIED");
  assert.equal(driver.database.visits.size, 1);
  assert.equal(driver.database.operations.size, 1);
  assert.equal(driver.database.committed, 1);
  assert.equal(driver.database.rolledBack, 0);
  const visit = await store.getVisit({ visitId, subjectId: session.subject });
  assert.equal(visit?.protectedSnapshot.value, payload.value);
  assert.equal(driver.database.visits.get(visitId)?.protected_summary, serializeProtectedPayload(payload));
});

test("closes atomically, replays the closing receipt and rejects later writes", async () => {
  const driver = new FakeSqlDriver();
  const store = storeFor(driver);
  await store.submit(submitInput());
  const closing = submitInput({
    operation: { ...operation, operationId: "8fdc62ec-35c1-4b79-9a1d-1ed036dff9c3", baseServerVersion: "1", eventType: "VISIT_CLOSED" },
  });
  const receipt = await store.submit(closing);
  assert.equal(receipt.serverVersion, "2");
  assert.equal((await store.getVisit({ visitId, subjectId: session.subject }))?.status, "closed");
  assert.deepEqual((await store.listActive({ subjectId: session.subject, position: null, pageSize: 20 })).items, []);
  assert.deepEqual(await store.submit(closing), receipt);
  await assert.rejects(store.submit(submitInput({
    operation: { ...operation, operationId: "9fdc62ec-35c1-4b79-9a1d-1ed036dff9c4", baseServerVersion: "2" },
  })), (error: unknown) => error instanceof AttentionError && error.code === "OPERATION_NOT_ADMITTED");
  assert.equal(driver.database.operations.size, 2);
});

test("rolls back closure if the receipt cannot be persisted", async () => {
  const driver = new FakeSqlDriver();
  const store = storeFor(driver);
  await store.submit(submitInput());
  driver.database.failQueryContaining = "INSERT dbo.ap_atencion_operacion";
  await assert.rejects(store.submit(submitInput({
    operation: { ...operation, operationId: "8fdc62ec-35c1-4b79-9a1d-1ed036dff9c3", baseServerVersion: "1", eventType: "VISIT_CLOSED" },
  })));
  assert.equal(driver.database.visits.get(visitId)?.status, "active");
  assert.equal(driver.database.visits.get(visitId)?.server_version, "1");
  assert.equal(driver.database.operations.size, 1);
});

test("returns the original receipt for a retry and rejects a changed digest", async () => {
  const driver = new FakeSqlDriver();
  const store = storeFor(driver);
  const original = await store.submit(submitInput());
  // SQL Server can return uniqueidentifier values in uppercase.
  for (const [key, row] of driver.database.operations) {
    driver.database.operations.set(key, {
      ...row,
      operation_id: row.operation_id.toUpperCase(),
      visit_id: row.visit_id.toUpperCase(),
      receipt_id: row.receipt_id.toUpperCase(),
    });
  }
  const retry = await store.submit(submitInput());
  assert.deepEqual(retry, original);
  await assert.rejects(
    store.submit(submitInput({ requestDigest: "22".repeat(32) })),
    (error: unknown) => error instanceof AttentionError && error.code === "OPERATION_ID_REUSED",
  );
  assert.equal(driver.database.operations.size, 1);
});

test("returns a version conflict and rejects closed or cross-episode visits", async () => {
  const staleDriver = new FakeSqlDriver();
  await storeFor(staleDriver).submit(submitInput());
  await assert.rejects(
    storeFor(staleDriver).submit(submitInput({
      operation: { ...operation, operationId: "9fdc62ec-35c1-4b79-9a1d-1ed036dff9c5" },
    })),
    (error: unknown) => error instanceof AttentionError && error.code === "VERSION_CONFLICT",
  );

  const closedDriver = new FakeSqlDriver();
  closedDriver.database.visits.set(visitId, {
    visit_id: visitId, episode_id: operation.episodeId, site_id: "site-test", owner_subject_id: session.subject, status: "closed",
    server_version: "1", updated_at: new Date(),
    protected_snapshot: serializeProtectedPayload(payload), protected_summary: serializeProtectedPayload(payload),
  });
  await assert.rejects(
    storeFor(closedDriver).submit(submitInput({ operation: { ...operation, baseServerVersion: "1" } })),
    (error: unknown) => error instanceof AttentionError && error.code === "OPERATION_NOT_ADMITTED",
  );

  const episodeDriver = new FakeSqlDriver();
  episodeDriver.database.visits.set(visitId, {
    visit_id: visitId, episode_id: "episode-other", site_id: "site-test", owner_subject_id: session.subject, status: "active",
    server_version: "1", updated_at: new Date(),
    protected_snapshot: serializeProtectedPayload(payload), protected_summary: serializeProtectedPayload(payload),
  });
  await assert.rejects(
    storeFor(episodeDriver).submit(submitInput({ operation: { ...operation, baseServerVersion: "1" } })),
    (error: unknown) => error instanceof AttentionError && error.code === "OPERATION_NOT_ADMITTED",
  );
});

test("rolls back the visit write if persisting the operation receipt fails", async () => {
  const driver = new FakeSqlDriver();
  driver.database.failQueryContaining = "INSERT dbo.ap_atencion_operacion";
  await assert.rejects(storeFor(driver).submit(submitInput()), AttentionError);
  assert.equal(driver.database.visits.size, 0);
  assert.equal(driver.database.operations.size, 0);
  assert.equal(driver.database.committed, 0);
  assert.equal(driver.database.rolledBack, 1);
});

test("lists the authenticated owner's active visits across site contexts and supports cursoring", async () => {
  const driver = new FakeSqlDriver();
  const store = storeFor(driver);
  await store.submit(submitInput());
  const secondVisit = "8fdc62ec-35c1-4b79-9a1d-1ed036dff9c3";
  await store.submit(submitInput({
    operation: { ...operation, operationId: "8fdc62ec-35c1-4b79-9a1d-1ed036dff9c4", visitId: secondVisit },
    session: { ...session, activeSiteId: "another-site" },
    siteId: "another-site",
  }));
  const first = await store.listActive({ subjectId: session.subject, position: null, pageSize: 1 });
  assert.equal(first.items.length, 1);
  assert.equal(first.hasMore, true);
  const last = first.items[0];
  assert.ok(last);
  const next = await store.listActive({
    subjectId: session.subject,
    position: { updatedAt: last.updatedAt, visitId: last.visitId },
    pageSize: 1,
  });
  assert.equal(next.items.length, 1);
  assert.notEqual(next.items[0]?.visitId, last.visitId);
  const none = await store.listActive({ subjectId: "another-subject", position: null, pageSize: 1 });
  assert.deepEqual(none, { items: [], hasMore: false });
});

test("fails closed on corrupt stored payloads and SQL errors", async () => {
  const corruptDriver = new FakeSqlDriver();
  corruptDriver.database.visits.set(visitId, {
    visit_id: visitId, episode_id: operation.episodeId, site_id: "site-test", owner_subject_id: session.subject, status: "active",
    server_version: "1", updated_at: new Date(), protected_snapshot: "{}", protected_summary: "{}",
  });
  await assert.rejects(
    storeFor(corruptDriver).getVisit({ visitId, subjectId: session.subject }),
    (error: unknown) => error instanceof AttentionError && error.code === "PERSISTENCE_UNAVAILABLE",
  );
  corruptDriver.database.failQueryContaining = "SELECT TOP (@take)";
  await assert.rejects(
    storeFor(corruptDriver).listActive({ subjectId: session.subject, position: null, pageSize: 1 }),
    (error: unknown) => error instanceof AttentionError && error.code === "PERSISTENCE_UNAVAILABLE",
  );
});

test("readiness requires both candidate tables and a live connection", async () => {
  const driver = new FakeSqlDriver();
  const store = storeFor(driver);
  assert.equal(await store.isReady(), true);
  driver.database.failQueryContaining = "ap_atencion_operacion";
  assert.equal(await store.isReady(), false);
  assert.equal(driver.database.closedPools, 1);

  const connectionFailure = new FakeSqlDriver();
  connectionFailure.database.failConnect = true;
  assert.equal(await storeFor(connectionFailure).isReady(), false);
});

test("closes the reception visit on VISIT_CLOSED and excludes it from active visits", async () => {
  const driver = new FakeSqlDriver();
  const store = storeFor(driver);
  await store.submit(submitInput());
  const closing = { ...operation, operationId: "9fdc62ec-35c1-4b79-9a1d-1ed036dff9c5", baseServerVersion: "1", eventType: "VISIT_CLOSED" };
  await store.submit(submitInput({ operation: closing }));
  assert.equal(driver.database.visits.get(visitId)?.status, "closed");
  assert.deepEqual(await store.listActive({ subjectId: session.subject, position: null, pageSize: 10 }), { items: [], hasMore: false });
  await assert.rejects(store.submit(submitInput({ operation: { ...operation, operationId: "afdc62ec-35c1-4b79-9a1d-1ed036dff9c6", baseServerVersion: "2" } })),
    (error: unknown) => error instanceof AttentionError && error.code === "OPERATION_NOT_ADMITTED");
});
