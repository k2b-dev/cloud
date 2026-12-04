import { diffChars } from "diff/lib/diff/character.js";
import { compileDraftTextChanges } from "../src/lib/draft-document-text-diff";

if (Bun.argv.includes("--help")) {
  console.log(
    "Usage: bun packages/mail/scripts/measure-draft-body-diff.ts\nMeasures five warmed CPU/wall samples per external-edit case at 4 Ki, 64 Ki and 2 Mi UTF-16 units. No services or writes. CPU covers the whole process, including GC/JIT threads; this is not a phone benchmark.",
  );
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
