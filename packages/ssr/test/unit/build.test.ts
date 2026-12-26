import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "fs";
import { dirname, join, resolve } from "path";
import { routes as honoRoutes } from "../../src/adapter/hono";
import type { AssetManifest } from "../../src/adapter/utils";
import { buildIslands, dedupeSharedChunkExports } from "../../src/build";
import { createConfig } from "../../src/index";
import { islandIdFromFile } from "../../src/island-id";
import { makeTempRoot as makeRoot } from "../temp-root";

const tempRoots: string[] = [];

const makeTempRoot = (): string => {
  const root = makeRoot(".ssr-build-test-");
  tempRoots.push(root);
  return root;
};

const writeTempFile = (path: string, contents: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents);
};

afterEach(() => {
  while (tempRoots.length) {
    const root = tempRoots.pop()!;
    rmSync(root, { recursive: true, force: true });
  }
});

describe("buildIslands() nested imports", () => {
  test("createConfig retries a rejected island build on the same config", async () => {
    const cwd = makeTempRoot();
    writeTempFile(join(cwd, "src", "Outer.island.tsx"), `import Inner from "./Inner.island"; export default () => <Inner />;`);
    writeTempFile(join(cwd, "src", "Inner.island.tsx"), `export default () => <span>Inner</span>;`);
    const { plugin } = createConfig({ rootDir: cwd, dev: true, verbose: false, external: ["solid-js/web", "seroval"] });
    const starts: Bun.OnStartCallback[] = [];
    await plugin().setup({
      config: { entrypoints: [], plugins: [] },
      onStart(callback) {
        starts.push(callback);
        return this;
      },
      onLoad() {
        return this;
      },
      onResolve() {
        return this;
      },
      onEnd() {
        return this;
      },
      onBeforeParse() {
        return this;
      },
      module() {
        return this;
      },
    });
    expect(starts).toHaveLength(1);

    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(starts[0]!()).rejects.toThrow("Island and client modules must not import other island or client modules");
    }
  });

  test("reports nested imports relative to a symlinked rootDir", async () => {
    const workspace = makeTempRoot();
    const root = join(workspace, "real");
    const linkedRoot = join(workspace, "linked");
    writeTempFile(join(root, "src", "Outer.island.tsx"), `import Shared from "./shared"; export default () => <Shared />;`);
    writeTempFile(join(root, "src", "shared.tsx"), `import Inner from "./Inner.island"; export default () => <Inner />;`);
    writeTempFile(join(root, "src", "Inner.island.tsx"), `export default () => <span>Inner</span>;`);
    symlinkSync(root, linkedRoot, "dir");

    const build = buildIslands({
      pattern: "**/*.{island,client}.tsx",
      cwd: linkedRoot,
      outdir: join(workspace, "dist"),
      verbose: false,
      dev: true,
      external: ["solid-js/web", "seroval"],
    });
    await expect(build).rejects.toThrow("src/Outer.island.tsx imports src/Inner.island.tsx via src/shared.tsx");
    await expect(build).rejects.not.toThrow("../");
  });

  test.each([
    {
      name: "direct default import in dev",
      dev: true,
      nested: "Inner.island.tsx",
      source: `import Inner from "./Inner.island"; export default () => <Inner />;`,
      via: "",
    },
    {
      name: "direct default import in production",
      dev: false,
      nested: "Inner.island.tsx",
      source: `import Inner from "./Inner.island"; export default () => <Inner />;`,
      via: "",
    },
    {
      name: "transitive import",
      dev: true,
      nested: "Inner.island.tsx",
      source: `import Shared from "./shared"; export default () => <Shared />;`,
      via: " via src/shared.tsx",
    },
    {
      name: "named import",
      dev: true,
      nested: "Inner.island.tsx",
      source: `import { Section } from "./Inner.island"; export default () => <Section />;`,
      via: "",
    },
    {
      name: "client import",
      dev: true,
      nested: "Inner.client.tsx",
      source: `import Inner from "./Inner.client"; export default () => <Inner />;`,
      via: "",
    },
    {
      name: "dynamic import",
      dev: true,
      nested: "Inner.island.tsx",
      source: `export default () => <button onClick={() => import("./Inner.island")}>Load</button>;`,
      via: "",
    },
    {
      name: "dynamic import in production",
      dev: false,
      nested: "Inner.island.tsx",
      source: `export default () => <button onClick={() => import("./Inner.island")}>Load</button>;`,
      via: "",
    },
  ])("rejects $name", async ({ dev, nested, source, via }) => {
    const cwd = makeTempRoot();
    const outdir = join(cwd, "dist");
    writeTempFile(join(cwd, "src", "Outer.island.tsx"), source);
    writeTempFile(join(cwd, "src", nested), `export const Section = () => <span>Inner</span>; export default Section;`);
    writeTempFile(join(cwd, "src", "shared.tsx"), `import Inner from "./Inner.island"; export default () => <Inner />;`);

    await expect(
      buildIslands({
        pattern: "**/*.{island,client}.tsx",
        cwd,
        outdir,
        verbose: false,
        dev,
        external: ["solid-js/web", "seroval"],
      }),
    ).rejects.toThrow(`src/Outer.island.tsx imports src/${nested}${via}\nMove the shared component into a plain .tsx module`);
  });

  test.each(["import type { Props }", "import { type Props }"])("allows %s from an island", async (declaration) => {
    const cwd = makeTempRoot();
    const outer = join(cwd, "src", "Outer.island.tsx");
    const inner = join(cwd, "src", "Inner.island.tsx");
    writeTempFile(outer, `${declaration} from "./Inner.island"; export default (props: Props) => <span>{props.label}</span>;`);
    writeTempFile(inner, `export type Props = { label: string }; export default (props: Props) => <span>{props.label}</span>;`);
    for (const dev of [true, false]) {
      const outdir = join(cwd, dev ? "dev" : "prod");
      await buildIslands({ pattern: "**/*.{island,client}.tsx", cwd, outdir, verbose: false, dev, external: ["solid-js/web", "seroval"] });
      for (const file of [outer, inner]) expect(existsSync(join(outdir, `${islandIdFromFile(file, cwd)}.js`))).toBe(true);
    }
  });

  test("allows a server page with two islands sharing a plain component", async () => {
    const cwd = makeTempRoot();
    const outer = join(cwd, "src", "Outer.island.tsx");
    const inner = join(cwd, "src", "Inner.island.tsx");
    writeTempFile(
      join(cwd, "src", "page.tsx"),
      `import Outer from "./Outer.island"; import Inner from "./Inner.island"; export default () => <><Outer /><Inner /></>;`,
    );
    for (const file of [outer, inner]) writeTempFile(file, `import Shared from "./shared"; export default () => <Shared />;`);
    writeTempFile(join(cwd, "src", "shared.tsx"), `export default () => <span>Shared</span>;`);
    for (const dev of [true, false]) {
      const outdir = join(cwd, dev ? "dev" : "prod");
      await buildIslands({ pattern: "**/*.{island,client}.tsx", cwd, outdir, verbose: false, dev, external: ["solid-js/web", "seroval"] });
      for (const file of [outer, inner]) expect(existsSync(join(outdir, `${islandIdFromFile(file, cwd)}.js`))).toBe(true);
    }
  });

  test("reports a cycle back to the root through plain modules", async () => {
    const cwd = makeTempRoot();
    writeTempFile(
      join(cwd, "src", "Outer.island.tsx"),
      `import { getLabel } from "./first"; export const label = "Cycle"; export default () => <span>{getLabel()}</span>;`,
    );
    writeTempFile(join(cwd, "src", "first.tsx"), `export { getLabel } from "./second";`);
    writeTempFile(join(cwd, "src", "second.tsx"), `import { label } from "./Outer.island"; export const getLabel = () => label;`);
    await expect(
      buildIslands({
        pattern: "**/*.{island,client}.tsx",
        cwd,
        outdir: join(cwd, "dist"),
        verbose: false,
        dev: true,
        external: ["solid-js/web", "seroval"],
      }),
    ).rejects.toThrow(
      "src/Outer.island.tsx imports src/Outer.island.tsx via src/first.tsx -> src/second.tsx\nMove the shared component into a plain .tsx module",
    );
  });

  test("sorts violations, keeps the shortest chain, and stops at nested entries", async () => {
    const cwd = makeTempRoot();
    writeTempFile(
      join(cwd, "src", "Outer.island.tsx"),
      `import Shared from "./shared"; import Inner from "./Inner.island"; export default () => <><Shared /><Inner /></>;`,
    );
    writeTempFile(join(cwd, "src", "shared.tsx"), `import Inner from "./Inner.island"; export default () => <Inner />;`);
    writeTempFile(join(cwd, "src", "Inner.island.tsx"), `import Leaf from "./Leaf.client"; export default () => <Leaf />;`);
    writeTempFile(join(cwd, "src", "Leaf.client.tsx"), `export default () => <span>Leaf</span>;`);
    const outdir = join(cwd, "dist");
    writeTempFile(join(outdir, "chunk-stale.js"), "stale");
    await expect(
      buildIslands({ pattern: "**/*.{island,client}.tsx", cwd, outdir, verbose: false, dev: false, external: ["solid-js/web", "seroval"] }),
    ).rejects.toThrow(
      "  src/Inner.island.tsx imports src/Leaf.client.tsx\n  src/Outer.island.tsx imports src/Inner.island.tsx\nMove the shared component into a plain .tsx module",
    );
    expect(existsSync(join(outdir, "chunk-stale.js"))).toBe(true);
  });
});

describe("buildIslands()", () => {
  test("builds and serves islands from monorepo rootDir", async () => {
    const workspaceRoot = makeTempRoot();
    const outdir = join(workspaceRoot, "_ssr");
    const islandPath = join(workspaceRoot, "cloud-core", "src", "Counter.island.tsx");
    writeTempFile(join(outdir, "chunk-stale.js"), "stale");
    writeTempFile(join(outdir, "chunk-stale.js.map"), "stale");
    writeTempFile(join(outdir, "keep.txt"), "unmanaged");

    // Simulate monorepo layout where entrypoint package differs from island package.
    writeTempFile(
      islandPath,
      `
      export default function Counter() {
        return <button>Count</button>;
      }
      `,
    );

    await buildIslands({
      pattern: "**/*.{island,client}.tsx",
      cwd: workspaceRoot,
      outdir,
      verbose: false,
      dev: true,
      external: ["solid-js/web", "seroval"],
    });

    const id = islandIdFromFile(islandPath, workspaceRoot);
    const entryChunk = join(outdir, `${id}.js`);
    const sourceMap = `${entryChunk}.map`;

    expect(existsSync(entryChunk)).toBe(true);
    expect(existsSync(sourceMap)).toBe(true);
    expect(existsSync(join(outdir, "chunk-stale.js"))).toBe(false);
    expect(existsSync(join(outdir, "chunk-stale.js.map"))).toBe(false);
    expect(existsSync(join(outdir, "keep.txt"))).toBe(true);
    const entrySource = readFileSync(entryChunk, "utf8");
    expect(entrySource).toContain(`//# sourceMappingURL=${id}.js.map`);
    expect(entrySource).not.toContain("sourceMappingURL=data:");
    expect(JSON.parse(readFileSync(sourceMap, "utf8")).sourcesContent.join("\n")).toContain(
      `import{mount}from${JSON.stringify(resolve(import.meta.dir, "../../src/mount.ts"))}`,
    );

    const app = honoRoutes({ dev: true, rootDir: workspaceRoot, basePath: "", ssrPath: "/_ssr" });
    const response = await app.request(`/${id}.js`);

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/javascript");
  });

  test("multiple entries share one mount runtime", async () => {
    const workspaceRoot = makeTempRoot();
    const outdir = join(workspaceRoot, "_ssr");
    const files = ["First.island.tsx", "Second.client.tsx"];
    for (const file of files) writeTempFile(join(workspaceRoot, file), `export default () => <b>Ready</b>;`);
    await buildIslands({ pattern: "**/*.{island,client}.tsx", cwd: workspaceRoot, outdir, verbose: false, dev: true });

    const chunks = [...new Bun.Glob("chunk-*.js").scanSync({ cwd: outdir, absolute: true })];
    const sharedSource = chunks.map((file) => readFileSync(file, "utf8")).join("\n");
    expect(sharedSource.match(/This part of the page could not be displayed\./g)).toHaveLength(1);
    for (const file of files) {
      const entrySource = readFileSync(join(outdir, `${islandIdFromFile(join(workspaceRoot, file), workspaceRoot)}.js`), "utf8");
      expect(entrySource).toMatch(/import\s*\{[^}]*\bmount\b[^}]*\}\s*from\s*"\.\/chunk-/);
      expect(entrySource).not.toContain("This part of the page could not be displayed.");
    }
  });

  test("two files with the same island ID fail the build instead of sharing one bundle", async () => {
    const workspaceRoot = makeTempRoot();
    // IDs are the first 48 bits of an MD5 hash; these two names were searched for because they share them.
    const files = ["I38f7a6ae98a9.island.tsx", "Ibac9cbf67f50.island.tsx"];
    for (const file of files) writeTempFile(join(workspaceRoot, file), `export default () => <b>Ready</b>;`);
    expect(islandIdFromFile(join(workspaceRoot, files[0]!), workspaceRoot)).toBe(
      islandIdFromFile(join(workspaceRoot, files[1]!), workspaceRoot),
    );

    const build = buildIslands({
      pattern: "**/*.{island,client}.tsx",
      cwd: workspaceRoot,
      outdir: join(workspaceRoot, "_ssr"),
      verbose: false,
      dev: true,
    });
    await expect(build).rejects.toThrow("Island ID collision");
  });

  test("production builds emit no source maps, also with a development source map option", async () => {
    const workspaceRoot = makeTempRoot();
    const outdir = join(workspaceRoot, "_ssr");
    writeTempFile(join(workspaceRoot, "Counter.island.tsx"), `export default () => <button>Count</button>;`);

    await buildIslands({
      pattern: "**/*.{island,client}.tsx",
      cwd: workspaceRoot,
      outdir,
      verbose: false,
      dev: false,
      devSourcemap: "inline",
    });

    const files = [...new Bun.Glob("*").scanSync({ cwd: outdir })];
    expect(files.filter((file) => file.endsWith(".map"))).toEqual([]);
    for (const file of files) expect(readFileSync(join(outdir, file), "utf8")).not.toContain("sourceMappingURL");
  });

  test("supports explicit inline development source maps", async () => {
    const workspaceRoot = makeTempRoot();
    const outdir = join(workspaceRoot, "_ssr");
    writeTempFile(join(workspaceRoot, "Counter.island.tsx"), `export default function Counter() { return <button>Count</button>; }`);

    await buildIslands({
      pattern: "**/*.{island,client}.tsx",
      cwd: workspaceRoot,
      outdir,
      verbose: false,
      dev: true,
      devSourcemap: "inline",
      external: ["solid-js/web", "seroval"],
    });

    const [entryChunk] = [...new Bun.Glob("*.js").scanSync({ cwd: outdir, absolute: true })];
    expect(await Bun.file(entryChunk!).text()).toContain("sourceMappingURL=data:");
    expect(existsSync(`${entryChunk}.map`)).toBe(false);
  });

  test("builds components from explicit package roots with project-relative IDs", async () => {
    const workspaceRoot = makeTempRoot();
    const outdir = join(workspaceRoot, "dist");
    const packageRoot = join(workspaceRoot, "node_modules", "example-framework");
    const appIsland = join(workspaceRoot, "src", "App.island.tsx");
    const frameworkIsland = join(packageRoot, "src", "Shell.island.tsx");
    writeTempFile(appIsland, `export default function App() { return <button>App</button>; }`);
    writeTempFile(frameworkIsland, `export default function Shell() { return <button>Shell</button>; }`);

    await buildIslands({
      pattern: "**/*.{island,client}.tsx",
      cwd: workspaceRoot,
      componentRoots: ["src", packageRoot],
      outdir,
      verbose: false,
      dev: true,
      external: ["solid-js/web", "seroval"],
    });

    expect(existsSync(join(outdir, `${islandIdFromFile(appIsland, workspaceRoot)}.js`))).toBe(true);
    expect(existsSync(join(outdir, `${islandIdFromFile(frameworkIsland, workspaceRoot)}.js`))).toBe(true);
  });

  test("explicit roots exclude siblings and deduplicate overlapping symlinked packages in dev and production", async () => {
    const workspaceRoot = makeTempRoot();
    const appRoot = join(workspaceRoot, "app");
    const sharedRoot = join(workspaceRoot, "shared");
    const linkedRoot = join(workspaceRoot, "linked");
    const appIsland = join(appRoot, "App.island.tsx");
    const sharedIsland = join(sharedRoot, "Shell.island.tsx");
    const foreignIsland = join(workspaceRoot, "other", "Foreign.island.tsx");
    writeTempFile(appIsland, `export default () => <button>App</button>;`);
    writeTempFile(sharedIsland, `export default () => <button>Shared</button>;`);
    writeTempFile(foreignIsland, `this is deliberately invalid source`);
    symlinkSync(sharedRoot, linkedRoot, "dir");
    symlinkSync(sharedRoot, join(sharedRoot, "cycle"), "dir");
    for (const dev of [true, false]) {
      const outdir = join(workspaceRoot, dev ? "dev" : "prod");
      await buildIslands({
        pattern: "**/*.{island,client}.tsx",
        cwd: workspaceRoot,
        componentRoots: ["app", linkedRoot, sharedRoot, "app"],
        outdir,
        verbose: false,
        dev,
      });
      expect(existsSync(join(outdir, `${islandIdFromFile(appIsland, workspaceRoot)}.js`))).toBe(true);
      expect(existsSync(join(outdir, `${islandIdFromFile(sharedIsland, workspaceRoot)}.js`))).toBe(true);
      expect(existsSync(join(outdir, `${islandIdFromFile(foreignIsland, workspaceRoot)}.js`))).toBe(false);
    }
  });

  test("browser bundles share a working context and store runtime in dev and production", async () => {
    const workspaceRoot = makeTempRoot();
    const source = join(workspaceRoot, "App.island.tsx");
    writeTempFile(
      source,
      `
      import { createContext, useContext } from "solid-js";
      import { createStore } from "solid-js/store";
      const Context = createContext("missing");
      function Child() {
        const label = useContext(Context);
        const [state, set] = createStore({ count: 0 });
        return <button onClick={() => set("count", state.count + 1)}>{label} {state.count}</button>;
      }
      export default () => <Context.Provider value="Clicks"><Child /></Context.Provider>;
    `,
    );
    for (const dev of [true, false]) {
      const outdir = join(workspaceRoot, dev ? "dev" : "prod");
      await buildIslands({
        pattern: "**/*.{island,client}.tsx",
        cwd: workspaceRoot,
        outdir,
        componentRoots: [workspaceRoot],
        verbose: false,
        dev,
      });
      const id = islandIdFromFile(source, workspaceRoot);
      const runner = join(workspaceRoot, `run-${dev}.ts`);
      writeTempFile(
        runner,
        `
        import ${JSON.stringify(join(import.meta.dir, "../browser/setup.ts"))};
        import { toJSON } from "seroval";
        const element = document.createElement("solid-island");
        element.dataset.id = ${JSON.stringify(id)};
        element.innerHTML = '<!--ssr-props:' + JSON.stringify(toJSON({})) + "-->";
        document.body.append(element);
        await import(${JSON.stringify(join(outdir, id + ".js"))});
        const button = document.querySelector("button");
        if (button?.textContent?.trim() !== "Clicks 0") throw new Error("Initial context/store render failed");
        button.click();
        await new Promise(resolve => setTimeout(resolve, 0));
        if (button.textContent?.trim() !== "Clicks 1") throw new Error("Reactive store update failed");
      `,
      );
      const child = Bun.spawn([process.execPath, runner], { stdout: "pipe", stderr: "pipe" });
      const [status, error] = await Promise.all([child.exited, new Response(child.stderr).text()]);
      expect({ status, error }).toEqual({ status: 0, error: "" });
    }
  });

  test("a production build takes a package's production code, whatever NODE_ENV the build runs with (#5633)", async () => {
    const workspaceRoot = makeTempRoot();
    // as @ui-sdk/core ships its development-only checks: a private import with a `development` condition
    const lib = join(workspaceRoot, "node_modules", "dev-checks");
    writeTempFile(
      join(lib, "package.json"),
      JSON.stringify({
        name: "dev-checks",
        type: "module",
        exports: { ".": "./index.js" },
        imports: { "#check": { development: "./check-dev.js", default: "./check.js" } },
      }),
    );
    writeTempFile(join(lib, "index.js"), 'export { check } from "#check";');
    writeTempFile(join(lib, "check-dev.js"), 'export const check = "development check __VARIANT__";');
    writeTempFile(join(lib, "check.js"), 'export const check = "production check __VARIANT__";');
    writeTempFile(join(workspaceRoot, "Checked.island.tsx"), 'import { check } from "dev-checks"; export default () => <b>{check}</b>;');
    const bundle = (directory: string) =>
      [...new Bun.Glob("*.js").scanSync(directory)].map((file) => readFileSync(join(directory, file), "utf8")).join("\n");
    const options = { pattern: "**/*.{island,client}.tsx", cwd: workspaceRoot, componentRoots: [workspaceRoot], verbose: false };
    // the test runner's NODE_ENV is "test": Bun then adds the development condition unless the build says otherwise
    expect(process.env.NODE_ENV).not.toBe("production");

    const prod = join(workspaceRoot, "prod");
    await buildIslands({
      ...options,
      outdir: prod,
      dev: false,
      // a variant build rewrites the modules its discovery lists: the same production module as the bundle
      variants: { names: ["en", "de"], transform: (source, _path, variant) => source.replaceAll("__VARIANT__", variant) },
    });
    expect(bundle(prod)).toContain("production check en");
    expect(bundle(join(prod, "de"))).toContain("production check de");
    expect(`${bundle(prod)}${bundle(join(prod, "de"))}`).not.toContain("development check");

    const dev = join(workspaceRoot, "dev");
    await buildIslands({ ...options, outdir: dev, dev: true });
    expect(bundle(dev)).toContain("development check");
  });

  test("an explicit empty selection scans nothing and missing roots fail clearly", async () => {
    const workspaceRoot = makeTempRoot();
    writeTempFile(join(workspaceRoot, "Invalid.island.tsx"), "invalid source");
    const options = {
      pattern: "**/*.{island,client}.tsx",
      cwd: workspaceRoot,
      outdir: join(workspaceRoot, "out"),
      verbose: false,
      dev: true,
    };
    await buildIslands({ ...options, componentRoots: [] });
    expect(existsSync(options.outdir)).toBe(false);
    writeTempFile(join(options.outdir, "chunk-stale.js"), "stale");
    writeTempFile(join(options.outdir, "keep.txt"), "unmanaged");
    await buildIslands({ ...options, componentRoots: [] });
    expect(existsSync(join(options.outdir, "chunk-stale.js"))).toBe(false);
    expect(existsSync(join(options.outdir, "keep.txt"))).toBe(true);
    await expect(buildIslands({ ...options, componentRoots: ["missing"] })).rejects.toThrow("ENOENT");
  });

  test("resolves alias island imports in Bun.build plugin and emits matching island chunk", async () => {
    const workspaceRoot = makeTempRoot();
    const outdir = join(workspaceRoot, "dist");
    const islandPath = join(workspaceRoot, "src", "components", "Counter.island.tsx");
    const pagePath = join(workspaceRoot, "src", "Page.tsx");
    const entryPath = join(workspaceRoot, "src", "server.tsx");

    writeTempFile(
      join(workspaceRoot, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          baseUrl: ".",
          paths: {
            "@/*": ["src/*"],
          },
        },
      }),
    );
    writeTempFile(
      islandPath,
      `
      export default function Counter() {
        return <button>Alias</button>;
      }
      `,
    );
    writeTempFile(
      pagePath,
      `
      import Counter from "@/components/Counter.island";
      export default function Page() {
        return <Counter />;
      }
      `,
    );
    writeTempFile(
      entryPath,
      `
      import Page from "./Page";
      export default Page;
      `,
    );

    writeTempFile(join(workspaceRoot, "unrelated", "Invalid.island.tsx"), "invalid source");
    writeTempFile(
      join(workspaceRoot, "IslandError.tsx"),
      `
      export default (props: { error: unknown; reset: () => void }) => <button onClick={props.reset}>Configured fallback</button>;
    `,
    );
    const { plugin } = createConfig({
      componentRoots: ["src"],
      dev: false,
      rootDir: workspaceRoot,
      verbose: false,
      external: ["solid-js/web", "seroval"],
      errorFallback: "./IslandError.tsx",
    });
    const result = await Bun.build({
      entrypoints: [entryPath],
      outdir,
      target: "bun",
      plugins: [plugin()],
      external: ["seroval", "solid-js", "solid-js/web"],
      minify: false,
    });

    expect(result.success).toBe(true);
    const logsText = result.logs.map((log) => String(log)).join("\n");
    expect(logsText).not.toContain('onResolve plugin "path" must be absolute');

    const id = islandIdFromFile(islandPath, workspaceRoot);
    expect(existsSync(join(outdir, "_ssr", `${id}.js`))).toBe(true);
    expect(readFileSync(join(outdir, "_ssr", `${id}.js`), "utf8")).toContain("Configured fallback");
    expect(readFileSync(join(outdir, "server.js"), "utf8")).toContain(id);
  });

  test("dedupeSharedChunkExports() merges duplicate export blocks and preserves debugId footer", async () => {
    const workspaceRoot = makeTempRoot();
    const outdir = join(workspaceRoot, "_ssr");
    mkdirSync(outdir, { recursive: true });
    const chunkPath = join(outdir, "chunk-test.js");

    writeTempFile(
      chunkPath,
      `
const a = 1;
const b = 2;
export { a };
export { b, a };
//# debugId=abc123
      `.trim(),
    );

    const fixedCount = await dedupeSharedChunkExports(outdir, false);
    const rewritten = readFileSync(chunkPath, "utf8");

    expect(fixedCount).toBe(1);
    expect(rewritten).not.toContain("export { b, a };");
    expect(rewritten).toContain("export { a };");
    expect(rewritten).toContain("export { b };");
    expect(rewritten.indexOf("export { a };")).toBeLessThan(rewritten.indexOf("//# debugId=abc123"));
    expect(rewritten.indexOf("export { b };")).toBeLessThan(rewritten.indexOf("//# debugId=abc123"));
  });
});

describe("buildIslands() asset manifest", () => {
  test("static closures, stable manifests, and versions cover the final JavaScript including lazy-only chunks", async () => {
    const cwd = makeTempRoot();
    const outdir = join(cwd, "_ssr");
    const files = ["First.island.tsx", "Second.client.tsx"];
    for (const file of files) {
      writeTempFile(
        join(cwd, file),
        `import { label } from "./shared"; export default () => <button onClick={async () => (await import("./lazy")).load()}>{label}</button>;`,
      );
    }
    writeTempFile(join(cwd, "shared.ts"), `export const label = "Shared";`);
    writeTempFile(join(cwd, "lazy.ts"), `export const load = () => console.log("Lazy-only code");`);
    const build = () => buildIslands({ pattern: "**/*.{island,client}.tsx", cwd, outdir, dev: false, verbose: false });
    await build();
    const text = readFileSync(join(outdir, "manifest.json"), "utf8");
    const manifest: AssetManifest = JSON.parse(text);
    const ids = files.map((file) => islandIdFromFile(join(cwd, file), cwd)).sort();
    expect(Object.keys(manifest.entries)).toEqual(ids);
    const scanner = new Bun.Transpiler({ loader: "js" });
    const emitted = [...new Bun.Glob("*.js").scanSync({ cwd: outdir })].sort();
    const lazy = new Set<string>();
    for (const file of emitted) {
      for (const edge of scanner.scanImports(readFileSync(join(outdir, file), "utf8"))) {
        if (edge.kind === "dynamic-import") lazy.add(edge.path.replace(/^\.\//, ""));
      }
    }
    expect(lazy.size).toBeGreaterThan(0);
    for (const id of ids) {
      const closure = manifest.entries[id]!;
      expect(closure[0]).toBe(`${id}.js`);
      expect(closure.slice(1)).toEqual(closure.slice(1).sort());
      expect(closure.some((file) => file.startsWith("chunk-"))).toBe(true);
      for (const file of closure) expect(existsSync(join(outdir, file))).toBe(true);
      for (const file of lazy) {
        expect(existsSync(join(outdir, file))).toBe(true);
        expect(closure).not.toContain(file);
      }
    }
    const hash = new Bun.CryptoHasher("sha256");
    for (const file of emitted)
      hash
        .update(file)
        .update("\0")
        .update(readFileSync(join(outdir, file)))
        .update("\0");
    expect(manifest.version).toBe(hash.digest("hex").slice(0, 16));
    await build();
    expect(readFileSync(join(outdir, "manifest.json"), "utf8")).toBe(text);
    writeTempFile(join(cwd, "lazy.ts"), `export const load = () => console.log("Changed lazy-only code");`);
    await build();
    expect(JSON.parse(readFileSync(join(outdir, "manifest.json"), "utf8")).version).not.toBe(manifest.version);
  });

  test("variants with the same JavaScript still get versions of their own", async () => {
    const cwd = makeTempRoot();
    const outdir = join(cwd, "_ssr");
    writeTempFile(join(cwd, "App.island.tsx"), `export default () => <b>App</b>;`);
    await buildIslands({
      pattern: "**/*.{island,client}.tsx",
      cwd,
      outdir,
      dev: false,
      verbose: false,
      variants: { names: ["en", "de", "fr"], transform: (source) => source },
    });
    const { version, variants = {} }: AssetManifest = JSON.parse(readFileSync(join(outdir, "manifest.json"), "utf8"));
    expect(new Set([version, variants.de!.version, variants.fr!.version]).size).toBe(3);
  });

  test("production with zero islands writes an empty manifest after removing stale assets", async () => {
    const cwd = makeTempRoot();
    const outdir = join(cwd, "_ssr");
    const options = { pattern: "**/*.{island,client}.tsx", cwd, outdir, verbose: false, dev: false };
    await buildIslands(options);
    const manifest: AssetManifest = JSON.parse(readFileSync(join(outdir, "manifest.json"), "utf8"));
    expect(manifest).toEqual({ version: new Bun.CryptoHasher("sha256").digest("hex").slice(0, 16), entries: {} });
    expect(manifest.version).toMatch(/^[a-f0-9]{16}$/);
    writeTempFile(join(outdir, "chunk-stale.js"), "stale");
    await buildIslands(options);
    expect(existsSync(join(outdir, "chunk-stale.js"))).toBe(false);
    expect(JSON.parse(readFileSync(join(outdir, "manifest.json"), "utf8"))).toEqual(manifest);
  });

  test("development neither writes nor deletes a manifest with or without islands", async () => {
    const cwd = makeTempRoot();
    const outdir = join(cwd, "_ssr");
    const options = { pattern: "**/*.{island,client}.tsx", cwd, outdir, verbose: false, dev: true };
    await buildIslands(options);
    expect(existsSync(join(outdir, "manifest.json"))).toBe(false);
    writeTempFile(join(cwd, "App.island.tsx"), `export default () => <b>App</b>;`);
    await buildIslands(options);
    expect(existsSync(join(outdir, "manifest.json"))).toBe(false);
    writeTempFile(join(outdir, "manifest.json"), "preserved");
    await buildIslands(options);
    expect(readFileSync(join(outdir, "manifest.json"), "utf8")).toBe("preserved");
    rmSync(join(cwd, "App.island.tsx"));
    await buildIslands(options);
    expect(readFileSync(join(outdir, "manifest.json"), "utf8")).toBe("preserved");
  });
});

describe("buildIslands() barrel imports", () => {
  // A side-effect-free package whose root re-exports a sheet that only a lazy module of another island uses.
  const writeBarrelProject = (cwd: string) => {
    const pkg = join(cwd, "node_modules", "fixture-ui");
    writeTempFile(
      join(pkg, "package.json"),
      JSON.stringify({ name: "fixture-ui", type: "module", sideEffects: false, exports: { ".": "./index.js" } }),
    );
    writeTempFile(join(pkg, "index.js"), `export * from "./layout/index.js"; export { used } from "./used.js";`);
    writeTempFile(join(pkg, "layout", "index.js"), `export { Sheet } from "./Sheet.js"; export { Other } from "./Other.js";`);
    writeTempFile(
      join(pkg, "layout", "Sheet.js"),
      `import { motion } from "../motion.js"; export function Sheet() { return "SHEET_CODE" + motion(); }`,
    );
    writeTempFile(join(pkg, "motion.js"), `export function motion() { return "MOTION_CODE"; }`);
    writeTempFile(join(pkg, "layout", "Other.js"), `export function Other() { return "OTHER_CODE"; }`);
    writeTempFile(join(pkg, "used.js"), `export function used() { return "USED_CODE"; }`);
    writeTempFile(join(cwd, "src", "Static.island.tsx"), `import { used } from "fixture-ui"; export default () => <span>{used()}</span>;`);
    writeTempFile(
      join(cwd, "src", "Lazy.island.tsx"),
      `import { used } from "fixture-ui"; export default () => <button onClick={async () => (await import("./sheet")).show()}>{used()}</button>;`,
    );
    writeTempFile(join(cwd, "src", "sheet.ts"), `import { Sheet } from "fixture-ui"; export const show = () => console.log(Sheet());`);
  };
  const options = (cwd: string, dev = false) => ({
    pattern: "**/*.{island,client}.tsx",
    cwd,
    outdir: join(cwd, "_ssr"),
    verbose: false,
    dev,
  });

  const warnings = async (build: () => Promise<void>): Promise<string[]> => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      await build();
      return warn.mock.calls.map((call) => String(call[0]));
    } finally {
      warn.mockRestore();
    }
  };

  test("an unused, side-effect-free barrel module stays out of every island's static closure", async () => {
    const cwd = makeTempRoot();
    writeBarrelProject(cwd);
    // The allowed on-demand form: a local module that names what it re-exports.
    writeTempFile(
      join(cwd, "src", "OnDemand.island.tsx"),
      `export default () => <button onClick={async () => (await import("./used-only")).used()}>Load</button>;`,
    );
    writeTempFile(join(cwd, "src", "used-only.ts"), `export { used } from "fixture-ui";`);
    expect(await warnings(() => buildIslands(options(cwd)))).toEqual([]);
    const outdir = join(cwd, "_ssr");
    const manifest: AssetManifest = JSON.parse(readFileSync(join(outdir, "manifest.json"), "utf8"));
    const emitted = [...new Bun.Glob("*.js").scanSync({ cwd: outdir })];
    expect(emitted.some((file) => readFileSync(join(outdir, file), "utf8").includes("SHEET_CODE"))).toBe(true);
    for (const island of ["Static", "Lazy", "OnDemand"]) {
      const closure = manifest.entries[islandIdFromFile(join(cwd, "src", `${island}.island.tsx`), cwd)]!;
      const code = closure.map((file) => readFileSync(join(outdir, file), "utf8")).join("\n");
      for (const unused of ["SHEET_CODE", "MOTION_CODE"]) expect(code).not.toContain(unused);
    }
  });

  // The premise of the guard below: if Bun stops tying a barrel's modules to static importers, this fails and the
  // guard can go.
  test("Bun keeps unused barrel modules in a static closure when the barrel is also imported on demand", async () => {
    const cwd = makeTempRoot();
    writeBarrelProject(cwd);
    const entries = {
      static: `import { used } from "fixture-ui"; console.log(used());`,
      dynamic: `import("fixture-ui").then((m) => m.used());`,
      lazy: `import { used } from "fixture-ui"; console.log(used()); import("./sheet");`,
    };
    for (const [name, source] of Object.entries(entries)) writeTempFile(join(cwd, "src", `${name}.js`), source);
    const outdir = join(cwd, "bun-out");
    const result = await Bun.build({
      entrypoints: Object.keys(entries).map((name) => join(cwd, "src", `${name}.js`)),
      outdir,
      splitting: true,
      target: "browser",
    });
    expect(result.success).toBe(true);
    const closure = new Set(["static.js"]);
    for (const file of closure)
      for (const edge of new Bun.Transpiler({ loader: "js" }).scanImports(readFileSync(join(outdir, file), "utf8")))
        if (edge.kind === "import-statement") closure.add(edge.path.replace(/^\.\//, ""));
    expect([...closure].map((file) => readFileSync(join(outdir, file), "utf8")).join("\n")).toContain("SHEET_CODE");
  });

  test("allows an on-demand import of an entry that re-exports a single module", async () => {
    const cwd = makeTempRoot();
    writeBarrelProject(cwd);
    const pkg = join(cwd, "node_modules", "fixture-ui");
    writeTempFile(
      join(pkg, "package.json"),
      JSON.stringify({ name: "fixture-ui", type: "module", sideEffects: false, exports: { ".": "./index.js", "./sheet": "./sheet.js" } }),
    );
    writeTempFile(join(pkg, "sheet.js"), `export { Sheet } from "./layout/Sheet.js";`);
    writeTempFile(
      join(cwd, "src", "Sheet.island.tsx"),
      `import { Sheet } from "fixture-ui/sheet"; export default () => <span>{Sheet()}</span>;`,
    );
    writeTempFile(
      join(cwd, "src", "OnDemand.island.tsx"),
      `export default () => <button onClick={async () => console.log((await import("fixture-ui/sheet")).Sheet())}>Load</button>;`,
    );
    expect(await warnings(() => buildIslands(options(cwd)))).toEqual([]);
    expect(existsSync(join(cwd, "_ssr", "manifest.json"))).toBe(true);
  });

  test.each([false, true])("warns about an on-demand import of a statically imported barrel and still builds (dev: %p)", async (dev) => {
    const cwd = makeTempRoot();
    writeBarrelProject(cwd);
    writeTempFile(
      join(cwd, "src", "OnDemand.island.tsx"),
      `export default () => <button onClick={async () => (await import("fixture-ui")).used()}>Load</button>;`,
    );
    const logged = await warnings(() => buildIslands(options(cwd, dev)));
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain(
      "  src/OnDemand.island.tsx imports fixture-ui on demand\nImport a small module on demand that re-exports only the names it needs",
    );
    const id = islandIdFromFile(join(cwd, "src", "OnDemand.island.tsx"), cwd);
    expect(existsSync(join(cwd, "_ssr", `${id}.js`))).toBe(true);
  });

  test("warns once per build, not once per variant", async () => {
    const cwd = makeTempRoot();
    writeBarrelProject(cwd);
    writeTempFile(
      join(cwd, "src", "OnDemand.island.tsx"),
      `export default () => <button onClick={async () => (await import("fixture-ui")).used()}>Load</button>;`,
    );
    const variants = { names: ["en", "de"], transform: (source: string) => source };
    expect(await warnings(() => buildIslands({ ...options(cwd), variants }))).toHaveLength(1);
    expect(existsSync(join(cwd, "_ssr", "de"))).toBe(true);
  });

  test("does not warn about a barrel that nothing imports statically", async () => {
    const cwd = makeTempRoot();
    writeBarrelProject(cwd);
    for (const name of ["Static", "Lazy"])
      writeTempFile(join(cwd, "src", `${name}.island.tsx`), `export default () => <span>${name}</span>;`);
    writeTempFile(
      join(cwd, "src", "OnDemand.island.tsx"),
      `export default () => <button onClick={async () => (await import("fixture-ui")).used()}>Load</button>;`,
    );
    expect(await warnings(() => buildIslands(options(cwd)))).toEqual([]);
  });

  test("does not warn about a package entry with code of its own", async () => {
    const cwd = makeTempRoot();
    writeBarrelProject(cwd);
    writeTempFile(
      join(cwd, "node_modules", "fixture-ui", "index.js"),
      `export { Sheet } from "./layout/Sheet.js"; export { used } from "./used.js"; export function own() { return "OWN_CODE"; }`,
    );
    writeTempFile(join(cwd, "src", "Static.island.tsx"), `import { own } from "fixture-ui"; export default () => <span>{own()}</span>;`);
    writeTempFile(
      join(cwd, "src", "OnDemand.island.tsx"),
      `export default () => <button onClick={async () => (await import("fixture-ui")).own()}>Load</button>;`,
    );
    expect(await warnings(() => buildIslands(options(cwd)))).toEqual([]);
  });

  test("does not warn about a re-export module of the application itself", async () => {
    const cwd = makeTempRoot();
    writeTempFile(join(cwd, "src", "one.ts"), `export const one = () => "ONE_CODE";`);
    writeTempFile(join(cwd, "src", "two.ts"), `export const two = () => "TWO_CODE";`);
    writeTempFile(join(cwd, "src", "both.ts"), `export { one } from "./one"; export { two } from "./two";`);
    writeTempFile(join(cwd, "src", "Static.island.tsx"), `import { one } from "./both"; export default () => <span>{one()}</span>;`);
    writeTempFile(
      join(cwd, "src", "OnDemand.island.tsx"),
      `export default () => <button onClick={async () => (await import("./both")).two()}>Load</button>;`,
    );
    expect(await warnings(() => buildIslands(options(cwd)))).toEqual([]);
  });

  test("warns once when a dependency imports a statically imported barrel on demand", async () => {
    const cwd = makeTempRoot();
    writeBarrelProject(cwd);
    const loader = join(cwd, "node_modules", "fixture-loader");
    writeTempFile(join(loader, "package.json"), JSON.stringify({ name: "fixture-loader", type: "module", exports: { ".": "./index.js" } }));
    writeTempFile(join(loader, "index.js"), `export const load = () => import("fixture-ui");`);
    writeTempFile(
      join(cwd, "src", "OnDemand.island.tsx"),
      `import { load } from "fixture-loader"; export default () => <button onClick={async () => (await load()).used()}>Load</button>;`,
    );
    const logged = await warnings(() => buildIslands(options(cwd)));
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain("node_modules/fixture-loader/index.js imports fixture-ui on demand");
  });
});
