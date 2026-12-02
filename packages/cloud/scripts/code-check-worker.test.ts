import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { CODE_CHECK_LIMITS, type CodeVersionManifest } from "../src/code/checker-contract";
import { generateCodeSdk } from "../src/code/generator";
import { prepareCodeBundle } from "./code-check-analysis";

async function bundle(
  source: string,
  entrypoints: CodeVersionManifest["entrypoints"],
  codeRun = false,
  worker = `${import.meta.dir}/code-check-worker.ts`,
) {
  const request = prepareCodeBundle(
    {
      files: { "code.ts": source },
      entry: "code.ts",
      aiOperations: [],
      sdk: generateCodeSdk([], { mode: codeRun ? "code_run" : "personal" }),
      limits: CODE_CHECK_LIMITS,
    },
    entrypoints,
  );
  const child = Bun.spawn([process.execPath, "--no-env-file", worker, "bundle", "/dev/stdin"], {
    cwd: dirname(worker),
    stdin: new TextEncoder().encode(JSON.stringify(request)),
    stdout: "pipe",
    stderr: "pipe",
  });
  try {
    const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect({ exit, stderr }).toEqual({ exit: 0, stderr: "" });
    const result: { bundle: string; modules: string[] } = JSON.parse(stdout);
    expect(result.modules).toEqual(["code.ts"]);
    return import(`data:text/javascript;base64,${Buffer.from(result.bundle).toString("base64")}`);
  } finally {
    if (child.exitCode === null) {
      child.kill();
      await child.exited;
    }
  }
}

test("the bundle role does not load TypeScript", async () => {
  const directory = await mkdtemp(join(tmpdir(), "code-bundle-no-compiler-"));
  try {
    const compiler = join(directory, "compiler-must-not-load.js");
    await writeFile(compiler, 'export default {}; throw new Error("bundle role loaded TypeScript");');
    let compilerImports = 0;
    for (const [entry, outfile] of [
      ["code-check-worker.ts", "check-worker.js"],
      ["code-check-analysis.ts", "check-analysis.js"],
    ]) {
      const built = await Bun.build({
        entrypoints: [join(import.meta.dir, entry!)],
        target: "bun",
        plugins: [
          {
            name: "compiler-load-guard",
            setup(build) {
              build.onResolve({ filter: /typescript/ }, () => {
                compilerImports++;
                return { path: compiler, external: true };
              });
            },
          },
        ],
      });
      expect(built.success).toBe(true);
      await writeFile(join(directory, outfile!), await built.outputs[0]!.text());
    }
    expect(compilerImports).toBeGreaterThan(0);
    const module = await bundle(
      "export default (input: string) => input;",
      [{ kind: "manual", entrypoint: "run", cron: null, file: "code.ts", line: 1 }],
      true,
      join(directory, "check-worker.js"),
    );
    expect(await module.run("returned", { call() {} })).toBe("returned");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("worker preserves arbitrary ESM export labels as string data", async () => {
  const entrypoint = 'label"; throw new Error("unexpected label"); // ` ${value}\n*/';
  const module = await bundle(
    "export default (input: string) => input;",
    [{ kind: "manual", entrypoint, cron: null, file: "code.ts", line: 1 }],
    true,
  );
  expect(Object.keys(module)).toEqual([entrypoint]);
  expect(await module[entrypoint]("returned", { call() {} })).toBe("returned");
});

test("worker preserves quoted schedule metadata and the registration guard", async () => {
  const title = 'A "quote" ` ${price} */';
  const entries: CodeVersionManifest["entrypoints"] = [
    { kind: "schedule", entrypoint: "weekly", cron: "0 8 * * 1", title, file: "code.ts", line: 1 },
  ];
  const source = [
    'import { app } from "@sdk";',
    'app.schedule({ cron: "0 8 * * 1", name: "weekly", title: \'A "quote" ` ${price} */\' }, () => "finished");',
  ].join("\n");
  const module = await bundle(source, entries);
  expect(await module.weekly(undefined, { call() {} })).toBe("finished");
  const changed = await bundle(
    source,
    entries.map((entry) => ({ ...entry, title: "Different" })),
  );
  await expect(changed.weekly(undefined, { call() {} })).rejects.toThrow("code_entrypoints_changed");
});
