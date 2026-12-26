import type { ChartTooltipFormatter } from "@k2b/ui";

/** Three significant figures, in the reader's locale; the large reading and its sparkline share it. */
export const formatSpeedTestReading = (value: number | null, locale: string): string => {
  if (value === null) return "—";
  return new Intl.NumberFormat(locale, { maximumSignificantDigits: 3, useGrouping: false }).format(value);
};

/**
 * A speed while it is still moving: one form, so its digits do not come and go. Whole numbers from 100, one decimal
 * below; a speed too small for that keeps its digits instead of reading as 0.
 */
export const formatRunningReading = (value: number, locale: string): string => {
  if (value > 0 && value < 0.05) return formatSpeedTestReading(value, locale);
  const digits = value >= 99.95 ? 0 : 1;
  return new Intl.NumberFormat(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: false }).format(value);
};

/** A sparkline sample named like its metric, with the unit next to the reading (`Download: 94 Mbps`). */
export const speedTestSparklineTooltip =
  (options: { label: string; unit: string; locale: string }): ChartTooltipFormatter =>
  ({ datum }) => {
    const value = datum.values.find((field) => field.key === "y")?.value;
    return {
      rows:
        typeof value === "number" && Number.isFinite(value)
          ? [{ label: options.label, value: `${formatSpeedTestReading(value, options.locale)} ${options.unit}` }]
          : [],
    };
  };
