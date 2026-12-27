import { expect, test } from "bun:test";

/**
 * Defines one part of a calendar browser suite in a test file. Each suite registers the SSR island plugin for its whole
 * process, and that process takes no second fixture: run alone, no other test file's plugin can transform the fixture
 * first and give the island an ID the browser bundle does not know. So each part has a file of its own, which starts a
 * process of its own that runs only that part (#6799). The part's output shows as it runs, so a part that fails or runs
 * out of its time names the case. Each test file passes `browserName` in its title itself: the root runner takes a file
 * that imports `packages/ui/test/browser` for a browser test.
 */
export const defineCalendarPart = async (part: {
  file: string;
  suite: () => Promise<unknown>;
  /** The environment variable that marks the part's own process. */
  child: string;
  title: string;
  budget: number;
}) => {
  if (process.env[part.child] === "1") {
    await part.suite();
    return;
  }
  test(
    part.title,
    async () => {
      const child = Bun.spawn([process.execPath, "test", "--no-orphans", part.file], {
        env: { ...process.env, [part.child]: "1" },
        stdout: "inherit",
        stderr: "inherit",
      });
      expect(await child.exited).toBe(0);
    },
    part.budget,
  );
};
