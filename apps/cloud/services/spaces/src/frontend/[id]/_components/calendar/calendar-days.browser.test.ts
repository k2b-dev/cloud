import { expect, test } from "bun:test";
import { browserName } from "../../../../../../../../../packages/ui/test/browser";
import { calendarDaysGroups } from "./calendar-days.browser-groups";

// The suite registers the SSR island plugin for its whole process. Run alone, no other test file's
// plugin can transform its fixture first and give the island an ID the browser bundle does not know.
if (process.env.SPACES_CALENDAR_DAYS_BROWSER_CHILD === "1") {
  await import("./calendar-days.browser-suite");
} else {
  for (const group of Object.values(calendarDaysGroups)) {
    test(`calendar ${group} in ${browserName}`, async () => {
      const child = Bun.spawn([process.execPath, "test", "--no-orphans", import.meta.path, "--test-name-pattern", `\\[${group}\\]`], {
        env: { ...process.env, SPACES_CALENDAR_DAYS_BROWSER_CHILD: "1" },
        stdout: "pipe",
        stderr: "pipe",
        // Every step has its own limit of 10 s. This one, and those of the cases, only end a run that hangs: they leave
        // a WebKit runner twice the time of a usual one, on which the longest group takes 36 s and the longest case 15 s.
        timeout: 110_000,
      });
      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      // Keep case names and timings visible even when the child succeeds.
      process.stderr.write(stderr);
      expect({ code, output: code === 0 ? "passed" : `${stdout}\n${stderr}` }).toEqual({ code: 0, output: "passed" });
    }, 120_000);
  }
}
