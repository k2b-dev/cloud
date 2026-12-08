import { expect, test } from "bun:test";
import { suiteFor } from "../scripts/fixtures/test-infra";
import { runSchedulerRegistrationCase, schedulerRegistrationCases } from "./fixtures/scheduler-registration";

suiteFor("nats")("broker cron configuration errors", () => {
  test("IPA Hosts keeps a Sunday-seven schedule on a real broker without a fallback", async () => {
    expect(await runSchedulerRegistrationCase(schedulerRegistrationCases[0], true)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
  });
});
