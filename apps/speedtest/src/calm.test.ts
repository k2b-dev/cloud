import { describe, expect, test } from "bun:test";
import { CalmSpeed, type Progress, runSpeedtest, type Transport, WINDOW_MS } from "./engine";
import { FixedClock, recordings, replayTransport } from "./test-recordings";

const server = "https://speedtest.example.com";
const timestamp = "2026-10-15T09:30:00.000Z";

/** Feeds `[at, bytes]` reports into a calm speed and reads it at the end of every window. */
const readings = (reports: readonly (readonly [number, number])[], until: number) => {
  const calm = new CalmSpeed();
  const values: { at: number; speed: number | null; held: number }[] = [];
  let index = 0;
  for (let now = WINDOW_MS; now <= until; now += WINDOW_MS) {
    for (; index < reports.length && reports[index]![0] <= now; index++) calm.count(reports[index]![1], reports[index]![0]);
    values.push({ at: now, speed: calm.read(now), held: calm.held });
  }
  return values;
};
/** One block every `period` ms from `first` on. */
const blocks = (count: number, period: number, bytes: number, first = 200): [number, number][] =>
  Array.from({ length: count }, (_, index) => [first + index * period, bytes]);
const speeds = (values: ReturnType<typeof readings>, from = 0, to = Infinity) =>
  values.filter((value) => value.at >= from && value.at <= to && value.speed !== null).map((value) => value.speed!);

describe("calm speed", () => {
  // 1.4 MB every 1.5 s is 7.47 Mbit/s
  const real = (1_400_000 * 8) / 1_500 / 1_000;

  test("blocks every 1.5 s read as their real speed, without a 0 between them", () => {
    const values = readings(blocks(8, 1_500, 1_400_000), 11_000);
    // no value before the second block, which is something else than 0
    expect(values.filter((value) => value.at < 1_700).every((value) => value.speed === null)).toBe(true);
    for (const speed of speeds(values)) expect(speed).toBeCloseTo(real, 5);
    expect(speeds(values).length).toBeGreaterThan(30);
  });
  test("a pause of 4 s lets the value fall smoothly, not to 0, and it comes back", () => {
    const reports = [...blocks(4, 1_500, 1_400_000), ...blocks(4, 1_500, 1_400_000, 4_700 + 5_500)];
    const values = readings(reports, 15_000);
    const pause = speeds(values, 4_700, 10_000);
    for (let index = 1; index < pause.length; index++) expect(pause[index]!).toBeLessThanOrEqual(pause[index - 1]!);
    expect(Math.min(...pause)).toBeGreaterThan(1);
    expect(pause.at(-1)!).toBeLessThan(real / 2);
    // no step larger than a quarter of the speed: it falls, it does not drop
    for (let index = 1; index < pause.length; index++) expect(pause[index - 1]! - pause[index]!).toBeLessThan(real / 4);
    expect(speeds(values, 12_000).every((speed) => Math.abs(speed - real) < real * 0.2)).toBe(true);
  });
  test("a line that stops for good reaches 0, and never before the silence is long", () => {
    const values = readings(blocks(4, 1_500, 1_400_000), 20_000);
    expect(speeds(values, 0, 4_700 + 6_000).every((speed) => speed > 0)).toBe(true);
    expect(values.at(-1)!.speed).toBe(0);
    const tail = speeds(values, 4_700);
    for (let index = 1; index < tail.length; index++) expect(tail[index]!).toBeLessThanOrEqual(tail[index - 1]!);
  });
  test("a first block far larger than the rest only marks the start", () => {
    const values = readings([[200, 50_000_000], ...blocks(8, 500, 500_000, 700)], 4_500);
    for (const speed of speeds(values)) expect(speed).toBeCloseTo(8, 5);
  });
  test("buffers that a browser fills over two windows are no speed", () => {
    // Chromium handed over 34 MB and then 4.4 MB before the line of 8 Mbit/s took over
    const values = readings([[200, 34_000_000], [450, 4_400_000], ...blocks(5, 1_500, 1_400_000, 1_700)], 8_000);
    for (const speed of speeds(values)) expect(speed).toBeLessThan(real * 1.21);
    for (const speed of speeds(values, 3_200)) expect(speed).toBeCloseTo(real, 5);
  });
  test("one block every 3 s reads as its speed and never 0", () => {
    const values = readings(blocks(6, 3_000, 375_000), 17_000);
    for (const speed of speeds(values)) expect(speed).toBeCloseTo(1, 5);
    expect(speeds(values).length).toBeGreaterThan(40);
  });
  test("a block that falls into two windows stays one block", () => {
    const split: [number, number][] = [
      [248, 700_000],
      [252, 700_000],
      [1_748, 700_000],
      [1_752, 700_000],
      [3_250, 1_400_000],
    ];
    const values = readings(split, 3_500);
    // without joining them, the second half would count over 4 ms: more than a thousand times the speed
    expect(Math.max(...speeds(values))).toBeLessThan(real * 1.01);
    for (const speed of speeds(values, 2_000)) expect(speed).toBeCloseTo(real, 1);
  });
  test("a phase without any byte has no value", () => {
    expect(readings([], 6_000).every((value) => value.speed === null)).toBe(true);
  });
  test("10 Gbit/s in small reports keeps about a second of them", () => {
    const calm = new CalmSpeed();
    let held = 0;
    // 64 KiB every 52 µs, for 30 s
    let at = 0;
    for (let now = WINDOW_MS; now <= 30_000; now += WINDOW_MS) {
      for (; at + 0.0524288 <= now; at += 0.0524288) calm.count(65_536, at + 0.0524288);
      const speed = calm.read(now);
      if (speed !== null) expect(speed).toBeCloseTo(10_000, -1);
      held = Math.max(held, calm.held);
    }
    expect(held).toBeLessThanOrEqual(6);
  });
});

/** A whole run against a transport that is driven by a fixed clock. */
const run = async (transport: Transport, clock: FixedClock) => {
  const progress: Progress[] = [];
  const result = runSpeedtest({ server, transport, clock, timestamp, onProgress: (event) => progress.push(event) });
  await clock.advance(14_000);
  return { result: await result, progress };
};

describe("shared speedtest with a calm speed", () => {
  test("an upload in blocks of 1.4 MB never shows 0 and stays near its speed after the second block", async () => {
    const clock = new FixedClock();
    const transport = replayTransport(recordings.fibre, clock);
    transport.upload = (_, count, signal) =>
      new Promise((_, reject) => {
        const block = () => {
          count(1_400_000 / 4);
          stop = clock.schedule(block, 1_500);
        };
        let stop = clock.schedule(block, 100);
        signal.addEventListener(
          "abort",
          () => {
            stop();
            reject(signal.reason);
          },
          { once: true },
        );
      });
    const { progress } = await run(transport, clock);
    const upload = progress.filter((event) => event.phase === "upload" && !event.phase_complete);
    const shown = upload.filter((event) => event.display_mbps !== null);
    expect(shown.length).toBeGreaterThan(10);
    for (const event of shown) expect(Math.abs(event.display_mbps! - 7.47)).toBeLessThan(7.47 * 0.2);
    // the raw window values, which the result comes from, are still mostly 0
    expect(upload.filter((event) => event.mbps === 0).length).toBeGreaterThan(upload.length / 2);
  });
  test("the completing event carries the result, and the other phases no value", async () => {
    const clock = new FixedClock();
    const { result, progress } = await run(replayTransport(recordings.mobile, clock), clock);
    for (const event of progress.filter((event) => event.phase === "ping")) expect(event.display_mbps).toBeNull();
    const complete = progress.filter((event) => event.phase_complete && event.phase !== "ping");
    expect(complete.map((event) => event.display_mbps)).toEqual([result.download_mbps, result.upload_mbps]);
    expect(progress.filter((event) => event.display_mbps === 0)).toEqual([]);
  });
  // Recorded before the calm speed existed: it is shown, and changes no measured value and no end of a phase.
  for (const [name, expected] of [
    ["fibre", { duration_ms: 12_090, download_mbps: 349.17, upload_mbps: 309.57, download_bytes: 247_841_875, upload_bytes: 209_287_500 }],
    ["dsl", { duration_ms: 9_840, download_mbps: 92.59, upload_mbps: 40.38, download_bytes: 41_028_125, upload_bytes: 30_443_750 }],
    ["mobile", { duration_ms: 9_840, download_mbps: 24.63, upload_mbps: 7.81, download_bytes: 11_007_500, upload_bytes: 5_862_500 }],
  ] as const)
    test(`the recording of the ${name} line gives the result it gave before`, async () => {
      const clock = new FixedClock();
      const { result } = await run(replayTransport(recordings[name], clock), clock);
      expect(result).toMatchObject(expected);
    });
});
