// What an operator reads in the log of Core while it converts the accounts and keys from before.

import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import type { SQL } from "bun";
import { databaseSuite, useMigratedDatabase } from "../../../../../../../scripts/fixtures/test-infra";
import { toReleaseSchema } from "../../../test/service-account-release.test-fixture";
import { migrate as migrateAuth } from "./auth";
import { CHANGEOVER_STEPS, migrate } from "./service-account-changeover";

const notes = new URL("../../../../../docs/docs/en/operations/deployment-upgrades.md", import.meta.url);
const PERSON = "11111111-0000-4000-8000-000000000001";
const ACCOUNT = "aaaaaaaa-0000-4000-8000-000000000001";
const KEY = "Laptop of Ada";
const TITLE = "Salaries API keys";

const PREFIX = "[setup] service-account-changeover: ";
const begins =
  "Core converts the service accounts and API keys from before. This runs only once and can take several minutes. " +
  "Do not stop or restart Core meanwhile: the next start would begin again.";
const step = (index: number) => `step ${index + 1} of ${CHANGEOVER_STEPS.length}, ${CHANGEOVER_STEPS[index]!.name}`;
const stepLines = CHANGEOVER_STEPS.flatMap((_, index) => [`${step(index)}: begins`, `${step(index)}: done after # s`]);
const saved = "The conversion is done and saved after # s.";
const notSaved = "The conversion could not be saved. The next start of Core converts again if nothing was saved.";
const converts = [begins, ...stepLines, saved];

databaseSuite()("the log of the conversion", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  /** What the query in the update notes says about the database before the update. */
  let counted: Record<string, unknown>;

  /** The lines of `run`, with `#` in place of a duration. A line in another form, or beside these, stays as it is. */
  const linesOf = async (run: () => Promise<unknown>) => {
    const lines: string[] = [];
    const log = spyOn(console, "log").mockImplementation((...line: unknown[]) => void lines.push(line.map(String).join(" ")));
    try {
      await run().catch(() => undefined);
    } finally {
      log.mockRestore();
    }
    for (const line of lines) expect(line).toStartWith(PREFIX);
    for (const value of [PERSON, ACCOUNT, KEY, TITLE, "Ada", "s_1", "sha256:"]) expect(lines.join("\n")).not.toContain(value);
    return lines.map((line) => line.slice(PREFIX.length).replace(/\d+\.\d s/, "# s"));
  };
  const at = (index: number, run: (tx: SQL) => Promise<unknown>) => CHANGEOVER_STEPS.with(index, { ...CHANGEOVER_STEPS[index]!, run });
  const isConverted = async () => (await sql`SELECT 1 FROM auth.service_account_changeover`).length > 0;

  beforeAll(async () => {
    database = await useMigratedDatabase("service_account_changeover_log");
    await toReleaseSchema();
    await sql`INSERT INTO auth.users(id, uid, provider, profile, display_name) VALUES (${PERSON}::uuid, 'ada', 'local', 'user', 'Ada')`;
    await sql`INSERT INTO auth.service_accounts(id, name, kind, delegated_user_id)
      VALUES (${ACCOUNT}::uuid, 'Personal API keys', 'user_delegated', ${PERSON}::uuid)`;
    await sql`INSERT INTO auth.service_accounts(name, kind, app_id, resource_type, resource_id)
      VALUES (${TITLE}, 'resource_bound', 'spaces', 'space', 's_1')`;
    for (const name of [KEY, "Server"])
      await sql`INSERT INTO auth.service_account_credentials(service_account_id, name, kind, token_prefix, secret_hash, scopes)
        VALUES (${ACCOUNT}::uuid, ${name}, 'api_token', ${name}, ${`sha256:${name}`}, '{}')`;
    await sql`DELETE FROM audit.events`;
    await sql`INSERT INTO audit.events(action, outcome, actor_uid, actor_provider, target_type, target_id, target_label, metadata) VALUES
      ('service_account.create', 'allowed', 'ada', 'local', 'service_account', ${ACCOUNT}, 'Personal API keys', '{}'),
      ('space.update', 'allowed', ${TITLE}, 'service_account', 'space', 's_1', NULL, '{}'),
      ('service_account_credential.create', 'allowed', 'ada', 'local', 'service_account_credential', 'k_1', ${KEY},
        jsonb_build_object('serviceAccountId', ${ACCOUNT}::text)),
      ('auth.login', 'allowed', 'ada', 'local', NULL, NULL, NULL, '{}')`;
    const query = (await Bun.file(notes).text()).match(/```sql\n(SELECT count\(\*\) AS entries[^`]*)```/)?.[1];
    if (!query) throw new Error("The update notes have no query that counts the entries in the audit log");
    [counted] = (await sql.unsafe<Record<string, unknown>[]>(query)) as [Record<string, unknown>];
    await migrateAuth();
  }, 60_000);
  beforeEach(async () => {
    await sql`DELETE FROM auth.service_account_changeover`;
    await sql`DELETE FROM auth.changeover_disabled_accounts`;
  });
  afterAll(async () => {
    await database?.drop();
  });

  test("the query in the update notes counts the entries, and those about a service account", () => {
    expect({ ...counted }).toEqual({ entries: "4", about_an_account: "3", database_size: expect.stringMatching(/^\d+ [kMG]B$/) });
  });

  test("the update notes quote the lines that mean the end and a failure as Core writes them", async () => {
    const page = await Bun.file(notes).text();
    expect(page.replace(/after \d+\.\d s\./, "after # s.")).toContain(`${PREFIX}${saved}\n`);
    expect(page).toContain(`\`${notSaved.slice(0, notSaved.indexOf(".") + 1)}\``);
  });

  test("a failing step is named, and nothing of the step says whose data it was", async () => {
    for (const index of CHANGEOVER_STEPS.keys()) {
      const failing = at(index, async (tx) => {
        await CHANGEOVER_STEPS[index]!.run(tx);
        throw new Error(`${KEY} ${ACCOUNT}`);
      });
      expect(await linesOf(() => migrate(sql, failing))).toEqual([
        begins,
        ...stepLines.slice(0, index * 2),
        `${step(index)}: begins`,
        `${step(index)}: failed after # s. The database is as it was before the conversion.`,
      ]);
      expect(await isConverted()).toBe(false);
    }
  });

  test("a deadlock begins the conversion again, and the log says so", async () => {
    let first = true;
    const once = at(1, async (tx) => {
      if (!first) return CHANGEOVER_STEPS[1]!.run(tx);
      first = false;
      await tx`DO $$ BEGIN RAISE EXCEPTION 'deadlock' USING ERRCODE = '40P01'; END $$`.simple();
    });
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await linesOf(() => migrate(sql, once))).toEqual([
        begins,
        ...stepLines.slice(0, 2),
        `${step(1)}: begins`,
        `${step(1)}: failed after # s. The database is as it was before the conversion.`,
        ...converts,
      ]);
    } finally {
      warn.mockRestore();
    }
    expect(await isConverted()).toBe(true);
  });

  test("a conversion that cannot be saved does not count as done", async () => {
    const last = CHANGEOVER_STEPS.length - 1;
    const refused = at(last, async (tx) => {
      await CHANGEOVER_STEPS[last]!.run(tx);
      // Postgres checks this one only when the transaction ends.
      await tx`CREATE TEMP TABLE twice(id INT UNIQUE DEFERRABLE INITIALLY DEFERRED) ON COMMIT DROP`.simple();
      await tx`INSERT INTO twice VALUES (1), (1)`;
    });
    expect(await linesOf(() => migrate(sql, refused))).toEqual([begins, ...stepLines, notSaved]);
    expect(await isConverted()).toBe(false);
  });

  test("every step is announced before it works, and only the one start that converts writes anything", async () => {
    const announced: number[] = [];
    const lines: string[] = [];
    const log = spyOn(console, "log").mockImplementation((line: string) => void lines.push(line));
    const watched = CHANGEOVER_STEPS.map((known, index) => ({
      ...known,
      run: async (tx: SQL) => {
        if (lines.at(-1) === `${PREFIX}${step(index)}: begins`) announced.push(index);
        await known.run(tx);
      },
    }));
    await migrate(sql, watched).finally(() => log.mockRestore());
    expect(announced).toEqual([...CHANGEOVER_STEPS.keys()]);
    expect(await linesOf(() => migrate())).toEqual([]);

    await sql`DELETE FROM auth.service_account_changeover`;
    await sql`DELETE FROM auth.changeover_disabled_accounts`;
    expect(await linesOf(() => Promise.all([migrate(), migrate(), migrate()]))).toEqual(converts);
  });

  test("a new installation has nothing to convert and says nothing, but an audit log alone is read", async () => {
    await sql`DELETE FROM code.codes`;
    await sql`DELETE FROM auth.service_accounts`;
    expect(await linesOf(() => migrate())).toEqual(converts);
    await sql`DELETE FROM auth.service_account_changeover`;
    await sql`DELETE FROM audit.events`;
    await sql`DELETE FROM outgoing_mail.messages`;
    expect(await linesOf(() => migrate())).toEqual([]);
    expect(await isConverted()).toBe(true);
  });
});
