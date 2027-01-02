/** Expiring, single-use file from this run. Only Core can redeem it; no bytes or URL. */
declare const __codeFileRef: unique symbol;
export type FileRef = {
  readonly [__codeFileRef]: true;
  readonly id: string;
  readonly name?: string;
  readonly mediaType: string;
  readonly size: number;
};

/** What a script gives piece by piece: a generator, an async generator or a list. The next piece is taken when the last one is stored. */
export type CodePieces<Piece> = Iterable<Piece> | AsyncIterable<Piece>;
/** One CSV row: plain cells by column name. */
export type CodeCsvRow = { readonly [column: string]: string | number | boolean | null | undefined };

/** Bound SDK method; accepted only in AI tools arrays. */
declare const __codeAiTool: unique symbol;
export type CodeAiTool = { readonly [__codeAiTool]: true };

/** Factory-created target identity, never an authorization grant. */
declare const __codeHandle: unique symbol;
export type CodeHandle<Type extends string, Id extends string = string> = {
  readonly [__codeHandle]: Type;
  readonly type: Type;
  readonly id: Id;
};
/** Query data with optional pagination. */
export type CodeQueryResult<Data> = {
  data: Data;
  page?: { hasMore: true; nextCursor: string } | { hasMore: false };
};
/** Visitor identity for presentation and handlers; grants no SDK authority. */
export type CodeUser = {
  id: string;
  /** Cloud login handle, distinct from user ID. */
  username: string;
  groupIds: string[];
  groupNames: string[];
  /** Visitor's account kind; workload accounts cannot visit private pages. */
  kind: "user" | "guest";
  name: string;
};
/** A private page upload. Pass once to http.fetch during this request. */
declare const __codePageUpload: unique symbol;
export type CodePageUpload = { readonly [__codePageUpload]: true; readonly size: number };
/** Request helpers for hosted routes. */
export type CodeRequest = {
  raw: Request;
  /** A binary POST has no text body. The file stays outside the runner. */
  readonly upload?: CodePageUpload;
  /** Code-relative path decoded once per segment, as used to select middleware. */
  readonly path: string;
  readonly method: string;
  param(name: string): string;
  query(name: string): string | undefined;
  json(): Promise<unknown>;
  text(): Promise<string>;
  formData(): Promise<FormData>;
};
/** Authenticated route context. */
export type CodeContext<Variables extends object = {}> = {
  /** Request-local variables from app.use<Variables>(). */
  set<Key extends keyof Variables & string>(key: Key, value: Variables[Key]): void;
  get<Key extends keyof Variables & string>(key: Key): Variables[Key];
  req: CodeRequest;
  user: CodeUser | null;
  /** Resolved visitor preferences; presentation metadata, never authority. */
  readonly locale: string;
  readonly timeZone: string;
  json(value: unknown, status?: number): Response;
  text(value: string, status?: number): Response;
  /** A page with an HTTP status; 5xx counts as a failed run, 4xx as an expected refusal. */
  html(page: CodeHtml, status?: number): CodeHtml;
  redirect(location: string, status?: number): Response;
  /** A file to save, such as a CSV export: Cloud answers it as a download with this name and media type. */
  file(
    body:
      | string
      | Uint8Array
      | ArrayBuffer
      | ReadableStream<string | Uint8Array>
      | AsyncIterable<string | Uint8Array>
      | Iterable<string | Uint8Array>,
    options: { name: string; type?: string },
  ): Response;
};
declare const __codeHtml: unique symbol;
/**
 * A page made with the `html` tag. Return it from a route to show it: Cloud draws it in a sandboxed frame with the
 * kit's styles and plain web links, forms and fetch. A plain string is never a page.
 */
export type CodeHtml = { readonly [__codeHtml]: true };
/** What a value inside `html` may be. Text is escaped; `html`, `raw()` and `inlineJson()` values are inserted as they are. */
export type CodeHtmlValue = string | number | bigint | boolean | null | undefined | CodeHtml | readonly CodeHtmlValue[];
/** HTML with every value escaped. `false`, `null` and `undefined` insert nothing, so a condition can stand in front of a part: `${done && html`<p>Done</p>`}`. */
export declare function html(strings: TemplateStringsArray, ...values: CodeHtmlValue[]): CodeHtml;
/** Inserts text as HTML without escaping. Only for markup the Code wrote itself, never for data. */
export declare function raw(text: string): CodeHtml;
/** A JSON value that is safe inside `<script>`: `<script type="module">const rows = ${inlineJson(rows)};</script>`. */
export declare function inlineJson(value: unknown): CodeHtml;
/** What a route or middleware answers with: a response from `c`, or a page made with `html`. */
export type CodeResponse = Response | CodeHtml;
/** Call once to run the next matching middleware or route handler. */
export type CodeNext = () => Promise<CodeResponse>;
/** Return a response to stop, or call next(); awaiting next() may also return void. */
export type CodeMiddleware<Variables extends object = {}> = (
  c: CodeContext<Variables>,
  next: CodeNext,
) => CodeResponse | void | Promise<CodeResponse | void>;
/** Stable across retries; scheduledAt is null for manual runs. */
export type CodeScheduleContext = { runId: string; scheduledAt: string | null; input: unknown };
export type CodeScheduleHandler = (context: CodeScheduleContext) => void | Promise<void>;
/** Known platform refusals. Applications may add their own stable codes. */
export type KnownCodeErrorCode =
  | "ai_disabled"
  | "ai_input_too_large"
  | "ai_invalid_output"
  | "ai_model_unavailable"
  | "ai_no_model"
  | "chat_busy"
  | "chat_of_shared_agent"
  | "code_access_forbidden"
  | "code_access_removed"
  | "code_activation_draining"
  | "code_admission_refused"
  | "code_ai_budget_limit"
  | "code_ai_budget_reserved"
  | "code_ai_daily_budget_limit"
  | "code_ai_owner_daily_budget_limit"
  | "code_ai_run_required"
  | "code_ai_tool_invalid"
  | "code_ai_tool_not_checked"
  | "code_analysis_failed"
  | "code_answer_lost"
  | "code_approval_required"
  | "code_approval_revoked"
  | "code_bridge_unavailable"
  | "code_bundle_failed"
  | "code_bundle_limit"
  | "code_bundle_mismatch"
  | "code_call_limit"
  | "code_capability_undeclared"
  | "code_chat_call_limit"
  | "code_chat_invalid_value"
  | "code_chat_text_fixed"
  | "code_check_cancelled"
  | "code_check_failed"
  | "code_check_memory_limit"
  | "code_check_output_limit"
  | "code_check_time_limit"
  | "code_checker_unavailable"
  | "code_code_false"
  | "code_cleanup_binding_invalid"
  | "code_cleanup_failed"
  | "code_cleanup_not_deleting"
  | "code_comparison_stale"
  | "code_csrf_required"
  | "code_db_busy"
  | "code_db_full"
  | "code_db_invalid"
  | "code_db_limit"
  | "code_db_owner_full"
  | "code_db_sql"
  | "code_db_temporary"
  | "code_db_timeout"
  | "code_db_unavailable"
  | "code_db_undeclared"
  | "code_detached_sdk_method"
  | "code_disabled"
  | "code_duplicate_on"
  | "code_duplicate_route"
  | "code_duplicate_schedule"
  | "code_dynamic_event"
  | "code_entrypoints_changed"
  | "code_event_backlog_full"
  | "code_event_input"
  | "code_event_owner"
  | "code_event_undeclared"
  | "code_file_invalid"
  | "code_file_limit"
  | "code_file_media_type"
  | "code_file_mismatch"
  | "code_file_observation_failed"
  | "code_file_pieces_closed"
  | "code_file_pieces_invalid"
  | "code_file_size_limit"
  | "code_file_size_mismatch"
  | "code_file_source_refused"
  | "code_file_spent"
  | "code_file_target_refused"
  | "code_file_unavailable"
  | "code_hash_mismatch"
  | "code_http_allow_literal"
  | "code_http_failed"
  | "code_http_forbidden"
  | "code_http_grant_limit"
  | "code_http_input_limit"
  | "code_http_invalid_call"
  | "code_http_origin_dynamic"
  | "code_http_origin_forbidden"
  | "code_http_origin_invalid"
  | "code_http_origin_undeclared"
  | "code_http_path_forbidden"
  | "code_http_redirect_limit"
  | "code_http_result_limit"
  | "code_http_secret_forbidden"
  | "code_http_secret_unavailable"
  | "code_http_timeout"
  | "code_http_upload_redirect"
  | "code_import_elided"
  | "code_import_forbidden"
  | "code_input_limit"
  | "code_invalid_call"
  | "code_invalid_cron"
  | "code_invalid_response"
  | "code_invalid_token"
  | "code_job_busy"
  | "code_job_call_limit"
  | "code_job_cancelled"
  | "code_job_failed"
  | "code_job_not_found"
  | "code_job_output_limit"
  | "code_job_request_limit"
  | "code_job_time_limit"
  | "code_kv_key"
  | "code_kv_limit"
  | "code_kv_value"
  | "code_mandate_mismatch"
  | "code_manifest_invalid"
  | "code_members_only"
  | "code_middleware_next_called_twice"
  | "code_no_entrypoint"
  | "code_not_active"
  | "code_operation_not_found"
  | "code_owner_deleted"
  | "code_owner_read"
  | "code_owner_reports_pending"
  | "code_owner_source_invalid"
  | "code_output_invalid_step"
  | "code_output_invalid_text"
  | "code_html_tag"
  | "code_html_value"
  | "code_page_limit"
  | "code_policy_never"
  | "code_rate_limited"
  | "code_removed_api"
  | "code_request_busy"
  | "code_request_cancelled"
  | "code_request_content_type"
  | "code_request_encoding"
  | "code_request_failed"
  | "code_request_limit"
  | "code_request_method"
  | "code_request_rate_limit"
  | "code_request_size_limit"
  | "code_request_timeout"
  | "code_reserved_sdk"
  | "code_result_exceeds_capability_contract"
  | "code_result_not_storable"
  | "code_result_unknown"
  | "code_route_account_required"
  | "code_route_before_middleware"
  | "code_route_changed"
  | "code_route_not_found"
  | "code_route_unchecked"
  | "code_run_entrypoint"
  | "code_run_gone"
  | "code_run_lease_unavailable"
  | "code_runner_metrics_unavailable"
  | "code_runner_required"
  | "code_runner_unavailable"
  | "code_schedule_delete_failed"
  | "code_schedule_sync_failed"
  | "code_scheduling_recovery_failed"
  | "code_sdk_bridge_unbound"
  | "code_sdk_duplicate_route"
  | "code_sdk_duplicate_schedule_name"
  | "code_sdk_idempotency_not_allowed"
  | "code_sdk_idempotency_required"
  | "code_sdk_invalid_bridge"
  | "code_sdk_invalid_handle"
  | "code_sdk_invalid_id"
  | "code_sdk_invalid_idempotency_key"
  | "code_sdk_invalid_input"
  | "code_sdk_invalid_middleware"
  | "code_sdk_invalid_route"
  | "code_sdk_invalid_route_title"
  | "code_sdk_invalid_schedule"
  | "code_sdk_invalid_schedule_name"
  | "code_sdk_invalid_schedule_title"
  | "code_sdk_invalid_secret_name"
  | "code_sdk_missing_entrypoint"
  | "code_sdk_readonly_secrets"
  | "code_sends_not_yet"
  | "code_sign_in_required"
  | "code_source_limit"
  | "code_source_path"
  | "code_static_event"
  | "code_static_middleware"
  | "code_static_route"
  | "code_static_schedule"
  | "code_static_title"
  | "code_stream_forbidden"
  | "code_test_ambiguous_mock"
  | "code_test_cancelled"
  | "code_test_case_limit"
  | "code_test_check_failed"
  | "code_test_checker_unavailable"
  | "code_test_fixture_path"
  | "code_test_invalid_call"
  | "code_test_invalid_fixture"
  | "code_test_invalid_idempotency"
  | "code_test_invalid_input"
  | "code_test_invalid_refs"
  | "code_test_missing_mock"
  | "code_test_mock_exhausted"
  | "code_test_output_limit"
  | "code_test_request_limit"
  | "code_test_runner_unavailable"
  | "code_type_suppression"
  | "code_typecheck_failed"
  | "code_unattended_forbidden"
  | "code_unavailable"
  | "code_unresolved_call"
  | "code_unresolved_ref"
  | "code_version_conflict"
  | "code_version_explanation"
  | "code_version_mismatch"
  | "code_version_stale"
  | "code_version_unavailable"
  | "code_wall_clock_limit"
  | "decision_images_not_supported"
  | "decision_input_invalid"
  | "decision_input_too_large"
  | "decision_model_unavailable"
  | "decision_not_configured"
  | "model_policy_mismatch"
  | "provider_aborted"
  | "provider_error"
  | "provider_stopped"
  | "quota_conflict"
  | "quota_exceeded"
  | "quota_exhausted"
  | "quota_usage_unknown"
  | "runner_lease_lost";
/** Known codes plus application-defined codes. */
export type CodeErrorCode = KnownCodeErrorCode | (string & {});
/** SDK refusal. Lowercase snake_case codes; status distinguishes forbidden/missing targets. */
export declare class CodeError extends Error {
  readonly code: CodeErrorCode;
  readonly status: number;
  readonly details: unknown;
  constructor(code: CodeErrorCode, status?: number, message?: string, details?: unknown);
}

/** Valueless header placeholder; Core substitutes only at approved destinations. */
declare const __codeSecret: unique symbol;
export type CodeSecret = string & { readonly [__codeSecret]: true };
/** Bounded HTTPS result. Base64 bytes; UTF-8 text/json after Core redacts echoed credentials. */
export type CodeHttpResult = {
  status: number;
  headers: Record<string, string>;
  bodyBase64: string;
  text(): Promise<string>;
  json(): Promise<unknown>;
};
export type CodeHttp = {
  /** Literal exact HTTPS origins for dynamic URLs/redirects; grants no runtime authority. */
  allow(origins: readonly string[]): void;
  fetch(
    url: string,
    options?: {
      method?: "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS";
      headers?: Record<string, string>;
      body?: string;
      /** Forward the current page upload with POST or PUT to an approved endpoint. No redirects. */
      upload?: CodePageUpload;
    },
  ): Promise<CodeHttpResult>;
};

/** Bound SQLite scalars; never interpolate into SQL. */
export type CodeDatabaseValue = string | number | boolean | null;
export type CodeDatabaseStatement = { sql: string; params?: readonly CodeDatabaseValue[] };
/** This Code's persistent database, shared across versions. */
export type CodeDatabase = {
  query<Row = Record<string, CodeDatabaseValue>>(sql: string, params?: readonly CodeDatabaseValue[]): Promise<Row[]>;
  exec(sql: string, params?: readonly CodeDatabaseValue[]): Promise<{ changes: number }>;
  batch(statements: readonly CodeDatabaseStatement[]): Promise<{ changes: number }[]>;
};

/** JSON state in this Code's database. Generic reads do not validate values. */
export type CodeKv = {
  get<T = unknown>(key: string): Promise<T | undefined>;
  set(key: string, value: CodeJsonValue): Promise<void>;
  delete(key: string): Promise<void>;
  /** UTF-8 byte order; after = last key returned. Default/max limit: 85. */
  list(prefix?: string, options?: { limit?: number; after?: string }): Promise<string[]>;
};
export type CodeJsonValue = string | number | boolean | null | CodeJsonValue[] | { [key: string]: CodeJsonValue };

/** boolean aliases the historical noul spelling. */
export type CodeDecisionQuestion =
  | { type: "noul" | "boolean"; instructions: unknown; criteria?: { true?: unknown; false?: unknown } }
  | { type: "choice"; instructions: unknown; criteria: Record<string, unknown> }
  | { type: "score"; instructions: unknown; criteria: readonly unknown[] };
/** input aliases state; state takes precedence. */
export type CodeDecisionInput<Input> = Omit<Input, "state" | "questions"> &
  ({ state: unknown; input?: unknown } | { input: unknown; state?: unknown }) & { questions: Record<string, CodeDecisionQuestion> };
export type CodeDecisionAnswer<Question, Answer> = Question extends { type: "boolean" | "noul" }
  ? Extract<Answer, { type: "noul" }> & { confidence: number }
  : Question extends { type: "choice"; criteria: infer Criteria }
    ? Omit<Extract<Answer, { type: "choice" }>, "choice"> & { choice: keyof Criteria & string }
    : Question extends { type: "score" }
      ? Extract<Answer, { type: "score" }>
      : Answer;
export type CodeDecisionData<Input, Data extends { answers: Record<string, unknown> }> = Omit<Data, "answers"> & {
  answers: Input extends { questions: infer Questions }
    ? {
        [Key in keyof Questions]: CodeDecisionAnswer<Questions[Key], Data["answers"][string]>;
      }
    : Data["answers"];
};
/** Broad required lists cannot prove which fields are present. */
type CodeJsonRequiredKeys<Schema> = Schema extends { required: readonly (infer Required)[] }
  ? string extends Required
    ? never
    : Required
  : never;
/** Validated result of the supported JSON output schema. */
export type CodeJsonOutput<Schema> = Schema extends { enum: readonly (infer Value)[] }
  ? Value
  : Schema extends { type: "string" }
    ? string
    : Schema extends { type: "number" | "integer" }
      ? number
      : Schema extends { type: "boolean" }
        ? boolean
        : Schema extends { type: "array"; items: infer Item }
          ? CodeJsonOutput<Item>[]
          : Schema extends { type: "object"; properties: infer Properties }
            ? {
                [Key in keyof Properties as Key extends CodeJsonRequiredKeys<Schema> ? Key : never]: CodeJsonOutput<Properties[Key]>;
              } & {
                [Key in keyof Properties as Key extends CodeJsonRequiredKeys<Schema> ? never : Key]?: CodeJsonOutput<Properties[Key]>;
              }
            : unknown;
export type CodeGenerationOutput<Input> = Input extends { output: infer Output }
  ? Output extends { type: "text" }
    ? string
    : Output extends { type: "json"; schema: infer Schema }
      ? CodeJsonOutput<Schema>
      : unknown
  : unknown;

/** Run-local step; first terminal result wins. */
export type CodeLogStep = {
  start(): void;
  succeed(message?: string): void;
  fail(reason: string): void;
  skip(reason: string): void;
};
export type CodeLogStepOptions = { icon?: string; description?: string };
/** Structured output for Code managers only. */
export type CodeLogger = {
  info(text: string): void;
  warn(text: string): void;
  error(text: string): void;
  step(label: string, options?: CodeLogStepOptions): CodeLogStep;
  step(options: CodeLogStepOptions & { label: string }): CodeLogStep;
};
