import { INSTALL_LIMIT_MS, install } from "../ci-install";

/** Use the runner's bound and stall-only retry without inheriting repository credentials. */
export const installPackedConsumer = async ({
  cmd,
  cwd,
  env,
  label,
  ci = process.env.CI === "true",
  log,
  schedule,
}: {
  cmd: string[];
  cwd: string;
  env: Record<string, string | undefined>;
  label: string;
  ci?: boolean;
  log?: (message: string) => void;
  schedule?: NonNullable<Parameters<typeof install>[0]>["schedule"];
}): Promise<string> => {
  const limitMs = ci ? INSTALL_LIMIT_MS : 300_000;
  const result = await install({ command: cmd, cwd, env, captureOutput: true, limitMs, retryStall: ci, log, schedule });
  if (result.stalled) {
    throw new Error(
      `PACKED_CONSUMER_INSTALL_STALLED: ${label} stalled: ${ci ? "both CI attempts" : "the local attempt"} exceeded ${limitMs / 1000} seconds. No retries remain.\n${diagnosticTail(result.stdout)}\n${diagnosticTail(result.stderr)}`,
    );
  }
  if (result.code !== 0) throw packedConsumerCommandError({ cmd, ...result, label });
  return result.stdout;
};

/** Keep dependency-policy failures distinct from failures of the installed package. */
export const packedConsumerCommandError = ({
  cmd,
  code,
  stdout,
  stderr,
  label = cmd.join(" "),
}: {
  cmd: readonly string[];
  code: number;
  stdout: string;
  stderr: string;
  label?: string;
}): Error => {
  const output = `${diagnosticTail(stdout)}\n${diagnosticTail(stderr)}`;
  const failure = `${label} failed (${code})\n${output}`;
  if (cmd[1] !== "install" || !/blocked by minimum-release-age:\s*\d+\b/.test(`${stdout}\n${stderr}`)) return new Error(failure);
  return new Error(
    "PACKED_CONSUMER_RELEASE_AGE_BLOCKED: Bun could not resolve consumer dependencies under minimumReleaseAge.\n" +
      "Inspect the blocked package below. Its required version must reach the configured age, or the upstream dependency range must be corrected.\n" +
      "Consumer validation is incomplete. The check remains failed and the age policy is unchanged.\n" +
      failure,
  );
};

// Limit diagnostics per stream and command, keeping the final error rather than early progress.
const diagnosticTail = (output: string): string => {
  const bytes = Buffer.from(output);
  return bytes.length <= 64 * 1024 ? output : `[earlier output truncated]\n${bytes.subarray(-64 * 1024).toString()}`;
};

/** Run a packed artifact check outside the workspace while preserving child diagnostics. */
export const runPackedConsumerCommand = (cmd: string[], cwd: string, env = process.env, timeoutMs = INSTALL_LIMIT_MS): string => {
  const result = Bun.spawnSync({
    cmd,
    cwd,
    env,
    stdout: "pipe",
    stderr: "pipe",
    timeout: timeoutMs,
    killSignal: "SIGKILL",
    detached: process.platform !== "win32",
  });
  const stdout = result.stdout.toString();
  const stderr = result.stderr.toString();
  if (result.exitedDueToTimeout) {
    if (process.platform !== "win32") {
      try {
        process.kill(-result.pid, "SIGKILL");
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
      }
    }
    throw new Error(
      `PACKED_CONSUMER_COMMAND_TIMEOUT: ${cmd.join(" ")} exceeded ${timeoutMs} ms (cwd: ${cwd}).\n${diagnosticTail(stdout)}\n${diagnosticTail(stderr)}`,
    );
  }
  if (result.exitCode !== 0) throw packedConsumerCommandError({ cmd, code: result.exitCode, stdout, stderr });
  return stdout;
};
