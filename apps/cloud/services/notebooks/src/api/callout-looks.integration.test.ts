import { afterAll, beforeAll, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { coreSettings, serviceAccountCredentials } from "@k2b/cloud/services";
import { createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { dataColors } from "@k2b/ui/v2";
import { uniqueCallerAddress } from "../../../../../../scripts/fixtures/caller-address";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../../scripts/fixtures/test-short-id";
import "../../../../../../scripts/fixtures/authorization-preload";
import type { CalloutLook } from "../lib/callout-looks";
import { migrate } from "../migrate";
import { notebooksService } from "../service";
import { workspaceOutbox } from "../service/workspace-events";
import notebooksApi from ".";

const suite = suiteFor("database", "nats", "valkey");
setDefaultTimeout(60_000);

type Init = { method?: string; body?: unknown; locale?: string };
type Caller = (path: string, init?: Init) => Promise<Response>;

const caller =
  (headers: Record<string, string>): Caller =>
  async (path, init) =>
    notebooksApi.request(path, {
      method: init?.method ?? "GET",
      headers: {
        "x-forwarded-for": uniqueCallerAddress(),
        "accept-language": init?.locale ?? "en",
        ...headers,
        ...(init?.body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(init?.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });

const notebook = { id: crypto.randomUUID(), shortId: testShortId() };
const open = { id: crypto.randomUUID(), shortId: testShortId() };
const users: string[] = [];
const accounts: string[] = [];
const grants = new Map<string, string>();

type Principal = { user: string } | { account: string } | { everyone: "public" | "authenticated" };
const grant = async (notebookId: string, principal: Principal, permission: "read" | "write" | "admin") => {
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO auth.access (user_id, service_account_id, authenticated_only, permission)
    VALUES (${"user" in principal ? principal.user : null}::uuid, ${"account" in principal ? principal.account : null}::uuid,
      ${"everyone" in principal && principal.everyone === "authenticated"}, ${permission})
    RETURNING id`;
  await sql`INSERT INTO notebooks.notebook_access (notebook_id, access_id) VALUES (${notebookId}::uuid, ${row!.id}::uuid)`;
  grants.set("user" in principal ? principal.user : row!.id, row!.id);
  return row!.id;
};

const person = async (name: string, options: { admin?: boolean } = {}) => {
  const id = crypto.randomUUID();
  await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name, admin)
    VALUES (${id}::uuid, ${`boxes-${id}`}, 'local', 'user', ${name}, ${options.admin ?? false})`;
  users.push(id);
  return { id, call: caller({ cookie: `session_token=${await createTestSession(id)}` }) };
};

const machine = async (kind: "agent" | "bound", scopes: string[], boundTo?: string) => {
  const [account] = boundTo
    ? await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
        VALUES (${`Boxes ${crypto.randomUUID()}`}, 'resource_bound', 'notebooks', 'notebook', ${boundTo}) RETURNING id`
    : await sql<
        { id: string }[]
      >`INSERT INTO auth.service_accounts (name, kind) VALUES (${`Boxes ${crypto.randomUUID()}`}, 'agent') RETURNING id`;
  accounts.push(account!.id);
  const token = await serviceAccountCredentials.createApiToken({ serviceAccountId: account!.id, name: "boxes", scopes });
  if (!token.ok) throw new Error(token.error.message);
  return { id: account!.id, call: caller({ authorization: `Bearer ${token.data.token}` }) };
};

const path = (kind = "", of = notebook.shortId) => `/${of}/callouts${kind && `/${encodeURIComponent(kind)}`}`;
const change = (call: Caller, kind: string, body: unknown, locale?: string) => call(path(kind), { method: "PATCH", body, locale });
const reset = (call: Caller, kind: string) => call(path(kind), { method: "DELETE" });
const looks = async (call: Caller, of?: string) => (await (await call(path("", of))).json()) as CalloutLook[];
const traces = async () => {
  const activity = await sql<{ action: string; metadata: unknown; actor_id: string }[]>`
    SELECT action, metadata, actor_id FROM notebooks.activity_events
    WHERE notebook_id = ${notebook.id}::uuid AND action LIKE 'callout.%' ORDER BY id`;
  const events = await sql<{ payload: unknown }[]>`
    SELECT payload FROM notebooks.workspace_outbox WHERE notebook_id = ${notebook.id}::uuid
      AND payload->'scopes' = '["callouts"]'::jsonb ORDER BY seq`;
  return { activity: [...activity], events: events.map((row) => row.payload) };
};
const clear = async () => {
  await sql`DELETE FROM notebooks.callout_looks WHERE notebook_id = ${notebook.id}::uuid`;
  await sql`DELETE FROM notebooks.activity_events WHERE notebook_id = ${notebook.id}::uuid`;
  await sql`DELETE FROM notebooks.workspace_outbox WHERE notebook_id = ${notebook.id}::uuid`;
};

suite("the look of a notebook's boxes", () => {
  let writer: Awaited<ReturnType<typeof person>>;
  let second: Awaited<ReturnType<typeof person>>;
  let reader: Awaited<ReturnType<typeof person>>;
  /** Twenty more people who can edit, for changes at the same moment. */
  let crowd: Awaited<ReturnType<typeof person>>[];

  // Live messages stay in the outbox, where the tests read them.
  let previousRate: number | undefined;
  let delivery: { mockRestore: () => void } | undefined;

  beforeAll(async () => {
    delivery = spyOn(workspaceOutbox, "notify").mockResolvedValue(undefined);
    await migrate();
    // One person sends more requests here than the API takes from one in a second.
    previousRate = await coreSettings.get<number>("security.rate_limit_per_second");
    await coreSettings.set("security.rate_limit_per_second", 1000);
    await sql`INSERT INTO notebooks.notebooks (id, short_id, name)
      VALUES (${notebook.id}::uuid, ${notebook.shortId}, 'Kitchen'), (${open.id}::uuid, ${open.shortId}, 'Notice board')`;
    [writer, second, reader] = await Promise.all([person("Ada Renz"), person("Ben Falk"), person("Cleo Marsh")]);
    crowd = await Promise.all(Array.from({ length: 20 }, (_, index) => person(`Writer ${index + 1}`)));
    for (const { id } of [writer, second, ...crowd]) await grant(notebook.id, { user: id }, "write");
    await grant(notebook.id, { user: reader.id }, "read");
    await grant(open.id, { everyone: "public" }, "read");
  });

  afterAll(async () => {
    delivery?.mockRestore();
    if (previousRate !== undefined) await coreSettings.set("security.rate_limit_per_second", previousRate);
    await sql`DELETE FROM notebooks.workspace_outbox WHERE notebook_id IN (${notebook.id}::uuid, ${open.id}::uuid)`;
    await sql`DELETE FROM notebooks.notebooks WHERE id IN (${notebook.id}::uuid, ${open.id}::uuid)`;
    for (const id of grants.values()) await sql`DELETE FROM auth.access WHERE id = ${id}::uuid`;
    for (const id of accounts) {
      await sql`DELETE FROM auth.service_account_credentials WHERE service_account_id = ${id}::uuid`;
      await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
    }
    for (const id of users) await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
  });

  test("reading needs read, changing needs write, and nobody else learns that the notebook exists", async () => {
    await clear();
    const stranger = await person("Dana Holt");
    const administrator = await person("Eve Stone", { admin: true });
    const agent = await machine("agent", ["read", "write"]);
    await grant(notebook.id, { account: agent.id }, "write");
    const limited = await machine("agent", ["read"]);
    await grant(notebook.id, { account: limited.id }, "write");
    const without = await machine("agent", ["read", "write"]);
    const key = await machine("bound", ["read", "write"], notebook.id);
    await grant(notebook.id, { account: key.id }, "write");
    const otherKey = await machine("bound", ["read", "write"], open.id);
    await grant(open.id, { account: otherKey.id }, "write");

    const statuses = async (call: Caller, of?: string) => {
      const body = { icon: "chef-hat" };
      return [
        (await call(path("", of))).status,
        (await call(path("recipe", of), { method: "PATCH", body })).status,
        (await call(path("recipe", of), { method: "DELETE" })).status,
      ];
    };
    expect(await statuses(caller({}))).toEqual([401, 401, 401]);
    expect(await statuses(writer.call)).toEqual([200, 200, 200]);
    expect(await statuses(reader.call)).toEqual([200, 403, 403]);
    expect(await statuses(administrator.call)).toEqual([200, 200, 200]);
    expect(await statuses(agent.call)).toEqual([200, 200, 200]);
    expect(await statuses(limited.call)).toEqual([200, 403, 403]);
    expect(await statuses(key.call)).toEqual([200, 200, 200]);
    for (const outside of [stranger, without, otherKey]) expect(await statuses(outside.call)).toEqual([404, 404, 404]);
    // A public notebook is open to everyone who is signed in; without a sign-in the API answers nobody.
    expect(await statuses(stranger.call, open.shortId)).toEqual([200, 403, 403]);
    expect(await statuses(caller({}), open.shortId)).toEqual([401, 401, 401]);

    // The same answer, word for word, as for a notebook that does not exist.
    const missing = testShortId();
    for (const init of [{}, { method: "PATCH", body: { icon: "chef-hat" } }, { method: "DELETE" }] satisfies Init[]) {
      const kind = init.method ? "recipe" : "";
      const answers = await Promise.all([notebook.shortId, missing].map((of) => stranger.call(path(kind, of), init)));
      expect(answers[0]!.status).toBe(404);
      expect(await answers[0]!.text()).toBe(await answers[1]!.text());
    }
  });

  test("a right that is taken away ends the next change, also one that already waits", async () => {
    await clear();
    const leaving = await person("Finn Adler");
    const first = await grant(notebook.id, { user: leaving.id }, "write");
    expect((await change(leaving.call, "recipe", { icon: "chef-hat" })).status).toBe(200);
    await sql`UPDATE auth.access SET permission = 'read' WHERE id = ${first}::uuid`;
    expect((await change(leaving.call, "recipe", { icon: "bulb" })).status).toBe(403);
    await sql`UPDATE auth.access SET permission = 'write' WHERE id = ${first}::uuid`;

    let waiting: Promise<Response> | undefined;
    await sql.begin(async (tx) => {
      const [holder] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      await tx`SELECT id FROM notebooks.notebooks WHERE id = ${notebook.id}::uuid FOR UPDATE`;
      waiting = change(leaving.call, "recipe", { icon: "bulb" });
      const deadline = performance.now() + 20_000;
      while (true) {
        const [blocked] = await sql<{ count: number }[]>`
          SELECT COUNT(*)::int AS count FROM pg_stat_activity WHERE ${holder!.pid}::int = ANY(pg_blocking_pids(pid))`;
        if (blocked!.count > 0) break;
        if (performance.now() > deadline) throw new Error("The change did not wait for the notebook");
        await Bun.sleep(20);
      }
      await tx`DELETE FROM notebooks.notebook_access WHERE access_id = ${first}::uuid`;
    });
    expect((await waiting!).status).toBe(403);
    expect((await change(leaving.call, "recipe", { icon: "bulb" })).status).toBe(404);
    expect(await looks(writer.call)).toEqual([expect.objectContaining({ kind: "recipe", icon: "chef-hat" })]);
  });

  test("every spelling of a word is one kind, and a change touches only the fields that it names", async () => {
    await clear();
    const nfd = "übung im ort".normalize("NFD");
    const created = await change(writer.call, "  Übung im Ort ", { icon: "chef-hat" });
    expect(created.status).toBe(200);
    const look = {
      kind: "übung im ort",
      word: "Übung im Ort",
      icon: "chef-hat",
      color: "zinc",
      colorTo: null,
      angle: null,
      showName: true,
    };
    expect(await created.json()).toEqual(look);
    const step = async (kind: string, body: unknown) => (await change(writer.call, kind, body)).json();
    expect(await step(nfd, { color: "#B45309" })).toEqual({ ...look, color: "#b45309" });
    expect(await step("ÜBUNG IM ORT", { colorTo: "rose", angle: 0 })).toEqual({ ...look, color: "#b45309", colorTo: "rose", angle: 0 });
    expect(await step(nfd, { angle: 359 })).toMatchObject({ colorTo: "rose", angle: 359 });
    expect(await step(nfd, { colorTo: "#0e7490" })).toMatchObject({ colorTo: "#0e7490", angle: 359 });
    expect(await step(nfd, { showName: false })).toMatchObject({ icon: "chef-hat", colorTo: "#0e7490", angle: 359, showName: false });
    // Without its second colour a gradient has no direction either.
    expect(await step(nfd, { colorTo: null })).toEqual({ ...look, color: "#b45309", showName: false });
    expect(await looks(reader.call)).toEqual([{ ...look, color: "#b45309", showName: false }]);
    expect(await looks(reader.call, open.shortId)).toEqual([]);
  });

  test("a look that equals the default is not stored, and a change of nothing leaves no trace", async () => {
    await clear();
    // `tip` has a default of its own; naming it changes nothing.
    expect(await (await change(writer.call, "Tip", { icon: "bulb", color: "emerald", showName: true })).json()).toMatchObject({
      kind: "tip",
    });
    expect((await reset(writer.call, "tip")).status).toBe(200);
    expect(await looks(writer.call)).toEqual([]);
    expect(await traces()).toEqual({ activity: [], events: [] });

    await change(writer.call, "Tip", { icon: "chef-hat" });
    await change(writer.call, "tip", { color: "rose" });
    await change(second.call, "TIP", { color: "rose" });
    await change(second.call, "tip", { icon: "bulb" });
    // The last of these changes makes it the default again.
    await change(second.call, "tip", { color: "emerald" });
    expect(await looks(writer.call)).toEqual([]);
    await change(writer.call, "danger", { colorTo: "amber", angle: 90 });
    expect(await (await reset(second.call, "Danger")).json()).toMatchObject({
      icon: "alert-octagon",
      color: "red",
      colorTo: null,
      angle: null,
    });
    expect(await looks(writer.call)).toEqual([]);

    const { activity, events } = await traces();
    const entry = (actor: { id: string }, action: string, kind: string, word: string) => ({
      action,
      metadata: { kind, word },
      actor_id: actor.id,
    });
    expect(activity).toEqual([
      entry(writer, "callout.changed", "tip", "Tip"),
      entry(writer, "callout.changed", "tip", "Tip"),
      entry(second, "callout.changed", "tip", "Tip"),
      entry(second, "callout.changed", "tip", "Tip"),
      entry(writer, "callout.changed", "danger", "danger"),
      entry(second, "callout.reset", "danger", "danger"),
    ]);
    expect(events).toEqual(
      activity.map(() => ({ v: 1, type: "workspace.invalidated", notebookId: notebook.id, reason: "bulk", scopes: ["callouts"] })),
    );
    // The activity of the notebook names the person, the kind and the time.
    const shown = (await (await writer.call(`/overview/activity?notebook=${notebook.shortId}&limit=1`)).json()) as { data: unknown[] };
    expect(shown.data).toEqual([
      expect.objectContaining({
        action: "callout.reset",
        note: null,
        metadata: { kind: "danger", word: "danger" },
        actor: expect.objectContaining({ kind: "user", displayName: "Ben Falk" }),
        lastOccurredAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      }),
    ]);
  });

  test("everything else is refused with its reason, in the caller's language, and changes nothing", async () => {
    await clear();
    await change(writer.call, "recipe", { icon: "chef-hat" });
    await change(writer.call, "gradient", { colorTo: "rose", angle: 90 });
    const before = await looks(writer.call);
    const refused = async (kind: string, body: unknown, reason: RegExp, locale?: string) => {
      const response = await change(writer.call, kind, body, locale);
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(((await response.json()) as { message: string }).message, JSON.stringify(body)).toMatch(reason);
    };
    for (const icon of ["no-such-icon", "ti:chef-hat", "ti ti-chef-hat", "Chef-Hat", "", "bulb\n", "<svg>"])
      await refused("recipe", { icon }, /icon/);
    for (const color of [
      "teal",
      "Amber",
      "gray",
      "#fff",
      "#12345",
      "#1234567",
      "#b4530980",
      "#b45309\n",
      "rgb(1,2,3)",
      "red;x",
      "constructor",
    ]) {
      await refused("recipe", { color }, /^The color/);
      await refused("recipe", { colorTo: color, angle: 90 }, /^The second color/);
    }
    for (const angle of [-1, 360, 90.5, 1e9]) await refused("recipe", { colorTo: "rose", angle }, /0 to 359/);
    await refused("recipe", { colorTo: "rose" }, /both/);
    await refused("recipe", { angle: 90 }, /both/);
    await refused("gradient", { colorTo: null, angle: 90 }, /both/);
    await refused("gradient", { angle: null }, /both/);
    await refused("recipe", {}, /at least one/);
    await refused("recipe", { opacity: 1 }, /opacity/);
    await refused("recipe", { icon: null }, /icon/);
    await refused("recipe", { angle: "90", colorTo: "rose" }, /angle/);
    for (const kind of ["🍰", "recipe|50", "a.b", "a".repeat(61), "-a", "recipe]"])
      await refused(kind, { icon: "bulb" }, /up to 60 letters/);
    expect((await reset(writer.call, "🍰")).status).toBe(400);
    await refused("recipe", { icon: "no-such-icon" }, /Dieses Symbol gibt es nicht/, "de");
    await refused("recipe", { colorTo: "rose" }, /Ein Verlauf braucht/, "de");
    expect(await looks(writer.call)).toEqual(before);
  });

  test("a notebook holds 100 looks, also when many more arrive at once", async () => {
    await clear();
    await sql`INSERT INTO notebooks.callout_looks (notebook_id, kind, word, icon, color, show_name)
      SELECT ${notebook.id}::uuid, 'kind ' || place, 'kind ' || place, 'chef-hat', 'amber', true FROM generate_series(1, 99) AS place`;
    const answers = await Promise.all(crowd.map(({ call }, index) => change(call, `new ${index}`, { icon: "bulb" })));
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, ...Array.from({ length: 19 }, () => 409)]);
    const refused = answers.find((answer) => answer.status === 409)!;
    expect(((await refused.json()) as { message: string }).message).toContain("at most 100 kinds");
    expect(await looks(writer.call)).toHaveLength(100);
    // The looks that are there can still change, and one that is reset makes room.
    expect((await change(writer.call, "kind 1", { icon: "bulb" })).status).toBe(200);
    expect((await change(writer.call, "one more", { icon: "bulb" })).status).toBe(409);
    expect((await reset(writer.call, "kind 1")).status).toBe(200);
    expect((await change(writer.call, "one more", { icon: "bulb" })).status).toBe(200);
  });

  test("when people change one kind at the same time, the last change counts and no half of one stays", async () => {
    await clear();
    const sent = crowd.map((_, index) => ({
      icon: ["bulb", "chef-hat", "bookmark", "note"][index % 4]!,
      color: dataColors[index % 9]!,
      colorTo: `#0000${String(index).padStart(2, "0")}`,
      angle: index,
      showName: index % 2 === 0,
    }));
    const answers = await Promise.all(sent.map((body, index) => change(crowd[index]!.call, "recipe", body)));
    expect(answers.map((answer) => answer.status)).toEqual(sent.map(() => 200));
    const [look] = await looks(reader.call);
    const { kind, word, ...shown } = look!;
    expect([kind, word]).toEqual(["recipe", "recipe"]);
    expect(sent.filter((body) => Bun.deepEquals(body, shown))).toHaveLength(1);
    const { activity } = await traces();
    expect(activity).toHaveLength(20);

    // Different fields of one kind both stay, whichever comes first.
    for (let round = 0; round < 5; round++) {
      const color = round % 2 ? "amber" : "cyan";
      const icon = round % 2 ? "bulb" : "chef-hat";
      await Promise.all([change(writer.call, "recipe", { color }), change(second.call, "recipe", { icon })]);
      expect((await looks(reader.call))[0]).toMatchObject({ ...shown, color, icon });
    }
  });

  test("a locked note keeps its text and time while the look of its boxes changes", async () => {
    await clear();
    const created = await notebooksService.note.create({
      data: { notebookId: notebook.id, contentMd: "# Pancakes\n\n> [!recipe] Batter\n> Mix.\n\n:::info\nOld form\n:::\n" },
      creatorId: null,
    });
    if (!created.ok) throw new Error(created.error);
    await sql`UPDATE notebooks.notes SET locked_at = now() WHERE id = ${created.data.id}::uuid`;
    const read = () => sql`SELECT * FROM notebooks.notes WHERE id = ${created.data.id}::uuid`;
    const before = await read();
    expect((await change(writer.call, "recipe", { icon: "chef-hat" })).status).toBe(200);
    expect((await change(writer.call, "info", { color: "rose" })).status).toBe(200);
    expect(await read()).toEqual(before);
    expect((await looks(reader.call)).map((look) => look.kind)).toEqual(["info", "recipe"]);
    // The state that an open page reads again after the live message carries them.
    const state = (await (await writer.call(`/${notebook.shortId}/workspace-state`)).json()) as { calloutLooks: CalloutLook[] };
    expect(state.calloutLooks).toEqual(await looks(reader.call));
  });

  test("the table refuses what the service refuses, goes with its notebook, and its migration runs again without a change", async () => {
    await clear();
    const other = { id: crypto.randomUUID(), shortId: testShortId() };
    await sql`INSERT INTO notebooks.notebooks (id, short_id, name) VALUES (${other.id}::uuid, ${other.shortId}, 'Garden')`;
    const insert = (row: Partial<Record<"kind" | "word" | "icon" | "color" | "color_to", string>> & { angle?: number }) => sql`
      INSERT INTO notebooks.callout_looks (notebook_id, kind, word, icon, color, color_to, angle, show_name)
      VALUES (${other.id}::uuid, ${row.kind ?? crypto.randomUUID()}, ${row.word ?? "Recipe"}, ${row.icon ?? "chef-hat"}, ${row.color ?? "amber"},
        ${row.color_to ?? null}, ${row.angle ?? null}, true)`;
    try {
      for (const color of dataColors) await insert({ color, color_to: color, angle: 359 });
      await insert({ kind: "recipe", color: "#b45309", color_to: "#0e7490", angle: 0 });
      for (const [row, constraint] of [
        [{ kind: "recipe" }, "callout_looks_pkey"],
        [{ kind: "" }, "callout_looks_kind_length"],
        [{ kind: "a".repeat(121) }, "callout_looks_kind_length"],
        [{ word: "a".repeat(61) }, "callout_looks_word_length"],
        [{ icon: "<svg>" }, "callout_looks_icon_name"],
        [{ icon: "a".repeat(65) }, "callout_looks_icon_name"],
        [{ color: "teal" }, "callout_looks_color"],
        [{ color: "#B45309" }, "callout_looks_color"],
        [{ color: "#b45309\n" }, "callout_looks_color"],
        [{ color_to: "teal", angle: 1 }, "callout_looks_color_to"],
        [{ color_to: "rose", angle: 360 }, "callout_looks_angle"],
        [{ color_to: "rose", angle: -1 }, "callout_looks_angle"],
        [{ color_to: "rose" }, "callout_looks_gradient"],
        [{ angle: 1 }, "callout_looks_gradient"],
      ] as const)
        await expect(insert(row), JSON.stringify(row)).rejects.toThrow(new RegExp(`"${constraint}"`));

      const rows = () => sql`SELECT * FROM notebooks.callout_looks WHERE notebook_id = ${other.id}::uuid ORDER BY kind`;
      const before = await rows();
      expect(before).toHaveLength(dataColors.length + 1);
      await migrate();
      expect(await rows()).toEqual(before);
      await sql`DELETE FROM notebooks.notebooks WHERE id = ${other.id}::uuid`;
      expect(await rows()).toHaveLength(0);
    } finally {
      await sql`DELETE FROM notebooks.notebooks WHERE id = ${other.id}::uuid`;
    }
  });
});
