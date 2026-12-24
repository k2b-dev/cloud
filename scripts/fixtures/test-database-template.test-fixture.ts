import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const schemaFixture = async () => {
  const root = await mkdtemp(join(tmpdir(), "cloud-schema-"));
  const files = {
    "package.json": JSON.stringify({
      workspaces: { packages: ["apps/cloud/services/core", "apps/cloud/services/mail", "apps/cloud/services/pulse"] },
    }),
    "bun.lock": "dependencies",
    "scripts/workspace.ts": "workspace",
    "scripts/fixtures/integration-bootstrap.ts": "bootstrap",
    "scripts/fixtures/integration-migrations.ts": "migrations",
    "scripts/fixtures/test-database-template.ts": "template",
    "apps/cloud/services/core/package.json": JSON.stringify({ name: "@k2b/core" }),
    "apps/cloud/services/mail/package.json": JSON.stringify({ name: "@k2b/mail" }),
    "apps/cloud/services/pulse/package.json": JSON.stringify({ name: "@k2b/pulse" }),
    "apps/cloud/services/core/src/migrate.ts": "core migration",
    "apps/cloud/services/mail/src/schema.sql": "mail baseline",
    "apps/cloud/services/pulse/src/migrate.ts": "pulse migration",
  };
  for (const [file, content] of Object.entries(files)) {
    await mkdir(join(root, file, ".."), { recursive: true });
    await writeFile(join(root, file), content);
  }
  return { root, files, cleanup: () => rm(root, { recursive: true, force: true }) };
};
