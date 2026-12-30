import { afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { mkdtemp, open, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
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
  key: { id: KEY, state: "active", createdAt: "2027-01-01T00:00:00Z", expiresAt: "2099-06-30T00:00:00Z", lastUsedAt: null },
  managedBy: null,
  createdAt: "2027-01-01T00:00:00Z",
};
const PATH = "/api/shelves/_cloud/service-accounts/shelf";
type Asked = { method: string; path: string; body: unknown };
/** An `Error` stands for a connection that ends before the answer. */
type Respond = (asked: Asked) => Response | Error | undefined;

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
  {
    output = "text",
    respond,
    locale,
    profile = "test",
  }: { output?: CloudCliOutputMode; respond?: Respond; locale?: string; profile?: string } = {},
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
    if (special instanceof Error) throw special;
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
    options: { profile, server: SERVER, token: "person", output, locale },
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
const LOGIN = "cld login test --scope 'openid profile email offline_access read write admin'";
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
      ["NAME", "ACCESS", "KEY ENDS", "KEY STATE", "LAST USED", "STATUS", "KEPT BY", "ID"],
      ["Website form", "edit", "2099-06-30T00:00:00Z", "Active", "—", "active", "people", ID],
    ]);
    const byLink = await invoke(["ls", `${SERVER}/app/shelves/s1`], {}, { output: "json" });
    expect(byLink.asked[0]).toEqual({ method: "POST", path: "/api/resources/resolve", body: { url: `${SERVER}/app/shelves/s1` } });
    expect(byLink.asked.at(-1)?.path).toBe(`${PATH}/s%201?page=1&per_page=50`);
    expect(byLink.printed).toMatchObject([{ items: [{ id: ID }] }]);
    const german = await invoke(["ls", "shelves.shelf", "s 1"], {}, { locale: "de" });
    expect(german.printed[0]).toEqual([
      "NAME",
      "ZUGRIFF",
      "SCHLÜSSEL ENDET",
      "SCHLÜSSELSTATUS",
      "ZULETZT BENUTZT",
      "STATUS",
      "VERWALTET VON",
      "ID",
    ]);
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
      [["add", "shelves.shelf", "s 1"], { name: "A", level: "read", expires: "12345" }, "--expires takes a number of days"],
      [["replace-key", "shelves.shelf", "s 1", ID], { yes: true, expires: "+200000-01-01" }, "--expires takes a number of days"],
      [["set", "shelves.shelf", "s 1", ID], { level: "admin" }, "Choose a level with --level: read, write"],
      [["set", "shelves.shelf", "s 1", ID], { level: "admin", name: "B" }, "Choose a level with --level: read, write"],
      [["ls", "shelves"], {}, "Name the object with its type and its ID"],
      [["ls", "shelves.shelf", "x".repeat(513)], {}, "Name the object with its type and its ID"],
      [["set", "shelves.shelf", "s 1"], { level: "read" }, "Name one service account by its ID after the object."],
      [["set", "shelves.shelf", "s 1", ID], {}, "Say what to change with --level or --name."],
      [["rm", "shelves.shelf", "s 1", ID], {}, "Confirm with --yes."],
      [["rm", "shelves.shelf", "s 1", `${ID}/avatar`], { yes: true }, `"${ID}/avatar" is not the ID of a service account.`],
      [["rm", "shelves.shelf", "s 1", "Website form"], { yes: true }, '"Website form" is not the ID of a service account.'],
      [["set", "shelves.shelf", "s 1", `${ID}#x`], { level: "read" }, `"${ID}#x" is not the ID of a service account.`],
      [["replace-key", `${SERVER}/app/shelves/s1`, "../x"], { yes: true }, '"../x" is not the ID of a service account.'],
      [["replace-key", "shelves.shelf", "s 1", ID], {}, "Confirm with --yes."],
      [["replace-key", "shelves.shelf", "s 1", KEY], { yes: true }, `This object has no service account with the ID "${KEY}".`],
    ] as const) {
      const { refused, asked } = await invoke([...args], { ...flags });
      expect(refused).toContain(message);
      expect(changes(asked)).toEqual([]);
    }
  });

  describe("--expires takes the three forms that it names, and guesses nothing", () => {
    beforeEach(() => void setSystemTime(new Date("2027-03-10T10:00:00Z")));
    afterEach(() => void setSystemTime());
    const wrong = ["45", "40", "30", "6.7.2027", "12.1.2028", "30.06.2027", "2027-02-31", "2027-6-30", "2027-06-30 10:00", "soon", ""];
    test.each([
      ["add", ["shelves.shelf", "s 1"], { name: "A", level: "read" }, (end: unknown) => ({ name: "A", level: "read", key: end })],
      ["replace-key", ["shelves.shelf", "s 1", ID], { yes: true }, (end: unknown) => end],
    ] as const)("%s", async (command, args, flags, body) => {
      for (const expires of wrong) {
        const { refused, asked } = await invoke([command, ...args], { ...flags, expires });
        expect([expires, refused, asked]).toEqual([
          expires,
          '--expires takes a number of days such as "90d", a date such as "2027-06-30", or "never".',
          [],
        ]);
      }
      for (const [expires, expiresAt] of [
        ["45d", "2027-04-24T10:00:00.000Z"],
        ["90d", "2027-06-08T10:00:00.000Z"],
        ["2027-06-30", "2027-06-30T00:00:00.000Z"],
        ["2028-02-29", "2028-02-29T00:00:00.000Z"],
        ["never", null],
      ] as const) {
        const { refused, asked } = await invoke([command, ...args], { ...flags, expires });
        expect([refused, changes(asked).map((sent) => sent.body)]).toEqual([null, [body({ expiresAt })]]);
      }
    });
  });

  // Every command as somebody types it who does not know it yet: with nothing, too little, too much and the wrong thing.
  test("too few, too many and wrong arguments are answered with a whole sentence, before any request", async () => {
    const object = "Name the object with its type and its ID, such as inventory.item 42, or with its Cloud link.";
    const objectDe = "Nenne das Objekt mit Typ und ID, zum Beispiel inventory.item 42, oder mit seinem Cloud-Link.";
    const one = "Name one service account by its ID after the object. `cld service-accounts ls` shows the IDs.";
    const link = `${SERVER}/app/shelves/s1`;
    const flagsOf: Record<string, CloudCliFlags> = { ls: {}, add: { name: "A", level: "read" }, set: { level: "read" } };
    for (const command of ["ls", "add", "set", "replace-key", "rm"]) {
      const flags = flagsOf[command] ?? { yes: true };
      const known = ["set", "replace-key", "rm"].includes(command);
      const cases: [string[], string][] = [
        [[], object],
        [["shelves.shelf"], object],
        [["shelves", "s 1"], object],
        [["shelves.shelf", "s 1", ...(known ? [ID] : []), "more"], "Unexpected argument: more"],
        [[link, ...(known ? [ID] : []), "more"], "Unexpected argument: more"],
      ];
      if (known) cases.push([["shelves.shelf", "s 1"], one], [[link], one]);
      for (const [args, words] of cases) {
        const { refused, asked } = await invoke([command, ...args], flags);
        expect([command, args, refused]).toEqual([command, args, words]);
        expect(asked).toEqual([]);
      }
      expect((await invoke([command], flags, { locale: "de" })).refused).toBe(objectDe);
    }
  });

  test("a disabled and a waiting account get no key, and the command says why before anybody confirms", async () => {
    for (const [status, words] of [
      ["disabled", "An administrator has disabled this service account, so it gets no key. Only an administrator can enable it."],
      ["waiting", "The application has not taken this service account over yet. Until then it gets no key."],
    ] as const)
      for (const yes of [false, true]) {
        const pagination = { page: 1, per_page: 100, total: 1, total_pages: 1, has_next: false };
        const { refused, asked } = await invoke(
          ["replace-key", "shelves.shelf", "s 1", ID],
          { yes },
          {
            respond: ({ path }) =>
              path.startsWith(`${PATH}/s%201?`) ? Response.json({ items: [{ ...account, status }], pagination }) : undefined,
          },
        );
        expect(refused).toBe(words);
        expect(changes(asked)).toEqual([]);
      }
  });

  test("a wrong name and a key file that cannot be created are refused in words, and nothing changes", async () => {
    const missing = join(await directory(), "missing", "form.key");
    const object = ["shelves.shelf", "s 1"];
    for (const [args, flags, words] of [
      [["add", ...object], { name: " ", level: "read" }, "--name takes 1 to 120 characters."],
      [["add", ...object], { name: "x".repeat(121), level: "read" }, "--name takes 1 to 120 characters."],
      [["set", ...object, ID], { name: "" }, "--name takes 1 to 120 characters."],
      [
        ["add", ...object],
        { name: "A", level: "read", out: missing },
        `The key file cannot be created, so nothing was changed: ${missing}. Check that its directory exists and that you may write there.`,
      ],
    ] as const) {
      const { refused, asked } = await invoke([...args], { ...flags });
      expect(refused).toBe(words);
      expect(changes(asked)).toEqual([]);
    }
  });

  test("an account argument that is no ID is refused before the first request", async () => {
    for (const command of ["set", "rm", "replace-key"])
      for (const words of [["shelves.shelf", "s 1"], [`${SERVER}/app/shelves/s1`]]) {
        const { refused, asked } = await invoke([command, ...words, "Website form"], command === "set" ? { level: "read" } : { yes: true });
        expect(refused).toBe('"Website form" is not the ID of a service account. `cld service-accounts ls` shows the IDs.');
        expect(asked).toEqual([]);
      }
  });

  test.each(["a#b", "a?b", "a/b", "a%b", "../x"])("the ID %s of an object is one part of the address", async (id) => {
    const at = `${PATH}/${encodeURIComponent(id)}`;
    expect((await invoke(["ls", "shelves.shelf", id])).asked.at(-1)?.path).toBe(`${at}?page=1&per_page=50`);
    for (const [args, flags, path] of [
      [["add", "shelves.shelf", id], { name: "A", level: "read" }, at],
      [["set", "shelves.shelf", id, ID], { level: "read" }, `${at}/${ID}`],
      [["replace-key", "shelves.shelf", id, ID], { yes: true }, `${at}/${ID}/key/${KEY}/replace`],
      [["rm", "shelves.shelf", id, ID], { yes: true }, `${at}/${ID}`],
    ] as const)
      expect(changes((await invoke([...args], { ...flags })).asked).map((next) => next.path)).toEqual([path]);
  });

  test.each([".", ".."])("an object with the ID %s is refused, because an address would drop it", async (id) => {
    for (const [args, flags] of [
      [["ls", "shelves.shelf", id], {}],
      [["add", "shelves.shelf", id], { name: "A", level: "read" }],
      [["rm", "shelves.shelf", id, ID], { yes: true }],
    ] as const) {
      const { refused, asked } = await invoke([...args], { ...flags });
      expect(refused).toBe(`An object with the ID "${id}" cannot have service accounts. Check the ID of the object.`);
      expect((await invoke([...args], { ...flags }, { locale: "de" })).refused).toBe(
        `Ein Objekt mit der ID „${id}“ kann keine Dienstkonten haben. Prüfe die ID des Objekts.`,
      );
      expect(asked.filter(({ path }) => !path.startsWith("/api/resources/types/"))).toEqual([]);
    }
  });

  test.each([
    ["the connection ends", () => new TypeError("fetch failed")],
    ["the gateway gives up", () => new Response("<h1>Gateway timeout</h1>", { status: 504 })],
    ["the application fails", () => Response.json({ code: "INTERNAL_ERROR", message: "x" }, { status: 500 })],
    ["the answer breaks off", () => new Response('{"account":', { status: 200 })],
  ])("a change without a clear answer says what may have happened: %s", async (_, lost) => {
    const file = join(await directory(), "lost.key");
    const respond: Respond = ({ method, path }) => (method === "GET" || path.startsWith("/api/resources/") ? undefined : lost());
    const run = async (args: string[], flags: CloudCliFlags, locale?: string) => {
      const { refused, asked } = await invoke(args, flags, { respond, locale });
      // Nothing goes out a second time on its own.
      expect(changes(asked)).toHaveLength(1);
      return refused;
    };
    const add = ["add", "shelves.shelf", "s 1"];
    expect(await run(add, { name: "A", level: "read", out: file })).toBe(
      "No answer arrived. The service account may exist already. Look with `cld service-accounts ls` before you run this again. If it is there, get a key that you can see with `cld service-accounts replace-key`.",
    );
    expect(await run(["replace-key", "shelves.shelf", "s 1", ID], { yes: true, out: file })).toBe(
      "No answer arrived. The old key may have stopped working already. Run this once more to get a key that you can see.",
    );
    expect(await stat(file).catch(() => "no file")).toBe("no file");
    for (const [args, flags] of [
      [add, { name: "A", level: "read", "no-key": true }],
      [["set", "shelves.shelf", "s 1", ID], { level: "read" }],
    ] as const)
      expect(await run([...args], { ...flags })).toStartWith("No answer arrived. The change may have been made already.");
    // Deleting reads nothing from the answer, so its status alone decides.
    const answer = lost();
    if (answer instanceof Error || !answer.ok)
      expect(await run(["rm", "shelves.shelf", "s 1", ID], { yes: true })).toStartWith("No answer arrived.");
    expect(await run(add, { name: "A", level: "read" }, "de")).toStartWith(
      "Es kam keine Antwort. Das Dienstkonto gibt es vielleicht schon.",
    );
  });

  test("a key that cannot be written to its file names the account that has it", async () => {
    const folder = await directory();
    const probe = await open(join(folder, "probe"), "w");
    const full = spyOn(Object.getPrototypeOf(probe), "writeFile").mockRejectedValue(new Error("ENOSPC"));
    try {
      const file = join(folder, "full.key");
      const { refused, text } = await invoke(["add", "shelves.shelf", "s 1"], { name: "A", level: "read", out: file });
      expect(refused).toBe(
        `The new key could not be written to ${file}, and it cannot be shown again. The service account ${ID} has it already. Replace it with \`cld service-accounts replace-key\`.`,
      );
      expect(text).not.toContain(TOKEN);
      expect(await readdir(folder)).toEqual(["probe"]);
    } finally {
      full.mockRestore();
      await probe.close();
    }
  });

  test("ls names the last run of a Code as its last use", async () => {
    const code = {
      ...account,
      key: null,
      managedBy: { appId: "core", for: { type: "core.code", id: "c1" }, lastRunAt: "2027-01-02T15:02:00Z" },
    };
    const respond: Respond = ({ path }) =>
      path.startsWith(PATH)
        ? Response.json({ items: [code], pagination: { page: 1, per_page: 50, total: 1, total_pages: 1, has_next: false } })
        : undefined;
    const { printed } = await invoke(["ls", "shelves.shelf", "s 1"], {}, { respond });
    expect(printed[1]).toEqual(["Website form", "edit", "no key", "—", "2027-01-02T15:02:00Z", "active", "core.code", ID]);
  });

  test("set changes only what was named, and rm deletes the account", async () => {
    const set = await invoke(["set", "shelves.shelf", "s 1", ID], { level: "read" });
    expect(changes(set.asked)).toEqual([{ method: "PATCH", path: `${PATH}/s%201/${ID}`, body: { level: "read" } }]);
    const removed = await invoke(["rm", `${SERVER}/app/shelves/s1`, ID], { yes: true }, { output: "json" });
    expect(changes(removed.asked)).toEqual([{ method: "DELETE", path: `${PATH}/s%201/${ID}`, body: undefined }]);
    expect(removed.printed).toEqual([{ id: ID, deleted: true }]);
    const text = await invoke(["rm", "shelves.shelf", "s 1", ID], { yes: true });
    expect(text.printed).toEqual(["Service account deleted."]);
  });

  test("rm says that an account is gone when it was there a moment ago, and sends no deletion for one that never was", async () => {
    const empty = () => Response.json({ items: [], pagination: { page: 1, per_page: 100, total: 0, total_pages: 0, has_next: false } });
    const notFound = () => Response.json({ code: "NOT_FOUND", message: "x" }, { status: 404 });
    /** The list before and after the deletion that finds nothing. */
    const lists = (...answers: (() => Response | undefined)[]): Respond => {
      return ({ method, path }) => (method === "DELETE" ? notFound() : path.startsWith(PATH) ? answers.shift()?.() : undefined);
    };
    const rm = ["rm", "shelves.shelf", "s 1", ID];
    const shown = () => undefined;
    const gone = await invoke(rm, { yes: true }, { respond: lists(shown, empty) });
    expect(gone).toMatchObject({
      refused: null,
      printed: [
        "The service account is gone already. This command deleted it and the answer got lost, or somebody else deleted it at the same time.",
      ],
    });
    const german = await invoke(rm, { yes: true }, { respond: lists(shown, empty), locale: "de" });
    expect(german.printed).toEqual([
      "Das Dienstkonto ist schon gelöscht. Entweder hat es dieser Befehl gelöscht und die Antwort ging verloren, oder jemand anderes hat es gleichzeitig gelöscht.",
    ]);
    // Without a look at the object nobody knows, so nothing is claimed. The same goes for an account that is still there.
    for (const after of [notFound, shown])
      expect((await invoke(rm, { yes: true }, { respond: lists(shown, after) })).refused).toContain(
        "does not exist, or you have no access to it",
      );
    const never = await invoke(rm, { yes: true }, { respond: lists(empty) });
    expect([never.refused, changes(never.asked)]).toEqual([`This object has no service account with the ID "${ID}".`, []]);
  });

  test("an account ID in capitals names the same account in every command", async () => {
    const lettered = "abcdef00-0000-4000-8000-00000000000a";
    const items = [{ ...account, id: lettered }];
    const pagination = { page: 1, per_page: 100, total: 1, total_pages: 1, has_next: false };
    const respond: Respond = ({ method, path }) =>
      method === "GET" && path.startsWith(PATH) ? Response.json({ items, pagination }) : undefined;
    for (const [command, flags, method, path] of [
      ["set", { level: "read" }, "PATCH", lettered],
      ["replace-key", { yes: true }, "POST", `${lettered}/key/${KEY}/replace`],
      ["rm", { yes: true }, "DELETE", lettered],
    ] as const) {
      const { refused, asked } = await invoke([command, "shelves.shelf", "s 1", lettered.toUpperCase()], { ...flags }, { respond });
      expect(refused).toBeNull();
      expect(changes(asked)).toMatchObject([{ method, path: `${PATH}/s%201/${path}` }]);
    }
  });

  test("the sign-in command names the profile in use, quoted for a shell", async () => {
    const respond: Respond = ({ path }) =>
      path.startsWith(PATH) ? Response.json({ code: "ADMIN_SCOPE_REQUIRED", message: "x" }, { status: 403 }) : undefined;
    for (const [profile, quoted] of [
      ["work", "work"],
      ["my cloud", "'my cloud'"],
      ["it's $(mine)", "'it'\\''s $(mine)'"],
    ] as const)
      expect((await invoke(["ls", "shelves.shelf", "s 1"], {}, { respond, profile })).refused).toEndWith(
        `sign in with: cld login ${quoted} --scope 'openid profile email offline_access read write admin'`,
      );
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
      { respond: withKey({ ...account.key, state: "expired" }) },
    );
    // The server says whether a key works: this computer has the wrong time for the end of this one.
    const works = await invoke(
      ["replace-key", "shelves.shelf", "s 1", ID],
      { yes: true },
      { respond: withKey({ ...account.key, expiresAt: "2020-01-01T00:00:00Z" }) },
    );
    expect(changes(works.asked)[0]?.body).toEqual({});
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
    [
      403,
      "API_KEY_CANNOT_CHANGE_KEYS",
      `It can create an account without a key: add --no-key. For everything else sign in with: ${LOGIN}`,
      `Ein Konto ohne Schlüssel kann er erstellen: add --no-key. Für alles andere melde dich an mit: ${LOGIN}`,
    ],
    [
      403,
      "ADMIN_SCOPE_REQUIRED",
      `it does not have the scope "admin". If you manage the object, sign in with: ${LOGIN}`,
      `weil ihr der Scope „admin“ fehlt. Wenn du das Objekt verwaltest, melde dich an mit: ${LOGIN}`,
    ],
    [403, "FORBIDDEN", "Only people who manage this object", "Nur wer dieses Objekt verwaltet"],
    [404, "NOT_FOUND", "does not exist, or you have no access to it", "gibt es nicht, oder du hast keinen Zugriff"],
    [403, "SERVICE_ACCOUNT_MANAGED", "takes care of this service account", "kümmert sich Cloud oder die Anwendung"],
    [503, "UNAVAILABLE", "does not answer at the moment", "antwortet gerade nicht"],
    [500, "INTERNAL", "does not answer at the moment", "antwortet gerade nicht"],
    [401, "UNAUTHENTICATED", `Sign in with: ${LOGIN}`, `Melde dich an mit: ${LOGIN}`],
    [409, "CONFLICT", "Something changed at the same time", "Gleichzeitig hat sich etwas geändert"],
    [429, "TOO_MANY_REQUESTS", "Too many requests. Wait a moment", "Zu viele Anfragen. Warte einen Moment"],
  ])("%i %s has a sentence that says what is the matter", async (status, code, english, german) => {
    const respond: Respond = ({ path }) =>
      path.startsWith("/api/resources/types") ? Response.json({ code, message: "x" }, { status }) : undefined;
    expect((await invoke(["ls", "shelves.shelf", "s 1"], {}, { respond })).refused).toContain(english);
    expect((await invoke(["ls", "shelves.shelf", "s 1"], {}, { respond, locale: "de" })).refused).toContain(german);
  });

  test("an end that the server refuses names --expires, and an account that is stopped meanwhile says so", async () => {
    const add = [["add", "shelves.shelf", "s 1"], { name: "A", level: "read", expires: "2020-01-01" }] as const;
    const replace = [["replace-key", "shelves.shelf", "s 1", ID], { yes: true, expires: "0d" }] as const;
    for (const [[args, flags], code, english, german] of [
      [
        add,
        "API_KEY_END_IN_PAST",
        "The key would have ended already. Give --expires a later end",
        "Gib mit --expires ein späteres Ende an",
      ],
      [
        replace,
        "API_KEY_END_IN_PAST",
        "The key would have ended already. Give --expires a later end",
        "Gib mit --expires ein späteres Ende an",
      ],
      [replace, "SERVICE_ACCOUNT_NOT_ACTIVE", "is not active, so it gets no key", "ist nicht aktiv, deshalb bekommt es keinen Schlüssel"],
    ] as const) {
      const respond: Respond = ({ method, path }) =>
        method === "POST" && path.startsWith(PATH) ? Response.json({ code, message: "x" }, { status: 400 }) : undefined;
      expect((await invoke([...args], { ...flags }, { respond })).refused).toContain(english);
      expect((await invoke([...args], { ...flags }, { respond, locale: "de" })).refused).toContain(german);
    }
  });

  test("a link is only called unknown when Cloud says so", async () => {
    const refusedWith = async (status: number) =>
      (await invoke(["ls", `${SERVER}/app/shelves/s1`], {}, { respond: () => Response.json({ message: "x" }, { status }) })).refused;
    for (const status of [400, 404]) expect(await refusedWith(status)).toStartWith("Cloud does not know what this link leads to.");
    expect(await refusedWith(401)).toContain("Sign in with: cld login");
    expect(await refusedWith(429)).toStartWith("Too many requests.");
    expect(await refusedWith(503)).toEndWith("does not answer at the moment. Try again shortly.");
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
