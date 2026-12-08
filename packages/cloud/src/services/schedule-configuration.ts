import { SyncUsageError } from "@k2b/sync";
import { JetStreamApiError } from "@nats-io/jetstream";

/** Pass the schedule to recognize Sync's Intl time-zone rejection, too. */
export const isScheduleConfigurationError = (error: unknown, schedule?: { timezone: string }): boolean => {
  if (error instanceof SyncUsageError || (error instanceof JetStreamApiError && error.code === 10189)) return true;
  if (!(error instanceof RangeError) || !schedule) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: schedule.timezone });
  } catch (validationError) {
    // Match a rejected input and its actual Intl error, rather than treating
    // unrelated RangeErrors from scheduler provisioning as configuration.
    return validationError instanceof RangeError && validationError.message === error.message;
  }
  return false;
};
