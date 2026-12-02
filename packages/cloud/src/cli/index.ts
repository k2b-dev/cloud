import type { Hono } from "hono";
import type { hc } from "hono/client";

export type CloudCliOutputMode = "text" | "json" | "jsonl";

export type CloudCliFlagValue = string | boolean | string[];

export type CloudCliFlags = Record<string, CloudCliFlagValue>;

export type CloudCliOptions = {
  profile: string;
  server: string;
  token: string;
  output: CloudCliOutputMode;
  /** Host reports CI so modules can refuse interactive authority changes. Never grants server permission. */
  ci?: boolean;
  /** Explicit request locale selected by the CLI entry point. */
  locale?: string;
};

export type CloudApiClient<TApi extends Hono<any, any, any>> = ReturnType<typeof hc<TApi>>;

export type CloudCliTableColumn<TRow> = {
  key: keyof TRow | string;
  label?: string;
  value?: (row: TRow) => string | number | boolean | null | undefined;
};

export type CloudCliContext = {
  args: string[];
  flags: CloudCliFlags;
  options: CloudCliOptions;
  getDefault: (key: string) => Promise<string | undefined>;
  setDefault: (key: string, value: string | undefined) => Promise<void>;
  createApiClient: <TApi extends Hono<any, any, any>>(basePath: string) => CloudApiClient<TApi>;
  fetch: (path: string, init?: RequestInit) => Promise<Response>;
  readJson: <T>(response: Pick<Response, "json" | "text" | "ok" | "status" | "statusText">) => Promise<T>;
  print: (value?: string) => void;
  /** Whether `print` may carry ANSI colour. Absent means plain text. */
  color?: boolean;
  /** Write a stdout chunk without adding a newline. */
  /** Resolves once the value is flushed; await it when writing large output. */
  write: (value: string) => Promise<void>;
  /** Print one informational or progress line to stderr. */
  error: (value: string) => void;
  json: (value: unknown) => void;
  /** Print one compact JSON value followed by a newline. */
  jsonLine: (value: unknown) => void;
  table: <TRow extends Record<string, unknown>>(rows: TRow[], columns: CloudCliTableColumn<TRow>[]) => void;
  /**
   * The host's local profile store, when it has one. A command that provisions
   * a machine credential hands the secret here instead of printing it; the host
   * stores it like a refresh token. Absent in hosts without profiles.
   */
  profiles?: {
    saveClientCredentials: (input: CloudCliClientCredentialsProfile) => Promise<void>;
  };
  /**
   * Open an `http:` or `https:` URL in the user's browser, when the host can.
   * Resolves `false` when nothing was opened, so the command still prints the
   * link. Absent in hosts without a local browser.
   */
  openUrl?: (url: string) => Promise<boolean>;
  /**
   * Ask the person one yes/no question and resolve their answer; anything but yes is no. Absent without an
   * interactive terminal or with structured output, so a command never waits for an answer nobody can give.
   */
  confirm?: (question: string) => Promise<boolean>;
  /**
   * Read the profile's credentials again, so a long-running command such as
   * `cld acp` uses a `cld login` that happened after it started. Updates
   * `options.token` and every later `fetch()`. Rejects when the profile cannot
   * sign in. Missing, expired or rejected credentials carry
   * `CloudCliAuthRequiredError`; other failures do not establish sign-out.
   * Absent in hosts without profiles.
   */
  reloadCredentials?: () => Promise<void>;
};

/** A profile that signs in with the OAuth client-credentials grant. */
export type CloudCliClientCredentialsProfile = {
  /** Profile name in the host's config. */
  name: string;
  /** Cloud origin the credentials belong to. */
  server: string;
  clientId: string;
  clientSecret: string;
  /** Space-separated scopes the client is allowed to request. */
  scope: string;
  /** Keep the secret in fd0 under this name instead of the config file. */
  fd0?: { name: string; scope?: string };
};

export type CloudCliModule = {
  name: string;
  summary: string;
  /**
   * `cld <alias> …` runs `cld <name> …`. Names match CLOUD_CLI_MODULE_NAME;
   * cld uses them only when exactly one installed module claims them and no built-in or module has that name.
   */
  alias?: string;
  /**
   * Top-level names mapped to space-separated command paths relative to this module, never preset flags or args.
   * Names match CLOUD_CLI_MODULE_NAME; cld uses them only when exactly one installed module claims them and no built-in or module has that name.
   */
  shortcuts?: Readonly<Record<string, string>>;
  booleanFlags?: readonly string[];
  requiresCloud?: boolean;
  requiresCloudFor?: (args: string[], flags: CloudCliFlags) => boolean;
  /** Render module help in the request locale; command syntax stays unchanged. */
  help?: (locale?: string) => string;
  run: (context: CloudCliContext) => Promise<number | void> | number | void;
};

export * from "./access";
export * from "./address";
export { createAppAccessCommands } from "./app-access";
export * from "./auth";
export * from "./commands";
export * from "./locale";
export * from "./maintenance";
export * from "./output";
export * from "./plugin";
export * from "./resource-links";
