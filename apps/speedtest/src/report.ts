/**
 * What both terminal commands print, so that the downloaded script and `cld tools speedtest` read the same: a finished
 * result as short aligned lines, and the time left.
 */
import type { Result } from "./engine";
import type { runUdpTest } from "./udp-client";
import { speedTestMessages } from "./ui/messages";

export type UdpResult = Awaited<ReturnType<typeof runUdpTest>>;

/** The time left as an upper limit: whole seconds rounded up, never below 1. */
export const remainingSeconds = (ms: number): number => Math.max(1, Math.ceil(ms / 1_000));

/** One line per figure, with its unit and at most one decimal. A locale other than German or English reads English. */
export function formatReport(result: Result | UdpResult, requestedLocale?: string): string {
  const { t, locale } = speedTestMessages.resolve(requestedLocale ? [requestedLocale] : []);
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1, useGrouping: false });
  // a figure too small for one decimal is not nothing, so it never reads as 0
  const digits = (value: number) => (value > 0 && value < 0.05 ? `<${number.format(0.1)}` : number.format(value));
  const figure = (value: number | null, unit: string) => (value === null ? "—" : `${digits(value)} ${unit}`);
  // the catalog's jitter line brings its own unit
  const jitter = result.jitter_ms === null ? "" : ` (${t.jitterValue({ value: digits(result.jitter_ms) })})`;
  const ping = `${figure(result.ping_ms, "ms")}${jitter}`;
  const lines: [string, string][] = [[t.ping, ping]];
  if ("download_mbps" in result) {
    const speed = (value: number, stable: boolean) => `${figure(value, "Mbit/s")}${stable ? "" : ` (${t.notStable})`}`;
    lines.push(
      ["Download", speed(result.download_mbps, result.stable.download)],
      ["Upload", speed(result.upload_mbps, result.stable.upload)],
      [t.loaded, figure(result.loaded_latency_ms, "ms")],
    );
  } else {
    lines.push([
      t.packetLoss,
      `${number.format(result.packet_loss_percent)}${locale === "de" ? " " : ""}% (${t.answered({ received: result.received, sent: result.sent })})`,
    ]);
  }
  const width = Math.max(...lines.map(([label]) => label.length)) + 2;
  return lines.map(([label, value]) => `${`${label}:`.padEnd(width)}${value}`).join("\n");
}
