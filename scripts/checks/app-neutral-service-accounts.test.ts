import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { appNames, rule } from "./app-neutral-service-accounts";

const APPS = ["contacts", "core", "gateway-ops", "mail", "oauth", "spaces"];
const texts = (source: string) => appNames("service-accounts.ts", source, APPS).found.map((found) => `${found.line} ${found.text}`);

test("reports an application in a string, a type, a table, a scope and a constant", () => {
  expect(
    texts(
      [
        'if (account.appId === "mail") return false;',
        'const type = "spaces.space";',
        "await sql`SELECT 1 FROM contacts.book_access WHERE access_id = ${id}`;",
        "await sql`SELECT 1 FROM auth.service_accounts WHERE app_id = 'mail'`;",
        'const scopes = ["mail:write"];',
        "const type = `spaces.${name}`;",
        "if (account.resourceType === CONTACTS_RESOURCE_TYPE) return;",
        "const id = GATEWAY_OPS_APP_ID;",
        "await sql`SELECT 1 FROM auth.service_accounts sa WHERE sa.app_id = 'oauth'`;",
      ].join("\n"),
    ),
  ).toEqual([
    "1 mail",
    "2 spaces.s",
    "3 contacts.b",
    "4 app_id = 'mail'",
    "5 mail:w",
    "6 spaces.",
    "7 CONTACTS_RESOURCE_TYPE",
    "8 GATEWAY_OPS_APP_ID",
    "9 app_id = 'oauth'",
  ]);
});

test("does not report what treats every application the same, nor ordinary words", () => {
  expect(
    texts(
      [
        "const type = `${appId}.${localType}`;",
        "if (owner.appId !== connections().appId) return;",
        'import { mail } from "../mail/address";',
        'const text = "An address for your mail. It is optional.";',
        "const user = { mail: row.mail };",
        "await sql`SELECT u.mail FROM auth.users u WHERE managed_by_app = 'core'`;",
        'if (credential.kind === "oauth") return;',
        "// Such as mail.mailbox.",
      ].join("\n"),
    ),
  ).toEqual([]);
});

test("checks only the part that deals with service accounts, no tests, and lets the exceptions only shrink", async () => {
  const root = await mkdtemp(join(tmpdir(), "cloud-app-neutral-accounts-"));
  try {
    const write = async (path: string, text = 'export const isMail = (appId: string) => appId === "mail";\n') => {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    };
    await write("package.json", '{ "workspaces": { "packages": ["apps/cloud/services/*"] } }');
    await write("apps/cloud/services/mail/package.json", '{ "name": "@k2b/cloud-app-mail" }');
    await write("apps/cloud/services/mail/src/service-accounts.ts");
    await write("packages/cloud/src/services/service-accounts.ts");
    await write("packages/cloud/src/services/service-accounts.test.ts");
    await write("packages/cloud/src/services/weather.ts");
    await write("packages/cloud/src/server/services/access.ts", "export {};\n");
    await write("apps/cloud/services/core/src/migrate/core/app-bootstrap.ts", "export {};\n");
    const found = await rule.run({ workspaceRoot: root, fix: false, flags: new Set() });
    expect(found.map((finding) => `${relative(root, finding.file ?? "")}:${finding.line ?? ""}`)).toEqual([
      "packages/cloud/src/code/accounts.ts:",
      "apps/cloud/services/core/src/migrate/core/app-bootstrap.ts:",
      "packages/cloud/src/services/service-accounts.ts:1",
    ]);
    expect(found[0]?.message).toContain("moved");
    expect(found[1]?.message).toContain("Lower the entry");
    expect(found[2]?.message).toContain("let the application decide");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
