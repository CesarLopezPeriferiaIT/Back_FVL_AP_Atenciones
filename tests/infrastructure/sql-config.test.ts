import assert from "node:assert/strict";
import { test } from "node:test";
import { createSqlAttentionStore } from "../../src/infrastructure/sql/sql-attention-store.js";

test("does not construct an SQL adapter with incomplete institutional settings", () => {
  assert.equal(createSqlAttentionStore({}), null);
  assert.equal(
    createSqlAttentionStore({
      AP_SQL_SERVER: "sql.test.invalid",
      AP_SQL_DATABASE: "ap_test",
      AP_SQL_USER: "test_user",
      AP_SQL_PASSWORD: "test_only",
      AP_SQL_PORT: "not-a-port",
    }),
    null,
  );
});

test("constructs a configured adapter without connecting during module composition", () => {
  assert.ok(createSqlAttentionStore({
    AP_SQL_SERVER: "sql.test.invalid",
    AP_SQL_DATABASE: "ap_test",
    AP_SQL_USER: "test_user",
    AP_SQL_PASSWORD: "test_only",
    AP_SQL_PORT: "1433",
    AP_SQL_ENCRYPT: "true",
  }));
});
