// Test probe: runs the real image worker in this process, then reports on stderr what libvips is set to and which
// threads the process has. It takes one snapshot at the end, so the result does not depend on when a sample is taken.
import { readdirSync, readFileSync } from "node:fs";
import sharp from "sharp";

// The production image (musl) starts sharp with one thread per core, the machines that run the tests (glibc) with 1.
// Another number set first means that only the worker's own setting can bring it back to 1, on either.
sharp.concurrency(8);
await import("../image-worker.ts");
// JSC starts its GC helper threads with the first collection, and a small image can finish before one runs.
Bun.gc(true);
const threads: Record<string, number> = {};
for (const tid of readdirSync("/proc/self/task")) {
  // Pool indexes ("Bun Pool 1") are removed, so each pool counts under one name.
  const name = readFileSync(`/proc/self/task/${tid}/comm`, "utf8").trim().replace(/ \d+$/, "");
  threads[name] = (threads[name] ?? 0) + 1;
}
// One marked line, so other output on stderr cannot be mistaken for the report.
console.error(`thread-report ${JSON.stringify({ vipsConcurrency: sharp.concurrency(), threads })}`);
