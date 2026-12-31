import { describe, expect, test } from "bun:test";
import account from "./account";
import type { CloudCliContext, CloudCliFlags, CloudCliOutputMode } from "./index";

const SERVER = "https://cloud.example.test";
const PAGE = `${SERVER}/me/service-accounts`;
const PATH = "/api/me/service-accounts";
const id = (n: number) => `10000000-0000-4000-8000-00000000000${n}`;
const key = { id: id(9), state: "active", createdAt: "2027-01-01T00:00:00Z", expiresAt: "2099-06-30T00:00:00Z", lastUsedAt: null };
const backup = { id: id(1), name: "Backup", avatarHash: null, access: "own", status: "active", key, createdAt: "2027-01-01T00:00:00Z" };
const all = [
  backup,
  {
    ...backup,
    id: id(2),
    name: "Report",
    access: "owner",
    key: { ...key, id: id(8), expiresAt: null, lastUsedAt: "2027-02-01T00:00:00Z" },
  },
  { ...backup, id: id(3), name: "Empty", key: null },
  { ...backup, id: id(4), name: "Blocked", status: "disabled", key: { ...key, id: id(7), state: "account_disabled" } },
];
type Asked = { method: string; path: string };

const invoke = async (
  args: string[],
  flags: CloudCliFlags = {},
  {
    output = "text",
    locale,
    items = all,
    respond,
  }: { output?: CloudCliOutputMode; locale?: string; items?: typeof all; respond?: (asked: Asked) => Response | Error | undefined } = {},
) => {
  const asked: Asked[] = [];
  const printed: unknown[] = [];
  const errors: string[] = [];
  const ctx: CloudCliContext = {
    args: ["service-accounts", ...args],
    flags,
    options: { profile: "test", server: SERVER, token: "person", output, locale },
    getDefault: async () => undefined,
    setDefault: async () => undefined,
    createApiClient: () => {
      throw new Error("unused");
    },
    fetch: async (path, init) => {
      const next = { method: init?.method ?? "GET", path: String(path) };
      asked.push(next);
      const special = respond?.(next);
      if (special instanceof Error) throw special;
      if (special) return special;
      if (next.method === "GET") {
        const query = new URL(next.path, SERVER).searchParams;
        const [page, per_page] = [Number(query.get("page")), Number(query.get("per_page"))];
        const has_next = page * per_page < items.length;
        return Response.json({
          items: items.slice((page - 1) * per_page, page * per_page),
          pagination: { page, per_page, total: items.length, total_pages: Math.ceil(items.length / per_page), has_next },
        });
      }
      return Response.json(next.path.includes("/keys/") ? { ...backup, key: null } : { deleted: true });
    },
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
  const refused = await Promise.resolve(account.run(ctx)).then(
    () => null,
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );
  return { asked, printed, errors, refused };
};
const changes = (asked: Asked[]) => asked.filter(({ method }) => method !== "GET");

describe("cld account service-accounts", () => {
  test("list shows access, key and block of each account, and where to create one", async () => {
    const { printed, errors, refused } = await invoke(["list"]);
    expect(refused).toBeNull();
    expect(printed).toEqual([
      ["NAME", "ACCESS", "KEY ENDS", "KEY STATE", "LAST USED", "STATUS", "ID"],
      ["Backup", "only where you add it", "2099-06-30T00:00:00Z", "Active", "—", "Active", id(1)],
      ["Report", "everything you may do", "never", "Active", "2027-02-01T00:00:00Z", "Active", id(2)],
      ["Empty", "only where you add it", "no key", "—", "—", "Active", id(3)],
      ["Blocked", "only where you add it", "2099-06-30T00:00:00Z", "Account disabled", "—", "Disabled", id(4)],
    ]);
    expect(errors).toEqual([
      "Disabled: an administrator disabled this account. Only an administrator can enable it again. You can delete it.",
      `Create a service account with an API key on this page: ${PAGE}`,
    ]);
    const german = await invoke(["list"], {}, { locale: "de" });
    expect(german.printed[0]).toEqual(["NAME", "ZUGRIFF", "SCHLÜSSEL ENDET", "SCHLÜSSELSTATUS", "ZULETZT BENUTZT", "STATUS", "ID"]);
    expect(german.printed.at(-1)).toContain("Deaktiviert");
    expect(german.errors.join(" ")).toContain("Nur ein Administrator kann es wieder aktivieren.");
    // Nothing is disabled here, so nothing explains it. An empty list still says where to start.
    expect((await invoke(["list"], {}, { items: [] })).errors).toEqual([`Create a service account with an API key on this page: ${PAGE}`]);
  });

  test("list answers programs with what the server says, and pages through long lists", async () => {
    const { printed, errors } = await invoke(["list"], {}, { output: "json" });
    expect(printed).toMatchObject([{ items: all, pagination: { total: 4 } }]);
    expect(JSON.stringify(printed)).not.toContain("scopes");
    expect(errors).toEqual([]);
    const first = await invoke(["list"], { "per-page": "2" });
    expect(first.asked).toEqual([{ method: "GET", path: `${PATH}?page=1&per_page=2` }]);
    expect(first.errors[0]).toBe("Page 1 of 2. Use --page for the next one.");
  });

  test("remove-key ends the key and keeps the account, after a confirmation", async () => {
    const unsure = await invoke(["remove-key", id(1)]);
    expect(unsure.refused).toBe(
      'Programs that use the key of "Backup" can no longer sign in, and emails scheduled with it are not sent. Confirm with --yes.',
    );
    expect(changes(unsure.asked)).toEqual([]);
    const done = await invoke(["remove-key", id(1).toUpperCase()], { yes: true });
    expect(changes(done.asked)).toEqual([{ method: "DELETE", path: `${PATH}/${id(1)}/keys/${key.id}` }]);
    expect(done.printed).toEqual(['API key of "Backup" removed. The service account keeps its access.']);
    expect(done.errors).toEqual([`Nobody can sign in with this account until it gets a new key. Create one on this page: ${PAGE}`]);
    const german = await invoke(["remove-key", id(1)], { yes: true }, { locale: "de" });
    expect(german.errors).toEqual([
      `Mit diesem Konto kann sich niemand anmelden, bis es einen neuen Schlüssel bekommt. Erstelle ihn auf dieser Seite: ${PAGE}`,
    ]);
    expect((await invoke(["remove-key", id(1)], { yes: true }, { output: "json" })).printed).toEqual([{ ...backup, key: null }]);
    const none = await invoke(["remove-key", id(3)], { yes: true });
    expect([none.refused, changes(none.asked)]).toEqual(['"Empty" has no API key. There is nothing to remove.', []]);
  });

  test("delete removes the account after a confirmation, also one on a later page or a disabled one", async () => {
    const unsure = await invoke(["delete", id(1)], {}, { locale: "de" });
    expect(unsure.refused).toBe(
      "„Backup“ verliert sofort den API-Schlüssel und jeden Zugriff, damit geplante E-Mails werden nicht gesendet, und das lässt sich nicht rückgängig machen. Bestätige mit --yes.",
    );
    expect(changes(unsure.asked)).toEqual([]);
    const many = [...Array.from({ length: 120 }, (_, n) => ({ ...backup, id: crypto.randomUUID(), name: `Other ${n}` })), all[3]!];
    const done = await invoke(["delete", id(4)], { yes: true }, { items: many });
    expect(changes(done.asked)).toEqual([{ method: "DELETE", path: `${PATH}/${id(4)}` }]);
    expect(done.printed).toEqual(['Service account "Blocked" deleted.']);
    expect((await invoke(["delete", id(1)], { yes: true }, { output: "json" })).printed).toEqual([{ id: id(1), deleted: true }]);
  });

  test("a wrong name, ID, option or command changes nothing and says what is wrong", async () => {
    for (const command of ["remove-key", "delete"]) {
      const name = await invoke([command, "Backup"], { yes: true });
      expect([name.refused, name.asked]).toEqual([
        '"Backup" is not the ID of a service account. `cld account service-accounts list` shows the IDs.',
        [],
      ]);
      const unknown = await invoke([command, id(5)], { yes: true });
      expect(unknown.refused).toBe(
        `You have no service account with the ID "${id(5)}". \`cld account service-accounts list\` shows the IDs.`,
      );
      expect(changes(unknown.asked)).toEqual([]);
      const option = await invoke([command, id(1)], { yes: true, force: true });
      expect([option.refused, option.asked]).toEqual(["Unknown flag: --force", []]);
      expect((await invoke([command], { yes: true })).refused).toBe("Missing account-id.");
    }
    for (const command of ["disable", "enable", "create"]) {
      const { refused, asked } = await invoke([command, id(1)], { yes: true });
      expect([refused !== null, asked], command).toEqual([true, []]);
    }
  });

  test("a refusal says what to do, in the language of the person", async () => {
    const answers: [number, string, string][] = [
      [401, "cld login", "cld login"],
      [403, "Only you can see and change your service accounts.", "Deine Dienstkonten siehst und änderst nur du selbst."],
      [404, "no longer exists", "gibt es nicht mehr"],
      [409, "Run it again.", "Führe es noch einmal aus."],
      [429, "Wait a moment", "Warte einen Moment"],
    ];
    for (const [status, english, german] of answers)
      for (const [locale, words] of [
        ["en", english],
        ["de", german],
      ])
        for (const command of ["remove-key", "delete"]) {
          const respond = ({ method }: Asked) => (method === "DELETE" ? Response.json({ message: "raw" }, { status }) : undefined);
          const { refused, printed } = await invoke([command, id(1)], { yes: true }, { locale, respond });
          expect(refused, `${command} ${status}`).toContain(words!);
          expect(printed).toEqual([]);
        }
    const old = await invoke(["list"], {}, { respond: () => new Response("Not found", { status: 404 }) });
    expect(old.refused).toBe(
      `This Cloud is older than your cld and has no such command. Manage your API keys on this page: ${SERVER}/me/security?view=keys`,
    );
  });

  test("without a clear answer the change may have been made, so the person looks first", async () => {
    for (const answer of [() => new Error("connection lost"), () => Response.json({}, { status: 502 }), () => Response.json({ odd: true })])
      for (const command of ["remove-key", "delete"]) {
        const respond = ({ method }: Asked) => (method === "DELETE" ? answer() : undefined);
        const { refused, asked } = await invoke([command, id(1)], { yes: true }, { respond });
        expect(refused).toContain("The change may have been made already.");
        expect(changes(asked)).toHaveLength(1);
      }
  });

  test("help speaks the language of the person and names no command that is gone", async () => {
    expect(account.help("de")).toContain("Deine Dienstkonten");
    expect(account.help("en")).toContain("service-accounts");
    expect(account.help("en")).not.toContain("api-keys");
    for (const locale of ["en", "de"])
      expect((await invoke(["remove-key"], { help: true }, { locale })).printed.join("\n")).toContain("/me/service-accounts");
  });
});
