/**
 * Counts the service accounts and API keys of an installation. Before the changeover to one account for each API key
 * (#6929) it lists the keys of people, of the organization and of the metrics that end; afterwards it lists the accounts
 * that wait for their app and those that the changeover disabled. It only reads.
 *
 * It has to run in a container of an installation whose image does not contain it. So this is one file that imports
 * nothing from the workspace.
 */
import { SQL } from "bun";

const help = `Counts the service accounts and API keys of a Cloud. Before the changeover to one account
for each API key it lists the valid keys of people, of the organization, and of the metrics
that end. Afterward it says when the changeover ran, how many accounts wait for their app,
and which accounts it disabled. It only reads: the database refuses every write.

The output contains names of people. Only administrators may see it.

Inside the running Core container, from the folder with your Compose file:

  docker compose exec -T app-core bun run - < count-service-accounts.ts

  This also works with a Cloud version that does not contain this file yet. The container
  has Bun and DATABASE_URL already. If your service has another name, use that name
  instead of app-core.

From a checkout of the repository, with DATABASE_URL in the environment:

  bun apps/cloud/services/core/scripts/count-service-accounts.ts

  DATABASE_URL is the address of the database that Core uses, such as
  postgres://user:password@host:5432/cloud. Bun also reads it from a file named .env in
  the current folder.

Options:

  --help, -h   Show this text.

The command ends with 0. If something fails, it ends with 1 and says what to do.`;

type Sort = "person" | "own" | "managed" | "object" | "app" | "standalone" | "agent" | "code" | "unknown";

type AccountRow = {
  id: string;
  name: string;
  /** Null for the two sorts `own` and `managed`. A version of Cloud from before has neither. */
  kind: string | null;
  status: string;
  user_id: string | null;
  uid: string | null;
  display_name: string | null;
  app_id: string | null;
  resource_type: string | null;
  resource_id: string | null;
  /** Null in a version of Cloud that does not know it yet, too. */
  managed_by_app: string | null;
  account_access: string | null;
  created: string | null;
};

type KeyRow = {
  id: string;
  service_account_id: string;
  name: string;
  kind: string;
  status: string;
  scopes: (string | null)[];
  live: boolean;
  created: string | null;
  last_used: string | null;
  expires: string | null;
};

type StoredKeyRow = Omit<KeyRow, "scopes"> & { scopes: KeyRow["scopes"] | null };

type Data = {
  people: { total: number; active: number };
  totals: { accounts: number; keys: number };
  accounts: AccountRow[];
  /** `null` in the database is a new key: it has no scopes of its own. */
  keys: StoredKeyRow[];
  /** Number of OAuth clients per service account. Null when the table does not exist. */
  clients: Map<string, number> | null;
  /** Keys that belong to a running app. Null when the table does not exist. */
  runtimeKeys: Set<string> | null;
  /** Accounts that can search entries of the shared directory. Null when the table does not exist. */
  directoryAccounts: Set<string> | null;
  /** Accounts that Code uses. */
  codeAccounts: Set<string>;
  /** Null until the changeover to one account for each key ran. */
  changeover: { at: string; disabled: Set<string> } | null;
};

/** `unlimited`: the key has no scopes that limit it, so it may do whatever its account may do. */
type Key = KeyRow & { account: Account | undefined; valid: boolean; unlimited: boolean; group: string };
type Account = AccountRow & { sort: Sort; keys: Key[]; validKeys: Key[]; clients: number };

/** A failure whose text is written for the person who runs the command. */
class CommandError extends Error {}

/** Everything inside shares one snapshot of the database, which refuses every write. */
export function readOnly<T>(db: SQL, read: (tx: SQL) => Promise<T>): Promise<T> {
  return db.begin("ISOLATION LEVEL REPEATABLE READ, READ ONLY", async (tx) => {
    await tx`SET LOCAL statement_timeout = '60s'`;
    return read(tx);
  });
}

/** Never selects secret_hash, token_prefix, public_key or fingerprint, so no output and no error can show them. */
async function load(tx: SQL): Promise<Data> {
  const [tables] = await tx<
    { core: boolean; clients: boolean; runtime: boolean; directory: boolean; code: boolean; changeover: boolean }[]
  >`
    SELECT to_regclass('auth.users') IS NOT NULL AND to_regclass('auth.service_accounts') IS NOT NULL
        AND to_regclass('auth.service_account_credentials') IS NOT NULL AS core,
      to_regclass('oauth.clients') IS NOT NULL AS clients,
      to_regclass('auth.app_workload_instances') IS NOT NULL AS runtime,
      to_regclass('auth.directory_shares') IS NOT NULL AS directory,
      to_regclass('code.codes') IS NOT NULL AS code,
      to_regclass('auth.service_account_changeover') IS NOT NULL AS changeover`;
  if (!tables?.core)
    throw new CommandError("This database has no Cloud service accounts: let DATABASE_URL point to the database that Core uses.");
  // An older database has no status for people yet. Then only an expired person is not active.
  const [people] = await tx<Data["people"][]>`
    SELECT count(*)::int AS total,
      count(*) FILTER (WHERE COALESCE(to_jsonb(u)->>'status', 'active') = 'active'
        AND (account_expires IS NULL OR account_expires > now()))::int AS active
    FROM auth.users u`;
  const [totals] = await tx<Data["totals"][]>`
    SELECT (SELECT count(*)::int FROM auth.service_accounts) AS accounts,
      (SELECT count(*)::int FROM auth.service_account_credentials) AS keys`;
  const accounts = await tx<AccountRow[]>`
    SELECT sa.id::text AS id, sa.name, sa.kind, sa.status, sa.delegated_user_id::text AS user_id, u.uid, u.display_name,
      sa.app_id, sa.resource_type, sa.resource_id, to_jsonb(sa)->>'managed_by_app' AS managed_by_app,
      to_jsonb(sa)->>'account_access' AS account_access,
      to_char(sa.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') AS created
    FROM auth.service_accounts sa LEFT JOIN auth.users u ON u.id = sa.delegated_user_id
    ORDER BY sa.created_at, sa.id`;
  const keys = await tx<StoredKeyRow[]>`
    SELECT id::text AS id, service_account_id::text AS service_account_id, name, kind, status, scopes,
      status = 'active' AND (expires_at IS NULL OR expires_at > now()) AS live,
      to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') AS created,
      to_char(last_used_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') AS last_used,
      to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') AS expires
    FROM auth.service_account_credentials
    ORDER BY last_used_at DESC NULLS LAST, created_at DESC, id`;
  const clients = tables.clients
    ? await tx<{ id: string; count: number }[]>`
        SELECT service_account_id::text AS id, count(*)::int AS count FROM oauth.clients
        WHERE service_account_id IS NOT NULL GROUP BY service_account_id`
    : null;
  const runtimeKeys = tables.runtime
    ? await tx<{ id: string }[]>`
        SELECT credential_id::text AS id FROM auth.app_workload_instances
        UNION SELECT previous_credential_id::text FROM auth.app_workload_instances WHERE previous_credential_id IS NOT NULL`
    : null;
  const directoryAccounts = tables.directory
    ? await tx<{ id: string }[]>`SELECT DISTINCT recipient_id::text AS id FROM auth.directory_shares`
    : null;
  const codeAccounts = tables.code
    ? await tx<{ id: string }[]>`SELECT service_account_id::text AS id FROM code.codes WHERE service_account_id IS NOT NULL`
    : [];
  const [changeover] = tables.changeover
    ? await tx<{ at: string }[]>`
        SELECT to_char(converted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') AS at FROM auth.service_account_changeover`
    : [];
  const disabled = changeover
    ? await tx<{ id: string }[]>`
        SELECT service_account_id::text AS id FROM auth.changeover_disabled_accounts WHERE enabled_at IS NULL`
    : [];
  return {
    people: people ?? { total: 0, active: 0 },
    totals: totals ?? { accounts: 0, keys: 0 },
    accounts,
    keys,
    clients: clients && new Map(clients.map((row) => [row.id, row.count])),
    runtimeKeys: runtimeKeys && new Set(runtimeKeys.map((row) => row.id)),
    directoryAccounts: directoryAccounts && new Set(directoryAccounts.map((row) => row.id)),
    codeAccounts: new Set(codeAccounts.map((row) => row.id)),
    changeover: changeover ? { at: changeover.at, disabled: new Set(disabled.map((row) => row.id)) } : null,
  };
}

/** The kind alone is not enough: an account whose other columns do not fit its kind is unknown, too. */
function sortOf(account: AccountRow): Sort {
  const object = [account.app_id, account.resource_type, account.resource_id];
  const noObject = object.every((value) => value === null);
  if (!["active", "disabled", "waiting"].includes(account.status)) return "unknown";
  if (account.kind === null) {
    if (account.user_id !== null || !noObject) return "unknown";
    if (account.account_access === "owner") return account.managed_by_app === null ? "unknown" : "managed";
    return account.account_access === "own" && account.managed_by_app === null ? "own" : "unknown";
  }
  if (account.kind === "user_delegated") return account.user_id !== null && noObject ? "person" : "unknown";
  if (account.user_id !== null) return "unknown";
  if (account.kind === "resource_bound") {
    if (object.includes(null)) return "unknown";
    return account.resource_type === "cloud.app" ? "app" : "object";
  }
  if (account.kind === "standalone" || account.kind === "agent" || account.kind === "code") return noObject ? account.kind : "unknown";
  return "unknown";
}

const MODELS = "ai:inference";
const WORKLOAD = "identity:invoke";

/** The fixed groups of keys in the order of the output. Keys at objects have one more group per app, type and level. */
const personGroups = {
  "person.full": "Full access (no scopes)",
  "person.models": `Only AI models (${MODELS})`,
  "person.other": "Any other scopes",
};
/** The changeover leaves such an account and its keys alone. */
const ownLabel = "Of a person, with rights of its own";
/** What Core keeps for one thing of a person, such as an agent. It has no keys, and the changeover leaves it alone. */
const managedLabel = "Of a person, with all rights of that person, managed";
const organizationGroups = {
  "organization.full": "Full access (read, write, and admin)",
  "organization.models": `Only AI models (${MODELS})`,
  "organization.admin": "admin without read and without write",
  "organization.admin-partly": "admin with only one of read and write",
  "organization.other": "Any other scopes",
};
const appGroups = {
  "app.public": "Public app keys (app_key)",
  "app.runtime": "Runtime keys of running apps",
  "app.workload": `Issued by hand with a workload scope (${WORKLOAD})`,
  "app.other": "Anything else",
};

/** The first group that fits, so that no key is counted twice. */
function groupOf(key: Omit<Key, "account" | "valid" | "group">, account: Account | undefined, runtimeKeys: Data["runtimeKeys"]): string {
  if (!account || (key.status !== "active" && key.status !== "revoked")) return "unknown";
  const has = (scope: string) => key.scopes.includes(scope);
  if (account.sort === "app" && (key.kind === "app_key" || key.kind === "api_token")) {
    if (account.resource_id !== account.app_id) return "app.other";
    if (key.kind === "app_key") return "app.public";
    if (runtimeKeys?.has(key.id)) return "app.runtime";
    return key.scopes.length > 0 && key.scopes.every((scope) => scope === WORKLOAD) ? "app.workload" : "app.other";
  }
  if (key.kind !== "api_token") return "unknown";
  // Before the changeover, a key opened the AI models only when this was its one scope.
  const onlyModels = key.scopes.length === 1 && has(MODELS);
  if (account.sort === "person") return key.unlimited ? "person.full" : onlyModels ? "person.models" : "person.other";
  if (account.sort === "own") return "own";
  if (account.sort === "standalone" || account.sort === "agent") {
    if (key.unlimited) return "organization.full";
    if (onlyModels) return "organization.models";
    if (has(MODELS) || !has("admin")) return "organization.other";
    if (has("read") && has("write")) return "organization.full";
    return has("read") || has("write") ? "organization.admin-partly" : "organization.admin";
  }
  if (account.sort === "object")
    return `object: ${show(account.app_id)} / ${show(account.resource_type)}, ${key.unlimited ? "admin" : levelOf(key.scopes, account.app_id)}`;
  return "unknown";
}

/** The highest level, as Cloud reads the scopes of a key at an object. */
function levelOf(scopes: KeyRow["scopes"], appId: string | null): string {
  // Before the changeover, Cloud refused a key for AI models everywhere else, whatever other scopes it had.
  for (const level of scopes.includes(MODELS) ? [] : ["admin", "write", "read"])
    if (scopes.some((scope) => scope === level || scope === `${appId}:${level}` || scope === `${appId}:*`)) return level;
  return `no level (scopes: ${showScopes(scopes)})`;
}

/** Names come from people. Quotes and escapes keep them on one line and away from the terminal's control codes. */
function quote(value: string): string {
  const characters = [...value];
  const text = characters.slice(0, 120).join("");
  const escaped = text.replace(/["\\]|[\p{C}\p{Zl}\p{Zp}]/gu, (character) =>
    character === '"' || character === "\\" ? `\\${character}` : `\\u{${character.codePointAt(0)?.toString(16)}}`,
  );
  return `"${escaped}"${characters.length > 120 ? "…" : ""}`;
}

/** Identifiers stay without quotes as long as they look like one. */
function show(value: string | null): string {
  if (value === null) return "(empty)";
  return /^[A-Za-z0-9._:*-]{1,120}$/.test(value) ? value : quote(value);
}

function showScopes(scopes: KeyRow["scopes"]): string {
  return scopes.length === 0 ? "none" : [...new Set(scopes)].map(show).sort().join(", ");
}

function countBy<T>(items: T[], label: (item: T) => string): [string, number][] {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(label(item), (counts.get(label(item)) ?? 0) + 1);
  return [...counts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

const details = (counts: [string, number][]) => counts.map(([label, count]) => `    of these, ${label}: ${count}`);

type TableRow = [label: string, ...counts: number[]];

function table(head: string[], rows: TableRow[]): string[] {
  const width = Math.max(...rows.map(([label]) => label.length));
  const line = (label: string, cells: (string | number)[]) =>
    `  ${label.padEnd(width)}${cells.map((cell, index) => String(cell).padStart((head[index]?.length ?? 0) + 3)).join("")}`;
  return [line("", head), ...rows.map(([label, ...counts]) => line(label, counts))];
}

function report(data: Data): string {
  const accounts = data.accounts.map(
    (row): Account => ({ ...row, sort: sortOf(row), keys: [], validKeys: [], clients: data.clients?.get(row.id) ?? 0 }),
  );
  const byId = new Map(accounts.map((account) => [account.id, account]));
  const keys = data.keys.map((stored): Key => {
    const account = byId.get(stored.service_account_id);
    // Until the changeover the empty list of a person's key set no limit, too.
    const unlimited = stored.scopes === null || (account?.sort === "person" && stored.scopes.length === 0 && !data.changeover);
    const row = { ...stored, scopes: stored.scopes ?? [], unlimited };
    const valid = row.live && account?.status === "active";
    const key = { ...row, account, valid, group: groupOf(row, account, data.runtimeKeys) };
    account?.keys.push(key);
    if (valid) account?.validKeys.push(key);
    return key;
  });
  const ofSort = (...sorts: Sort[]) => accounts.filter((account) => sorts.includes(account.sort));
  const objectOf = (account: Account) => `${show(account.app_id)} / ${show(account.resource_type)}`;
  const lines: string[] = [];
  const section = (title: string) => lines.push("", title, "");

  // 1. Accounts
  const peopleWithKey = new Set(
    ofSort("person")
      .filter((account) => account.validKeys.length > 0)
      .map((account) => account.user_id),
  ).size;
  const accountRow = (label: string, items: Account[]): TableRow => {
    const active = items.filter((account) => account.status === "active").length;
    const waiting = items.filter((account) => account.status === "waiting").length;
    const withKey = items.filter((account) => account.validKeys.length > 0).length;
    const states = data.changeover ? [active, waiting, items.length - active - waiting] : [active, items.length - active];
    return [label, items.length, ...states, withKey, items.length - withKey];
  };
  const accountRows = [
    accountRow("Personal (user_delegated)", ofSort("person")),
    ...(ofSort("own").length ? [accountRow(ownLabel, ofSort("own"))] : []),
    ...(ofSort("managed").length ? [accountRow(managedLabel, ofSort("managed"))] : []),
    ...countBy(ofSort("object"), objectOf).map(([object]) =>
      accountRow(
        `At an object (resource_bound): ${object}`,
        ofSort("object").filter((account) => objectOf(account) === object),
      ),
    ),
    accountRow("Of an app (resource_bound at cloud.app)", ofSort("app")),
    accountRow("Of the organization (standalone)", ofSort("standalone")),
    accountRow("Of the organization (agent)", ofSort("agent")),
    accountRow("Of Code (code)", ofSort("code")),
    accountRow("Unknown", ofSort("unknown")),
  ];
  const people: TableRow = [
    "People",
    data.people.total,
    data.people.active,
    ...(data.changeover ? [0] : []),
    data.people.total - data.people.active,
    peopleWithKey,
    data.people.total - peopleWithKey,
  ];
  section("1. PEOPLE AND SERVICE ACCOUNTS");
  lines.push(
    ...table(
      ["all", "active", ...(data.changeover ? ["waiting"] : []), "disabled", "with a valid key", "without one"],
      [people, ...accountRows, accountRow("All service accounts", accounts)],
    ),
    ...details(countBy(ofSort("unknown"), (account) => `unknown with the kind ${show(account.kind)}`)),
    "",
    "  A person counts as disabled when locked, removed, or expired.",
    "  A key is valid when it is active, has not expired, and its account is active.",
    ...(data.changeover ? ["  A waiting account opens nothing until its app takes it over."] : []),
  );

  // 2. Keys
  const inGroup = (group: string) => keys.filter((key) => key.group === group);
  const keyRow = (label: string, items: Key[]): TableRow => [label, items.length, items.filter((key) => key.valid).length];
  const groupRows = (groups: Record<string, string>) => Object.entries(groups).map(([group, label]) => keyRow(label, inGroup(group)));
  const objectRows = countBy(
    keys.filter((key) => key.group.startsWith("object: ")),
    (key) => key.group,
  ).map(([group]) => keyRow(group.slice("object: ".length), inGroup(group)));
  const personRows = [...groupRows(personGroups), ...(ofSort("own").length ? [keyRow(ownLabel, inGroup("own"))] : [])];
  const organizationRows = groupRows(organizationGroups);
  const appRows = groupRows(
    data.runtimeKeys ? appGroups : { ...appGroups, "app.workload": `With a workload scope (${WORKLOAD}), by hand or of a running app` },
  );
  const unknownRow = keyRow("Unknown", inGroup("unknown"));
  const shared = ofSort("object").filter((account) => account.validKeys.length > 1);
  const head = ["all", "valid"];
  section("2. KEYS");
  lines.push("  Keys of people", ...table(head, personRows), "");
  lines.push("  Keys of the organization (standalone and agent)", ...table(head, organizationRows), "");
  const adminWithoutRead = [...inGroup("organization.admin"), ...inGroup("organization.admin-partly")].filter(
    (key) => !key.scopes.includes("read"),
  );
  if (!data.changeover)
    lines.push(
      "  Counted above: keys of the organization with admin but without read",
      ...table(head, [
        keyRow("All of them", adminWithoutRead),
        keyRow(
          "At an account with entries in the shared directory",
          adminWithoutRead.filter((key) => data.directoryAccounts?.has(key.service_account_id)),
        ),
      ]),
      "",
      "  Keys of the organization with admin go on after the changeover and count as full access.",
      "  Today they can already do what a full key can do, because Cloud counts only the highest",
      "  level of a key. There is one exception: the search in the shared directory refuses a key",
      "  without read. It opens with the changeover, so only the keys in the last line above can do",
      "  more than today. Apps that are not part of Cloud were not checked.",
      "",
    );
  lines.push("  Keys at objects, by app, type, and highest level", ...(objectRows.length ? table(head, objectRows) : ["  None"]), "");
  lines.push(
    `  Accounts at objects that two or more valid keys share: ${shared.length}`,
    ...details(countBy(shared, (account) => `at ${objectOf(account)}`)),
    "",
  );
  lines.push(
    "  Keys of apps (cloud.app)",
    ...table(head, appRows),
    ...details(
      countBy(inGroup("app.other"), (key) =>
        key.account?.resource_id === key.account?.app_id
          ? `with the scopes ${showScopes(key.scopes)}`
          : "at an account whose resource_id is not its app_id",
      ),
    ),
    "",
  );
  lines.push("  Total", ...table(head, [keyRow("All keys", keys), unknownRow]));
  lines.push(
    ...details(
      countBy(
        inGroup("unknown"),
        (key) => `unknown with the kind ${show(key.kind)} at an account of the kind ${show(key.account?.kind ?? null)}`,
      ),
    ),
  );

  // 3. The changeover: which keys end, or what it left behind
  const validIn = (...groups: string[]) => keys.filter((key) => key.valid && groups.includes(key.group));
  const ending = validIn("person.models", "person.other", "organization.models", "organization.other");
  /** It opened nothing, so it ends when Gateway operations takes over the accounts of the metrics. */
  const cannotReadMetrics = ({ valid, unlimited, scopes, account }: Key) =>
    valid &&
    !unlimited &&
    account?.sort === "object" &&
    account.app_id === "gateway-ops" &&
    account.resource_type === "metrics" &&
    (!scopes.includes("metrics:read") || scopes.includes("ai:inference"));
  const listed = keys.filter((key) => ending.includes(key) || cannotReadMetrics(key));
  const goingOn = validIn("organization.admin", "organization.admin-partly");
  const entry = (key: Key, reason: string) => {
    const account = key.account;
    const owner =
      account?.sort === "person"
        ? `${quote(account.display_name ?? "")}, user name ${quote(account.uid ?? "")}`
        : `the ${account?.sort === "object" ? "metrics" : "organization"}, account ${quote(account?.name ?? "")}`;
    return [
      `  ${quote(key.name)}`,
      `    of ${owner}`,
      `    created ${key.created ?? "unknown"}, last used ${key.last_used ?? "never"}, expires ${key.expires ?? "never"}`,
      `    ${reason}`,
    ];
  };
  if (data.changeover) {
    const waiting = countBy(
      accounts.filter((account) => account.status === "waiting"),
      (account) => show(account.app_id),
    );
    const disabledByIt = accounts.filter((account) => account.status === "disabled" && data.changeover?.disabled.has(account.id));
    section("3. THE CHANGEOVER TO ONE ACCOUNT FOR EACH API KEY");
    lines.push(`  It ran at ${data.changeover.at}.`, "", "  Accounts that wait for their app, by app");
    lines.push(...(waiting.length ? table(["accounts"], waiting) : ["  None"]));
    lines.push("", `  Accounts that it disabled and that nobody has enabled since: ${disabledByIt.length}`);
    if (disabledByIt.length > 0) lines.push("  To enable one: cld admin service-accounts enable <id> --yes");
    for (const account of disabledByIt)
      lines.push(
        "",
        `  ${account.id}`,
        account.sort === "person"
          ? `    of ${quote(account.display_name ?? "")}, user name ${quote(account.uid ?? "")}`
          : account.sort === "code"
            ? "    of Code that no longer exists"
            : account.sort === "app"
              ? `    of the app ${show(account.app_id)}`
              : `    at ${objectOf(account)} ${show(account.resource_id)}`,
      );
  } else {
    section(`3. KEYS THAT END WITH THE CHANGEOVER: ${listed.length}`);
    lines.push(
      "  Valid keys of people, of the organization, and of the metrics, the last used first.",
      "  Keys of objects that are gone or in the trash end later. The update notes have a query for them.",
    );
    for (const key of listed)
      lines.push(
        "",
        ...entry(
          key,
          key.group.endsWith(".models")
            ? "ends because it is only for AI models"
            : cannotReadMetrics(key)
              ? `ends because it cannot read the metrics, its scopes: ${showScopes(key.scopes)}`
              : `ends because it has only these scopes: ${showScopes(key.scopes)}`,
        ),
      );
    lines.push(
      "",
      `  Not in this number: valid keys of the organization with admin but without read or write: ${goingOn.length}`,
      "  They go on and count as full access.",
    );
    for (const key of goingOn) lines.push("", ...entry(key, `its scopes: ${showScopes(key.scopes)}`));
  }

  // 4. Apps with several accounts
  const activeApps = ofSort("app").filter((account) => account.status === "active");
  const severalAccounts = countBy(activeApps, (account) => account.app_id ?? "").filter(([, count]) => count > 1);
  const keyLabels: Record<string, string> = {
    "app.public": "public app key",
    "app.runtime": "runtime key",
    "app.workload": data.runtimeKeys ? "workload key issued by hand" : "workload key",
    "app.other": "other key",
    unknown: "unknown key",
  };
  section(`4. APPS WITH TWO OR MORE ACTIVE ACCOUNTS OF THEIR OWN: ${severalAccounts.length}`);
  if (severalAccounts.length === 0) lines.push("  None");
  for (const [appId, count] of severalAccounts) {
    lines.push(`  ${show(appId)}: ${count} accounts, the oldest first`);
    for (const account of activeApps.filter((candidate) => candidate.app_id === appId)) {
      const validKeys = countBy(account.validKeys, (key) => keyLabels[key.group] ?? "unknown key").map(([label, n]) => `${label} (${n})`);
      lines.push(
        `    ${account.id}, created ${account.created ?? "unknown"}`,
        `      valid keys: ${validKeys.join(", ") || "none"}; OAuth clients: ${account.clients}`,
        ...(account.resource_id === appId ? [] : ["      its resource_id is not its app_id"]),
      );
    }
  }

  // 5. OAuth clients
  const clientRow = (label: string, ...sorts: Sort[]): TableRow => {
    const used = ofSort(...sorts).filter((account) => account.clients > 0);
    return [label, used.reduce((sum, account) => sum + account.clients, 0), used.length];
  };
  const clientRows = [
    clientRow("Personal (user_delegated)", "person"),
    ...(ofSort("own").length ? [clientRow(ownLabel, "own")] : []),
    ...(ofSort("managed").length ? [clientRow(managedLabel, "managed")] : []),
    clientRow("At an object (resource_bound)", "object"),
    clientRow("Of an app (resource_bound at cloud.app)", "app"),
    clientRow("Of the organization (standalone)", "standalone"),
    clientRow("Of the organization (agent)", "agent"),
    clientRow("Of Code (code)", "code"),
    clientRow("Unknown", "unknown"),
  ];
  const sharedWithClient = ofSort("object").filter((account) => account.clients > 0 && account.validKeys.length > 0);
  section("5. OAUTH CLIENTS THAT USE A SERVICE ACCOUNT");
  if (!data.clients) lines.push("  The table oauth.clients does not exist, so the OAuth app never ran here and has no clients.", "");
  lines.push(
    ...table(["clients", "accounts"], clientRows),
    "",
    `  Accounts at objects that an OAuth client shares with valid API keys: ${sharedWithClient.length}`,
    ...details(countBy(sharedWithClient, (account) => `at ${objectOf(account)}`)),
  );

  // 6. Accounts that the changeover disables
  if (!data.changeover) {
    /** The one account that an app keeps for itself: the managed one, or else the oldest. */
    const keptByApp = new Set(
      ofSort("app")
        .filter((account) => account.resource_id === account.app_id)
        .filter(
          (account, _, all) =>
            account ===
            (all.find((other) => other.managed_by_app === account.app_id) ?? all.find((other) => other.app_id === account.app_id)),
        ),
    );
    const hasOwner = (account: Account) => /^code:(?:[^:]*[.][^:]*:[^]+|app:[^]+)$/.test(account.name) || data.codeAccounts.has(account.id);
    const disables = (account: Account) =>
      account.sort === "code"
        ? !hasOwner(account)
        : account.clients === 0 && !keptByApp.has(account) && account.validKeys.every((key) => ending.includes(key));
    const disabled = (sort: Sort) => ofSort(sort).filter((account) => account.status === "active" && disables(account)).length;
    const rows: TableRow[] = [
      ["Personal (user_delegated)", disabled("person")],
      ["At an object (resource_bound)", disabled("object")],
      ["Of an app (resource_bound at cloud.app)", disabled("app")],
      ["Of Code (code)", disabled("code")],
    ];
    section(`6. ACCOUNTS THAT THE CHANGEOVER DISABLES: ${rows.reduce((sum, [, count = 0]) => sum + count, 0)}`);
    lines.push(
      "  Active accounts that no valid key and no OAuth client uses afterward, and accounts of Code that",
      "  no longer exists. The one account that an app keeps for itself is not among them.",
      ...table(["accounts"], rows),
    );
  }

  // The printed rows, not the lists behind them, must add up to what the database counts.
  const sum = (rows: TableRow[]) => rows.reduce((total, [, all = 0]) => total + all, 0);
  const printedKeys = sum([...personRows, ...organizationRows, ...objectRows, ...appRows, unknownRow]);
  const clientTotal = [...(data.clients?.values() ?? [])].reduce((total, count) => total + count, 0);
  if (sum(accountRows) !== data.totals.accounts || printedKeys !== data.totals.keys || sum(clientRows) !== clientTotal)
    throw new CommandError("The groups do not add up to the total, so do not use these numbers: report this as a bug of the command.");

  return [
    "SERVICE ACCOUNTS AND API KEYS OF THIS CLOUD",
    "",
    "This output contains names of people. Only administrators may see it. Nothing was changed.",
    "All times are UTC. Names stand in quotes, and unusual characters in them are written as \\u{...}.",
    ...(data.runtimeKeys
      ? []
      : ["The table auth.app_workload_instances does not exist, so runtime keys cannot be told from keys issued by hand."]),
    ...(data.directoryAccounts
      ? []
      : ["The table auth.directory_shares does not exist, so no account has entries in the shared directory."]),
    `The groups add up: each of the ${data.totals.accounts} service accounts and ${data.totals.keys} keys is in exactly one group.`,
    ...lines,
  ].join("\n");
}

/** Names the failure without the text of the database, which can contain addresses, names and values. */
function explain(error: unknown, connected: boolean): string {
  if (error instanceof CommandError) return error.message;
  if (!connected)
    return "Could not connect to the database: check that it runs and that the address, user name, password, and database name in DATABASE_URL are right.";
  const field = (name: string) => (typeof error === "object" && error !== null && name in error ? String(Reflect.get(error, name)) : "");
  const code = [field("errno"), field("code")].find((value) => /^[A-Z0-9_]{5,60}$/.test(value)) ?? "no code";
  if (code === "57014") return "The database took too long to answer: run the command again when it has less to do.";
  if (code === "42501") return "This database user may not read the accounts: use the user of Core in DATABASE_URL.";
  if (code === "42703" || code === "42P01")
    return "This database has other tables than this command expects: take the file from the version of Cloud that runs here.";
  return `The command stopped before it was finished (${code}): check that the database runs, then run it again.`;
}

async function main(args: string[]): Promise<void> {
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    console.log(help);
    return;
  }
  let connected = false;
  let db: SQL | undefined;
  try {
    if (args.length > 0) throw new CommandError("This command takes no arguments: run it with --help to see how to use it.");
    const url = process.env.DATABASE_URL;
    if (!url) throw new CommandError("DATABASE_URL is not set: run the command with --help to see the two ways to use it.");
    db = new SQL(url, { adapter: "postgres", max: 1, connectionTimeout: 10 });
    const data = await readOnly(db, (tx) => {
      connected = true;
      return load(tx);
    });
    console.log(report(data));
  } catch (error) {
    console.error(explain(error, connected));
    process.exitCode = 1;
  } finally {
    await db?.close({ timeout: 1 }).catch(() => {});
  }
}

if (import.meta.main) await main(process.argv.slice(2));
