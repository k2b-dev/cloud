import { chmod, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { loadavg } from "node:os";
import { join } from "node:path";
import { processTrace } from "./process-trace";

const tail = (text: string, length = 3000) => text.slice(-length).replace(/^/gm, "    ");

const read = (command: string[]) => {
  try {
    return Bun.spawnSync(command).stdout.toString();
  } catch (error) {
    return String(error);
  }
};

/** Every process this test process started, and what each one is waiting in. */
const descendants = () => {
  const rows = read(["ps", "-A", "-o", "pid=,ppid=,stat=,etime=,wchan=,args="])
    .split("\n")
    .map((line) => ({ line: line.trim(), ids: line.trim().split(/\s+/, 2).map(Number) }));
  const seen = new Set([process.pid]);
  for (let size = 0; size !== seen.size; ) {
    size = seen.size;
    for (const { ids } of rows) if (seen.has(ids[1] ?? 0)) seen.add(ids[0] ?? 0);
  }
  return rows.filter(({ ids }) => ids[0] !== process.pid && seen.has(ids[0] ?? 0) && ids[1] !== undefined).map(({ line }) => line);
};

/**
 * Shows what `install.sh` waits for when it does not come back: the requests that reached the test server,
 * every call of `curl` with its own trace, the processes that still run, and the output so far.
 */
export const watchInstaller = async (directory: string) => {
  const started = performance.now();
  const { trace, describe } = processTrace();
  const requests: string[] = [];
  const traces = join(directory, "curl-trace");
  const bin = join(traces, "bin");
  await mkdir(bin, { recursive: true });
  const curl = Bun.which("curl");
  if (!curl) throw new Error("curl is required");
  // A `curl` in front of the real one: same arguments, output and exit code, plus a trace in a file.
  await writeFile(
    join(bin, "curl"),
    `#!/bin/sh
printf '%s %s start %s\\n' "$(date +%T)" "$$" "$*" >> '${traces}/calls'
'${curl}' --trace-time --trace-ascii '${traces}/'"$$"'.trace' "$@"
status=$?
printf '%s %s exit %s\\n' "$(date +%T)" "$$" "$status" >> '${traces}/calls'
exit "$status"
`,
  );
  await chmod(join(bin, "curl"), 0o755);
  let port: number | undefined;

  const report = async (reason: string) => {
    const now = descendants();
    const sockets = port && Bun.which("ss") ? read(["ss", "-tan", `( sport = :${port} or dport = :${port} )`]) : "";
    const text = async (name: string) => readFile(join(traces, name), "utf8").catch(() => "");
    // After a timeout the test has already removed its directory when the installer ends.
    const curlTraces = (await readdir(traces).catch((): string[] => [])).filter((name) => name.endsWith(".trace")).sort();
    return [
      describe(reason),
      `requests that reached the server on port ${port}:`,
      ...(requests.length ? requests : ["none"]).map((line) => `    ${line}`),
      "curl calls:",
      tail((await text("calls")) || "none"),
      ...(await Promise.all(curlTraces.slice(-3).map(async (name) => `curl ${name}:\n${tail(await text(name))}`))),
      "processes (pid ppid state time waiting-in command):",
      ...now.map((line) => `    ${line}`),
      ...(sockets ? ["connections:", tail(sockets)] : []),
      `load average: ${loadavg().join(" ")}`,
    ].join("\n");
  };

  return {
    /** The test server; it lists each request with its time and its answer. */
    serve(handle: (request: Request) => Response | Promise<Response>) {
      const server = Bun.serve({
        port: 0,
        async fetch(request) {
          const url = new URL(request.url);
          const entry = `${Math.round(performance.now() - started)} ms ${url.pathname}${url.search}`;
          const index = requests.push(`${entry}: not answered`) - 1;
          const response = await handle(request);
          requests[index] = `${entry}: ${response.status}`;
          return response;
        },
      });
      port = server.port;
      return server;
    },
    /** Runs the installer. Prints the report when `due` settles before it ends, and again if `check` fails. */
    async run(
      command: string[],
      env: Record<string, string | undefined>,
      due: Promise<unknown>,
      check: (result: { exitCode: number; stdout: string; stderr: string }) => Promise<void>,
    ) {
      let ended = false;
      void due.then(async () => {
        if (!ended) console.error(await report("The installer has not come back"));
      });
      try {
        await check(
          await trace.spawn("install.sh", command, {
            // A token would end up in the trace and the process list.
            env: { ...env, PATH: `${bin}:${env.PATH ?? ""}`, GH_TOKEN: "", GITHUB_TOKEN: "" },
          }),
        );
      } catch (error) {
        console.error(await report("The installer test failed"));
        throw error;
      } finally {
        ended = true;
      }
    },
  };
};
