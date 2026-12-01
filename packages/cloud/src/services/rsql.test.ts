import { expect, test } from "bun:test";
import { type RsqlResult, rsqlFailure } from "./rsql";

const failure = (status: number, error: string, message: string): RsqlResult<never> => ({
  ok: false,
  status,
  headers: new Headers(),
  error: { error, message },
});

test("only an explicit existing namespace is idempotent provisioning", () => {
  expect(rsqlFailure(failure(409, "conflict", "namespace already exists"))).toBe("exists");
  expect(rsqlFailure(failure(400, "conflict", "namespace already exists"))).toBeNull();
  expect(rsqlFailure(failure(409, "invalid_request", "namespace already exists"))).toBeNull();
  expect(rsqlFailure(failure(409, "conflict", "UNIQUE constraint failed: records.id"))).toBeNull();
  expect(rsqlFailure({ ok: true, status: 201, headers: new Headers(), data: { name: "created" } })).toBeNull();
});

test("namespace reservations, replaced import targets and checkpoint or drain timeouts are retryable", () => {
  for (const result of [
    failure(409, "conflict", "namespace name is busy; retry shortly"),
    failure(409, "conflict", "namespace was recreated during import; retry the upload"),
    failure(503, "database_busy", "namespace database is busy"),
    failure(408, "sql_timeout", "statement exceeded the namespace query_timeout"),
  ])
    expect(rsqlFailure(result)).toBe("retryable");
});
