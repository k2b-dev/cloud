import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { collectAccountKindFindings, rule } from "./account-kind-questions";

/** A platform of its own, in the shapes the rule finds by type: the request actor and the service account. */
const platform = `
export type ServiceAccountKind = "user_delegated" | "resource_bound" | "standalone" | "agent" | "code";
export type ServiceAccount = { id: string; status: "active" | "disabled"; kind: ServiceAccountKind; delegatedUserId: string | null };
export type User = { id: string };
export type RequestActor =
  | { kind: "user"; user: User }
  | { kind: "service_account"; serviceAccount: ServiceAccount; delegatedUser: User | null };
export declare const isCodeAccount: (account: ServiceAccount) => boolean;
export declare const storedKindOf: (account: object) => ServiceAccountKind | null;
export declare const isStoredAsCode: (account: object) => boolean;
`;

const tsconfig = JSON.stringify({
  compilerOptions: {
    strict: true,
    noEmit: true,
    lib: ["ES2022"],
    types: [],
    module: "Preserve",
    moduleResolution: "bundler",
    jsx: "preserve",
    paths: { "@k2b/cloud/server": ["./platform.ts"] },
  },
});

/** Declarations every case can use; none of them is a finding. */
const head = `import type { RequestActor, ServiceAccount, ServiceAccountKind, User } from "@k2b/cloud/server";
import { isCodeAccount, isStoredAsCode, storedKindOf } from "@k2b/cloud/server";
declare const actor: RequestActor;
declare const context: { actor: RequestActor };
declare const maybe: RequestActor | undefined;
declare const account: ServiceAccount;
declare const word: string;
declare const c: any;
declare const sql: (text: TemplateStringsArray, ...values: unknown[]) => unknown;
declare const call: (...values: unknown[]) => void;
`;
const headLines = head.split("\n").length - 1;

/** Each case is a source and the findings it has, by line within the case. */
const counted: Record<string, [source: string, lines: number[]]> = {
  "kind of the request actor": ["call(actor.kind);\ncall(context.actor.kind, maybe?.kind);\ncall(actor['kind']);", [1, 2, 2, 3]],
  "under another name": ["const who = context.actor;\nif (who.kind === 'user') call();", [2]],
  destructured: ["const { kind } = actor;\nconst { actor: { kind: inner } } = context;\ncall(({ kind }: RequestActor) => 1);", [1, 2, 3]],
  switched: ["switch (actor.kind) {\n  case 'user': call();\n}", [1]],
  "the person behind it": ["if (actor.kind === 'service_account') call(actor.delegatedUser);", [1, 1]],
  "told apart by a property": ["call('delegatedUser' in actor, 'user' in actor);", [1, 1]],
  "an actor intersected with itself": [
    "const config: { actor: RequestActor } & { actor: RequestActor } = context;\ncall(config.actor.kind);",
    [2],
  ],
  "a context without types": ["call(c.get('actor').kind);\nconst from = c.get('actor');\ncall(from?.kind);", [1, 3]],
  "the sort of actor beside a fact of another account": [
    "call(actor.kind === 'service_account' && isCodeAccount(account), actor.kind === 'user' || isCodeAccount(account));",
    [1, 1],
  ],
  "kind of a service account": ["call(account.kind);\nconst { kind } = account;", [1, 2]],
  "the person in the stored columns": [
    "call(account.delegatedUserId);\nconst { delegatedUserId } = account;\nsql`SELECT delegated_user_id FROM auth.service_accounts`;\nsql`AND sa.delegated_user_id IS NULL`;",
    [1, 2, 3, 4],
  ],
  "the named facts": [
    "declare const row: { serviceAccountKind?: string; service_account_kind: string };\ncall(row.serviceAccountKind, row.service_account_kind);",
    [2, 2],
  ],
  "the kinds as a field of an address": [
    "declare const query: { service_account_kinds?: string };\ncall({ service_account_kinds: 'code' }, { 'service_account_kinds': 'standalone,agent' });\ncall(query.service_account_kinds, query['service_account_kinds']);\nconst { service_account_kinds } = query;\nconst { 'service_account_kinds': selected } = query;\ncall({ service_account_kinds: 'standalone, agent' });",
    [2, 2, 3, 3, 4, 5, 6],
  ],
  "a function that reads the stored kind": [
    "call({ shown: storedKindOf(account) }, isStoredAsCode(account));\ncall(storedKindOf(account) === 'code', !isStoredAsCode(account));",
    [1, 1, 2, 2],
  ],
  comparisons: [
    "call(word === 'resource_bound', word !== 'user_delegated');\ndeclare const kind: ServiceAccountKind;\ncall(kind === 'agent', ['standalone', 'agent'].includes(kind), new Set(['code']).has(kind));\nswitch (kind) {\n  case 'code': call();\n}",
    [1, 1, 3, 3, 3, 5],
  ],
  "a comparison of a counted read counts once": [
    "call(account.kind === 'resource_bound', ['standalone', 'agent'].includes(account.kind));",
    [1, 1],
  ],
  "a value the lines above have narrowed": [
    `declare const share: { by: "standalone" | "agent"; maybe?: "standalone" | "agent" };
const narrowed = () => {
  if (share.by === "standalone") return;
  call(share.by === "agent", share["by"] === "agent", (share.by) === "agent");
  const by = share.by;
  const { by: taken } = share;
  call(by === "agent", taken === "agent", ["agent"].includes(share.by));
  switch (share.by) {
    case "agent": call();
  }
  if (share.maybe && share.maybe !== "standalone") call(share.maybe === "agent");
};
declare const either: { kind: "agent"; a: 1 } | { kind: "code"; b: 1 };
if (either.kind === "code") call(either.kind);`,
    [3, 4, 4, 4, 7, 7, 7, 9, 11, 11, 14, 14],
  ],
  "a string that a type guard narrowed to the kinds": [
    "declare const holds: (kind: string) => kind is Exclude<ServiceAccountKind, 'code'>;\ndeclare const loose: { kind: string };\nif (holds(loose.kind)) call(loose.kind === 'agent');",
    [3],
  ],
  "a choice by kind": [
    "call({ serviceAccountKind: 'agent' }, { kind: 'resource_bound' }, { serviceAccountKinds: ['code'] });\ncall({ kind: 'user_delegated' as const });\ncall('service_account_kinds');",
    [1, 1, 1, 2, 3],
  ],
  "SQL on the accounts": [
    "sql`SELECT kind FROM auth.service_accounts WHERE id = ${1}`;\nsql`SELECT sa.name FROM auth.service_accounts sa\n  WHERE sa.kind IN ('standalone', 'agent') AND sa.delegated_user_id IS NULL`;\nsql`UPDATE auth.service_accounts SET name = ''\n  WHERE kind = 'code'`;\nsql`AND service_account.kind = ${1}`;\nsql`AND kind IN ('standalone', 'agent')`;\nsql`AND NEW.kind = 'resource_bound'`;",
    [1, 3, 3, 5, 6, 7, 8],
  ],
  "SQL of triggers, constraints and row variables of the accounts": [
    "sql`DECLARE account auth.service_accounts%ROWTYPE;\n  IF account.kind = 'code' THEN\n  IF NEW.kind = 'code' OR OLD.kind <> 'agent' THEN`;\nsql`ALTER TABLE auth.service_accounts ADD CONSTRAINT x CHECK (kind='code')`;\nsql`CREATE TRIGGER t BEFORE UPDATE OF kind ON auth.service_accounts;\n  IF 'code' = NEW.kind OR NEW.kind IS DISTINCT FROM 'agent' THEN\n  CASE NEW.kind WHEN 'code' THEN\n  IF NEW.kind::text = ANY(ARRAY['standalone']) THEN`;\nsql`SELECT 1 FROM auth.service_accounts WHERE auth.service_accounts.kind = 'code'`;",
    [2, 3, 3, 4, 6, 6, 7, 8, 9],
  ],
  "SQL under another alias": ["sql`FROM auth.service_accounts account`;\nsql`AND account.kind = ${1}`;", [2]],
};

const free: Record<string, string> = {
  "a recipient and other kinds": `declare const principal: { type: "user" | "service_account" };
declare const block: { kind: "heading" | "code" };
declare const credential: { kind: "api_token" | "app_key" };
call(principal.type === "user", block.kind === "code", block.kind, credential.kind);`,
  "stored columns and their SQL": `declare const entry: { actor_kind: string; actor: { kind: "user" | "system"; id: string } };
call(entry.actor_kind, entry.actor.kind);
sql\`SELECT actor_kind, author_kind FROM notes.entries WHERE author_kind = 'user'\`;`,
  "an app's own copy of the actor": `declare const mine: { kind: "user"; userId: string } | { kind: "service_account"; id: string };
call(mine.kind);`,
  "a list of users, groups and accounts": `declare const item: { kind: "user"; user: User } | { kind: "group" } | { kind: "service_account"; serviceAccount: ServiceAccount };
if (item.kind !== "group") {
  call(item.kind === "user");
}`,
  "the new facts": `declare const caller: { account: { kind: "person" | "service_account"; id: string } };
call(caller.account.kind === "person");`,
  "a sort of actor that only leads to the facts of its account": `call(actor.kind === "service_account" && isCodeAccount(actor.serviceAccount));
call(context.actor.kind === "service_account" && (word === "x" || isCodeAccount(context.actor.serviceAccount)));
call(context.actor.kind === "service_account" && context.actor.serviceAccount.status !== "active");`,
  "the owner of a verified token": `declare const token: { kind: "user"; payload: object; user: User } | { kind: "service_account"; payload: object; serviceAccount: ServiceAccount; delegatedUser: User | null };
call(token.kind === "user");`,
  "a person that an app stores itself": `declare const link: { delegatedUserId: string; delegated_user_id: string };
call(link.delegatedUserId, link.delegated_user_id);
const { delegatedUserId } = link;
sql\`SELECT c.delegated_user_id FROM mail.commands c JOIN auth.service_accounts sa ON sa.id = c.actor_id\`;
sql\`INSERT INTO mail.commands (actor_id, delegated_user_id) VALUES (1, 2)\`;`,
  "building an actor, types and schemas": `declare const user: User;
const built: RequestActor = { kind: "user", user };
type Kinds = Extract<ServiceAccountKind, "agent">;
declare const z: { enum: (values: string[]) => unknown };
call(built, z.enum(["standalone", "resource_bound"]));`,
  "another table's kind": `sql\`SELECT kind, name FROM mail.people UNION SELECT 'x' AS kind, name FROM auth.service_accounts\`;
sql\`INSERT INTO auth.service_accounts (name, kind) VALUES ('a', 'x')\`;
sql\`SELECT m.kind FROM mail.commands m JOIN auth.service_accounts sa ON sa.id = m.actor_id WHERE m.kind = 'agent'\`;
sql\`SELECT 1 FROM mail.commands AS m JOIN auth.service_accounts sa ON 'code' = m.kind OR CASE m.kind WHEN 'code' THEN true END\`;
declare const events: unknown;
sql\`SELECT 1 FROM (\${events}) e LEFT JOIN auth.service_accounts sa ON sa.id = e.user_id WHERE e.kind = \${word}\`;`,
  "a list of kinds that an address may have": `declare const z: { string: () => unknown };
call({ service_account_kinds: z.string() });`,
};

let root: string;
const app = "apps/cloud/services/notes";
const write = async (path: string, source: string) => {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), source);
};
const fileOf = (name: string) => `${app}/src/${name.replace(/\W+/g, "-")}.ts`;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "account-kind-"));
  await write(`${app}/package.json`, "{}");
  await write(`${app}/tsconfig.json`, tsconfig);
  await write(`${app}/platform.ts`, platform);
  for (const [name, [source]] of Object.entries(counted)) await write(fileOf(name), head + source);
  for (const [name, source] of Object.entries(free)) await write(fileOf(name), head + source);
});
afterAll(() => rm(root, { recursive: true, force: true }));

test("every form of the question counts, once per read, and nothing else does", () => {
  const found = collectAccountKindFindings(root);
  const lines = (name: string) => (found.get(fileOf(name)) ?? []).map((finding) => finding.line! - headLines).sort((a, b) => a - b);
  for (const [name, [, expected]] of Object.entries(counted)) expect({ name, lines: lines(name) }).toEqual({ name, lines: expected });
  for (const name of Object.keys(free)) expect({ name, lines: lines(name) }).toEqual({ name, lines: [] });
}, 30_000);

/** A workspace of one app with these sources and this list of its own. */
const fixture = async (sources: Record<string, string>, baseline?: string) => {
  const root = await mkdtemp(join(tmpdir(), "account-kind-"));
  const baselinePath = join(root, "scripts/checks/account-kind-questions.baseline/notes");
  const files = {
    [`${app}/package.json`]: "{}",
    [`${app}/tsconfig.json`]: tsconfig,
    [`${app}/platform.ts`]: platform,
    "scripts/checks/account-kind-questions.baseline/.keep": "",
    ...sources,
    ...(baseline === undefined ? {} : { "scripts/checks/account-kind-questions.baseline/notes": baseline }),
  };
  for (const [path, source] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), source);
  }
  return {
    baselinePath,
    run: (fix = false) => rule.run({ workspaceRoot: root, fix, flags: new Set() }),
    dispose: () => rm(root, { recursive: true, force: true }),
  };
};
const file = `${app}/src/Screen.ts`;
const one = `${head}call(actor.kind);\n`;
const two = `${one}call(account.kind);\n`;

test("a new place fails in an app without a list, and the message says what to use; tests do not count", async () => {
  const data = await fixture({ [file]: one, [`${app}/src/Screen.test.ts`]: one, [`${app}/test/support.ts`]: one });
  try {
    const found = await data.run();
    expect(found.map(({ file, line }) => `${file}:${line}`)).toEqual([`${file}:${headLines + 1}`]);
    for (const word of ["auth.getCaller(c)", "requestCaller(context.authority)", "`person`", "`account`", "`accessSubject`"])
      expect(found[0]!.message).toContain(word);
    expect(found[0]!.message).toContain("identity/authentication");
  } finally {
    await data.dispose();
  }
}, 30_000);

test("one more place in a listed file fails with all of them, also with --fix, which raises nothing", async () => {
  const data = await fixture({ [file]: two }, `${file} | 1\n`);
  try {
    expect((await data.run()).map(({ line }) => line)).toEqual([headLines + 1, headLines + 2]);
    expect(await data.run(true)).toHaveLength(2);
    expect(await readFile(data.baselinePath, "utf8")).toBe(`${file} | 1\n`);
  } finally {
    await data.dispose();
  }
}, 30_000);

test("a removed place asks for --fix, which lowers the entry, removes an emptied list and never adds a file", async () => {
  const gone = `${app}/src/Gone.ts`;
  const added = `${app}/src/Added.ts`;
  const data = await fixture({ [file]: one, [added]: one }, `${file} | 2\n${gone} | 1\n`);
  try {
    expect((await data.run()).map((finding) => finding.message.slice(0, finding.message.indexOf(";"))).slice(1)).toEqual([
      `${file} has 1 finding(s), below its baseline of 2`,
      `${gone} has 0 finding(s), below its baseline of 1`,
    ]);
    expect((await data.run(true)).map((finding) => finding.file)).toEqual([added]);
    const written = await readFile(data.baselinePath, "utf8");
    expect(written).toContain(`\n${file} | 1\n`);
    expect(written).not.toContain(gone);
    expect(written).not.toContain(added);
  } finally {
    await data.dispose();
  }
  const empty = await fixture({ [file]: head }, `${file} | 1\n`);
  try {
    expect(await empty.run(true)).toEqual([]);
    expect(existsSync(empty.baselinePath)).toBe(false);
  } finally {
    await empty.dispose();
  }
}, 30_000);

test("an entry of another app's file is refused, and so is a platform import whose types the rule cannot see", async () => {
  const data = await fixture({ [file]: 'import { auth } from "@k2b/cloud/missing";\nauth;\n// kind\n' });
  try {
    expect((await data.run())[0]?.message).toContain("@k2b/cloud/missing does not resolve");
    await writeFile(data.baselinePath, "apps/cloud/services/mail/src/Mail.ts | 1\n");
    expect((await data.run())[0]?.message).toContain("baseline entry in notes");
  } finally {
    await data.dispose();
  }
}, 30_000);

test("every kind of app folder has a list under its own name", async () => {
  const files: Record<string, string> = {
    docs: "apps/cloud/docs/examples/cloud-docs/a.ts",
    "public-site": "packages/cloud/examples/public-site/src/a.ts",
    "pwa-auth": "apps/cloud/pwas/pwa-auth/src/a.ts",
    notes: "apps/notes/src/a.ts",
  };
  const manifests = ["apps/cloud/docs", "packages/cloud/examples/public-site", "apps/cloud/pwas/pwa-auth", "apps/notes"];
  const sources = Object.fromEntries(
    Object.values(files).map((path) => [path, "declare const row: { serviceAccountKind: string };\nrow.serviceAccountKind;\n"]),
  );
  const data = await fixture({ ...sources, ...Object.fromEntries(manifests.map((app) => [`${app}/package.json`, "{}"])) });
  try {
    for (const [name, path] of Object.entries(files)) await writeFile(join(dirname(data.baselinePath), name), `${path} | 1\n`);
    expect(await data.run()).toEqual([]);
  } finally {
    await data.dispose();
  }
}, 30_000);

test("the platform has a list of its own, and only questions for the stored kind count there", async () => {
  const path = "packages/cloud/src/services/answers.ts";
  const source = `import type { RequestActor, ServiceAccount } from "../platform";
declare const actor: RequestActor;
declare const account: ServiceAccount;
export const person = actor.kind === "user" ? actor.user : actor.delegatedUser;
export const isCode = account.kind === "code";
`;
  const data = await fixture({
    "packages/cloud/package.json": "{}",
    "packages/cloud/tsconfig.json": tsconfig,
    "packages/cloud/src/platform.ts": platform,
    [path]: source,
    [path.replace(".ts", ".test.ts")]: source,
  });
  try {
    const found = await data.run();
    expect(found.map(({ file, line }) => `${file}:${line}`)).toEqual([`${path}:5`]);
    expect(found[0]!.message).toContain("access/service-account-facts.ts");
    await writeFile(join(dirname(data.baselinePath), "cloud"), `${path} | 1\n`);
    expect(await data.run()).toEqual([]);
  } finally {
    await data.dispose();
  }
}, 30_000);
