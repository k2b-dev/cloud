import { describe, expect, it, mock } from "bun:test";

if (process.env.STDLIB_MUTATION_SSR_TESTS === "1") {
  it("creates and runs a mutation during SSR without installing a browser listener", async () => {
    const [{ renderToString }, { mutation }] = await Promise.all([import("solid-js/web"), import("./mutation")]);
    const listener = mock(() => {});
    const original = Object.getOwnPropertyDescriptor(globalThis, "addEventListener");
    Object.defineProperty(globalThis, "addEventListener", { configurable: true, value: listener });
    try {
      expect(typeof window).toBe("undefined");
      const m = mutation.create({ mutation: async () => "done" });
      expect(renderToString(() => m.status())).toBe("idle");
      expect(await m.mutate(undefined)).toBe("success");
      expect(listener).not.toHaveBeenCalled();
    } finally {
      if (original) Object.defineProperty(globalThis, "addEventListener", original);
      else Reflect.deleteProperty(globalThis, "addEventListener");
    }
  });
} else {
  describe("mutation SSR suite", () => {
    it("passes with isolated SolidJS server conditions", async () => {
      const child = Bun.spawn([process.execPath, "test", import.meta.path], {
        cwd: process.cwd(),
        env: { ...process.env, STDLIB_MUTATION_SSR_TESTS: "1" },
        stdout: "pipe",
        stderr: "pipe",
      });
      const [exitCode, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      if (exitCode !== 0) throw new Error(`Mutation SSR tests failed:\n${stdout}\n${stderr}`);
    });
  });
}
