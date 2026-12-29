import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Filegate } from "@k2b/filegate";
import { testInfra } from "../../../../../scripts/fixtures/test-infra";
import { createMemoryVolume, holdMemoryVolume } from "./memory-volume";
import { localFilegateToken } from "./private-database";

export async function activityFilegateCommand(args: string[], signal: AbortSignal, allowMissing = false) {
  // An attached `docker run` forwards SIGTERM to the container and can keep
  // waiting forever. End the CLI itself; stop() owns container cleanup.
  const child = Bun.spawn(["docker", ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe", signal, killSignal: "SIGKILL" });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (signal.aborted) throw new Error(`Activity Filegate fixture: docker ${args[0]} aborted`, { cause: signal.reason });
  if (code !== 0 && !(allowMissing && /No such (container|volume)/i.test(stderr)))
    throw new Error(`Activity Filegate fixture: docker ${args[0]} exited ${code}: ${stderr.trim()}`);
  return stdout.trim();
}

/** Explicit local test target, or an isolated daemon in CI; never silently skip storage assertions. */
export async function activityFilegate(): Promise<{ url: string; token: string; stop(): Promise<void> }> {
  return testInfra.filegate ? { url: testInfra.filegate, token: await localFilegateToken(), stop: async () => {} } : ownFilegate();
}

/** `onDisk` runs a shell script beside the file server, for entries that nobody can make through it. The roots lie in /data. */
export async function ownFilegate(): Promise<{
  url: string;
  token: string;
  stop(): Promise<void>;
  onDisk(script: string): Promise<string>;
}> {
  const reservation = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = reservation.port;
  reservation.stop(true);
  const name = `filesv2-activity-${randomUUID()}`;
  const volume = `${name}-data`;
  const directory = await mkdtemp(join(tmpdir(), "filesv2-activity-"));
  const token = randomUUID();
  let ownsVolume = false;
  let ownsContainer = false;
  let ownsHolder = false;
  const startup = AbortSignal.timeout(20_000);
  const docker = (...args: string[]) => activityFilegateCommand(args, startup);
  async function stop() {
    // Startup plus cleanup must fit inside the existing 30-second setup hook.
    const cleanup = AbortSignal.timeout(5_000);
    try {
      if (ownsContainer) {
        await activityFilegateCommand(["rm", "--force", name], cleanup, true);
        ownsContainer = false;
      }
      if (ownsHolder) {
        await activityFilegateCommand(["rm", "--force", `${name}-holder`], cleanup, true);
        ownsHolder = false;
      }
    } finally {
      try {
        if (ownsVolume) {
          await activityFilegateCommand(["volume", "rm", volume], cleanup, true);
          ownsVolume = false;
        }
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    }
  }
  try {
    await Bun.write(join(directory, "token"), token);
    await Bun.write(
      join(directory, "conf.yaml"),
      `server:
  listen: "0.0.0.0:4000"
  public_url: "http://127.0.0.1:${port}"
auth:
  token_file: /config/token
state_dir: /data/state
roots:
  - name: cloud
    path: /data/cloud
    managed: true
    index: true
    versioning:
      enabled: true
  - name: freeipa
    path: /data/freeipa
    execution: true
    index: false
`,
    );
    ownsVolume = true;
    await docker(...createMemoryVolume(volume));
    // Docker can create the named container before reporting a startup failure.
    ownsHolder = true;
    await docker(...holdMemoryVolume(`${name}-holder`, volume));
    await docker(
      "exec",
      `${name}-holder`,
      "sh",
      "-eu",
      "-c",
      "mkdir -p /data/cloud /data/freeipa /data/state; chmod 700 /data/cloud; chmod 755 /data/freeipa",
    );
    // Docker can create the named container before reporting a startup failure.
    ownsContainer = true;
    await docker(
      "run",
      "-d",
      "--name",
      name,
      "--user",
      "0:0",
      "--cap-drop",
      "ALL",
      "--cap-add",
      "CHOWN",
      "--cap-add",
      "DAC_OVERRIDE",
      "--cap-add",
      "FOWNER",
      "--cap-add",
      "FSETID",
      "--cap-add",
      "SETUID",
      "--cap-add",
      "SETGID",
      "--security-opt",
      "no-new-privileges:true",
      "-p",
      `127.0.0.1:${port}:4000`,
      "-v",
      `${volume}:/data`,
      "-v",
      `${directory}:/config:ro`,
      "ghcr.io/k2b-dev/filegate:7.1.0",
      "serve",
      "--config",
      "/config/conf.yaml",
    );
    const url = `http://${await docker("port", name, "4000/tcp")}`;
    const client = new Filegate({ baseUrl: url, token });
    const deadline = Date.now() + 15_000;
    for (;;) {
      try {
        const system = await client.system(startup);
        if (system.version !== "7.1.0") throw new Error("Unexpected Filegate fixture version");
        break;
      } catch (error) {
        if (startup.aborted || Date.now() >= deadline) throw error;
        await Bun.sleep(250);
      }
    }
    const onDisk = (script: string) =>
      activityFilegateCommand(["exec", `${name}-holder`, "bash", "-euc", script], AbortSignal.timeout(10_000));
    return { url, token, stop, onDisk };
  } catch (error) {
    try {
      await stop();
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], "Activity Filegate startup and cleanup failed");
    }
    throw error;
  }
}
