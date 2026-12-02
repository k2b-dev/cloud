import { expect, test } from "bun:test";
import { suiteFor } from "../scripts/fixtures/test-infra";
import { runSchedulerRegistrationCase, schedulerRegistrationCases } from "./fixtures/scheduler-registration";

suiteFor("nats")("broker cron configuration errors", () => {
  test("IPA Hosts starts with a warning and its fallback when NATS rejects weekday seven", async () => {
    expect(await runSchedulerRegistrationCase(schedulerRegistrationCases[0], true)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
  });
});
