import { expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { workspaceManifests, workspaceRoot } from "../scripts/workspace";

const folder = "tests/fixtures/example-app";

/** Whether a Docker build with the repository as its context gets the file. As in Docker, the last pattern that matches decides. */
const inDockerContext = (root: string, file: string): boolean => {
  const parts = file.split("/");
  const paths = parts.map((_, index) => parts.slice(0, index + 1).join("/"));
  let sent = true;
  for (const line of readFileSync(join(root, ".dockerignore"), "utf8").split("\n")) {
    const pattern = line.trim();
    if (!pattern || pattern.startsWith("#")) continue;
    const again = pattern.startsWith("!");
    const glob = new Bun.Glob((again ? pattern.slice(1) : pattern).replace(/^\/|\/$/g, ""));
    if (paths.some((path) => glob.match(path))) sent = again;
  }
  return sent;
};

const git = (root: string, ...args: string[]): string[] => {
  const { exitCode, stdout, stderr } = Bun.spawnSync(["git", ...args], { cwd: root });
  // `git grep` answers 1 when it finds nothing.
  if (exitCode > 1) throw new Error(stderr.toString());
  return stdout.toString().split("\n").filter(Boolean);
};

/** Every way in which the example app would reach an image, a published package or a built-in app. */
const waysOut = (root: string): string[] => {
  const files = git(root, "ls-files", "--cached", "--others", "--exclude-standard", "--", folder).filter((file) =>
    existsSync(join(root, file)),
  );
  if (files.length === 0) throw new Error(`${folder} has no files`);
  // Everything that ships lies in these three. Tests may use the app, and the guide for contributors names it.
  const shipped = ["packages", "apps", "skills"];
  const users = git(
    root,
    "grep",
    "--untracked",
    "--files-with-matches",
    "--fixed-strings",
    "fixtures/example-app",
    "--",
    ...shipped,
  ).filter((file) => !/\.test\.|\.md$/.test(file));
  return [
    ...files.filter((file) => file.endsWith("/package.json")).map((file) => `${file} makes it a package`),
    ...workspaceManifests(root)
      .filter((dir) => dir === folder || folder.startsWith(`${dir}/`))
      .map((dir) => `the workspace ${dir} contains it`),
    ...files.filter((file) => inDockerContext(root, file)).map((file) => `${file} is sent to the build of the images`),
    ...users.map((file) => `${file} uses it`),
  ];
};

test("no built-in app, image or package contains the example app", () => {
  expect(waysOut(workspaceRoot)).toEqual([]);
});

test("each way out would be noticed", () => {
  const root = mkdtempSync(join(tmpdir(), "example-app-"));
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  try {
    git(root, "init", "--quiet");
    copyFileSync(join(workspaceRoot, ".dockerignore"), join(root, ".dockerignore"));
    write("package.json", JSON.stringify({ workspaces: { packages: ["packages/*"] } }));
    write("packages/shop/package.json", JSON.stringify({ name: "shop" }));
    write(`${folder}/definition.ts`, "export {};");
    write("packages/shop/src/shop.test.ts", 'import "../../../tests/fixtures/example-app";');
    expect(waysOut(root)).toEqual([]);

    write("packages/shop/src/shop.ts", 'import "../../../tests/fixtures/example-app";');
    expect(waysOut(root)).toEqual(["packages/shop/src/shop.ts uses it"]);
    write("packages/shop/src/shop.ts", "export {};");

    write(".dockerignore", "node_modules\n");
    expect(waysOut(root)).toEqual([`${folder}/definition.ts is sent to the build of the images`]);
    copyFileSync(join(workspaceRoot, ".dockerignore"), join(root, ".dockerignore"));

    write(`${folder}/package.json`, JSON.stringify({ name: "greenhouse" }));
    write("package.json", JSON.stringify({ workspaces: { packages: ["packages/*", folder] } }));
    expect(waysOut(root)).toEqual([
      `${folder}/package.json makes it a package`,
      `the workspace ${folder} contains it`,
      `${folder}/package.json is sent to the build of the images`,
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
