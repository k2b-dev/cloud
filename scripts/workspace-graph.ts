/**
 * Which workspaces each workspace uses: what it declares as a dependency, and what its source reaches without declaring it.
 * `scripts/compare-slow-job.ts` asks this to tell whether a change can reach a test. It selects no tests in CI.
 */
import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { workspacePackages, workspaceRoot } from "./workspace";

type PackageJson = { name?: string } & Partial<
  Record<"dependencies" | "devDependencies" | "peerDependencies" | "optionalDependencies", Record<string, string>>
>;

const dependencyFields = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const;

const sourceFiles = new Bun.Glob("**/*.{ts,tsx,js,jsx,mjs}");
const ignoredSource = /(^|\/)(node_modules|dist|build|_ssr)\//;
/** Quoted text that names a path: a relative path, or a workspace directory such as `apps/cloud/services/mail`. A quote closes on its own character. */
const quoted = /(["'`])((?:(?!\1)[^\n])+)\1/g;
/**
 * Source that walks every workspace: a workspace list helper, a quoted `packages/*` or `services/*` glob, or a quoted glob that
 * starts with an asterisk and a slash, which a test scans from the services directory, as Assistant's menu test does
 * for every app's `src/skills.ts`. The glob continues with a brace or a named folder, so a cron line (every five
 * minutes) or the MIME type for any file does not count.
 */
const everyWorkspace =
  /\b(?:packageIds|appIds|httpAppIds|workspacePackages)\(|["'`][^"'`\n]*(?:packages|services)\/\*|["'`]\*\/(?:\{|[A-Za-z_][\w.-]*\/)/;

/**
 * The other workspaces one workspace's source reaches without a declared dependency: a quoted
 * relative path that resolves into another workspace (an import or a file a test reads), a quoted
 * workspace directory, or an import of another workspace's package name. Source that walks every
 * workspace (a test over every app's declaration) references all of them.
 */
const sourceReferences = (root: string, dir: string, dirs: string[], dirByName: Map<string, string>) => {
  const byLength = dirs.toSorted((a, b) => b.length - a.length);
  const owner = (path: string) => byLength.find((candidate) => path === candidate || path.startsWith(`${candidate}/`));
  const found = new Set<string>();
  for (const file of sourceFiles.scanSync({ cwd: join(root, dir), onlyFiles: true })) {
    if (ignoredSource.test(file)) continue;
    const source = readFileSync(join(root, dir, file), "utf8");
    if (everyWorkspace.test(source)) for (const other of dirs) found.add(other);
    for (const [, , text] of source.matchAll(quoted)) {
      const resolved = text!.startsWith("../") ? relative(root, resolve(dirname(join(root, dir, file)), text!)) : undefined;
      const target = resolved
        ? owner(resolved)
        : (owner(text!.replace(/^\.?\//, "")) ?? dirByName.get(/^(@[^/]+\/)?[^/]+/.exec(text!)?.[0] ?? ""));
      if (target && target !== dir) found.add(target);
    }
  }
  found.delete(dir);
  return { references: [...found] };
};

/**
 * Workspace directory → package name, the workspace directories it declares as dependencies, those
 * its source reaches without one (`references`).
 */
export const workspaceGraph = (root = workspaceRoot) => {
  const dirs = workspacePackages(root);
  const manifests = new Map(dirs.map((dir) => [dir, JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8")) as PackageJson]));
  const dirByName = new Map([...manifests].map(([dir, pkg]) => [pkg.name ?? dir, dir]));
  return new Map(
    [...manifests].map(([dir, pkg]) => [
      dir,
      {
        name: pkg.name ?? dir,
        dependsOn: [
          ...new Set(
            dependencyFields.flatMap((field) =>
              Object.keys(pkg[field] ?? {}).flatMap((name) => (dirByName.has(name) ? [dirByName.get(name)!] : [])),
            ),
          ),
        ].filter((dependency) => dependency !== dir),
        ...sourceReferences(root, dir, dirs, dirByName),
      },
    ]),
  );
};
