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
  const output = `${stdout}\n${stderr}`;
  const failure = `${label} failed (${code})\n${output}`;
  if (cmd[1] !== "install" || !/blocked by minimum-release-age:\s*\d+\b/.test(output)) return new Error(failure);
  return new Error(
    "PACKED_CONSUMER_RELEASE_AGE_BLOCKED: Bun could not resolve consumer dependencies under minimumReleaseAge.\n" +
      "Inspect the blocked package below. Its required version must reach the configured age, or the upstream dependency range must be corrected.\n" +
      "Consumer validation is incomplete. The check remains failed and the age policy is unchanged.\n" +
      failure,
  );
};
