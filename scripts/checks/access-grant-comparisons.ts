/**
 * A grant to an account of a person with rights of its own counts only while that person manages the object through the
 * grant's basis (#6931). Only the shared conditions of `@k2b/cloud/server` know that. A query that compares the account
 * of an `auth.access` row itself gives such an account a right that it lost, so this rule finds every comparison in SQL
 * and names the condition to use.
 *
 * What counts: `service_account_id` of an `auth.access` row on either side of `=`, `<>`, `IN` or `IS DISTINCT FROM`, with
 * the alias that the file gives the table, with the usual alias `a`, or without an alias in a statement on the table.
 * What does not: a join that only loads the account of a row (`JOIN auth.service_accounts sa ON sa.id = a.service_account_id`)
 * and `IS NULL`. The rule reads text, so it does not see an alias bound in another file, except `a`.
 *
 * {@link ALLOWED} holds the comparisons that ask which row belongs to an account and never whether it counts.
 */
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { isTestFile, listFiles, listPackageFiles, sourceFilePattern } from "./files";
import type { Finding, Rule } from "./rule";

const MESSAGE =
  "compares the account of an auth.access row itself, so a grant whose basis does not count any more would still give a right. For the subject of a request use buildAccessPrincipalCondition(), for a query over accounts buildAccessServiceAccountCondition() (docs: identity/access-model)";

type Allowed = { count: number; why: string };
export const ALLOWED: Readonly<Record<string, Allowed>> = {
  "apps/cloud/services/chat/src/service/conversations.ts": {
    count: 2,
    why: "finds a chat with the same members, and members who are there already",
  },
  "apps/cloud/services/chat/src/service/maintenance.ts": {
    count: 1,
    why: "finds the row of an account of the organization to make it a manager",
  },
  "apps/cloud/docs/examples/cloud-docs/identity-object-service-accounts.ts": {
    count: 2,
    why: "lists the grants of the accounts of an object, and finds the row to change",
  },
  "packages/cloud/examples/service-accounts/src/boards.ts": {
    count: 2,
    why: "lists the grants of the accounts of a board, and finds the row to change",
  },
  "apps/cloud/services/contacts/src/service/service-accounts.ts": {
    count: 2,
    why: "lists the grants of the accounts of an address book, and finds the rows to change",
  },
  "apps/cloud/services/core/src/migrate/core/access-basis.ts": { count: 1, why: "the database's own rule for the basis" },
  "apps/cloud/services/core/src/migrate/core/code-activation.ts": { count: 1, why: "moves stored grants of Code accounts" },
  "apps/cloud/services/core/src/migrate/core/service-account-objects.ts": {
    count: 1,
    why: "refuses to let an app take over an account that manages something",
  },
  "apps/cloud/services/filesv2/src/service/machine-access.ts": {
    count: 2,
    why: "filters the list of grants by Code, and finds the row to change",
  },
  "apps/cloud/services/grids/src/v2/access.ts": { count: 1, why: "finds the row at rest that a new grant wakes" },
  "apps/cloud/services/grids/src/v2/service-accounts.ts": {
    count: 2,
    why: "lists the grants of the accounts of a base, and finds the rows to change",
  },
  "apps/cloud/services/mail/src/service/access.ts": { count: 1, why: "finds the row to change" },
  "apps/cloud/services/mail/src/service/service-accounts.ts": { count: 1, why: "lists the grants of the accounts of a mailbox" },
  "apps/cloud/services/notebooks/src/service/service-accounts.ts": {
    count: 2,
    why: "lists the grants of the accounts of a notebook, and finds the rows to change",
  },
  "apps/cloud/services/pulse/src/service/service-accounts.ts": {
    count: 2,
    why: "lists the grants of the accounts of a base, and finds the rows to change",
  },
  "apps/cloud/services/spaces/src/service/items.ts": {
    count: 1,
    why: "names the source of a grant that the shared condition already let through",
  },
  "apps/cloud/services/spaces/src/service/service-accounts.ts": {
    count: 2,
    why: "lists the grants of the accounts of a Space, and finds the rows to change",
  },
  "apps/cloud/services/venue/src/service/service-accounts.ts": {
    count: 2,
    why: "lists the grants of the accounts of a venue, and finds the rows to change",
  },
  "packages/cloud/src/_internal/app-access-manager-sql.ts": {
    count: 1,
    why: "admin rows of accounts of the organization, which have no basis",
  },
  "packages/cloud/src/ai/agents/agent-access-migrate.ts": {
    count: 1,
    why: "finds the rows of an account that changes, to refuse those at an agent, also one that does not count",
  },
  "packages/cloud/src/ai/skills.ts": { count: 1, why: "finds the row to renew, also one that does not count" },
  "packages/cloud/src/server/services/access.ts": { count: 1, why: "loads the account of a row whose level changes" },
  "packages/cloud/src/services/app-access-management.ts": {
    count: 1,
    why: "admin rows of accounts of the organization, which have no basis",
  },
  "packages/cloud/src/services/service-account-takeover.ts": {
    count: 7,
    why: "removes, lowers and copies the rows of an account at an object, also one that does not count",
  },
};

const NOT_AN_ALIAS = /^(?:where|set|on|join|left|right|inner|cross|full|for|order|group|limit|as|values|using|union|and|or|returning)$/i;

/** The offsets of the comparisons in one source. */
export const grantComparisons = (source: string): number[] => {
  const aliases = new Set(["a"]);
  for (const [, alias] of source.matchAll(/\bauth\.access\b(?:\s+(?:AS\s+)?([a-z_]\w*))?/gi))
    if (alias && !NOT_AN_ALIAS.test(alias)) aliases.add(alias);
  const row = `(?:${[...aliases].join("|")})\\.service_account_id\\b`;
  const operator = "(?:=(?!=)|<>|!=(?!=)|(?:NOT\\s+)?IN\\b|IS\\s+(?:NOT\\s+)?DISTINCT\\s+FROM\\b)";
  // Loading the account of a row is no comparison with somebody.
  const text = source.replace(
    new RegExp(
      `\\bJOIN\\s+auth\\.service_accounts\\s+(?:AS\\s+)?(\\w+)\\s+ON\\s+(?:\\1\\.id\\s*=\\s*${row}|${row}\\s*=\\s*\\1\\.id\\b)`,
      "gi",
    ),
    (match) => " ".repeat(match.length),
  );
  const offsets = new Set<number>();
  for (const pattern of [
    new RegExp(`(?<![\\w.])${row}\\s*${operator}`, "gi"),
    new RegExp(`${operator}\\s*(?=${row})`, "gi"),
    /\bauth\.access\s+(?:WHERE|SET)\b[^`;]*?(?<![\w.])service_account_id\s*(?:=(?!=)|<>|IN\b|IS\s+(?:NOT\s+)?DISTINCT)/gi,
  ])
    for (const match of text.matchAll(pattern)) offsets.add(match.index);
  return [...offsets].sort((left, right) => left - right);
};

export const checkAccessGrantComparisons = (
  sources: Iterable<{ file: string; source: string }>,
  allowed: Readonly<Record<string, Allowed>> = ALLOWED,
): Finding[] => {
  const findings: Finding[] = [];
  const open = new Map(Object.entries(allowed));
  for (const { file, source } of sources) {
    const found = grantComparisons(source);
    const known = open.get(file)?.count ?? 0;
    open.delete(file);
    if (found.length === known) continue;
    if (found.length < known) {
      findings.push({ file, message: `has ${found.length} known comparisons instead of ${known}; lower the count in ALLOWED` });
      continue;
    }
    for (const offset of found) findings.push({ file, line: source.slice(0, offset).split("\n").length, message: MESSAGE });
  }
  for (const file of open.keys()) findings.push({ file, message: "is in ALLOWED but was not found; remove it" });
  return findings;
};

export const rule: Rule = {
  name: "access-grant-comparisons",
  description: "queries ask the shared conditions whether a grant to a service account counts",
  run: async ({ workspaceRoot }) => {
    const files = [
      ...listPackageFiles(workspaceRoot, sourceFilePattern),
      ...listFiles(join(workspaceRoot, "apps/cloud/docs/examples"), sourceFilePattern),
    ]
      .filter((file) => !isTestFile(file) && !/[.-](?:test-)?fixtures?\b|\/fixtures\//.test(file))
      .sort();
    return checkAccessGrantComparisons(
      files.map((file) => ({ file: relative(workspaceRoot, file), source: readFileSync(file, "utf8") })),
    ).map((finding) => ({ ...finding, file: join(workspaceRoot, finding.file ?? "") }));
  },
};
