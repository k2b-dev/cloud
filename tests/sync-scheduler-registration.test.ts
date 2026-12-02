import { expect, test } from "bun:test";
import { runSchedulerRegistrationCase, schedulerRegistrationCases } from "./fixtures/scheduler-registration";

for (const registration of schedulerRegistrationCases) {
  test(`${registration[2]} preserves configured timing on lifecycle and broker failures`, async () => {
    expect(await runSchedulerRegistrationCase(registration)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
  });
}
