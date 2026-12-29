import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hc } from "hono/client";
import type { CloudCliContext, CloudCliFlags, CloudCliOutputMode } from "./index";
import serviceAccounts from "./service-accounts";

const SERVER = "https://cloud.example.test";
const ID = "10000000-0000-4000-8000-000000000001";
const KEY = "10000000-0000-4000-8000-000000000009";
const TOKEN = "cld_secret_of_this_test";
const account = {
  id: ID,
  name: "Website form",
  avatarHash: null,
  level: "write",
  status: "active",
  key: { id: KEY, createdAt: "2027-01-01T00:00:00Z", expiresAt: "2099-06-30T00:00:00Z", lastUsedAt: null },
  managedBy: null,
  createdAt: "2027-01-01T00:00:00Z",
};
const PATH = "/api/shelves/_cloud/service-accounts/shelf";
type Asked = { method: string; path: string; body: unknown };
type Respond = (asked: Asked) => Response | undefined;

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true });
});
const directory = async () => {
  const path = await mkdtemp(join(tmpdir(), "service-account-cli-"));
  directories.push(path);
  return path;
};

const invoke = async (
  args: string[],
  flags: CloudCliFlags = {},
  { output = "text", respond, locale }: { output?: CloudCliOutputMode; respond?: Respond; locale?: string } = {},
) => {
  const asked: Asked[] = [];
  const printed: unknown[] = [];
  const errors: string[] = [];
  const answer = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = new Request(new URL(String(input), SERVER), init);
    const body = await request.text();
    const url = new URL(request.url);
    const next = { method: request.method, path: url.pathname + url.search, body: body ? JSON.parse(body) : undefined };
    asked.push(next);
    const special = respond?.(next);
    if (special) return special;
    if (url.pathname === "/api/resources/types/shelves.shelf/service-accounts")
      return Response.json({ path: PATH, levels: ["read", "write"] });
    if (url.pathname === "/api/resources/resolve") return Response.json({ ref: { type: "shelves.shelf", id: "s 1" } });
    if (request.method === "GET")
      return Response.json({ items: [account], pagination: { page: 1, per_page: 100, total: 1, total_pages: 1, has_next: false } });
    if (request.method === "POST") return Response.json({ account, key: { id: KEY, expiresAt: null, token: TOKEN } }, { status: 201 });
    return Response.json(request.method === "PATCH" ? account : { deleted: true });
  };
  const ctx: CloudCliContext = {
    args,
    flags,
    options: { profile: "test", server: SERVER, token: "person", output, locale },
    getDefault: async () => undefined,
    setDefault: async () => undefined,
    createApiClient: (basePath) => hc(new URL(basePath, SERVER).href, { fetch: Object.assign(answer, { preconnect: () => {} }) }),
    fetch: (path, init) => answer(path, init),
    readJson: async (response) => response.json(),
    print: (value = "") => void printed.push(value),
    write: async (value) => void printed.push(value),
    error: (value) => void errors.push(value),
    json: (value) => void printed.push(value),
    jsonLine: (value) => void printed.push(value),
    table: (rows, columns) => {
      printed.push(columns.map(({ key, label }) => label ?? key));
      for (const row of rows) printed.push(columns.map(({ key, value }) => (value ? value(row) : row[String(key)])));
    },
  };
  const result = await Promise.resolve(serviceAccounts.run(ctx)).then(
    () => null,
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );
  return { asked, printed, errors, refused: result, text: JSON.stringify([printed, errors, result]) };
};
const changes = (asked: Asked[]) => asked.filter(({ method, path }) => method !== "GET" && !path.startsWith("/api/resources/"));

describe("cld service-accounts", () => {
  test("ls finds the app through the type or a Cloud link, and names no app", async () => {
    const byType = await invoke(["ls", "shelves.shelf", "s 1"]);
    expect(byType.refused).toBeNull();
    expect(byType.asked.map(({ path }) => path)).toEqual([
      "/api/resources/types/shelves.shelf/service-accounts",
      `${PATH}/s%201?page=1&per_page=50`,
    ]);
    expect(byType.printed).toEqual([
      ["NAME", "ACCESS", "KEY ENDS", "LAST USED", "STATUS", "KEPT BY", "ID"],
      ["Website form", "edit", "2099-06-30T00:00:00Z", "—", "active", "people", ID],
    ]);
    const byLink = await invoke(["ls", `${SERVER}/app/shelves/s1`], {}, { output: "json" });
    expect(byLink.asked[0]).toEqual({ method: "POST", path: "/api/resources/resolve", body: { url: `${SERVER}/app/shelves/s1` } });
    expect(byLink.asked.at(-1)?.path).toBe(`${PATH}/s%201?page=1&per_page=50`);
    expect(byLink.printed).toMatchObject([{ items: [{ id: ID }] }]);
    const german = await invoke(["ls", "shelves.shelf", "s 1"], {}, { locale: "de" });
    expect(german.printed[0]).toEqual(["NAME", "ZUGRIFF", "SCHLÜSSEL ENDET", "ZULETZT BENUTZT", "STATUS", "VERWALTET VON", "ID"]);
  });

  test("add shows the key once on standard output, and says so beside it", async () => {
    const { asked, printed, errors } = await invoke(["add", "shelves.shelf", "s 1"], {
      name: "Website form",
      level: "write",
      expires: "never",
    });
    expect(changes(asked)).toEqual([
      { method: "POST", path: `${PATH}/s%201`, body: { name: "Website form", level: "write", key: { expiresAt: null } } },
    ]);
    expect(printed.join("\n").split(TOKEN)).toHaveLength(2);
    expect(errors).toEqual(["Store this key now. It cannot be shown again."]);
    const json = await invoke(["add", "shelves.shelf", "s 1"], { name: "A", level: "read" }, { output: "json" });
    expect(json.printed).toMatchObject([{ account: { id: ID }, key: { token: TOKEN } }]);
    const days = Date.parse((changes(json.asked)[0]?.body as { key: { expiresAt: string } }).key.expiresAt) - Date.now();
    expect(Math.round(days / 86_400_000)).toBe(90);
  });

  test("--out writes the key to a new file for this person alone, and shows it nowhere", async () => {
    const file = join(await directory(), "form.key");
    for (const output of ["text", "json", "jsonl"] as const) {
      const target = `${file}.${output}`;
      const added = await invoke(["add", "shelves.shelf", "s 1"], { name: "A", level: "read", out: target }, { output });
      expect(added.refused).toBeNull();
      expect(added.text).not.toContain(TOKEN);
      expect(added.text).toContain(target);
      expect(await readFile(target, "utf8")).toBe(`${TOKEN}\n`);
      expect((await stat(target)).mode & 0o777).toBe(0o600);
    }
  });

  test("a file that cannot be written costs no key, and a refused key leaves no file", async () => {
    const folder = await directory();
    const file = join(folder, "form.key");
    await writeFile(file, "mine");
    const exists = await invoke(["add", "shelves.shelf", "s 1"], { name: "A", level: "read", out: file });
    expect(exists.refused).toBe(`The file already exists: ${file}`);
    expect(changes(exists.asked)).toEqual([]);
    expect(await readFile(file, "utf8")).toBe("mine");
    const refused = await invoke(
      ["add", "shelves.shelf", "s 1"],
      { name: "A", level: "read", out: join(folder, "other.key") },
      { respond: ({ method }) => (method === "POST" ? Response.json({ code: "FORBIDDEN", message: "No" }, { status: 403 }) : undefined) },
    );
    expect(refused.refused).toBe("Only people who manage this object can see and change its service accounts.");
    expect(await readdir(folder)).toEqual(["form.key"]);
  });

  test("a level that the type does not offer, a wrong end and a wrong use are refused before anything changes", async () => {
    for (const [args, flags, message] of [
      [["add", "shelves.shelf", "s 1"], { name: "A", level: "admin" }, "Choose a level with --level: read, write"],
      [["add", "shelves.shelf", "s 1"], { name: "A" }, "Choose a level with --level: read, write"],
      [["add", "shelves.shelf", "s 1"], { name: "A", level: "read", expires: "soon" }, "--expires takes a number of days"],
      [["add", "shelves.shelf", "s 1"], { name: "A", level: "read", "no-key": true, out: "x" }, "Use either --no-key or --out."],
      [["ls", "shelves"], {}, "Name the object with its type and its ID"],
      [["set", "shelves.shelf", "s 1"], { level: "read" }, "Name one service account by its ID after the object."],
      [["set", "shelves.shelf", "s 1", ID], {}, "Say what to change with --level or --name."],
      [["rm", "shelves.shelf", "s 1", ID], {}, "Confirm with --yes."],
      [["replace-key", "shelves.shelf", "s 1", ID], {}, "Confirm with --yes."],
      [["replace-key", "shelves.shelf", "s 1", KEY], { yes: true }, `This object has no service account with the ID "${KEY}".`],
    ] as const) {
      const { refused, asked } = await invoke([...args], { ...flags });
      expect(refused).toContain(message);
      expect(changes(asked)).toEqual([]);
    }
  });

  test("set changes only what was named, and rm deletes the account", async () => {
    const set = await invoke(["set", "shelves.shelf", "s 1", ID], { level: "read" });
    expect(changes(set.asked)).toEqual([{ method: "PATCH", path: `${PATH}/s%201/${ID}`, body: { level: "read" } }]);
    const removed = await invoke(["rm", `${SERVER}/app/shelves/s1`, ID], { yes: true }, { output: "json" });
    expect(changes(removed.asked)).toEqual([{ method: "DELETE", path: `${PATH}/s%201/${ID}`, body: undefined }]);
    expect(removed.printed).toEqual([{ id: ID, deleted: true }]);
  });

  test("replace-key keeps the end of a key that works, and starts anew after one that ended or never was", async () => {
    const kept = await invoke(["replace-key", "shelves.shelf", "s 1", ID], { yes: true });
    expect(changes(kept.asked)).toEqual([{ method: "POST", path: `${PATH}/s%201/${ID}/key/${KEY}/replace`, body: {} }]);
    const withKey =
      (key: unknown): Respond =>
      (next) =>
        next.method === "GET" && next.path.startsWith(PATH)
          ? Response.json({
              items: [{ ...account, key }],
              pagination: { page: 1, per_page: 100, total: 1, total_pages: 1, has_next: false },
            })
          : undefined;
    const ended = await invoke(
      ["replace-key", "shelves.shelf", "s 1", ID],
      { yes: true },
      { respond: withKey({ ...account.key, expiresAt: "2020-01-01T00:00:00Z" }) },
    );
    expect(changes(ended.asked)[0]).toMatchObject({
      path: `${PATH}/s%201/${ID}/key/${KEY}/replace`,
      body: { expiresAt: expect.any(String) },
    });
    // Nothing stops working with a first key, so it needs no --yes.
    const first = await invoke(["replace-key", "shelves.shelf", "s 1", ID], { expires: "never" }, { respond: withKey(null) });
    expect(changes(first.asked)).toEqual([{ method: "POST", path: `${PATH}/s%201/${ID}/key`, body: { expiresAt: null } }]);
  });

  test.each([
    [
      404,
      "RESOURCE_TYPE_UNKNOWN",
      'No running application has the type "shelves.shelf"',
      "Keine laufende Anwendung hat den Typ „shelves.shelf“",
    ],
    [404, "SERVICE_ACCOUNTS_NOT_OFFERED", "cannot have service accounts", "können keine Dienstkonten haben"],
    [403, "API_KEY_CANNOT_CHANGE_KEYS", "Sign in with: cld login", "Melde dich an mit: cld login"],
    [403, "FORBIDDEN", "Only people who manage this object", "Nur wer dieses Objekt verwaltet"],
    [404, "NOT_FOUND", "does not exist, or you have no access to it", "gibt es nicht, oder du hast keinen Zugriff"],
    [403, "SERVICE_ACCOUNT_MANAGED", "takes care of this service account", "kümmert sich Cloud oder die Anwendung"],
    [503, "UNAVAILABLE", "does not answer at the moment", "antwortet gerade nicht"],
  ])("%i %s has a sentence that says what is the matter", async (status, code, english, german) => {
    const respond: Respond = ({ path }) =>
      path.startsWith("/api/resources/types") ? Response.json({ code, message: "x" }, { status }) : undefined;
    expect((await invoke(["ls", "shelves.shelf", "s 1"], {}, { respond })).refused).toContain(english);
    expect((await invoke(["ls", "shelves.shelf", "s 1"], {}, { respond, locale: "de" })).refused).toContain(german);
  });

  test("a gateway that answers for a missing app is no riddle", async () => {
    const respond: Respond = ({ path }) => (path.startsWith(PATH) ? new Response("<h1>Bad gateway</h1>", { status: 502 }) : undefined);
    expect((await invoke(["ls", "shelves.shelf", "s 1"], {}, { respond })).refused).toBe(
      'The application of "shelves.shelf" does not answer at the moment. Try again shortly.',
    );
  });

  test("the help names every command in both languages", () => {
    for (const locale of ["en", "de"]) {
      const help = serviceAccounts.help(locale);
      for (const name of ["ls", "add", "set", "replace-key", "rm"]) expect(help).toContain(name);
    }
    expect(serviceAccounts.help("de")).toContain("Dienstkonten eines Objekts auflisten");
  });
});
