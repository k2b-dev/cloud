import { expect, test } from "bun:test";
import { isScheduleConfigurationError } from "./schedule-configuration";

test("recognizes only Intl's rejection of the supplied schedule time zone", () => {
  const schedule = { timezone: " UTC " };
  let rejection: unknown;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: schedule.timezone });
  } catch (error) {
    rejection = error;
  }
  expect(rejection).toBeInstanceOf(RangeError);
  expect(isScheduleConfigurationError(rejection, schedule)).toBeTrue();
  expect(isScheduleConfigurationError(rejection)).toBeFalse();
  expect(isScheduleConfigurationError(rejection, { timezone: "UTC" })).toBeFalse();
  expect(isScheduleConfigurationError(new RangeError("unrelated provisioning failure"), schedule)).toBeFalse();
  expect(isScheduleConfigurationError(new RangeError("unrelated provisioning failure"), { timezone: "UTC" })).toBeFalse();
});
