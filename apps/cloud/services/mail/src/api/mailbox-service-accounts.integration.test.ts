import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "@k2b/cloud";
import { serviceAccountCredentials } from "@k2b/cloud/services";
import { createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { Hono } from "hono";
import { initializeTestPlatform, suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import "../../../../../../scripts/fixtures/authorization-preload";
import { withAdminOAuth } from "../../../../../../scripts/fixtures/admin-oauth";
import { uniqueCallerAddress } from "../../../../../../scripts/fixtures/caller-address";
import { insertCodeAccount } from "../../../../../../scripts/fixtures/code-account";
import { objectServiceAccountsHttp } from "../../../../../../scripts/fixtures/object-service-accounts-http";
import { installFirstPartyModules } from "../../../../cli/test/fixtures/first-party";
import { mailCapabilities } from "../capabilities";
import { app } from "../config";
import { accountSorts } from "../service/account-sorts.test-fixture";
import mailApi from ".";

setDefaultTimeout(60_000);

type Headers = Record<string, string>;
type Level = "read" | "write" | "admin";
type Mailbox = { id: string; shortId: string };
type Account = { id: string; headers: Headers };

suiteFor(
  "database",
  "nats",
  "valkey",
)("the service accounts of a mailbox", () => {
  // Few people send all requests, and the limit counts them by person.
  useTestSettings({ "security.rate_limit_per_second": 1000 });
  const { addPerson, addCaller, addMailbox, assign, cleanUp } = accountSorts("mail-own-accounts");
  beforeAll(async () => {
    const { migrate } = await import("../migrate");
    await migrate();
    // Only the app that owns the mailbox may end it.
    await initializeTestPlatform("mail");
  });
  afterAll(async () => {
    await sql`DELETE FROM auth.service_accounts WHERE owned_by_type = 'mail.mailbox'`;
    await cleanUp();
  });

  /** Mounted as in the running application. */
  const router = new Hono().route("/", objectServiceAccountsHttp(app.meta, mailCapabilities)).route("/api/mail", mailApi);
  const send = async (headers: Headers, method: string, path: string, body?: unknown): Promise<Response> =>
    router.request(path, {
      method,
      headers: {
        ...headers,
        "x-forwarded-for": uniqueCallerAddress(),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const mail = (headers: Headers, method: string, path: string, body?: unknown) =>
    send(headers, method, `/api/mail/mailboxes${path}`, body);
  const accountsAt = (mailbox: Mailbox, path = "") => `/api/mail/_cloud/service-accounts/mailbox/${mailbox.shortId}${path}`;

  const signedIn = async () => {
    const person = await addPerson();
    return { ...person, headers: { cookie: `session_token=${await createTestSession(person.id)}` } };
  };
  const give = async (mailbox: Mailbox, column: "user_id" | "service_account_id", id: string, level: Level, assigned = false) => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.access ${sql({ [column]: id, permission: level })} RETURNING id`;
    const values = sql({ mailbox_id: mailbox.id, access_id: row!.id });
    if (assigned) await sql`INSERT INTO mail.mailbox_assigned_access ${values}`;
    else await sql`INSERT INTO mail.mailbox_access ${values}`;
    return row!.id;
  };
  const managed = async (subjects: readonly string[] = []) => {
    const mailbox = await addMailbox("Orders", subjects);
    const anna = await signedIn();
    await give(mailbox, "user_id", anna.id, "admin");
    return { mailbox, anna };
  };
  const create = async (by: Headers, mailbox: Mailbox, name: string, level: Level): Promise<Account> => {
    const response = await send(by, "POST", accountsAt(mailbox), { name, level, key: { expiresAt: null } });
    expect(response.status).toBe(201);
    const { account, key } = (await response.json()) as { account: { id: string }; key: { token: string } };
    return { id: account.id, headers: { authorization: `Bearer ${key.token}` } };
  };
  const listed = async (by: Headers, mailbox: Mailbox) => {
    const response = await send(by, "GET", accountsAt(mailbox));
    expect(response.status).toBe(200);
    const { items } = (await response.json()) as { items: { id: string; name: string; level: Level | null }[] };
    return items.map(({ name, level }) => `${name}: ${level}`).sort();
  };
  /** What the account gets at this mailbox, as the list of mailboxes says it. */
  const seen = async (by: { headers: Headers }, mailbox: Mailbox): Promise<string | number> => {
    const response = await mail(by.headers, "GET", "");
    if (!response.ok) return response.status;
    const found = ((await response.json()) as { id: string; permission: Level; accessScope: string }[]).find(
      ({ id }) => id === mailbox.shortId,
    );
    return found ? `${found.accessScope} ${found.permission}` : "none";
  };
  type Entry = { id: string; permission: Level; scope?: string; atRest?: true; principal: { serviceAccountId?: string } };
  const entryOf = async (by: Headers, mailbox: Mailbox, id: string) => {
    const response = await mail(by, "GET", `/${mailbox.shortId}/access`);
    expect(response.status).toBe(200);
    return ((await response.json()) as Entry[]).find(({ principal }) => principal.serviceAccountId === id);
  };
  const refusal = async (response: Response) => `${response.status} ${((await response.json()) as { code?: string }).code}`;

  test("each account has its own level in this mailbox, and only a person who manages the whole mailbox sees them", async () => {
    const { mailbox, anna } = await managed(["mine", "theirs"]);
    const { mailbox: other } = await managed();
    await give(other, "user_id", anna.id, "admin");
    const [editor, assignee, stranger] = [await signedIn(), await signedIn(), await signedIn()];
    await give(mailbox, "user_id", editor.id, "write");
    await give(mailbox, "user_id", assignee.id, "write", true);
    await assign(mailbox.conversations[0]!.id, { principal: { type: "user", userId: assignee.id } });
    const made = {
      read: await create(anna.headers, mailbox, "Reports", "read"),
      write: await create(anna.headers, mailbox, "Shipping notices", "write"),
      admin: await create(anna.headers, mailbox, "Backup", "admin"),
    };
    for (const [level, account] of Object.entries(made)) {
      expect(await seen(account, mailbox)).toBe(`mailbox ${level}`);
      expect(await seen(account, other)).toBe("none");
      expect((await mail(account.headers, "GET", `/${other.shortId}`)).status).toBe(404);
    }
    const code = await insertCodeAccount(`mail.mailbox:${mailbox.shortId}`, { title: "File delivery notes" });
    await give(mailbox, "service_account_id", code.id, "write");
    expect(await listed(anna.headers, mailbox)).toEqual([
      "Backup: admin",
      "File delivery notes: write",
      "Reports: read",
      "Shipping notices: write",
    ]);
    // Core looks after the account of a Code.
    expect(await refusal(await send(anna.headers, "PATCH", accountsAt(mailbox, `/${code.id}`), { level: "read" }))).toBe(
      "403 SERVICE_ACCOUNT_MANAGED",
    );

    for (const [who, caller, status] of [
      ["Edit", editor, 403],
      ["assigned conversations only", assignee, 404],
      ["no access", stranger, 404],
      ["an account with Edit", made.write, 403],
      ["an account with Manage", made.admin, 403],
      ["nobody", { headers: {} }, 401],
    ] as const)
      for (const [method, path, body] of [
        ["GET", "", undefined],
        ["POST", "", { name: "Mine", level: "read", key: null }],
        ["PATCH", `/${made.read.id}`, { level: "admin" }],
        ["DELETE", `/${made.read.id}`, undefined],
      ] as const)
        expect(`${who} ${method} ${(await send(caller.headers, method, accountsAt(mailbox, path), body)).status}`).toBe(
          `${who} ${method} ${status}`,
        );

    expect((await send(anna.headers, "PATCH", accountsAt(mailbox, `/${made.read.id}`), { level: "write" })).status).toBe(200);
    expect(await seen(made.read, mailbox)).toBe("mailbox write");
    expect((await send(anna.headers, "DELETE", accountsAt(mailbox, `/${made.read.id}`))).status).toBe(200);
    expect(await seen(made.read, mailbox)).toBe(401);
    expect(await entryOf(anna.headers, mailbox, made.read.id)).toBeUndefined();
    const [left] = await sql<
      { count: number }[]
    >`SELECT count(*)::int AS count FROM auth.access WHERE service_account_id = ${made.read.id}::uuid`;
    expect(left!.count).toBe(0);
  });

  test("a limit to assigned conversations stays with View and Edit, and Manage ends it for good", async () => {
    const { mailbox, anna } = await managed(["mine", "theirs"]);
    const account = await create(anna.headers, mailbox, "Replies", "write");
    const entry = (await entryOf(anna.headers, mailbox, account.id))!;
    const narrowed = await mail(anna.headers, "PATCH", `/${mailbox.shortId}/access/${entry.id}`, {
      permission: "write",
      scope: "assigned",
    });
    expect(narrowed.status).toBe(200);
    expect(await seen(account, mailbox)).toBe("assigned write");
    expect(await listed(anna.headers, mailbox)).toEqual(["Replies: write"]);
    for (const [level, access] of [
      ["read", "assigned read"],
      ["write", "assigned write"],
      ["admin", "mailbox admin"],
      ["write", "mailbox write"],
    ] as const) {
      expect((await send(anna.headers, "PATCH", accountsAt(mailbox, `/${account.id}`), { level })).status).toBe(200);
      expect(await seen(account, mailbox)).toBe(access);
      const now = await entryOf(anna.headers, mailbox, account.id);
      // It is the same entry all the time, so "Access" shows one row.
      expect(now).toMatchObject({ id: entry.id, permission: level });
      expect(now?.scope).toBe(access.startsWith("assigned") ? "assigned" : undefined);
    }
  });

  test("an account manages only its own mailbox and never counts as the last manager", async () => {
    const { mailbox, anna } = await managed();
    const other = await addMailbox("Invoices", []);
    const basis = await give(other, "user_id", anna.id, "admin");
    const account = await create(anna.headers, other, "Backup", "admin");
    const at = `/${mailbox.shortId}/access`;
    const principal = { type: "service_account", serviceAccountId: account.id };
    expect(await refusal(await mail(anna.headers, "POST", at, { principal, permission: "admin" }))).toContain(
      "ACCOUNT_MANAGES_ONLY_ITS_OBJECT",
    );
    expect((await mail(anna.headers, "POST", at, { principal, permission: "write" })).status).toBe(200);
    const entry = (await entryOf(anna.headers, mailbox, account.id))!;
    expect(await refusal(await mail(anna.headers, "PATCH", `${at}/${entry.id}`, { permission: "admin" }))).toContain(
      "ACCOUNT_MANAGES_ONLY_ITS_OBJECT",
    );
    // The section of a mailbox knows only the accounts of this mailbox.
    for (const [method, body] of [
      ["PATCH", { level: "admin" }],
      ["DELETE", undefined],
    ] as const)
      expect((await send(anna.headers, method, accountsAt(mailbox, `/${account.id}`), body)).status).toBe(404);
    expect(await listed(anna.headers, mailbox)).toEqual([]);
    expect(await seen(account, mailbox)).toBe("mailbox write");
    expect(await seen(account, other)).toBe("mailbox admin");

    const last = `/${other.shortId}/access/${basis}`;
    expect(await refusal(await mail(anna.headers, "DELETE", last))).toContain("LAST_MANAGER");
    expect(await refusal(await mail(anna.headers, "PATCH", last, { permission: "write" }))).toContain("LAST_MANAGER");
  });

  test("a sign-in does no more than its scopes allow", async () => {
    const { mailbox, anna } = await managed();
    const account = await create(anna.headers, mailbox, "Reports", "read");
    await withAdminOAuth(
      async ({ userId, oauthHeaders }) => {
        await give(mailbox, "user_id", userId, "admin");
        for (const scope of ["read", "read write"]) {
          const headers = await oauthHeaders(scope);
          expect((await send(headers, "GET", accountsAt(mailbox))).status).toBe(403);
          expect((await send(headers, "POST", accountsAt(mailbox), { name: "Mine", level: "read", key: null })).status).toBe(403);
          expect((await send(headers, "PATCH", accountsAt(mailbox, `/${account.id}`), { level: "admin" })).status).toBe(403);
          expect((await mail(headers, "DELETE", `/${mailbox.shortId}`)).status).toBe(403);
        }
        const full = await oauthHeaders("read write admin");
        expect((await send(full, "PATCH", accountsAt(mailbox, `/${account.id}`), { level: "write" })).status).toBe(200);
      },
      { admin: false },
    );
    expect(await seen(account, mailbox)).toBe("mailbox write");
  });

  test("an account works on after the person who created it is locked or gone", async () => {
    const { mailbox, anna } = await managed(["mine"]);
    const colleague = await signedIn();
    await give(mailbox, "user_id", colleague.id, "admin");
    const account = await create(anna.headers, mailbox, "Shipping notices", "write");
    const comment = () =>
      mail(account.headers, "POST", `/${mailbox.shortId}/conversations/${mailbox.conversations[0]!.shortId}/comments`, {
        body: "Sent today",
      });
    await sql`UPDATE auth.users SET status = 'locked' WHERE id = ${anna.id}::uuid`;
    expect((await mail(anna.headers, "GET", "")).status).toBe(401);
    expect(await seen(account, mailbox)).toBe("mailbox write");
    expect((await comment()).status).toBe(200);
    await sql`DELETE FROM auth.users WHERE id = ${anna.id}::uuid`;
    expect(await seen(account, mailbox)).toBe("mailbox write");
    expect((await comment()).status).toBe(200);
    expect(await listed(colleague.headers, mailbox)).toEqual(["Shipping notices: write"]);
  });

  test("deleting the mailbox ends its accounts for good, and restoring it brings back only the access of others", async () => {
    const { mailbox, anna } = await managed(["mine"]);
    const other = await addMailbox("Invoices", []);
    await give(other, "user_id", anna.id, "admin");
    const ended = await create(anna.headers, mailbox, "Shipping notices", "write");
    const neighbour = await create(anna.headers, other, "Reports", "read");
    const code = await insertCodeAccount(`mail.mailbox:${mailbox.shortId}`, { title: "File delivery notes" });
    await give(mailbox, "service_account_id", code.id, "write");
    const own = await addCaller("own", mailbox, { person: anna });
    const key = await serviceAccountCredentials.createApiToken({ serviceAccountId: own.id, name: "Own", scopes: null });
    if (!key.ok) throw new Error(key.error.message);
    const ownAccount = { headers: { authorization: `Bearer ${key.data.token}` } };
    for (const [at, id] of [
      [mailbox, neighbour.id],
      [mailbox, own.id],
      [other, ended.id],
    ] as const) {
      const principal = { type: "service_account", serviceAccountId: id };
      expect((await mail(anna.headers, "POST", `/${at.shortId}/access`, { principal, permission: "read" })).status).toBe(200);
    }
    await assign(mailbox.conversations[0]!.id, { principal: { type: "service_account", serviceAccountId: ended.id } });
    expect(await seen(ownAccount, mailbox)).toBe("mailbox read");

    expect((await mail(anna.headers, "DELETE", `/${mailbox.shortId}`)).status).toBe(200);
    for (const at of [mailbox, other]) expect(await seen(ended, at)).toBe(401);
    expect(await seen(ownAccount, mailbox)).toBe("none");
    expect(await seen(neighbour, mailbox)).toBe("none");
    expect(await seen(neighbour, other)).toBe("mailbox read");
    expect((await send(anna.headers, "GET", accountsAt(mailbox))).status).toBe(404);
    expect((await send(anna.headers, "POST", accountsAt(mailbox), { name: "Late", level: "read", key: null })).status).toBe(404);

    expect((await mail(anna.headers, "POST", `/${mailbox.shortId}/restore`)).status).toBe(200);
    expect(await listed(anna.headers, mailbox)).not.toContain("Shipping notices: write");
    for (const at of [mailbox, other]) expect(await seen(ended, at)).toBe(401);
    const left = await sql`SELECT id FROM auth.access WHERE service_account_id IN (${ended.id}::uuid, ${code.id}::uuid)`;
    expect(left).toHaveLength(0);
    // The entries of the others were kept, and they count again.
    expect(await seen(ownAccount, mailbox)).toBe("mailbox read");
    expect(await seen(neighbour, mailbox)).toBe("mailbox read");
    expect(
      (await mail(anna.headers, "GET", `/${mailbox.shortId}/conversations/${mailbox.conversations[0]!.shortId}/collaboration`)).status,
    ).toBe(200);
    expect(await seen(await create(anna.headers, mailbox, "Shipping notices", "write"), mailbox)).toBe("mailbox write");
  });

  test("an ID in other letters is another mailbox, and the accounts carry the stored one", async () => {
    const { mailbox, anna } = await managed();
    const shortId = `kA${mailbox.shortId.slice(2, 5)}x`;
    await sql`UPDATE mail.mailboxes SET short_id = ${shortId} WHERE id = ${mailbox.id}::uuid`;
    const named = { ...mailbox, shortId };
    const account = await create(anna.headers, named, "Reports", "read");
    for (const other of [shortId.toUpperCase(), shortId.toLowerCase(), mailbox.id]) {
      expect((await send(anna.headers, "GET", accountsAt({ ...mailbox, shortId: other }))).status).toBe(404);
      expect((await mail(anna.headers, "DELETE", `/${other}`)).ok).toBe(false);
    }
    expect(await seen(account, named)).toBe("mailbox read");
    const [stored] = await sql<{ owner: string }[]>`SELECT owned_by_id AS owner FROM auth.service_accounts WHERE id = ${account.id}::uuid`;
    expect(stored?.owner).toBe(shortId);
    expect((await mail(anna.headers, "DELETE", `/${shortId}`)).status).toBe(200);
    expect(await seen(account, named)).toBe(401);
  });

  // The deletion waits for the account, the change of the account for the third request, and that one for the deletion.
  // PostgreSQL looks for such a circle once, a second after a request begins to wait, and ends one of them.
  test.each([
    ["shares it", "POST", "/access"],
    ["changes the access of a person", "PATCH", "/access/:editor"],
    ["changes it", "PATCH", ""],
  ] as const)("requests that block each other answer 'try again' and leave nothing half done when one %s", async (_, method, path) => {
    const { mailbox, anna } = await managed();
    const stranger = await addPerson();
    const { id } = await create(anna.headers, mailbox, "Reports", "read");
    const editor = await give(mailbox, "user_id", (await addPerson()).id, "write");
    const body = {
      "/access": { principal: { type: "user", userId: stranger.id }, permission: "read" },
      "/access/:editor": { permission: "read" },
      "": { name: "Orders two" },
    }[path];
    const asked: Promise<Response>[] = [];
    const allWait = async (seconds: number) => {
      const deadline = performance.now() + 10_000;
      for (;;) {
        const [row] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock' AND clock_timestamp() - query_start > ${`${seconds}s`}::interval
          AND (${seconds}::float8 = 0 OR wait_event <> 'advisory')`;
        if (row?.count === asked.length) return;
        if (performance.now() > deadline) throw new Error(`${row?.count} of ${asked.length} requests wait for the mailbox`);
        await Bun.sleep(10);
      }
    };
    const holder = await sql.reserve();
    try {
      // The change of the account has asked its first question and stops here, before it holds the account.
      await holder`SELECT pg_advisory_lock(hashtextextended('auth.service_accounts.change:' || lower(${id}), 0))`;
      asked.push(send(anna.headers, "PATCH", accountsAt(mailbox, `/${id}`), { level: "write" }));
      await allWait(0);
      await holder`BEGIN`;
      await holder`SELECT id FROM mail.mailboxes WHERE id = ${mailbox.id}::uuid FOR UPDATE`;
      for (const [verb, to, sent] of [
        ["DELETE", `/api/mail/mailboxes/${mailbox.shortId}`, undefined],
        [method, `/api/mail/mailboxes/${mailbox.shortId}${path.replace(":editor", editor)}`, body],
      ] as const) {
        asked.push(send(anna.headers, verb, to, sent));
        await allWait(0);
      }
      // It goes on, holds the account and waits for the mailbox behind the other two.
      await holder`SELECT pg_advisory_unlock_all()`;
      await allWait(1.2);
    } finally {
      await holder`ROLLBACK`;
      await holder`SELECT pg_advisory_unlock_all()`;
      holder.release();
    }
    const answers = await Promise.all(asked);
    const changed = answers[0]!;
    expect([200, 404, 409]).toContain(changed.status);
    if (changed.status === 200) expect(await changed.json()).toMatchObject({ id, level: "write" });
    const refused = answers.filter(({ status }) => ![200, 404].includes(status));
    expect(refused.length).toBeGreaterThan(0);
    for (const answer of refused) {
      expect(answer.status).toBe(409);
      expect(await answer.json()).toMatchObject({ code: "CONFLICT" });
    }
    // Nothing was saved for them, so a second try works, and it ends the account.
    expect([200, 404]).toContain((await mail(anna.headers, "DELETE", `/${mailbox.shortId}`)).status);
    const [left] = await sql<{ accounts: number; entries: number }[]>`SELECT
      (SELECT count(*)::int FROM auth.service_accounts WHERE id = ${id}::uuid) AS accounts,
      (SELECT count(*)::int FROM auth.access WHERE service_account_id = ${id}::uuid) AS entries`;
    expect(left).toEqual({ accounts: 0, entries: 0 });
  });

  /** Anna and Ben both manage the mailbox, and Anna has an account with rights of its own. */
  const withOwnAccount = async () => {
    const mailbox = await addMailbox("Orders", []);
    const [anna, ben] = [await signedIn(), await signedIn()];
    const basis = await give(mailbox, "user_id", anna.id, "admin");
    await give(mailbox, "user_id", ben.id, "admin");
    const own = await addCaller("own", mailbox, { person: anna });
    /** Takes "Manage" from Anna, so the entry of her account is paused. */
    const pause = async () =>
      expect((await mail(ben.headers, "PATCH", `/${mailbox.shortId}/access/${basis}`, { permission: "write" })).status).toBe(200);
    return { mailbox, anna, ben, own, pause };
  };

  test("only the person who owns an account adds it; for somebody else who manages the mailbox it does not exist", async () => {
    const { mailbox, anna, ben, own, pause } = await withOwnAccount();
    const add = async (by: Headers, serviceAccountId: string, scope: "mailbox" | "assigned" = "mailbox") => {
      const principal = { type: "service_account", serviceAccountId };
      const response = await mail(by, "POST", `/${mailbox.shortId}/access`, { principal, permission: "read", scope });
      return { status: response.status, body: (await response.json()) as unknown };
    };
    const unknown = await add(ben.headers, crypto.randomUUID());
    expect(unknown).toMatchObject({ status: 403, body: { code: "ACCOUNT_NOT_AVAILABLE" } });
    for (const scope of ["mailbox", "assigned"] as const) expect(await add(ben.headers, own.id, scope)).toEqual(unknown);
    expect(await entryOf(ben.headers, mailbox, own.id)).toBeUndefined();

    expect((await add(anna.headers, own.id)).status).toBe(200);
    const added = await entryOf(ben.headers, mailbox, own.id);
    expect(added).toMatchObject({ permission: "read", serviceAccountOwnerName: "Anna Example" });
    // Everybody who reads the whole mailbox sees the members, without the owner of an account.
    const members = await mail(ben.headers, "GET", `/${mailbox.shortId}/access/members`);
    expect(members.status).toBe(200);
    expect(await members.text()).not.toContain("serviceAccountOwnerName");

    const details = async (by: Headers) => (await (await mail(by, "GET", `/${mailbox.shortId}/details`)).json()) as { access: unknown[] };
    const paused = expect.objectContaining({ principal: { type: "service_account", serviceAccountId: own.id }, atRest: true });
    expect((await details(ben.headers)).access).toContainEqual(expect.objectContaining({ serviceAccountOwnerName: "Anna Example" }));

    await pause();
    // Anna does not manage the mailbox any more. She sees that the entry is paused, and no owner, although it is her.
    const shown = [
      (await details(anna.headers)).access,
      await (await mail(anna.headers, "GET", `/${mailbox.shortId}/access/members`)).json(),
    ];
    for (const entries of shown) {
      expect(entries).toContainEqual(paused);
      expect(JSON.stringify(entries)).not.toContain("serviceAccountOwnerName");
    }
    expect(await entryOf(ben.headers, mailbox, own.id)).toMatchObject({ id: added?.id, atRest: true });
    expect(await add(ben.headers, own.id)).toEqual(unknown);
    expect(await entryOf(ben.headers, mailbox, own.id)).toMatchObject({ id: added?.id, atRest: true });
  });

  test("`cld` adds the account for its owner, and gives somebody else the same answer as for an unknown ID", async () => {
    const { mailbox, anna, ben, own } = await withOwnAccount();
    const home = await mkdtemp(join(tmpdir(), "cld-mail-own-"));
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: router.fetch });
    try {
      await installFirstPartyModules(home, ["mail"]);
      const entry = new URL("../../../../cli/src/index.ts", import.meta.url).pathname;
      /** `cld mail access …` with a personal API key of this person. */
      const cldOf = async (person: typeof anna) => {
        const { account } = await addCaller("owner", mailbox, { person });
        const scopes = ["read", "write", "admin"];
        const key = await serviceAccountCredentials.createApiToken({ serviceAccountId: account!.id, name: "cld", scopes });
        if (!key.ok) throw new Error(key.error.message);
        const signIn = ["--server", `http://127.0.0.1:${server.port}`, "--token", key.data.token];
        return async (...args: string[]) => {
          const child = Bun.spawn({
            cmd: [process.execPath, "run", entry, ...signIn, "mail", "access", ...args],
            cwd: home,
            env: { ...process.env, CLD_LOCALE: "en", HOME: home, XDG_CONFIG_HOME: home },
            stdin: "ignore",
            stdout: "pipe",
            stderr: "pipe",
          });
          const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
          return { code, out, err };
        };
      };
      const [asAnna, asBen] = [await cldOf(anna), await cldOf(ben)];
      const grant = (by: typeof asAnna, id: string) => by("grant", mailbox.shortId, "--service-account", id, "--permission", "read");
      const [foreign, unknown] = [await grant(asBen, own.id), await grant(asBen, crypto.randomUUID())];
      expect(foreign).toEqual(unknown);
      expect(foreign.code).not.toBe(0);
      expect(foreign.err).toContain("Only the person who owns an account can add it");
      expect(await grant(asAnna, own.id)).toMatchObject({ code: 0, err: "" });
      expect((await asBen("list", mailbox.shortId)).out).toMatch(/OWNER[\s\S]*service account +Anna Example +read /);
    } finally {
      await server.stop(true);
      await rm(home, { recursive: true, force: true });
    }
  }, 120_000);

  test("showing that somebody looks at a conversation is no change, and composing is one", async () => {
    const { mailbox, anna } = await managed(["mine"]);
    const reader = await signedIn();
    await give(mailbox, "user_id", reader.id, "read");
    const at = `/${mailbox.shortId}/conversations/${mailbox.conversations[0]!.shortId}/presence`;
    const personalKey = async (person: typeof anna, scopes: string[] | null) => {
      const { account } = await addCaller("owner", mailbox, { person });
      const key = await serviceAccountCredentials.createApiToken({ serviceAccountId: account!.id, name: "Key", scopes });
      if (!key.ok) throw new Error(key.error.message);
      return { authorization: `Bearer ${key.data.token}` };
    };
    const own = await addCaller("own", mailbox, { person: anna });
    const principal = { type: "service_account", serviceAccountId: own.id };
    expect((await mail(anna.headers, "POST", `/${mailbox.shortId}/access`, { principal, permission: "write" })).status).toBe(200);
    const ownKey = await serviceAccountCredentials.createApiToken({ serviceAccountId: own.id, name: "Own", scopes: null });
    if (!ownKey.ok) throw new Error(ownKey.error.message);
    const statuses = async (headers: Headers) => {
      const answers: number[] = [];
      for (const mode of ["viewing", "composing"] as const) {
        const peerId = crypto.randomUUID();
        answers.push((await mail(headers, "PUT", at, { peerId, mode })).status);
        answers.push((await mail(headers, "DELETE", at, { peerId })).status);
      }
      return answers;
    };
    // Join and leave as a viewer, then as somebody who writes.
    expect(await statuses(anna.headers)).toEqual([200, 200, 200, 200]);
    expect(await statuses(reader.headers)).toEqual([200, 200, 403, 200]);
    expect(await statuses(await personalKey(anna, ["read"]))).toEqual([200, 200, 403, 200]);
    expect(await statuses(await personalKey(anna, null))).toEqual([200, 200, 200, 200]);
    expect(await statuses({ authorization: `Bearer ${ownKey.data.token}` })).toEqual([403, 403, 403, 403]);
    await withAdminOAuth(
      async ({ userId, oauthHeaders }) => {
        await give(mailbox, "user_id", userId, "admin");
        expect(await statuses(await oauthHeaders("read"))).toEqual([403, 403, 403, 403]);
        expect(await statuses(await oauthHeaders("read write"))).toEqual([200, 200, 200, 200]);
      },
      { admin: false },
    );
  });
});
