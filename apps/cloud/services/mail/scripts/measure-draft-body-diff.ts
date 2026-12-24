import { diffChars } from "diff/lib/diff/character.js";
import { compileDraftTextChanges } from "../src/lib/draft-document-text-diff";
import type {} from "./draft-body-diff-search-profile";

if (Bun.argv.includes("--help")) {
  console.log(
    "Usage: bun apps/cloud/services/mail/scripts/measure-draft-body-diff.ts [--search-profile]\nDefault: five warmed CPU/wall samples per external-edit case at 4 Ki, 64 Ki and 2 Mi UTF-16 units. CPU includes GC/JIT threads. --search-profile: Chromium search-only measurements at 1x and 6x CPU slowdown for candidate step budgets. This is a simulated slow-phone profile, not a physical phone benchmark. No services or writes.",
  );
  process.exit(0);
}
if (Bun.argv.includes("--search-profile")) {
  const { launchBrowser } = await import("../../../../../packages/ui/test/browser");
  const build = await Bun.build({
    entrypoints: [new URL("./draft-body-diff-search-profile.ts", import.meta.url).pathname],
    target: "browser",
    format: "iife",
  });
  if (!build.success) throw new AggregateError(build.logs, "Diff profile build failed");
  const browser = await launchBrowser();
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    const session = await context.newCDPSession(page);
    await page.addScriptTag({ content: await build.outputs[0]!.text() });
    console.log(JSON.stringify({ browser: browser.version(), samples: 5, warmup: 1 }));
    for (const rate of [1, 6]) {
      await session.send("Emulation.setCPUThrottlingRate", { rate });
      for (const steps of [128, 256, 400, 512, 1024]) {
        const samples = await page.evaluate((steps) => window.mailDiffSearchProfile(steps), steps);
        console.log(JSON.stringify({ rate, steps, samples }));
      }
    }
    await context.close();
  } finally {
    await browser.close();
  }
  process.exit(0);
}
const sample = (run: () => unknown) => {
  const cpu = process.cpuUsage();
  const start = performance.now();
  let accepted = false;
  try {
    accepted = Boolean(run());
  } catch {
    /* Budget refusals are measured too. */
  }
  const elapsed = process.cpuUsage(cpu);
  return { wallMs: performance.now() - start, cpuMs: (elapsed.user + elapsed.system) / 1000, accepted };
};
const measure = (run: () => unknown) => {
  sample(run);
  const samples = Array.from({ length: 5 }, () => sample(run));
  const median = (key: "wallMs" | "cpuMs") =>
    +samples
      .map((row) => row[key])
      .sort((a, b) => a - b)[2]!
      .toFixed(2);
  return {
    wallMs: median("wallMs"),
    cpuMs: median("cpuMs"),
    maxWallMs: +Math.max(...samples.map((row) => row.wallMs)).toFixed(2),
    accepted: samples.filter((row) => row.accepted).length,
  };
};
for (const size of [4096, 65536, 2097152]) {
  const line = "A realistic shared draft line.\n";
  const body = line.repeat(Math.ceil(size / line.length)).slice(0, size);
  for (const { label, before, next } of [
    { label: "signature", before: body.slice(0, -256), next: body.slice(0, -256) + "\nRegards, Ada\n".repeat(16) },
    { label: "disjoint", before: body, next: body.replace("shared", "edited").slice(0, -6) + "ending" },
    { label: "replacement", before: "a".repeat(size), next: "b".repeat(size) },
    { label: "repeated", before: "ab".repeat(size / 2), next: "ac".repeat(size / 2) },
  ])
    console.log(
      JSON.stringify({
        size,
        label,
        previous: measure(() => diffChars(before, next, { timeout: 1000 / 60 })),
        bounded: measure(() => compileDraftTextChanges(before, next)),
      }),
    );
}
