import { expect, test } from "bun:test";
import type { Result } from "./engine";
import { formatReport, remainingSeconds, type UdpResult } from "./report";

const result: Result = {
  server: "https://speedtest.example.com",
  mode: "quick",
  timestamp: "2026-11-27T12:00:00.000Z",
  duration_ms: 9_840,
  ping_ms: 12.34,
  jitter_ms: 1.45,
  download_mbps: 93.47,
  upload_mbps: 7.95,
  loaded_latency_ms: 140.06,
  download_bytes: 120_000_000,
  upload_bytes: 9_000_000,
  stable: { download: true, upload: false },
};
const udp: UdpResult = {
  server: "https://speedtest.example.com",
  udp_port: 8080,
  sent: 20,
  received: 19,
  packet_loss_percent: 5,
  ping_ms: 9,
  jitter_ms: 0.375,
};

test("a result reads as short aligned lines in English, also for another language", () => {
  const english = [
    "Ping:           12.3 ms (Jitter 1.5 ms)",
    "Download:       93.5 Mbit/s",
    "Upload:         8 Mbit/s (not stable)",
    "Loaded latency: 140.1 ms",
  ].join("\n");
  expect(formatReport(result, "en")).toBe(english);
  expect(formatReport(result, "fr")).toBe(english);
  expect(formatReport(result)).toBe(english);
});

test("a result reads as short aligned lines in German", () => {
  expect(formatReport(result, "de-DE")).toBe(
    [
      "Ping:              12,3 ms (Jitter 1,5 ms)",
      "Download:          93,5 Mbit/s",
      "Upload:            8 Mbit/s (nicht stabil)",
      "Latenz unter Last: 140,1 ms",
    ].join("\n"),
  );
});

test("a figure without a value is a dash, and a tiny one never reads as zero", () => {
  expect(formatReport({ ...result, loaded_latency_ms: null, upload_mbps: 0.02, jitter_ms: 0 }, "en")).toBe(
    [
      "Ping:           12.3 ms (Jitter 0 ms)",
      "Download:       93.5 Mbit/s",
      "Upload:         <0.1 Mbit/s (not stable)",
      "Loaded latency: —",
    ].join("\n"),
  );
});

test("the UDP diagnostic reads the same way, also when every probe was lost", () => {
  expect(formatReport(udp, "en")).toBe(["Ping:        9 ms (Jitter 0.4 ms)", "Packet loss: 5% (19 of 20 answered)"].join("\n"));
  expect(formatReport(udp, "de")).toBe(["Ping:         9 ms (Jitter 0,4 ms)", "Paketverlust: 5 % (19 von 20 beantwortet)"].join("\n"));
  expect(formatReport({ ...udp, received: 0, packet_loss_percent: 100, ping_ms: null, jitter_ms: null }, "en")).toBe(
    ["Ping:        —", "Packet loss: 100% (0 of 20 answered)"].join("\n"),
  );
});

test("the time left is whole seconds rounded up and never below one", () => {
  expect([14_000, 13_001, 1_000, 1, 0].map(remainingSeconds)).toEqual([14, 14, 1, 1, 1]);
});
