import { expect, test } from "bun:test";
import { runSchedulerRegistrationCase, schedulerRegistrationCases } from "./fixtures/scheduler-registration";

for (const registration of schedulerRegistrationCases) {
  // Cold children peaked at 1.18 s on the shared VM (6.80 s for all six).
  // Give each isolated import/startup case roughly 8x headroom for CI contention.
  test(`${registration[2]} preserves configured timing on lifecycle and broker failures`, async () => {
    expect(await runSchedulerRegistrationCase(registration)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
  }, 10_000);
}
