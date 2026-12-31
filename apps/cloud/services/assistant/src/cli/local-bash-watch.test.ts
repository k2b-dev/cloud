import { describe, expect, onTestFinished, test } from "bun:test";
import { existsSync } from "node:fs";
import { watchCommand } from "./local-bash-watch.test-fixture";

const start = (command: string) => {
  const child = Bun.spawn({ cmd: ["/bin/bash", "-c", command], stdin: "ignore", stdout: "pipe", stderr: "pipe", detached: true });
  onTestFinished(() => {
    child.kill("SIGKILL");
  });
  return child;
};

const watch = (child: Bun.Subprocess) => {
  const { describeOpen, stop } = watchCommand(child);
  onTestFinished(stop);
  return describeOpen;
};

describe.skipIf(!existsSync("/proc/self/stat"))("the report about an open local command", () => {
  test("says that a command which does not end is still there, and names it without its arguments", async () => {
    const child = start("echo ready; exec sleep 30.5");
    const describeOpen = watch(child);
    await child.stdout.getReader().read();
    while (!describeOpen()?.includes("sleep")) await Bun.sleep(5);

    const report = describeOpen();
    expect(report).toContain("Still open: the process, its output, its errors.");
    expect(report).toContain("The command had NOT ended");
    expect(report).toContain("sleep: is waiting (S");
    expect(report).not.toContain("30.5");
  });

  test("says that a command had ended when only its end was not noticed", async () => {
    const child = start("true");
    const ended = child.exited;
    Object.defineProperty(child, "exited", { value: new Promise<number>(() => {}) });
    const describeOpen = watch(child);
    await Promise.all([ended, new Response(child.stdout).text(), new Response(child.stderr).text()]);

    const report = describeOpen();
    expect(report).toContain("Still open: the process");
    expect(report).toContain("The command HAD ENDED, and its end was not noticed: its process is gone.");
  });

  test("names the program that still holds the output of a command that had ended", async () => {
    const child = start("setsid sleep 30 2>&- & echo $!; wait");
    const describeOpen = watch(child);
    const output = child.stdout.getReader();
    const holder = Number(new TextDecoder().decode((await output.read()).value));
    onTestFinished(() => {
      process.kill(holder, "SIGKILL");
    });
    // It left the session of the command, so it is named as soon as it is known to hold the output.
    while (!describeOpen()?.includes("sleep")) await Bun.sleep(5);
    child.kill("SIGKILL");
    const errors = child.stderr.getReader();
    await Promise.all([child.exited, errors.read(), errors.closed]);

    const report = describeOpen();
    expect(report).toContain("Still open: its output.");
    expect(report).toContain("The command had ended, but another program still holds what is open:");
    expect(report).toContain("sleep: is waiting (S");
  });

  test("says nothing about a command that came to its end", async () => {
    const child = start("echo out; echo err >&2");
    const describeOpen = watch(child);
    const output = child.stdout.getReader();
    const errors = child.stderr.getReader();
    for (const reader of [output, errors]) while (!(await reader.read()).done);
    await Promise.all([child.exited, output.closed, errors.closed]);
    expect(describeOpen()).toBeNull();
  });
});
