import { z } from "zod";
import { spawnCanvasWorker } from "../_internal/canvas-worker";
import { type CodePageFinding, CodePageFindingSchema } from "./test-contract";

declare const __CLOUD_CODE_PAGE_GATE_WORKER__: string | undefined;

/**
 * The bounds of one gate run: pages checked at once in this process, the worker's CPU seconds (its data segment is
 * the native worker's 512 MiB), the wall-clock deadline, and the bytes of findings read back.
 */
export const CODE_PAGE_GATE_RUN_LIMITS = Object.freeze({ concurrent: 2, cpuSeconds: 6, deadlineMs: 10_000, outputBytes: 64 * 1024 });
const FindingsSchema = z.array(CodePageFindingSchema).max(30);

let running = 0;
const waiting: (() => void)[] = [];
const acquire = (signal: AbortSignal) =>
  new Promise<boolean>((resolve) => {
    if (signal.aborted) return resolve(false);
    if (running < CODE_PAGE_GATE_RUN_LIMITS.concurrent) {
      running++;
      return resolve(true);
    }
    const start = () => {
      signal.removeEventListener("abort", stop);
      running++;
      resolve(true);
    };
    const stop = () => {
      waiting.splice(waiting.indexOf(start), 1);
      resolve(false);
    };
    waiting.push(start);
    signal.addEventListener("abort", stop, { once: true });
  });
const release = () => {
  running--;
  waiting.shift()?.();
};

const unchecked = (message: string): CodePageFinding[] => [{ code: "page_gate_failed", severity: "warning", message }];

/**
 * Cloud's quality gate for one Code page, in a process of its own: a hostile page can take that process's budget,
 * never Core's. A page the gate cannot finish in time or memory gets a finding that says so; the caller's test run
 * carries on either way.
 */
export async function checkCodePage(body: string, signal: AbortSignal = new AbortController().signal): Promise<CodePageFinding[]> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(CODE_PAGE_GATE_RUN_LIMITS.deadlineMs)]);
  if (!(await acquire(deadline))) return unchecked("The gate did not get to this page in time; run the test again.");
  try {
    const worker =
      typeof __CLOUD_CODE_PAGE_GATE_WORKER__ === "string"
        ? new URL(__CLOUD_CODE_PAGE_GATE_WORKER__, import.meta.url)
        : new URL("./page-gate-worker.ts", import.meta.url);
    let child: ReturnType<typeof spawnCanvasWorker>;
    try {
      child = spawnCanvasWorker(worker, "code-page-gate", body, CODE_PAGE_GATE_RUN_LIMITS.cpuSeconds);
    } catch {
      // A process that cannot start (no file descriptors, no memory) is a gate that did not run, said as a finding.
      return unchecked("The gate could not start for this page; run the test again.");
    }
    const stop = () => child.kill("SIGKILL");
    deadline.addEventListener("abort", stop, { once: true });
    try {
      const reader = child.stdout.getReader();
      const decoder = new TextDecoder();
      let output = "";
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        output += decoder.decode(chunk.value, { stream: true });
        if (output.length > CODE_PAGE_GATE_RUN_LIMITS.outputBytes) {
          stop();
          return unchecked("The gate's answer for this page was too large.");
        }
      }
      const exitCode = await child.exited;
      if (deadline.aborted) return unchecked("The gate could not check this page within its time; keep the page smaller.");
      if (exitCode !== 0) return unchecked("The gate could not check this page within its memory; keep the page smaller.");
      const findings = FindingsSchema.safeParse(JSON.parse(output));
      return findings.success ? findings.data : unchecked("The gate answered in a form Cloud does not read.");
    } catch {
      return unchecked("The gate could not check this page; run the test again.");
    } finally {
      deadline.removeEventListener("abort", stop);
      stop();
      await child.exited;
    }
  } finally {
    release();
  }
}
