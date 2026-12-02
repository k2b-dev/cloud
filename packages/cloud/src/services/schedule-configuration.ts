import { SyncUsageError } from "@k2b/sync";
import { JetStreamApiError } from "@nats-io/jetstream";

/** Configuration failures that justify an explicit scheduler fallback. */
export const isScheduleConfigurationError = (error: unknown): boolean =>
  error instanceof SyncUsageError || (error instanceof JetStreamApiError && error.code === 10189);
