import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("an interrupt followed by a termination, as from speedtest-dev.ts, leaves no built site behind", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "tools-site-dev-test-"));
  const site = Bun.spawn([process.execPath, join(import.meta.dir, "dev.ts"), "--port", "0"], {
    env: { ...Bun.env, TMPDIR: temporary },
    stdout: "pipe",
    stderr: "inherit",
  });
  try {
    const output = site.stdout.getReader();
    expect(new TextDecoder().decode((await output.read()).value)).toContain("Tools site:");
    site.kill("SIGINT");
    site.kill("SIGTERM");
    expect(await site.exited).toBe(0);
    expect((await readdir(temporary)).filter((name) => /^tools-site-dev-/.test(name))).toEqual([]);
  } finally {
    site.kill("SIGKILL");
    await rm(temporary, { recursive: true, force: true });
  }
}, 120_000);

test("a termination during the first build leaves no built site behind", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "tools-site-dev-test-"));
  const site = Bun.spawn([process.execPath, join(import.meta.dir, "dev.ts"), "--port", "0"], {
    env: { ...Bun.env, TMPDIR: temporary },
    stdout: "ignore",
    stderr: "inherit",
  });
  try {
    const built = async () => (await readdir(temporary)).filter((name) => /^tools-site-dev-/.test(name));
    while ((await built()).length === 0) await Bun.sleep(10);
    site.kill("SIGTERM");
    expect(await site.exited).toBe(0);
    expect(await built()).toEqual([]);
  } finally {
    site.kill("SIGKILL");
    await rm(temporary, { recursive: true, force: true });
  }
}, 120_000);
