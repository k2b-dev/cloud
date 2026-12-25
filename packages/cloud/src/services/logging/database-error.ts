/**
 * The one place that decides what an operator may read of a database error. The logger, traces, failed jobs, request
 * logs and the process console all use it. A text that a person or an API client reads does not come from here.
 *
 * Postgres names the code, the table, the column and the constraint in fields of their own. Its other fields quote
 * data: `detail` holds the whole refused row, `where` the parameters, `hint` and often the message a value. Those
 * fields are never read here, and the message is kept only for the codes and routines below.
 *
 * Keep this file free of imports: `start.ts` loads it before any application module.
 */

export type DatabaseErrorFacts = {
  /** What went wrong: the original message when it quotes no value, else the name of the Postgres condition. */
  message: string;
  /** SQLSTATE, or the code of the database client when Postgres did not answer. */
  code: string;
  severity?: string;
  schema?: string;
  table?: string;
  column?: string;
  constraint?: string;
  routine?: string;
};

/**
 * Codes with not a single message that quotes a value: every message that the source of PostgreSQL 18.1 has under them,
 * with `contrib`, names only tables, columns, constraints, types, commands, roles or limits. One code covers many
 * messages, so read them all before you add one, and leave it out when in doubt. A replaced message costs little,
 * because the code and the condition stay.
 */
const VALUE_FREE_CODES = new Set([
  // "value too long for type character varying(5)", "division by zero"
  ...["22001", "22012"],
  // Not null, foreign key, unique, check and exclusion constraints
  ...["23502", "23503", "23505", "23514", "23P01"],
  // Read-only, missing, failed and timed-out transactions
  ...["25006", "25P01", "25P02", "25P03", "25P04"],
  // Serialization failure and deadlock
  ...["40001", "40P01"],
  // Too many connections, statement too deep
  ...["53300", "54001"],
  // Shut down, crashed, starting up, idle for too long
  ...["57P01", "57P02", "57P03", "57P05"],
]);

/**
 * Codes under which some messages quote a value and others do not. The message stays when one of these parts of
 * Postgres wrote it. `'…'::regclass` also reports a missing table, and `to_tsquery('…')` also reports a limit.
 */
const VALUE_FREE_ROUTINES: Record<string, ReadonlySet<string>> = {
  // Permission denied for a table or column, row-level security
  "42501": new Set(["aclcheck_error", "aclcheck_error_col", "ExecWithCheckOptions"]),
  // A column or table that the SQL text names
  "42703": new Set(["errorMissingColumn", "checkInsertTargets", "transformUpdateTargetList"]),
  "42P01": new Set(["parserOpenTable"]),
  // Row or index entry over a limit
  "54000": new Set(["index_form_tuple_context", "_bt_check_third_page", "RelationGetBufferForTuple"]),
  // Lock timeout, `NOWAIT` on a row
  "55P03": new Set(["ProcessInterrupts", "heap_lock_tuple", "heap_acquire_tuplock", "heapam_tuple_lock"]),
  // Statement timeout, canceled by a person
  "57014": new Set(["ProcessInterrupts"]),
};

/** `RAISE EXCEPTION` in a trigger or function writes any text under any code. */
const RAISED = "exec_stmt_raise";

/** Bun's own codes for a connection that failed, closed or timed out. */
const LOST_CONNECTION = /^ERR_POSTGRES_(?:CONNECTION|IDLE|LIFETIME)_[A-Z_]+$/;

/** Names from the Postgres manual, "PostgreSQL Error Codes". */
const CONDITIONS: Record<string, string> = {
  "08000": "connection_exception",
  "08001": "sqlclient_unable_to_establish_sqlconnection",
  "08003": "connection_does_not_exist",
  "08004": "sqlserver_rejected_establishment_of_sqlconnection",
  "08006": "connection_failure",
  "08P01": "protocol_violation",
  "0A000": "feature_not_supported",
  "21000": "cardinality_violation",
  "22000": "data_exception",
  "22001": "string_data_right_truncation",
  "22003": "numeric_value_out_of_range",
  "22007": "invalid_datetime_format",
  "22008": "datetime_field_overflow",
  "22012": "division_by_zero",
  "22021": "character_not_in_repertoire",
  "22023": "invalid_parameter_value",
  "22025": "invalid_escape_sequence",
  "2201B": "invalid_regular_expression",
  "2202E": "array_subscript_error",
  "22030": "duplicate_json_object_key_value",
  "22032": "invalid_json_text",
  "22P02": "invalid_text_representation",
  "22P03": "invalid_binary_representation",
  "22P05": "untranslatable_character",
  "23000": "integrity_constraint_violation",
  "23502": "not_null_violation",
  "23503": "foreign_key_violation",
  "23505": "unique_violation",
  "23514": "check_violation",
  "23P01": "exclusion_violation",
  "26000": "invalid_sql_statement_name",
  "28000": "invalid_authorization_specification",
  "28P01": "invalid_password",
  "2BP01": "dependent_objects_still_exist",
  "3D000": "invalid_catalog_name",
  "3F000": "invalid_schema_name",
  "40001": "serialization_failure",
  "40P01": "deadlock_detected",
  "42501": "insufficient_privilege",
  "42601": "syntax_error",
  "42602": "invalid_name",
  "42622": "name_too_long",
  "42701": "duplicate_column",
  "42702": "ambiguous_column",
  "42703": "undefined_column",
  "42704": "undefined_object",
  "42710": "duplicate_object",
  "42725": "ambiguous_function",
  "42803": "grouping_error",
  "42804": "datatype_mismatch",
  "42809": "wrong_object_type",
  "42846": "cannot_coerce",
  "42883": "undefined_function",
  "42P01": "undefined_table",
  "42P02": "undefined_parameter",
  "42P05": "duplicate_prepared_statement",
  "42P06": "duplicate_schema",
  "42P07": "duplicate_table",
  "42P08": "ambiguous_parameter",
  "42P10": "invalid_column_reference",
  "42P18": "indeterminate_datatype",
  "53000": "insufficient_resources",
  "53100": "disk_full",
  "53200": "out_of_memory",
  "54000": "program_limit_exceeded",
  "55000": "object_not_in_prerequisite_state",
  "55006": "object_in_use",
  "55P03": "lock_not_available",
  "57014": "query_canceled",
  "57P04": "database_dropped",
  "58000": "system_error",
  "58030": "io_error",
  P0001: "raise_exception",
  P0002: "no_data_found",
  P0003: "too_many_rows",
  P0004: "assert_failure",
  XX000: "internal_error",
  XX001: "data_corrupted",
  XX002: "index_corrupted",
};

type PostgresFields = { [field in "code" | "errno" | "severity" | "schema" | "table" | "column" | "constraint" | "routine"]?: unknown };

const SQLSTATE = /^[0-9A-Z]{5}$/;

const sqlState = (fields: PostgresFields): string | undefined =>
  [fields.errno, fields.code].find((code): code is string => typeof code === "string" && SQLSTATE.test(code));

/** Bun names its error class `PostgresError`; a copy from another realm or driver still carries code and severity. */
const isDatabaseError = (error: Error & PostgresFields): boolean =>
  error.name === "PostgresError" || (typeof error.severity === "string" && sqlState(error) !== undefined);

/** The database error in `error`, its causes, or the errors it collects, however deep. */
const findDatabaseError = (error: unknown): (Error & PostgresFields) | undefined => {
  const seen = new Set<unknown>();
  const open = [error];
  for (let current = open.shift(); current !== undefined; current = open.shift()) {
    if (!(current instanceof Error) || seen.has(current)) continue;
    seen.add(current);
    if (isDatabaseError(current)) return current;
    // `undefined` would end the loop before the errors behind it.
    if (current.cause !== undefined) open.push(current.cause);
    if (current instanceof AggregateError) open.push(...current.errors.filter((inner: unknown) => inner !== undefined));
  }
  return undefined;
};

/** What may be shown of the database error behind `error`; null when there is none. */
export const databaseErrorFacts = (error: unknown): DatabaseErrorFacts | null => {
  const found = findDatabaseError(error);
  if (!found) return null;
  const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);
  const code = sqlState(found) ?? text(found.code) ?? "unknown";
  const routine = text(found.routine);
  const valueFree =
    routine !== RAISED &&
    (VALUE_FREE_CODES.has(code) || LOST_CONNECTION.test(code) || (routine && VALUE_FREE_ROUTINES[code]?.has(routine)));
  const facts = {
    // The message of Postgres, not of an error around it: a wrapper may have copied any value into its own text.
    message: valueFree ? found.message : (CONDITIONS[code] ?? "database_error"),
    code,
    severity: text(found.severity),
    schema: text(found.schema),
    table: text(found.table),
    column: text(found.column),
    constraint: text(found.constraint),
    routine,
  };
  return Object.fromEntries(Object.entries(facts).filter(([, value]) => value !== undefined)) as DatabaseErrorFacts;
};

/**
 * One line about a failure for an operator, such as the reason in a dead letter. For a database error it names the code,
 * the table, the column and the constraint, and quotes no value of the row; any other error keeps its message.
 */
export const errorText = (error: unknown): string => {
  const facts = databaseErrorFacts(error);
  if (!facts) return error instanceof Error ? error.message : String(error);
  const table = facts.table && (facts.schema ? `${facts.schema}.${facts.table}` : facts.table);
  const where = [
    facts.code,
    ...(table ? [`table ${table}`] : []),
    ...(facts.column ? [`column ${facts.column}`] : []),
    ...(facts.constraint ? [`constraint ${facts.constraint}`] : []),
  ];
  return `${facts.message} (${where.join(", ")})`;
};

/**
 * `{ error }` for a log entry when the database refused something, and nothing for every other failure. It belongs beside
 * a text that people read, or in an entry that otherwise keeps to its own code, such as one about an answer of a mail
 * server that can name recipients.
 */
export const databaseFailure = (error: unknown): { error: unknown } | undefined => (databaseErrorFacts(error) ? { error } : undefined);

/** The error itself, or for a database error one that carries only `errorText()` and the place where it was thrown. */
export const withoutDatabaseValues = (error: unknown): unknown => {
  if (!(error instanceof Error) || !databaseErrorFacts(error)) return error;
  const safe = new Error(errorText(error));
  safe.name = error.name;
  // The stack starts with the message. Frames follow its last mention; without one, nothing separates them from it.
  const end = error.message && error.stack ? error.stack.lastIndexOf(error.message) : -1;
  const frames = end < 0 ? "" : (error.stack?.slice(end + error.message.length) ?? "");
  safe.stack = `${safe.name}: ${safe.message}${frames}`;
  return safe;
};

/** The stack of an error for a log, with `errorText()` in place of the message of a database error. */
export const errorStack = (error: unknown): string | undefined => {
  const safe = withoutDatabaseValues(error);
  return safe instanceof Error ? safe.stack : undefined;
};

const withoutValues = (argument: unknown): unknown => {
  if (argument instanceof Error) return withoutDatabaseValues(argument);
  if (typeof argument !== "object" || argument === null || Object.getPrototypeOf(argument) !== Object.prototype) return argument;
  const entries = Object.entries(argument);
  if (!entries.some(([, value]) => value instanceof Error)) return argument;
  return Object.fromEntries(entries.map(([key, value]) => [key, withoutDatabaseValues(value)]));
};

let guarded = false;

/**
 * Database errors that this process passes to `console.debug`, `info`, `log`, `warn` or `error` lose their values. That
 * covers a route without an error handler, because Hono prints its error with `console.error`.
 *
 * It does not cover what Bun prints by itself, with every field of the error: in development mode an error that ends a
 * streamed answer, and in every mode an error thrown outside a promise, such as in a timer, that ends the process. An
 * error inside a printed array or deeper than one level inside an object, other console functions, and other threads
 * and processes keep their values as well.
 */
export const guardConsole = (): void => {
  if (guarded) return;
  guarded = true;
  for (const level of ["debug", "info", "log", "warn", "error"] as const) {
    const print = console[level].bind(console);
    console[level] = (...values: unknown[]) => print(...values.map(withoutValues));
  }
};

/**
 * Bun prints a rejected promise that nobody handles with every field of the error, past the console. This prints it
 * through the console instead. As before, the process goes on, and ends with an error code. Only `startPlatform()`
 * may call it, because a test run must fail on such a promise.
 */
export const printForgottenRejections = (): void => {
  process.on("unhandledRejection", (reason) => {
    console.error(reason);
    process.exitCode = 1;
  });
};
