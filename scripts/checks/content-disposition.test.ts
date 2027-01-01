import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { handWrittenDispositions, rule } from "./content-disposition";

test("a name put into the header by hand is found by its line", () => {
  const source = [
    '"Content-Disposition": `attachment; filename="${space.name}.ics"`,',
    '"Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${encodeURIComponent(file.name)}"`,',
    "const value = `attachment; filename*=UTF-8''${encodeURIComponent(name)}`;",
    "const plain = `attachment; filename=${name}`;",
    `headers.set("content-disposition", 'attachment; filename="' + name + '"');`,
    'const joined = "attachment; filename=" + name;',
  ].join("\n");
  expect(handWrittenDispositions(source)).toEqual([1, 2, 3, 4, 5, 6]);
});

test("a fixed name, the function, a reader, SQL, and the parts of a mail or a form upload pass", () => {
  const source = [
    `"Content-Disposition": 'attachment; filename="files.zip"',`,
    '"Content-Disposition": contentDisposition(`${space.name}.ics`, "attachment"),',
    "await sql`UPDATE templates SET name=${name},filename=${filename}`;",
    `/filename="([^"]+)"/.exec(response.headers.get("content-disposition") ?? "");`,
    '`--${boundary}\\r\\nContent-Disposition: form-data; name="file"; filename="${name}"\\r\\n`',
    '`Content-Disposition: attachment; filename="${name}"`',
  ].join("\n");
  expect(handWrittenDispositions(source)).toEqual([]);
});

test("every workspace is read, the standalone websites too; their tests and scripts are not", async () => {
  const root = mkdtempSync(join(tmpdir(), "content-disposition-"));
  const handWritten = "const value = `attachment; filename*=UTF-8''${encoded}`;\n";
  try {
    await Bun.write(join(root, "package.json"), JSON.stringify({ workspaces: { packages: ["apps/notes", "apps/cloud/pwas/*"] } }));
    await Bun.write(join(root, "apps/cloud/pwas/pwa-demo/package.json"), "{}");
    for (const file of ["server/files.ts", "test/files.ts", "scripts/build.ts", "server/files.test.ts"])
      await Bun.write(join(root, "apps/notes", file), handWritten);
    await Bun.write(join(root, "apps/cloud/pwas/pwa-demo/src/download.ts"), handWritten);

    const findings = await rule.run({ workspaceRoot: root, fix: false, flags: new Set() });

    expect(findings.map((finding) => relative(root, finding.file ?? "")).sort()).toEqual([
      "apps/cloud/pwas/pwa-demo/src/download.ts",
      "apps/notes/server/files.ts",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
