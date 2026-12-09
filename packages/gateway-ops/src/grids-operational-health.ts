import { sql } from "@k2b/cloud";

export type OperationalStatus = "ok" | "warn" | "error";

export type AppSloWindow = {
  window: "1h" | "6h" | "30d";
  requestCount: number;
  errorCount: number;
  slowCount: number;
  availabilityRatio: number;
  fastRequestRatio: number;
  observedSeconds: number;
};

const number = (value: unknown): number => Number(value) || 0;

export const listAppSloWindows = async (appId: string): Promise<AppSloWindow[]> => {
  const rows = await sql<Array<Record<string, unknown>>>`
    SELECT window_name, request_count, error_count, slow_count, availability_ratio, fast_request_ratio, observed_seconds
    FROM gateway.app_request_slo_windows
    WHERE app_id = ${appId}
  `;
  return rows.map((row) => ({
    window: row.window_name === "1h" || row.window_name === "6h" ? row.window_name : "30d",
    requestCount: number(row.request_count),
    errorCount: number(row.error_count),
    slowCount: number(row.slow_count),
    availabilityRatio: number(row.availability_ratio),
    fastRequestRatio: number(row.fast_request_ratio),
    observedSeconds: number(row.observed_seconds),
  }));
};

export const gridsSloStatus = (windows: readonly AppSloWindow[]): OperationalStatus => {
  const oneHour = windows.find((window) => window.window === "1h");
  if (oneHour && oneHour.requestCount >= 50 && 1 - oneHour.availabilityRatio > 0.0144) return "error";
  const sixHours = windows.find((window) => window.window === "6h");
  if (sixHours && sixHours.requestCount >= 200 && 1 - sixHours.availabilityRatio > 0.006) return "warn";
  return "ok";
};
