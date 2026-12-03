/** Failure-only CI diagnostics. Usage: bun scripts/ci-gotenberg-diagnostics.ts <service-container-id> */
import { z } from "zod";

const record = z.object({
  ts: z.number().optional(),
  level: z.string().optional(),
  logger: z.string(),
  msg: z.string(),
  correlation_id: z.string().optional(),
  status: z.number().optional(),
  latency_human: z.string().optional(),
});
const state = z.object({ status: z.string(), oomKilled: z.boolean(), exitCode: z.number(), restartCount: z.number() });

/** Exclude request metadata and unoconverter arguments, which can include passwords. */
export const gotenbergLogTail = (source: string): string => {
  const lines: string[] = [];
  for (const line of source.split("\n")) {
    let decoded: unknown;
    try {
      decoded = JSON.parse(line);
    } catch {
      continue;
    }
    const parsed = record.safeParse(decoded);
    if (!parsed.success) continue;
    const value = parsed.data;
    if (!/libreoffice|unoconverter/i.test(value.logger) && !(value.logger === "api" && /LibreOffice|unoconverter/.test(value.msg)))
      continue;
    value.msg = value.msg.replace(/(start unix process: \S+)(?:\s.*)?/s, "$1 [arguments omitted]");
    if (/password|authorization|cookie|secret|token|credential|environment/i.test(value.msg)) value.msg = "[sensitive diagnostic omitted]";
    const output = JSON.stringify(value);
    const bytes = Buffer.from(output);
    lines.push(bytes.length <= 2047 ? output : `${bytes.subarray(0, 2020).toString()} [truncated]`);
    if (lines.length > 200) lines.shift();
  }
  return lines.join("\n");
};

// Docker's tail bounds records; this also bounds memory if one record is huge.
const readTail = async (stream: ReadableStream<Uint8Array>): Promise<string> => {
  let tail = Buffer.alloc(0);
  for await (const chunk of stream) tail = Buffer.concat([tail, chunk]).subarray(-128 * 1024);
  return tail.toString();
};

const docker = async (args: string[]): Promise<string | undefined> => {
  const child = Bun.spawn(["docker", ...args], { stdout: "pipe", stderr: "pipe", timeout: 10_000, killSignal: "SIGKILL" });
  const [code, stdout, stderr] = await Promise.all([child.exited, readTail(child.stdout), readTail(child.stderr)]);
  if (code !== 0) {
    console.error(`[gotenberg diagnostics] docker ${args[0]} unavailable (exit ${code}); original job failure is unchanged`);
    return undefined;
  }
  return stdout + stderr;
};

if (import.meta.main) {
  const container = Bun.argv[2];
  if (container === "--help") console.log("Usage: bun scripts/ci-gotenberg-diagnostics.ts <service-container-id>");
  else {
    if (!container || !/^[a-f0-9]{12,64}$/.test(container))
      throw new Error("Gotenberg diagnostics requires the exact service container ID");
    console.log("::group::Gotenberg failure diagnostics");
    try {
      const inspected = await docker([
        "inspect",
        "--format",
        '{"status":{{json .State.Status}},"oomKilled":{{json .State.OOMKilled}},"exitCode":{{.State.ExitCode}},"restartCount":{{.RestartCount}}}',
        container,
      ]);
      if (inspected) console.log(`[gotenberg state] ${JSON.stringify(state.parse(JSON.parse(inspected)))}`);
      const logs = await docker(["logs", "--tail", "1000", container]);
      if (logs !== undefined)
        console.log(gotenbergLogTail(logs) || "[gotenberg diagnostics] no LibreOffice/unoconverter records in the Docker tail");
    } finally {
      console.log("::endgroup::");
    }
  }
}
