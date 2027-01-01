const cwd = new URL("../", import.meta.url).pathname;
// Playwright suites (*.browser.test.ts) run in the nightly workflow, not in the unit run.
// Browser behavior tests (*.behavior.test.tsx) run through the root test runner in browser mode.
// Given files, it runs only those, like `bun test` itself.
const given = Bun.argv.slice(2);
const files =
  given.length > 0
    ? given
    : [...new Bun.Glob("{src,examples}/**/*.test.{ts,tsx}").scanSync({ cwd })]
        .filter((path) => !path.endsWith(".browser.test.ts") && !/\.behavior\.test\.tsx?$/.test(path))
        .sort()
        .map((path) => `./${path}`);
// A test that asks a host it does not replace fails with that address instead of waiting for the network.
const preload = new URL("../../../../../scripts/fixtures/no-network.ts", import.meta.url).pathname;
const child = Bun.spawn([process.execPath, "test", "--preload", preload, ...files], {
  cwd,
  stdin: "inherit",
  stdout: "inherit",
  stderr: "inherit",
});
process.exitCode = await child.exited;
