import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { packInlinePlugin } from "../test/fixtures/build-plugin";
import { bundleFirstPartyModule, installFirstPartyModules } from "../test/fixtures/first-party";
import { LOGIN_PAGE_CSP } from "./login-page";

type MockServerState = {
  refreshCalls: number;
  clientCredentialCalls?: Array<{ authorization: string | null; scope: string | null }>;
  authorizationCodeCalls?: number;
  revokeCalls: number;
  revokedTokens?: string[];
  meCalls: number;
  failFirstMe?: boolean;
  tokenResponse?: unknown;
  tokenStatus?: number;
  clientCredentialError?: string;
  tokenDelayMs?: number;
  appsCalls?: number;
  appsSearch?: string | null;
  capabilityCatalog?: unknown;
  cliPlugins?: Array<{ name: string; app: string; version: string }>;
  acceptLanguages?: Array<string | null>;
  cookies?: Array<string | null>;
};

const tempDirs: string[] = [];

/** Modules these tests call; a first-party module is a plugin like any other, installed here as a package plugin. */
const MODULES = [
  "account",
  "accounts",
  "admin",
  "apps",
  "assistant",
  "capabilities",
  "grids",
  "mail",
  "notebooks",
  "oauth",
  "pulse",
  "tools",
];

// Build real plugin fixtures before a command's behavior budget starts.
// Each module has its own normal hook deadline; tests still install isolated stores.
for (const name of MODULES)
  beforeAll(async () => {
    await bundleFirstPartyModule(name);
  });

const createTempDir = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), "cld-cli-test-"));
  tempDirs.push(dir);
  await installFirstPartyModules(dir, MODULES);
  return dir;
};

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const testUser = {
  id: "user-id",
  uid: "tester",
  provider: "local",
  profile: "user",
  roles: ["user"],
  givenname: "Test",
  sn: "User",
  displayName: "Test User",
  mail: "test@example.test",
  memberofGroup: [],
  manages: [],
  accountExpires: null,
  lastLoginLocal: null,
  ipa: null,
};

const startMockServer = (state: MockServerState) =>
  Bun.serve({
    port: 0,
    fetch: async (request) => {
      const url = new URL(request.url);
      state.acceptLanguages ??= [];
      state.acceptLanguages.push(request.headers.get("accept-language"));
      state.cookies ??= [];
      state.cookies.push(request.headers.get("cookie"));
      if (url.pathname === "/cli/plugins" && state.cliPlugins) return Response.json({ plugins: state.cliPlugins });
      if (url.pathname === "/oauth/token") {
        if (state.tokenDelayMs) await Bun.sleep(state.tokenDelayMs);
        const body = await request.formData();
        const grantType = body.get("grant_type");
        if (grantType === "client_credentials") {
          if (state.clientCredentialError) return Response.json({ error: state.clientCredentialError }, { status: 400 });
          state.clientCredentialCalls ??= [];
          state.clientCredentialCalls.push({
            authorization: request.headers.get("authorization"),
            scope: body.get("scope") as string | null,
          });
          if (request.headers.get("authorization") !== `Basic ${Buffer.from("agent-client:agent-secret").toString("base64")}`) {
            return Response.json({ error: "invalid_client" }, { status: 401 });
          }
          return Response.json({
            access_token: `agent-access-${state.clientCredentialCalls.length}`,
            token_type: "Bearer",
            expires_in: 3600,
            scope: body.get("scope") ?? "read",
          });
        }
        if (grantType === "authorization_code") {
          state.authorizationCodeCalls = (state.authorizationCodeCalls ?? 0) + 1;
          expect(body.get("code")).toBe("test-code");
          expect(body.get("client_id")).toBe("cloud-cli");
          expect(body.get("redirect_uri")).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
        } else {
          state.refreshCalls += 1;
          expect(grantType).toBe("refresh_token");
          expect(body.get("client_id")).toBe("cloud-cli");
        }
        return Response.json(
          state.tokenResponse ?? {
            access_token: grantType === "authorization_code" ? "login-access" : "new-access",
            token_type: "Bearer",
            expires_in: 3600,
            id_token: null,
            scope: "openid",
            refresh_token: grantType === "authorization_code" ? "login-refresh" : "new-refresh",
          },
          { status: state.tokenStatus ?? 200 },
        );
      }

      if (url.pathname === "/oauth/revoke") {
        state.revokeCalls += 1;
        const body = await request.formData();
        expect(body.get("client_id")).toBe("cloud-cli");
        state.revokedTokens ??= [];
        state.revokedTokens.push(String(body.get("token")));
        return new Response(null, { status: 200 });
      }

      if (url.pathname === "/api/me") {
        state.meCalls += 1;
        if (state.failFirstMe && state.meCalls === 1) {
          return Response.json({ message: "expired" }, { status: 401 });
        }
        return Response.json(testUser);
      }

      if (url.pathname === "/api/apps") {
        state.appsCalls = (state.appsCalls ?? 0) + 1;
        state.appsSearch = url.searchParams.get("search");
        return Response.json({
          items: [
            {
              id: "contacts",
              name: "Contacts",
              description: "Contact books and people.",
              icon: "ti ti-address-book",
              href: "/app/contacts",
            },
          ],
        });
      }

      if (url.pathname === "/api/capabilities/v1/catalog" && state.capabilityCatalog) {
        return Response.json(state.capabilityCatalog);
      }

      return Response.json({ message: "not found" }, { status: 404 });
    },
  });

const startCli = (configPath: string, args: string[], extraEnv: Record<string, string> = {}, preload?: string) =>
  Bun.spawn({
    cmd: [process.execPath, "run", ...(preload ? ["--preload", preload] : []), "apps/cloud/cli/src/index.ts", ...args],
    cwd: process.cwd(),
    env: {
      ...process.env,
      CLD_LOCALE: "",
      LC_ALL: "",
      LC_MESSAGES: "",
      LANG: "C",
      ...extraEnv,
      CLD_CONFIG: configPath,
      XDG_CONFIG_HOME: dirname(configPath),
    },
    stdout: "pipe",
    stderr: "pipe",
  });

const writeConfig = async (path: string, value: unknown): Promise<void> => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
};

const runCli = async (configPath: string, args: string[], extraEnv: Record<string, string> = {}, preload?: string) => {
  const proc = startCli(configPath, args, extraEnv, preload);
  const [exitCode, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  return { exitCode, stdout, stderr };
};

const readUntil = async (stream: ReadableStream<Uint8Array>, marker: string): Promise<string> => {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";

  while (!text.includes(marker)) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }

  reader.releaseLock();
  return text;
};

const readLoginCallbackUrl = async (stream: ReadableStream<Uint8Array>, locale: string): Promise<URL> => {
  const marker = locale === "de" ? "Warte auf den OAuth-Callback." : "Waiting for the OAuth callback.";
  const stdout = await readUntil(stream, marker);
  const printedLoginUrl = stdout.match(/(?:Login URL|Anmelde-URL):\n(?<url>http:\/\/127\.0\.0\.1:\d+\/oauth\/authorize[^\n]+)/)?.groups
    ?.url;
  if (!printedLoginUrl) throw new Error("CLI did not print a login URL.");
  const loginUrl = new URL(printedLoginUrl);
  const redirectUri = loginUrl.searchParams.get("redirect_uri");
  const state = loginUrl.searchParams.get("state");
  if (!redirectUri || !state) throw new Error("Login URL is missing callback parameters.");
  const callbackUrl = new URL(redirectUri);
  callbackUrl.searchParams.set("state", state);
  callbackUrl.searchParams.set("iss", loginUrl.origin);
  return callbackUrl;
};

describe("cloud CLI OAuth session handling", () => {
  test("selects localized human help explicitly without changing command syntax", async () => {
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");

    const [english, german] = await Promise.all([runCli(configPath, ["help"]), runCli(configPath, ["--locale", "de-CH", "help"])]);

    expect(english.exitCode).toBe(0);
    expect(english.stdout).toContain("Usage:");
    expect(german.exitCode).toBe(0);
    expect(german.stdout).toContain("Verwendung:");
    expect(german.stdout).toContain("--jsonl");
    expect(german.stdout).toContain("notebooks ls");
  });

  test("uses CLD_LOCALE only when no explicit locale is present", async () => {
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");

    const [fromEnvironment, explicit] = await Promise.all([
      runCli(configPath, ["help"], { CLD_LOCALE: "de" }),
      runCli(configPath, ["--locale", "en", "help"], { CLD_LOCALE: "de" }),
    ]);

    expect(fromEnvironment.stdout).toContain("Verwendung:");
    expect(explicit.stdout).toContain("Usage:");
  });

  test("uses the POSIX locale for help unless explicitly overridden", async () => {
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");
    const env = { LANG: "de_DE.UTF-8" };
    const [german, explicit, cldOverride, posixOverride] = await Promise.all([
      runCli(configPath, ["help"], env),
      runCli(configPath, ["--locale", "en", "help"], env),
      runCli(configPath, ["help"], { ...env, CLD_LOCALE: "en" }),
      runCli(configPath, ["help"], { ...env, LC_ALL: "C" }),
    ]);
    for (const result of [german, explicit, cldOverride, posixOverride]) expect(result.exitCode, result.stderr).toBe(0);
    expect(german.stdout).toContain("Verwendung:");
    for (const result of [explicit, cldOverride, posixOverride]) expect(result.stdout).toContain("Usage:");
  });

  test("rejects invalid explicit locales rather than using the POSIX locale", async () => {
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");
    for (const result of await Promise.all([
      runCli(configPath, ["--locale", "not_a_locale", "help"], { LANG: "de_DE.UTF-8" }),
      runCli(configPath, ["help"], { CLD_LOCALE: "not_a_locale", LANG: "de_DE.UTF-8" }),
    ])) {
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain('Invalid locale "not_a_locale"');
    }
  });

  test("prints its version without requiring a configured server", async () => {
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");

    const result = await runCli(configPath, ["--version"]);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toMatch(/^cld 0\.0\.0-dev \(unknown\)\n$/);
  });

  test("prints compact JSON errors in JSON Lines mode", async () => {
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");

    const result = await runCli(configPath, ["--locale", "de-CH", "--jsonl", "missing-module"]);

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr.trim().split("\n")).toHaveLength(1);
    expect(JSON.parse(result.stderr)).toEqual({
      error: {
        message:
          'Unknown command "missing-module". If your Cloud serves it, run `cld plugins install missing-module`; `cld plugins list` shows what it serves.',
        exitCode: 1,
      },
    });
  });

  test("localizes text errors without translating their JSON contract", async () => {
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");

    const result = await runCli(configPath, ["--locale", "de-CH", "missing-module"]);

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain('Unbekannter Befehl "missing-module"');
  });

  test("rejects incomplete update versions before contacting a release server", async () => {
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");

    const result = await runCli(configPath, ["update", "--version"]);

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("--version requires a value.");
  });

  test("top-level help lists the installed app modules with their summaries", async () => {
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");

    const result = await runCli(configPath, ["help"]);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("assistant");
    expect(result.stdout).toContain("Chat with the Cloud Assistant");
    expect(result.stdout).toContain("grids");
    expect(result.stdout).toContain("Work with the records of Grids bases");
    expect(result.stdout).toContain("mail");
    expect(result.stdout).toContain("Read, triage, and answer Cloud Mail");
  });

  test("nested module help does not require a configured server", async () => {
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");

    const result = await runCli(configPath, ["notebooks", "access", "grant", "help"]);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("cld notebooks access grant");
    expect(result.stdout).toContain("--permission <value>");
  });

  test("app command groups use domain-specific help summaries", async () => {
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");
    const [accounts, grids, mail, tools] = await Promise.all([
      runCli(configPath, ["accounts", "help"]),
      runCli(configPath, ["grids", "records", "help"]),
      runCli(configPath, ["mail", "admin", "security", "help"]),
      runCli(configPath, ["tools", "help"]),
    ]);

    for (const result of [accounts, grids, mail, tools]) {
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).not.toMatch(/^\s+\S+\s+Commands$/m);
    }
    expect(accounts.stdout).toContain("groups         Create, inspect, and manage groups");
    expect(grids.stdout).toMatch(/records\s+Read, create, change, and finalise records of Grids tables/);
    expect(mail.stdout).toContain("identity       Manage protected sender identities");
    expect(tools.stdout).toContain("password       Generate passwords and estimate password strength");
  });

  test("Pulse access help uses the shared offline access command shape", async () => {
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");

    const result = await runCli(configPath, ["pulse", "access", "grant", "help"]);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("cld pulse access grant");
    expect(result.stdout).toContain("--permission <value>");
  });

  test("lists apps visible to the current profile", async () => {
    const state: MockServerState = { refreshCalls: 0, revokeCalls: 0, meCalls: 0 };
    const server = startMockServer(state);
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");

    try {
      await writeConfig(configPath, {
        currentProfile: "default",
        profiles: { default: { server: `http://127.0.0.1:${server.port}`, token: "cld_test" } },
      });

      const result = await runCli(configPath, ["apps", "list", "--search", "contacts", "--json"]);

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe("");
      expect(state.appsCalls).toBe(1);
      expect(state.appsSearch).toBe("contacts");
      expect(JSON.parse(result.stdout)).toEqual({
        items: [
          {
            id: "contacts",
            name: "Contacts",
            description: "Contact books and people.",
            icon: "ti ti-address-book",
            href: "/app/contacts",
          },
        ],
      });
    } finally {
      server.stop(true);
    }
  });

  test("a refused setting names what is wrong with its value", async () => {
    const refused = "This template does not know {{ MAGIC_LNK }}. It knows: {{ TOKEN }}, {{ MAGIC_LINK }}, {{ APP_NAME }}.";
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === "/api/admin/core/settings/env/catalog") {
          const setting = { key: "mail.magic_link_login", kind: "template", group: "mail", stored: "none" };
          return Response.json({ settings: [{ ...setting, storedValuePresent: false, envBacked: false }] });
        }
        return path === "/api/admin/core/settings" && request.method === "PUT"
          ? Response.json({ message: "Invalid values.", errors: { "mail.magic_link_login": refused } }, { status: 400 })
          : Response.json({ message: "Unexpected request" }, { status: 404 });
      },
    });
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");
    try {
      await writeConfig(configPath, {
        currentProfile: "default",
        profiles: { default: { server: `http://127.0.0.1:${server.port}`, token: "cld_test" } },
      });
      const result = await runCli(configPath, [
        "admin",
        "settings",
        "set",
        "mail.magic_link_login",
        "--value",
        JSON.stringify("{{ MAGIC_LNK }}"),
        "--yes",
      ]);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("400 Invalid values.");
      expect(result.stderr).toContain(`mail.magic_link_login: ${refused}`);
    } finally {
      server.stop(true);
    }
  });

  test("passes OAuth client pagination and search to the bounded admin API", async () => {
    let receivedQuery: URLSearchParams | null = null;
    const client = {
      id: crypto.randomUUID(),
      name: "Codex",
      description: "MCP client",
      clientId: "codex-client",
      redirectUris: ["https://client.example.test/callback"],
      logoutUri: null,
      scopes: ["read"],
      audiences: ["cloud"],
      serviceAccountId: null,
      allowedProfiles: ["user"],
      accessMode: "profiles",
      accessUsers: [],
      accessGroups: [],
      registrationKind: "managed",
      isPublic: true,
      createdAt: new Date().toISOString(),
      createdBy: null,
    };
    const server = Bun.serve({
      port: 0,
      fetch: (request) => {
        const url = new URL(request.url);
        receivedQuery = url.searchParams;
        return Response.json({
          clients: [client],
          pagination: { page: 2, per_page: 3, total: 4, total_pages: 2, has_next: false },
        });
      },
    });
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");

    try {
      await writeConfig(configPath, {
        currentProfile: "default",
        profiles: { default: { server: `http://127.0.0.1:${server.port}`, token: "cld_test" } },
      });

      const result = await runCli(configPath, [
        "oauth",
        "clients",
        "list",
        "--page",
        "2",
        "--per-page",
        "3",
        "--search",
        "codex",
        "--json",
      ]);
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe("");
      expect(Object.fromEntries(receivedQuery!)).toEqual({ page: "2", per_page: "3", search: "codex" });
      expect(JSON.parse(result.stdout)).toEqual([client]);

      const resolved = await runCli(configPath, ["oauth", "clients", "get", "Codex", "--json"]);
      expect(resolved.exitCode).toBe(0);
      expect(JSON.parse(resolved.stdout)).toEqual(client);
      expect(Object.fromEntries(receivedQuery!)).toEqual({ page: "1", per_page: "100", search: "Codex" });
    } finally {
      server.stop(true);
    }
  });

  test("forwards capability protocol headers alongside authentication", async () => {
    const receivedHeaders: Array<{ authorization: string | null; idempotencyKey: string | null }> = [];
    const server = Bun.serve({
      port: 0,
      fetch: (request) => {
        receivedHeaders.push({
          authorization: request.headers.get("authorization"),
          idempotencyKey: request.headers.get("idempotency-key"),
        });
        return Response.json({ data: { ok: true } });
      },
    });
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");

    try {
      await writeConfig(configPath, {
        currentProfile: "default",
        profiles: { default: { server: `http://127.0.0.1:${server.port}`, token: "cld_test" } },
      });

      const result = await runCli(configPath, [
        "--json",
        "capabilities",
        "action",
        "contacts",
        "create",
        "--input",
        '{"bookId":"book-1","label":"Ada"}',
        "--idempotency-key",
        "contact-ada",
      ]);

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe("");
      expect(receivedHeaders).toEqual([{ authorization: "Bearer cld_test", idempotencyKey: "contact-ada" }]);
    } finally {
      server.stop(true);
    }
  });

  test("flushes a capability catalog larger than the stdout pipe buffer", async () => {
    const description = "Capability description ".repeat(35);
    const queries = Array.from({ length: 100 }, (_, index) => ({
      localId: `query${index}`,
      title: `Query ${index}`,
      description,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      dataSchema: { type: "array", items: { type: "string" } },
      schemaHash: "0".repeat(64),
      openWorld: false,
    }));
    const catalog = {
      protocolVersion: 2,
      apps: [
        {
          appId: "large",
          appName: "Large",
          appIcon: "ti ti-box",
          appDescription: "Large capability catalog fixture.",
          manifest: {
            protocolVersion: 2,
            appId: "large",
            manifestHash: "1".repeat(64),
            types: [],
            queries,
            actions: [],
            commands: [],
          },
        },
      ],
      page: { hasMore: false },
    };
    const state: MockServerState = {
      refreshCalls: 0,
      revokeCalls: 0,
      meCalls: 0,
      capabilityCatalog: catalog,
    };
    const server = startMockServer(state);
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");

    try {
      await writeConfig(configPath, {
        currentProfile: "default",
        profiles: { default: { server: `http://127.0.0.1:${server.port}`, token: "cld_test" } },
      });

      const result = await runCli(configPath, ["capabilities", "catalog", "--limit", "1", "--json"]);

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe("");
      expect(new TextEncoder().encode(result.stdout).byteLength).toBeGreaterThan(64 * 1024);
      expect(JSON.parse(result.stdout)).toEqual(catalog);
    } finally {
      server.stop(true);
    }
  });

  test("delivers multi-megabyte JSON to a slow reader before exiting with the command's code", async () => {
    const dir = await createTempDir();
    const pluginDir = join(dir, "package-bulk");
    await packInlinePlugin(
      pluginDir,
      `export default { name: "bulk", summary: "Bulk output", requiresCloud: false, run: (ctx) => {
        ctx.json({ items: Array.from({ length: 20000 }, (_, id) => ({ id, subject: "x".repeat(200) })) });
        return 3;
      } };`,
    );

    const installBulk = await runCli(join(dir, "config.json"), ["plugins", "install", pluginDir, "--yes"], { XDG_CONFIG_HOME: dir });
    expect(installBulk.exitCode, installBulk.stderr).toBe(0);

    const proc = startCli(join(dir, "config.json"), ["plugins", "run", "bulk"], { XDG_CONFIG_HOME: dir });
    const chunks: Uint8Array[] = [];
    for await (const chunk of proc.stdout) {
      chunks.push(chunk);
      await Bun.sleep(2);
    }
    const [exitCode, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
    const stdout = Buffer.concat(chunks).toString("utf8");

    expect(stderr).toBe("");
    expect(exitCode).toBe(3);
    expect(stdout.length).toBeGreaterThan(4 * 1024 * 1024);
    const parsed = JSON.parse(stdout) as { items: { id: number }[] };
    expect(parsed.items).toHaveLength(20000);
    expect(parsed.items.at(-1)?.id).toBe(19999);
  });

  test("login callback returns an HTML completion page and ignores unrelated callbacks", async () => {
    const state: MockServerState = { refreshCalls: 0, authorizationCodeCalls: 0, revokeCalls: 0, meCalls: 0 };
    const server = startMockServer(state);
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");

    try {
      await writeConfig(configPath, {
        currentProfile: "local",
        profiles: {
          local: {
            server: `http://127.0.0.1:${server.port}`,
            oauth: {
              accessToken: "old-access",
              accessTokenExpiresAt: "2000-01-01T00:00:00.000Z",
              refreshToken: "old-refresh",
              scope: "openid",
            },
          },
        },
      });
      const proc = startCli(configPath, ["login", "local", "--server", `http://127.0.0.1:${server.port}`, "--no-open"]);
      const stderrPromise = new Response(proc.stderr).text();
      const stdout = await readUntil(proc.stdout, "Waiting for the OAuth callback.");
      const loginUrlMatch = stdout.match(/Login URL:\n(?<url>http:\/\/127\.0\.0\.1:\d+\/oauth\/authorize[^\n]+)/);
      const printedLoginUrl = loginUrlMatch?.groups?.url;
      expect(printedLoginUrl).toBeString();
      if (!printedLoginUrl) throw new Error("CLI did not print a login URL.");

      const loginUrl = new URL(printedLoginUrl);
      expect(loginUrl.searchParams.get("client_id")).toBe("cloud-cli");
      const redirectUri = loginUrl.searchParams.get("redirect_uri");
      const stateParam = loginUrl.searchParams.get("state");
      expect(redirectUri).toBeString();
      expect(stateParam).toBeString();

      const callbackUrl = new URL(redirectUri!);
      const faviconResponse = await fetch(new URL("/favicon.ico", callbackUrl));
      expect(faviconResponse.status).toBe(404);
      expect(faviconResponse.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      expect(await faviconResponse.text()).toBe("This is not a Cloud CLI login callback.\n");
      callbackUrl.searchParams.set("error", "access_denied");
      callbackUrl.searchParams.set("state", "wrong-state");
      const unrelatedCallback = await fetch(callbackUrl);
      expect(unrelatedCallback.status).toBe(400);
      expect(unrelatedCallback.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(unrelatedCallback.headers.get("content-security-policy")).toBe(LOGIN_PAGE_CSP);
      expect(await unrelatedCallback.text()).toContain("This page does not match your sign-in");

      callbackUrl.searchParams.delete("error");
      callbackUrl.searchParams.set("code", "test-code");
      callbackUrl.searchParams.set("state", stateParam!);
      callbackUrl.searchParams.set("iss", `http://127.0.0.1:${server.port}`);
      // A second valid callback racing the first (a double submit or reload)
      // must not start a second token exchange. It either still gets a page or
      // finds the listener already closed.
      const callbacks = await Promise.allSettled([fetch(callbackUrl), fetch(callbackUrl)]);
      const callbackResponse = callbacks.find((result) => result.status === "fulfilled")?.value;
      if (!callbackResponse) throw new Error("No callback request got a response.");
      const callbackText = await callbackResponse.text();

      expect(callbackResponse.status).toBe(200);
      expect(callbackResponse.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(callbackResponse.headers.get("content-security-policy")).toBe(LOGIN_PAGE_CSP);
      expect(callbackText).toContain("Cloud CLI connected");

      const exitCode = await proc.exited;
      expect(exitCode).toBe(0);
      expect(await stderrPromise).toBe("");
      expect(state.authorizationCodeCalls).toBe(1);
      await expect(fetch(callbackUrl)).rejects.toThrow();
      expect(state.revokedTokens).toEqual(["old-refresh"]);

      const config = JSON.parse(await readFile(configPath, "utf8")) as {
        currentProfile: string;
        profiles: { local: { oauth: { accessToken: string; refreshToken: string } } };
      };
      expect(config.currentProfile).toBe("local");
      expect(config.profiles.local.oauth.accessToken).toBe("login-access");
      expect(config.profiles.local.oauth.refreshToken).toBe("login-refresh");
      expect("clientId" in config.profiles.local.oauth).toBe(false);
    } finally {
      server.stop(true);
    }
  });

  for (const [locale, acceptLanguage, pageLanguage] of [
    ["en", "de-DE,de;q=0.9,en;q=0.8", "de"],
    ["en", "en;q=0.8,de;q=0.9", "de"],
    ["en", "fr", "en"],
    ["de", "fr", "de"],
  ] as const) {
    test(`login page uses ${pageLanguage} for Accept-Language ${acceptLanguage} with CLI locale ${locale}`, async () => {
      const state: MockServerState = { refreshCalls: 0, authorizationCodeCalls: 0, revokeCalls: 0, meCalls: 0 };
      const server = startMockServer(state);
      const dir = await createTempDir();
      const configPath = join(dir, "config.json");

      try {
        const proc = startCli(configPath, [
          "--locale",
          locale,
          "login",
          "local",
          "--server",
          `http://127.0.0.1:${server.port}`,
          "--no-open",
        ]);
        const stderrPromise = new Response(proc.stderr).text();
        const callbackUrl = await readLoginCallbackUrl(proc.stdout, locale);
        const stdoutPromise = proc.stdout.pipeTo(new WritableStream());
        callbackUrl.searchParams.set("code", "test-code");
        const response = await fetch(callbackUrl, { headers: { "Accept-Language": acceptLanguage } });
        const html = await response.text();

        expect(response.status).toBe(200);
        expect(html).toContain(`<html lang="${pageLanguage}">`);
        expect(html).toContain(pageLanguage === "de" ? "Cloud CLI verbunden" : "Cloud CLI connected");
        expect(await proc.exited).toBe(0);
        expect(await stderrPromise).toBe("");
        await stdoutPromise;
        expect(state.authorizationCodeCalls).toBe(1);
      } finally {
        server.stop(true);
      }
    });
  }

  for (const [error, detail, title, status] of [
    ["access_denied", undefined, "Access denied", 200],
    ["server_error", "<img src=x onerror=alert(1)>", "Sign-in failed", 400],
  ] as const) {
    test(`login callback shows ${title} for ${error} and exits unsuccessfully`, async () => {
      const state: MockServerState = { refreshCalls: 0, authorizationCodeCalls: 0, revokeCalls: 0, meCalls: 0 };
      const server = startMockServer(state);
      const dir = await createTempDir();
      const configPath = join(dir, "config.json");

      try {
        const proc = startCli(configPath, ["login", "local", "--server", `http://127.0.0.1:${server.port}`, "--no-open"]);
        const stderrPromise = new Response(proc.stderr).text();
        const callbackUrl = await readLoginCallbackUrl(proc.stdout, "en");
        const stdoutPromise = proc.stdout.pipeTo(new WritableStream());
        callbackUrl.searchParams.set("error", error);
        if (detail) callbackUrl.searchParams.set("error_description", detail);
        const response = await fetch(callbackUrl);
        const html = await response.text();

        expect(response.status).toBe(status);
        expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
        expect(response.headers.get("content-security-policy")).toBe(LOGIN_PAGE_CSP);
        expect(html).toContain(title);
        expect(html).not.toContain("<img");
        if (detail) expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
        else expect(html).not.toContain("<code>");
        expect(await proc.exited).toBe(1);
        expect(await stderrPromise).toContain(error === "access_denied" ? "Sign-in was denied in the browser." : (detail ?? error));
        await stdoutPromise;
        expect(state.authorizationCodeCalls).toBe(0);
      } finally {
        server.stop(true);
      }
    });
  }

  for (const locale of ["en", "de"]) {
    test(`a refused code exchange asks for browser confirmation in ${locale}`, async () => {
      const state: MockServerState = {
        refreshCalls: 0,
        authorizationCodeCalls: 0,
        revokeCalls: 0,
        meCalls: 0,
        tokenResponse: { error: "invalid_grant" },
        tokenStatus: 400,
      };
      const server = startMockServer(state);
      const dir = await createTempDir();
      const configPath = join(dir, "config.json");
      const proc = startCli(configPath, ["--locale", locale, "login", "--server", `http://127.0.0.1:${server.port}`, "--no-open"]);
      try {
        const stderrPromise = new Response(proc.stderr).text();
        const callbackUrl = await readLoginCallbackUrl(proc.stdout, locale);
        const stdoutPromise = proc.stdout.pipeTo(new WritableStream());
        callbackUrl.searchParams.set("code", "test-code");
        expect((await fetch(callbackUrl)).status).toBe(200);
        expect(await proc.exited).toBe(1);
        expect(await stderrPromise).toContain(
          locale === "de"
            ? "Führe `cld login` erneut aus und bestätige die Anmeldung im Browser."
            : "Run `cld login` again and confirm the sign-in in the browser.",
        );
        await stdoutPromise;
        expect(state.authorizationCodeCalls).toBe(1);
        expect(await Bun.file(configPath).exists()).toBe(false);
      } finally {
        proc.kill();
        await proc.exited;
        server.stop(true);
      }
    });
  }

  test("login records served names even when the plugin offer has nothing missing", async () => {
    const state: MockServerState = { refreshCalls: 0, revokeCalls: 0, meCalls: 0, cliPlugins: [] };
    const server = startMockServer(state);
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");
    const origin = `http://127.0.0.1:${server.port}`;
    try {
      const proc = startCli(configPath, ["login", "local", "--server", origin, "--no-open"]);
      const stderrPromise = new Response(proc.stderr).text();
      const stdout = await readUntil(proc.stdout, "Waiting for the OAuth callback.");
      const printedLoginUrl = stdout.match(/Login URL:\n(?<url>http:\/\/127\.0\.0\.1:\d+\/oauth\/authorize[^\n]+)/)?.groups?.url;
      if (!printedLoginUrl) throw new Error("CLI did not print a login URL.");
      const loginUrl = new URL(printedLoginUrl);
      const redirectUri = loginUrl.searchParams.get("redirect_uri");
      const stateParam = loginUrl.searchParams.get("state");
      if (!redirectUri || !stateParam) throw new Error("Login URL is missing callback parameters.");
      const callbackUrl = new URL(redirectUri);
      callbackUrl.searchParams.set("code", "test-code");
      callbackUrl.searchParams.set("state", stateParam);
      callbackUrl.searchParams.set("iss", origin);
      expect((await fetch(callbackUrl)).status).toBe(200);
      expect(await proc.exited, await stderrPromise).toBe(0);
      expect(JSON.parse(await readFile(configPath, "utf8")).profiles.local.servedPlugins).toEqual([]);
    } finally {
      server.stop(true);
    }
  });

  test("rejects overriding the first-party OAuth client", async () => {
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");
    await writeConfig(configPath, {});

    const result = await runCli(configPath, ["login", "--client-id", "custom-client"]);

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("always uses the first-party");
  });

  test("rejects stored OAuth credentials when the effective server changes", async () => {
    let receivedRequests = 0;
    const foreignServer = Bun.serve({
      port: 0,
      fetch: () => {
        receivedRequests += 1;
        return Response.json(testUser);
      },
    });
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");

    try {
      for (const mode of ["fresh", "expired"] as const) {
        await writeConfig(configPath, {
          currentProfile: "default",
          profiles: {
            default: {
              server: "https://cloud.example.test",
              oauth: {
                accessToken: "secret-access",
                accessTokenExpiresAt: mode === "fresh" ? new Date(Date.now() + 3_600_000).toISOString() : "2000-01-01T00:00:00.000Z",
                refreshToken: "secret-refresh",
                scope: "openid",
              },
            },
          },
        });

        const override = `http://127.0.0.1:${foreignServer.port}`;
        const result =
          mode === "fresh"
            ? await runCli(configPath, ["--server", override, "account", "whoami", "--json"])
            : await runCli(configPath, ["account", "whoami", "--json"], { CLD_SERVER: override });
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain("is bound to https://cloud.example.test");
      }
      const profileSet = await runCli(configPath, ["profile", "set", "default", "--server", `http://127.0.0.1:${foreignServer.port}`]);
      expect(profileSet.exitCode).toBe(1);
      const stored = JSON.parse(await readFile(configPath, "utf8")) as { profiles: { default: { server: string } } };
      expect(stored.profiles.default.server).toBe("https://cloud.example.test");
      expect(receivedRequests).toBe(0);
    } finally {
      foreignServer.stop(true);
    }
  }, 15_000);

  test("accepts only pathless HTTP or HTTPS server origins", async () => {
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");
    await writeConfig(configPath, {});

    for (const [index, server] of [
      "ftp://cloud.example.test",
      "https://user:secret@cloud.example.test",
      "https://cloud.example.test/path",
      "https://cloud.example.test?query=yes",
      "https://cloud.example.test#fragment",
    ].entries()) {
      const result = await runCli(configPath, ["profile", "set", `invalid-${index}`, "--server", server, "--token", "token"]);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("HTTP(S) origin");
    }
  }, 30_000);

  test("allows plaintext Cloud servers only on exact loopback hosts", async () => {
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");
    await writeConfig(configPath, {});

    for (const [index, server] of ["http://cloud.example.test", "http://127.0.0.2:3000", "http://[::2]:3000"].entries()) {
      const result = await runCli(configPath, ["profile", "set", `remote-${index}`, "--server", server, "--token", "token"]);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("must use HTTPS");
    }

    for (const [index, server] of ["http://localhost:3000", "http://127.0.0.1:3000", "http://[::1]:3000"].entries()) {
      const result = await runCli(configPath, ["profile", "set", `loopback-${index}`, "--server", server, "--token", "token"]);
      expect(result.exitCode).toBe(0);
    }
  }, 30_000);

  test("revokes a displaced OAuth grant when profile set changes credential providers", async () => {
    const state: MockServerState = { refreshCalls: 0, revokeCalls: 0, meCalls: 0 };
    const server = startMockServer(state);
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");

    try {
      await writeConfig(configPath, {
        currentProfile: "default",
        profiles: {
          default: {
            server: `http://127.0.0.1:${server.port}`,
            oauth: {
              accessToken: "old-access",
              accessTokenExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
              refreshToken: "old-refresh",
            },
          },
        },
      });

      const result = await runCli(configPath, ["profile", "set", "default", "--token", "static-token"]);
      expect(result.exitCode).toBe(0);
      expect(state.revokedTokens).toEqual(["old-refresh"]);
      const stored = JSON.parse(await readFile(configPath, "utf8")) as {
        profiles: { default: { token: string; oauth?: unknown } };
      };
      expect(stored.profiles.default.token).toBe("static-token");
      expect(stored.profiles.default.oauth).toBeUndefined();
    } finally {
      server.stop(true);
    }
  });

  test("rejects a callback with the wrong issuer before exchanging a code", async () => {
    const state: MockServerState = { refreshCalls: 0, authorizationCodeCalls: 0, revokeCalls: 0, meCalls: 0 };
    const server = startMockServer(state);
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");

    try {
      const proc = startCli(configPath, ["login", "local", "--server", `http://127.0.0.1:${server.port}`, "--no-open"]);
      const stderrPromise = new Response(proc.stderr).text();
      const stdout = await readUntil(proc.stdout, "Waiting for the OAuth callback.");
      const printedLoginUrl = stdout.match(/Login URL:\n(?<url>http:\/\/127\.0\.0\.1:\d+\/oauth\/authorize[^\n]+)/)?.groups?.url;
      if (!printedLoginUrl) throw new Error("CLI did not print a login URL.");
      const loginUrl = new URL(printedLoginUrl);
      const callbackUrl = new URL(loginUrl.searchParams.get("redirect_uri")!);
      callbackUrl.searchParams.set("code", "test-code");
      callbackUrl.searchParams.set("state", loginUrl.searchParams.get("state")!);
      callbackUrl.searchParams.set("iss", "https://other.example.test");

      expect((await fetch(callbackUrl)).status).toBe(400);
      expect(await proc.exited).toBe(1);
      expect(await stderrPromise).toContain("expected issuer");
      expect(state.authorizationCodeCalls).toBe(0);
    } finally {
      server.stop(true);
    }
  });

  test("revokes a newly issued refresh token when login persistence fails", async () => {
    const state: MockServerState = { refreshCalls: 0, authorizationCodeCalls: 0, revokeCalls: 0, meCalls: 0 };
    const server = startMockServer(state);
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");

    try {
      await writeConfig(configPath, {});
      const proc = startCli(configPath, ["login", "local", "--server", `http://127.0.0.1:${server.port}`, "--no-open"]);
      const stderrPromise = new Response(proc.stderr).text();
      const stdout = await readUntil(proc.stdout, "Waiting for the OAuth callback.");
      const printedLoginUrl = stdout.match(/Login URL:\n(?<url>http:\/\/127\.0\.0\.1:\d+\/oauth\/authorize[^\n]+)/)?.groups?.url;
      if (!printedLoginUrl) throw new Error("CLI did not print a login URL.");
      const loginUrl = new URL(printedLoginUrl);
      const callbackUrl = new URL(loginUrl.searchParams.get("redirect_uri")!);
      callbackUrl.searchParams.set("code", "test-code");
      callbackUrl.searchParams.set("state", loginUrl.searchParams.get("state")!);
      callbackUrl.searchParams.set("iss", `http://127.0.0.1:${server.port}`);

      await rm(configPath);
      await mkdir(configPath);
      expect((await fetch(callbackUrl)).status).toBe(200);
      expect(await proc.exited).toBe(1);
      expect(await stderrPromise).not.toBe("");
      expect(state.revokedTokens).toEqual(["login-refresh"]);
    } finally {
      server.stop(true);
    }
  });

  test("validates OAuth token responses before persisting them", async () => {
    const state: MockServerState = {
      refreshCalls: 0,
      revokeCalls: 0,
      meCalls: 0,
      tokenResponse: {
        access_token: "new-access",
        token_type: "Bearer",
        expires_in: "3600",
        refresh_token: "new-refresh",
      },
    };
    const server = startMockServer(state);
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");

    try {
      await writeConfig(configPath, {
        currentProfile: "default",
        profiles: {
          default: {
            server: `http://127.0.0.1:${server.port}`,
            oauth: {
              accessToken: "old-access",
              accessTokenExpiresAt: "2000-01-01T00:00:00.000Z",
              refreshToken: "old-refresh",
              scope: "openid",
            },
          },
        },
      });

      const result = await runCli(configPath, ["account", "whoami", "--json"]);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("invalid token lifetime");
      expect(state.meCalls).toBe(0);
      const stored = JSON.parse(await readFile(configPath, "utf8")) as {
        profiles: { default: { oauth: { refreshToken: string } } };
      };
      expect(stored.profiles.default.oauth.refreshToken).toBe("old-refresh");
    } finally {
      server.stop(true);
    }
  });

  test("does not follow redirects for refresh-token requests", async () => {
    let redirectedRequests = 0;
    const redirectTarget = Bun.serve({
      port: 0,
      fetch: () => {
        redirectedRequests += 1;
        return Response.json({});
      },
    });
    const server = Bun.serve({
      port: 0,
      fetch: () => Response.redirect(`http://127.0.0.1:${redirectTarget.port}/capture`, 307),
    });
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");

    try {
      await writeConfig(configPath, {
        currentProfile: "default",
        profiles: {
          default: {
            server: `http://127.0.0.1:${server.port}`,
            oauth: {
              accessToken: "old-access",
              accessTokenExpiresAt: "2000-01-01T00:00:00.000Z",
              refreshToken: "secret-refresh",
            },
          },
        },
      });

      expect((await runCli(configPath, ["account", "whoami", "--json"])).exitCode).toBe(1);
      expect(redirectedRequests).toBe(0);
    } finally {
      server.stop(true);
      redirectTarget.stop(true);
    }
  });

  test("refresh recovers a stale config lock and persists the rotated token", async () => {
    const state: MockServerState = { refreshCalls: 0, revokeCalls: 0, meCalls: 0 };
    const server = startMockServer(state);
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");
    const lockPath = join(dir, "locks", "config.lock");

    try {
      await writeConfig(configPath, {
        currentProfile: "default",
        profiles: {
          default: {
            server: `http://127.0.0.1:${server.port}`,
            oauth: {
              accessToken: "old-access",
              accessTokenExpiresAt: "2000-01-01T00:00:00.000Z",
              refreshToken: "old-refresh",
              scope: "openid",
            },
          },
        },
      });
      await mkdir(lockPath, { recursive: true });
      await writeFile(join(lockPath, "owner.json"), JSON.stringify({ pid: 999_999_999, createdAt: Date.now() }), { mode: 0o600 });

      const result = await runCli(configPath, ["account", "whoami", "--json"]);
      expect(result.exitCode).toBe(0);
      expect(state.refreshCalls).toBe(1);
      expect(state.revokeCalls).toBe(0);

      const config = JSON.parse(await readFile(configPath, "utf8")) as {
        profiles: { default: { oauth: { accessToken: string; refreshToken: string } } };
      };
      expect(config.profiles.default.oauth.accessToken).toBe("new-access");
      expect(config.profiles.default.oauth.refreshToken).toBe("new-refresh");
    } finally {
      server.stop(true);
    }
  });

  test("serializes refresh writes across different profiles", async () => {
    const state: MockServerState = { refreshCalls: 0, revokeCalls: 0, meCalls: 0, tokenDelayMs: 50 };
    const server = startMockServer(state);
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");
    const profile = (refreshToken: string) => ({
      server: `http://127.0.0.1:${server.port}`,
      oauth: {
        accessToken: "old-access",
        accessTokenExpiresAt: "2000-01-01T00:00:00.000Z",
        refreshToken,
      },
    });

    try {
      await writeConfig(configPath, {
        currentProfile: "one",
        profiles: { one: profile("refresh-one"), two: profile("refresh-two") },
      });

      const [one, two] = await Promise.all([
        runCli(configPath, ["--profile", "one", "account", "whoami", "--json"]),
        runCli(configPath, ["--profile", "two", "account", "whoami", "--json"]),
      ]);
      expect(one.exitCode).toBe(0);
      expect(two.exitCode).toBe(0);
      expect(state.refreshCalls).toBe(2);
      const stored = JSON.parse(await readFile(configPath, "utf8")) as {
        profiles: { one: { oauth: { accessToken: string } }; two: { oauth: { accessToken: string } } };
      };
      expect(stored.profiles.one.oauth.accessToken).toBe("new-access");
      expect(stored.profiles.two.oauth.accessToken).toBe("new-access");
    } finally {
      server.stop(true);
    }
  });

  const agentNow = "2026-01-01T00:00:00.000Z";
  const agentExpires = "2026-01-01T01:00:00.000Z";
  const agentFixture = async (cached = false) => {
    const state: MockServerState = { refreshCalls: 0, revokeCalls: 0, meCalls: 0 };
    const dir = await createTempDir();
    const server = startMockServer(state);
    const configPath = join(dir, "config.json");
    const clockPath = join(dir, "clock.ts");
    const requests: Array<ReturnType<typeof runCli>> = [];
    const run = (args: string[], now = agentNow) => {
      const request = (async () => {
        await writeFile(clockPath, `import { setSystemTime } from "bun:test"; setSystemTime(new Date(${JSON.stringify(now)}));\n`);
        return runCli(configPath, args, {}, clockPath);
      })();
      requests.push(request);
      return request;
    };
    const close = async () => {
      // Drain child exit and both output streams before the HTTP fixture and config disappear.
      await Promise.allSettled(requests);
      await server.stop();
    };
    try {
      await writeConfig(configPath, {
        currentProfile: "agent",
        profiles: {
          agent: {
            server: `http://127.0.0.1:${server.port}`,
            clientCredentials: { clientId: "agent-client", clientSecret: "agent-secret", scope: "read write" },
            ...(cached ? { oauth: { accessToken: "cached-access", accessTokenExpiresAt: agentExpires, scope: "read write" } } : {}),
          },
        },
      });
      return { state, configPath, run, close };
    } catch (error) {
      await close();
      throw error;
    }
  };

  test("a client-credentials profile obtains and caches its own access token", async () => {
    const { state, configPath, run, close } = await agentFixture();

    try {
      const first = await run(["account", "whoami", "--json"]);
      expect(first.exitCode, first.stderr).toBe(0);
      expect(first.stdout).toContain("tester");
      expect(state.clientCredentialCalls).toEqual([
        { authorization: `Basic ${Buffer.from("agent-client:agent-secret").toString("base64")}`, scope: "read write" },
      ]);
      expect(state.refreshCalls).toBe(0);
      const stored = JSON.parse(await readFile(configPath, "utf8"));
      expect(stored.profiles.agent.oauth).toMatchObject({
        accessToken: "agent-access-1",
        scope: "read write",
        accessTokenExpiresAt: agentExpires,
      });
      expect(stored.profiles.agent.oauth.refreshToken).toBeUndefined();
      expect(stored.profiles.agent.clientCredentials.clientSecret).toBe("agent-secret");

      const second = await run(["account", "whoami", "--json"]);
      expect(second.exitCode, second.stderr).toBe(0);
      expect(state.clientCredentialCalls).toHaveLength(1);
    } finally {
      await close();
    }
  });

  test("a client-credentials profile renews a rejected cached access token once", async () => {
    const { state, run, close } = await agentFixture(true);
    try {
      state.failFirstMe = true;
      const renewed = await run(["account", "whoami", "--json"]);
      expect(renewed.exitCode, renewed.stderr).toBe(0);
      expect(state.meCalls).toBe(2);
      expect(state.clientCredentialCalls).toHaveLength(1);
      expect(state.refreshCalls).toBe(0);
    } finally {
      await close();
    }
  });

  test("a client-credentials profile renews an expired token at a controlled instant", async () => {
    const { state, configPath, run, close } = await agentFixture(true);
    try {
      const renewed = await run(["account", "whoami", "--json"], agentExpires);
      expect(renewed.exitCode, renewed.stderr).toBe(0);
      expect(state.meCalls).toBe(1);
      expect(state.clientCredentialCalls).toHaveLength(1);
      expect(state.refreshCalls).toBe(0);
      const stored = JSON.parse(await readFile(configPath, "utf8"));
      expect(stored.profiles.agent.oauth).toMatchObject({
        accessToken: "agent-access-1",
        accessTokenExpiresAt: "2026-01-01T02:00:00.000Z",
      });
    } finally {
      await close();
    }
  });

  test("a client-credentials profile shows its provider without printing the secret", async () => {
    const { run, close } = await agentFixture(true);
    try {
      const shown = await run(["profile", "show", "agent"]);
      expect(shown.exitCode, shown.stderr).toBe(0);
      expect(shown.stdout).not.toContain("agent-secret");
      expect(shown.stdout).toContain("agent-client");
      const status = await run(["auth", "status", "--json"]);
      expect(JSON.parse(status.stdout)).toMatchObject({
        kind: "client-credentials",
        clientId: "agent-client",
        clientSecretStorage: "config",
      });
      const listed = await run(["profile", "list"]);
      expect(listed.stdout).toContain("client-credentials:config");
    } finally {
      await close();
    }
  });

  test("a client-credentials logout removes local credentials without revoking the agent", async () => {
    const { state, configPath, run, close } = await agentFixture(true);
    try {
      const loggedOut = await run(["logout", "--profile", "agent"]);
      expect(loggedOut.exitCode, loggedOut.stderr).toBe(0);
      expect(state.revokeCalls).toBe(0);
      const after = JSON.parse(await readFile(configPath, "utf8"));
      expect(after.profiles.agent.clientCredentials).toBeUndefined();
      expect(after.profiles.agent.oauth).toBeUndefined();
    } finally {
      await close();
    }
  });

  test("a rejected client credential explains revocation instead of retrying forever", async () => {
    const state: MockServerState = { refreshCalls: 0, revokeCalls: 0, meCalls: 0 };
    const server = startMockServer(state);
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");
    try {
      await writeConfig(configPath, {
        currentProfile: "agent",
        profiles: {
          agent: { server: `http://127.0.0.1:${server.port}`, clientCredentials: { clientId: "agent-client", clientSecret: "wrong" } },
        },
      });
      const result = await runCli(configPath, ["account", "whoami", "--json"]);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("rejected the client credentials");
      expect(result.stderr).not.toContain("wrong");
      expect(state.clientCredentialCalls).toHaveLength(1);
      expect(state.meCalls).toBe(0);
    } finally {
      server.stop(true);
    }
  });

  test("401 responses refresh once and retry with the new access token", async () => {
    const state: MockServerState = { refreshCalls: 0, revokeCalls: 0, meCalls: 0, failFirstMe: true };
    const server = startMockServer(state);
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");

    try {
      await writeConfig(configPath, {
        currentProfile: "default",
        profiles: {
          default: {
            server: `http://127.0.0.1:${server.port}`,
            oauth: {
              accessToken: "stale-access",
              accessTokenExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
              refreshToken: "old-refresh",
              scope: "openid",
            },
          },
        },
      });

      const result = await runCli(configPath, ["account", "whoami", "--json"]);
      expect(result.exitCode).toBe(0);
      expect(state.meCalls).toBe(2);
      expect(state.refreshCalls).toBe(1);
      expect(state.acceptLanguages?.every((locale) => locale === null)).toBe(true);
      expect(result.stdout).toContain("tester");
    } finally {
      server.stop(true);
    }
  });

  test("forwards an explicit regional locale while keeping JSON fields unchanged", async () => {
    const state: MockServerState = { refreshCalls: 0, revokeCalls: 0, meCalls: 0 };
    const server = startMockServer(state);
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");

    try {
      const result = await runCli(configPath, [
        "--server",
        `http://127.0.0.1:${server.port}`,
        "--token",
        "test-token",
        "--locale",
        "de-CH",
        "account",
        "whoami",
        "--json",
      ]);
      expect(result.exitCode).toBe(0);
      expect(JSON.parse(result.stdout).uid).toBe("tester");
      expect(state.acceptLanguages).toContain("de-CH");
    } finally {
      server.stop(true);
    }
  });

  test("forwards the POSIX locale and omits Accept-Language when it is unusable", async () => {
    const state: MockServerState = { refreshCalls: 0, revokeCalls: 0, meCalls: 0 };
    const server = startMockServer(state);
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");
    const args = ["--server", server.url.origin, "--token", "test-token", "account", "whoami", "--json"];
    try {
      for (const [env, expected] of [
        [{ LANG: "de_DE.UTF-8" }, "de-DE"],
        [{ LANG: "C" }, null],
        [{ LANG: "de_DE.UTF-8", LC_ALL: "C" }, null],
      ] satisfies Array<[Record<string, string>, string | null]>) {
        const result = await runCli(configPath, args, env);
        expect(result.exitCode, result.stderr).toBe(0);
        expect(JSON.parse(result.stdout).uid).toBe("tester");
        expect(state.acceptLanguages?.at(-1)).toBe(expected);
      }
    } finally {
      server.stop(true);
    }
  });

  test.skipIf(process.platform === "win32")("openUrl validates links, checks the host, and silently reports opener results", async () => {
    // This standalone plugin does not use the first-party module inventory.
    const dir = await mkdtemp(join(tmpdir(), "cld-opener-test-"));
    tempDirs.push(dir);
    const configPath = join(dir, "config.json");
    const pluginDir = join(dir, "package-browser");
    const binDir = join(dir, "bin");
    const logPath = join(dir, "browser.log");
    await mkdir(binDir);
    await packInlinePlugin(
      pluginDir,
      `export default { name: "browser", summary: "Open a link", requiresCloud: false, run: async (ctx) => {
        ctx.json({ opened: await ctx.openUrl(ctx.args[0]), locale: ctx.options.locale ?? null });
        return 0;
      } };`,
    );

    const installBrowser = await runCli(join(dir, "config.json"), ["plugins", "install", pluginDir, "--yes"], { XDG_CONFIG_HOME: dir });
    expect(installBrowser.exitCode, installBrowser.stderr).toBe(0);
    await writeFile(
      join(binDir, process.platform === "darwin" ? "open" : "xdg-open"),
      `#!/bin/sh
printf '%s\n' "$#" "$@" > "$BROWSER_LOG"
printf 'opener stdout\n'
printf 'opener stderr\n' >&2
exit "$BROWSER_EXIT"
`,
      { mode: 0o700 },
    );
    const desktop = {
      PATH: binDir,
      BROWSER_LOG: logPath,
      BROWSER_EXIT: "0",
      SSH_CONNECTION: "",
      SSH_TTY: "",
      DISPLAY: ":0",
      WAYLAND_DISPLAY: "",
    };
    for (const url of ["file:///tmp/file", "javascript:alert(1)", "mailto:user@example.test", "ftp://example.test", "not a URL"]) {
      const result = await runCli(configPath, ["plugins", "run", "browser", url], desktop);
      expect(result.exitCode, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({ opened: false, locale: null });
      expect(result.stderr).toBe("");
    }
    const url = "https://example.test/path?text=hello world&value=$(echo nope)";
    const unavailableHosts: Array<Record<string, string>> = [{ SSH_CONNECTION: "ssh session" }, { SSH_TTY: "/dev/pts/1" }];
    if (process.platform === "linux") unavailableHosts.push({ DISPLAY: "" });
    for (const env of unavailableHosts) {
      const result = await runCli(configPath, ["plugins", "run", "browser", url], { ...desktop, ...env });
      expect(result.exitCode, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({ opened: false, locale: null });
      expect(result.stderr).toBe("");
    }
    expect(await Bun.file(logPath).exists()).toBe(false);
    for (const [link, exit, opened] of [
      [url, "0", true],
      ["http://example.test", "1", false],
    ] satisfies Array<[string, string, boolean]>) {
      const result = await runCli(configPath, ["plugins", "run", "browser", link], { ...desktop, BROWSER_EXIT: exit });
      expect(result.exitCode, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({ opened, locale: null });
      expect(result.stderr).toBe("");
      expect(await readFile(logPath, "utf8")).toBe(`1\n${link}\n`);
    }
  });

  test("sends the machine timezone so server-side day windows match the local day", async () => {
    const state: MockServerState = { refreshCalls: 0, revokeCalls: 0, meCalls: 0 };
    const server = startMockServer(state);
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");
    const pluginDir = join(dir, "package-cookies");
    await packInlinePlugin(
      pluginDir,
      `export default { name: "cookies", summary: "Own cookie", run: async (ctx) => {
        await ctx.fetch("/api/me", { headers: { Cookie: "a=b" } });
        return 0;
      } };`,
    );

    const installCookies = await runCli(join(dir, "config.json"), ["plugins", "install", pluginDir, "--yes"], { XDG_CONFIG_HOME: dir });
    expect(installCookies.exitCode, installCookies.stderr).toBe(0);
    const cloud = ["--server", `http://127.0.0.1:${server.port}`, "--token", "test-token"];

    try {
      const whoami = await runCli(configPath, [...cloud, "account", "whoami", "--json"], { TZ: "Pacific/Chatham" });
      expect(whoami.exitCode, whoami.stderr).toBe(0);
      // A module's own Cookie header keeps its cookies next to the timezone.
      const ownCookie = await runCli(configPath, [...cloud, "plugins", "run", "cookies"], { TZ: "Pacific/Chatham" });
      expect(ownCookie.exitCode, ownCookie.stderr).toBe(0);
      expect(state.meCalls).toBe(2);
      expect(state.cookies).toEqual(["cloud.timezone=Pacific%2FChatham", "a=b; cloud.timezone=Pacific%2FChatham"]);
    } finally {
      server.stop(true);
    }
  });

  test("reloadCredentials picks up a login that happened after the command started", async () => {
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");
    const pluginDir = join(dir, "package-relogin");
    const write = (token: string, server = "https://cloud.test") =>
      writeFile(configPath, JSON.stringify({ currentProfile: "default", profiles: { default: { server, token } } }));
    await packInlinePlugin(
      pluginDir,
      `import { writeFile } from "node:fs/promises";
      export default { name: "relogin", summary: "Log in again", run: async (ctx) => {
        const before = ctx.options.token;
        const config = (server) =>
          JSON.stringify({
            currentProfile: "other",
            profiles: { default: { server, token: "fresh" }, other: { server: "https://cloud.test", token: "someone-else" } },
          });
        await writeFile(process.env.CLD_CONFIG, config("https://cloud.test"));
        await ctx.reloadCredentials();
        const after = ctx.options.token;
        await writeFile(process.env.CLD_CONFIG, config("https://other.test"));
        const moved = await ctx.reloadCredentials().then(() => "reloaded", (error) => error.message);
        ctx.json({ before, after, moved, token: ctx.options.token });
        return 0;
      } };`,
    );
    await write("stale");
    const install = await runCli(configPath, ["plugins", "install", pluginDir, "--yes"], { XDG_CONFIG_HOME: dir });
    expect(install.exitCode, install.stderr).toBe(0);
    await write("stale");
    const result = await runCli(configPath, ["plugins", "run", "relogin"], { XDG_CONFIG_HOME: dir });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      before: "stale",
      after: "fresh",
      moved: 'Profile "default" now uses https://other.test. Start the command again to use it.',
      token: "fresh",
    });
  });

  for (const scenario of [
    "missing",
    "expired",
    "invalid_grant",
    "refresh_5xx",
    "invalid_client",
    "agent_invalid_grant",
    "refresh_invalid_client",
  ]) {
    test(`the host classifies ${scenario} without treating temporary failures as signed out`, async () => {
      const state: MockServerState = {
        refreshCalls: 0,
        revokeCalls: 0,
        meCalls: 0,
        tokenStatus: scenario === "refresh_5xx" ? 503 : 400,
        tokenResponse: {
          error:
            scenario === "refresh_5xx"
              ? "temporarily_unavailable"
              : scenario === "refresh_invalid_client"
                ? "invalid_client"
                : "invalid_grant",
        },
        clientCredentialError: scenario === "agent_invalid_grant" ? "invalid_grant" : undefined,
      };
      const server = startMockServer(state);
      const dir = await createTempDir();
      const configPath = join(dir, "config.json");
      const pluginDir = join(dir, "package-auth-classification");
      const clockPath = join(dir, "auth-clock.ts");
      const origin = `http://127.0.0.1:${server.port}`;
      const oauth = {
        accessToken: "fixture-access",
        accessTokenExpiresAt: "2000-01-01T00:00:00.000Z",
        refreshToken: "fixture-refresh",
        ...(scenario === "expired" ? { loginExpiresAt: "2000-01-01T00:00:00.000Z" } : {}),
      };
      const profile = {
        server: origin,
        ...(scenario === "missing" ? {} : { oauth }),
        ...(["invalid_client", "agent_invalid_grant"].includes(scenario)
          ? { clientCredentials: { clientId: "disabled-client", clientSecret: "fixture-secret" } }
          : {}),
      };
      try {
        await writeFile(clockPath, 'Date.now = () => Date.parse("2026-01-01T00:00:00.000Z");');
        await writeConfig(configPath, { currentProfile: "default", profiles: { default: { server: origin, token: "fixture-token" } } });
        await packInlinePlugin(
          pluginDir,
          `import { writeFile } from "node:fs/promises";
          export default { name: "auth-classification", summary: "Inspect host errors", run: async (ctx) => {
            await writeFile(process.env.CLD_CONFIG, JSON.stringify(${JSON.stringify({ currentProfile: "default", profiles: { default: profile } })}));
            const result = await ctx.reloadCredentials().then(() => ({ ok: true }), error => ({ code: error.code ?? null }));
            ctx.json(result);
          } };`,
        );
        const installed = await runCli(configPath, ["plugins", "install", pluginDir, "--yes"]);
        expect(installed.exitCode, installed.stderr).toBe(0);
        const result = await runCli(configPath, ["plugins", "run", "auth-classification"], {}, clockPath);
        expect(result.exitCode, result.stderr).toBe(0);
        expect(JSON.parse(result.stdout)).toEqual({ code: scenario === "refresh_5xx" ? null : "cloud_cli_auth_required" });
      } finally {
        server.stop(true);
      }
    });
  }

  test("failed fd0 refresh-token persistence revokes the new token and removes the local OAuth session", async () => {
    const state: MockServerState = { refreshCalls: 0, revokeCalls: 0, meCalls: 0 };
    const server = startMockServer(state);
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");
    const binDir = join(dir, "bin");
    const fd0Path = join(binDir, "fd0");

    try {
      await mkdir(binDir, { recursive: true });
      await writeFile(
        fd0Path,
        `#!/bin/sh
if [ "$1" = "get" ]; then
  printf '%s\n' old-refresh
  exit 0
fi
if [ "$1" = "set" ]; then
  cat >/dev/null
  echo "fd0 write failed" >&2
  exit 1
fi
exit 0
`,
        { mode: 0o700 },
      );
      await chmod(fd0Path, 0o700);
      await writeConfig(configPath, {
        currentProfile: "default",
        profiles: {
          default: {
            server: `http://127.0.0.1:${server.port}`,
            oauth: {
              accessToken: "old-access",
              accessTokenExpiresAt: "2000-01-01T00:00:00.000Z",
              refreshTokenFd0: { name: "cloud-default-oauth-refresh-token" },
              scope: "openid",
            },
          },
        },
      });

      const result = await runCli(configPath, ["account", "whoami", "--json"], { PATH: `${binDir}:${process.env.PATH ?? ""}` });
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("fd0 write failed");
      expect(state.refreshCalls).toBe(1);
      expect(state.revokeCalls).toBe(1);

      const config = JSON.parse(await readFile(configPath, "utf8")) as { profiles: { default: { oauth?: unknown } } };
      expect(config.profiles.default.oauth).toBeUndefined();
    } finally {
      server.stop(true);
    }
  });

  test("reports fd0 failures even when fd0 exits without reading stdin", async () => {
    const state: MockServerState = {
      refreshCalls: 0,
      revokeCalls: 0,
      meCalls: 0,
      // Larger than the pipe buffer so the stdin write blocks and fails with EPIPE once fd0 exits.
      tokenResponse: {
        access_token: "new-access",
        token_type: "Bearer",
        expires_in: 3600,
        id_token: null,
        scope: "openid",
        refresh_token: "r".repeat(512 * 1024),
      },
    };
    const server = startMockServer(state);
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");
    const binDir = join(dir, "bin");
    const fd0Path = join(binDir, "fd0");

    try {
      await mkdir(binDir, { recursive: true });
      await writeFile(
        fd0Path,
        `#!/bin/sh
if [ "$1" = "get" ]; then
  printf '%s\n' old-refresh
  exit 0
fi
if [ "$1" = "set" ]; then
  echo "fd0 rejected the secret" >&2
  exit 1
fi
exit 0
`,
        { mode: 0o700 },
      );
      await chmod(fd0Path, 0o700);
      await writeConfig(configPath, {
        currentProfile: "default",
        profiles: {
          default: {
            server: `http://127.0.0.1:${server.port}`,
            oauth: {
              accessToken: "old-access",
              accessTokenExpiresAt: "2000-01-01T00:00:00.000Z",
              refreshTokenFd0: { name: "cloud-default-oauth-refresh-token" },
              scope: "openid",
            },
          },
        },
      });

      const result = await runCli(configPath, ["account", "whoami", "--json"], { PATH: `${binDir}:${process.env.PATH ?? ""}` });
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("fd0 rejected the secret");
      expect(result.stderr).not.toContain("EPIPE");
      expect(state.revokeCalls).toBe(1);
    } finally {
      server.stop(true);
    }
  });

  test("removes fd0 refresh tokens non-interactively during logout", async () => {
    const state: MockServerState = { refreshCalls: 0, revokeCalls: 0, meCalls: 0 };
    const server = startMockServer(state);
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");
    const argsPath = join(dir, "fd0-args.txt");
    const binDir = join(dir, "bin");
    const fd0Path = join(binDir, "fd0");

    try {
      await mkdir(binDir, { recursive: true });
      await writeFile(
        fd0Path,
        `#!/bin/sh
if [ "$1" = "get" ]; then
  printf '%s\n' old-refresh
  exit 0
fi
if [ "$1" = "rm" ]; then
  printf '%s\n' "$@" > "$FD0_ARGS_PATH"
  [ "$3" = "--yes" ]
  exit $?
fi
exit 1
`,
        { mode: 0o700 },
      );
      await chmod(fd0Path, 0o700);
      await writeConfig(configPath, {
        currentProfile: "default",
        profiles: {
          default: {
            server: `http://127.0.0.1:${server.port}`,
            oauth: {
              accessToken: "access",
              accessTokenExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
              refreshTokenFd0: { name: "cloud-default-oauth-refresh-token", scope: "test" },
            },
          },
        },
      });

      const result = await runCli(configPath, ["logout"], {
        PATH: `${binDir}:${process.env.PATH ?? ""}`,
        FD0_ARGS_PATH: argsPath,
      });
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe("");
      expect((await readFile(argsPath, "utf8")).trim().split("\n")).toEqual([
        "rm",
        "cloud-default-oauth-refresh-token",
        "--yes",
        "--scope",
        "test",
      ]);
      expect(state.revokedTokens).toEqual(["old-refresh"]);
    } finally {
      server.stop(true);
    }
  });

  test("prints JSON errors when --json is requested", async () => {
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");

    const result = await runCli(configPath, ["--json", "admin", "status"]);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");

    const payload = JSON.parse(result.stderr) as { error: { message: string; exitCode: number } };
    expect(payload.error.message).toContain("No server configured");
    expect(payload.error.exitCode).toBe(1);
  });
});

/** Every path below `dir` with each file's content, to prove that a command changed nothing. */
const snapshotTree = async (dir: string): Promise<Record<string, string>> =>
  Object.fromEntries(
    await Promise.all(
      (await readdir(dir, { recursive: true })).sort().map(async (path) => {
        const full = join(dir, path);
        return [path, (await stat(full)).isDirectory() ? "<directory>" : await readFile(full, "utf8")] as const;
      }),
    ),
  );

describe("core command help", () => {
  test("every core command prints its help for --help and -h and leaves the config unchanged", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cld-cli-test-"));
    tempDirs.push(dir);
    const configPath = join(dir, "config.json");
    const server = "http://127.0.0.1:9";
    const skillsTarget = join(dir, "skills");
    await writeConfig(configPath, {
      currentProfile: "default",
      profiles: {
        default: {
          server,
          oauth: { accessToken: "access", accessTokenExpiresAt: "2099-01-01T00:00:00.000Z", refreshToken: "refresh" },
          plugins: { inventory: { app: "inventory", version: "1.0.0", digest: "a".repeat(128), summary: "Inventory" } },
        },
        other: { server, token: "static-token" },
      },
      skills: { targets: [skillsTarget] },
    });
    const before = await snapshotTree(dir);

    const commands = [
      ["login", "--device"],
      ["login", "work", "--server", server, "--device"],
      ["logout"],
      ["logout", "--profile", "other"],
      ["auth"],
      ["auth", "status"],
      ["profile"],
      ["profile", "list"],
      ["profile", "show", "other"],
      ["profile", "use", "other"],
      ["profile", "set", "other", "--token", "replacement"],
      ["profile", "rm", "other", "--yes"],
      ["update", "--yes"],
      ["plugins"],
      ["plugins", "list"],
      ["plugins", "install", "--all"],
      ["plugins", "update"],
      ["plugins", "remove", "inventory"],
      ["plugins", "run"],
      ["skills"],
      ["skills", "list"],
      ["skills", "add", join(dir, "more-skills")],
      ["skills", "remove", skillsTarget],
      ["skills", "sync"],
      ["version"],
    ];
    const requests = [
      ...commands.flatMap((command) => ["--help", "-h"].map((flag) => ({ command: command[0]!, args: [...command, flag] }))),
      // Help before the command, a trailing `help`, and `-h` in the middle mean the same.
      { command: "logout", args: ["--help", "logout"] },
      { command: "profile", args: ["-h", "profile", "set", "other", "--token", "replacement"] },
      { command: "logout", args: ["logout", "help"] },
      { command: "logout", args: ["logout", "--json", "help"] },
      { command: "profile", args: ["profile", "set", "other", "--server", server, "help"] },
      { command: "profile", args: ["profile", "rm", "other", "help"] },
      { command: "skills", args: ["skills", "remove", "-h", skillsTarget] },
    ];

    for (const { command, args } of requests) {
      const result = await runCli(configPath, args);
      expect({ args, exitCode: result.exitCode, stderr: result.stderr }).toEqual({ args, exitCode: 0, stderr: "" });
      expect(result.stdout, args.join(" ")).toStartWith(`cld ${command}\n\nUsage:\n`);
    }
    expect(await snapshotTree(dir)).toEqual(before);
  }, 60_000);

  test("a trailing `help` that is a flag's value names a profile instead of asking for help", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cld-cli-test-"));
    tempDirs.push(dir);
    const configPath = join(dir, "config.json");
    await writeConfig(configPath, {
      currentProfile: "default",
      profiles: {
        default: { server: "http://127.0.0.1:9", token: "default-token" },
        help: { server: "http://127.0.0.1:9", token: "help-token" },
      },
    });
    const before = await readFile(configPath, "utf8");

    const [auth, logout] = await Promise.all([
      runCli(configPath, ["--json", "auth", "--profile", "help"]),
      runCli(configPath, ["logout", "-p", "help"]),
    ]);

    expect(auth).toMatchObject({ exitCode: 0, stderr: "" });
    expect(JSON.parse(auth.stdout)).toMatchObject({ profile: "help", kind: "token" });
    expect(logout).toEqual({ exitCode: 0, stdout: 'Profile "help" is not logged in with OAuth.\n', stderr: "" });
    expect(await readFile(configPath, "utf8")).toBe(before);
  });

  test("help before a module command, or after `plugins run <name>`, reaches the module's help without a server", async () => {
    const dir = await createTempDir();
    const configPath = join(dir, "config.json");

    const results = await Promise.all([
      runCli(configPath, ["--help", "notebooks", "ls"]),
      runCli(configPath, ["plugins", "run", "notebooks", "--help"]),
    ]);

    for (const result of results) {
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toStartWith("cld notebooks");
    }
  });
});
