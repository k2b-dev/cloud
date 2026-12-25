import { expect, test } from "bun:test";
import { databaseErrorFacts, databaseFailure, errorStack, errorText, withoutDatabaseValues } from "./database-error";
import { redactMetadata } from "./redaction";

const SECRET = "Größe Jürgen";

/** A copy of what Bun throws: the fields are enumerable own properties, and `errno` holds the SQLSTATE. */
const postgresError = (errno: string, message: string, fields: Record<string, unknown> = {}): Error =>
  Object.assign(new Error(message), {
    name: "PostgresError",
    code: "ERR_POSTGRES_SERVER_ERROR",
    errno,
    severity: "ERROR",
    detail: `Failing row contains (2, ${SECRET}).`,
    where: `unnamed portal parameter $1 = '${SECRET}'`,
    hint: `Perhaps you meant "${SECRET}".`,
    ...fields,
  });

// Messages that PostgreSQL 18 answered to a real statement.
const kept: [errno: string, message: string, routine: string][] = [
  ["22001", "value too long for type character varying(5)", "varchar"],
  ["22012", "division by zero", "int4div"],
  ["23502", 'null value in column "name" of relation "people" violates not-null constraint', "ExecConstraints"],
  ["23503", 'insert or update on table "people" violates foreign key constraint "people_boss_fk"', "ri_ReportViolation"],
  ["23505", 'duplicate key value violates unique constraint "people_email_key"', "_bt_check_unique"],
  ["23514", 'new row for relation "people" violates check constraint "people_age_check"', "ExecConstraints"],
  ["23P01", 'conflicting key value violates exclusion constraint "people_during_excl"', "check_exclusion_or_unique_constraint"],
  ["42703", 'column "nickname" does not exist', "errorMissingColumn"],
  ["42P01", 'relation "persons" does not exist', "parserOpenTable"],
  ["42501", "permission denied for table people", "aclcheck_error"],
  ["54000", "index row requires 64016 bytes, maximum size is 8191", "index_form_tuple_context"],
  ["55P03", 'could not obtain lock on row in relation "people"', "heap_lock_tuple"],
  ["57014", "canceling statement due to statement timeout", "ProcessInterrupts"],
];

test.each(kept)("keeps the message of %s, which quotes no value: %s", (errno, message, routine) => {
  expect(databaseErrorFacts(postgresError(errno, message, { routine }))).toEqual({ message, code: errno, severity: "ERROR", routine });
});

const replaced: [errno: string, message: string, routine: string, condition: string][] = [
  ["22003", 'value "99999999999999" is out of range for type integer', "pg_strtoint32_safe", "numeric_value_out_of_range"],
  ["22007", `invalid input syntax for type date: "${SECRET}"`, "DateTimeParseError", "invalid_datetime_format"],
  ["22008", 'date/time field value out of range: "2026-13-45"', "DateTimeParseError", "datetime_field_overflow"],
  ["22021", 'invalid byte sequence for encoding "UTF8": 0x00', "report_invalid_encoding_int", "character_not_in_repertoire"],
  ["22023", `time zone "${SECRET}" not recognized`, "DecodeTimezoneName", "invalid_parameter_value"],
  ["22P02", `invalid input syntax for type uuid: "${SECRET}"`, "string_to_uuid", "invalid_text_representation"],
  ["22P02", `invalid input value for enum mood: "${SECRET}"`, "enum_in", "invalid_text_representation"],
  ["22P02", `malformed array literal: "${SECRET}"`, "array_in", "invalid_text_representation"],
  ["3D000", `database "${SECRET}" does not exist`, "InitPostgres", "invalid_catalog_name"],
  ["42601", `syntax error at or near "'${SECRET}'"`, "scanner_yyerror", "syntax_error"],
  ["42601", `syntax error in tsquery: "${SECRET}"`, "makepol", "syntax_error"],
  ["42703", `column "${SECRET}" does not exist`, "convert_column_name", "undefined_column"],
  ["42P01", `relation "${SECRET}" does not exist`, "RangeVarGetRelidExtended", "undefined_table"],
  // One code covers messages of many parts of Postgres, and some of them quote a value.
  ["54000", `word is too long in tsquery: "${SECRET}"`, "pushValue", "program_limit_exceeded"],
  ["57014", `COPY from stdin failed: ${SECRET}`, "CopyGetData", "query_canceled"],
  ["42501", `permission denied to set role "${SECRET}"`, "check_role", "insufficient_privilege"],
  ["55P03", `could not obtain lock on relation "${SECRET}"`, "RangeVarGetRelidExtended", "lock_not_available"],
  ["26000", `prepared statement "${SECRET}" does not exist`, "FetchPreparedStatement", "invalid_sql_statement_name"],
  ["08P01", `no such user: ${SECRET}`, "", "protocol_violation"],
  // A trigger writes any text under any code.
  ["P0001", `The name ${SECRET} is taken`, "exec_stmt_raise", "raise_exception"],
  ["23514", `The name ${SECRET} is taken`, "exec_stmt_raise", "check_violation"],
  ["40001", `Busy with ${SECRET}`, "exec_stmt_raise", "serialization_failure"],
  // Nobody has read the messages of a code that is on no list.
  ["72000", `snapshot of ${SECRET} too old`, "GetOldSnapshot", "database_error"],
];

test.each(replaced)("replaces the message of %s, which can quote a value: %s", (errno, message, routine, condition) => {
  expect(databaseErrorFacts(postgresError(errno, message, { routine }))).toEqual({
    message: condition,
    code: errno,
    severity: "ERROR",
    ...(routine ? { routine } : {}),
  });
});

const refused = () =>
  postgresError("22P02", `invalid input syntax for type uuid: "${SECRET}"`, {
    schema: "contacts",
    table: "people",
    column: "id",
    constraint: "people_id_check",
    routine: "string_to_uuid",
    file: "uuid.c",
    line: "138",
    position: "8",
  });

test("copies only the fields that name the place", () => {
  expect(databaseErrorFacts(refused())).toEqual({
    message: "invalid_text_representation",
    code: "22P02",
    severity: "ERROR",
    schema: "contacts",
    table: "people",
    column: "id",
    constraint: "people_id_check",
    routine: "string_to_uuid",
  });
  expect(errorText(refused())).toBe("invalid_text_representation (22P02, table contacts.people, column id, constraint people_id_check)");
});

test("finds a database error behind several causes, in a collection, and in a circle", () => {
  const deep = new Error(`Save failed: ${SECRET}`, {
    cause: new Error("Write failed", { cause: new Error(SECRET, { cause: refused() }) }),
  });
  expect(errorText(deep)).toStartWith("invalid_text_representation (22P02");
  expect(errorText(new AggregateError([undefined, new Error("first"), refused()], SECRET))).toStartWith(
    "invalid_text_representation (22P02",
  );

  const circle = new Error("circle");
  circle.cause = circle;
  expect(databaseErrorFacts(circle)).toBeNull();
  // A wrapper may quote a value even when the database error itself does not.
  const wrapped = new Error(`Could not store ${SECRET}`, {
    cause: postgresError("40P01", "deadlock detected", { routine: "DeadLockReport" }),
  });
  expect(errorText(wrapped)).toBe("deadlock detected (40P01)");
});

test("a log entry about another failure gets no error from it", () => {
  const failure = refused();
  expect(databaseFailure(failure)).toEqual({ error: failure });
  expect(databaseFailure(new Error(`550 ${SECRET} is unknown`))).toBeUndefined();
});

test("names a lost connection, which has no SQLSTATE", () => {
  const closed = Object.assign(new Error("Connection closed"), { name: "PostgresError", code: "ERR_POSTGRES_CONNECTION_CLOSED" });
  expect(errorText(closed)).toBe("Connection closed (ERR_POSTGRES_CONNECTION_CLOSED)");
});

test("leaves every other error as it is", () => {
  const missing = Object.assign(new Error("no such file"), { code: "ENOENT", errno: -2 });
  expect(databaseErrorFacts(missing)).toBeNull();
  expect(errorText(missing)).toBe("no such file");
  expect(withoutDatabaseValues(missing)).toBe(missing);
  expect(errorText("stopped")).toBe("stopped");
  // Five capitals look like an SQLSTATE, but Postgres also sends a severity.
  expect(databaseErrorFacts(Object.assign(new Error("again"), { code: "EPIPE" }))).toBeNull();
});

test("a stack keeps its frames and loses the message, however long it is", () => {
  const long = `${"ü".repeat(50_000)}\n    at ${SECRET} (file.ts:1:1)`;
  const stack = errorStack(new Error(`Save failed: ${long}`, { cause: refused() })) ?? "";
  expect(stack).toStartWith("Error: invalid_text_representation (22P02");
  expect(stack).toContain("database-error.test.ts");
  expect(stack).not.toContain("ü");
  expect(stack).not.toContain("Jürgen");
});

test("log metadata holds an error as its message, and a database error as its fields", () => {
  const metadata = redactMetadata({ id: 7, error: new Error("offline"), nested: [{ cause: refused() }] });
  expect(metadata).toMatchObject({ id: 7, error: "offline", nested: [{ cause: { code: "22P02", table: "people" } }] });
  expect(JSON.stringify(metadata)).not.toContain("Jürgen");
});
