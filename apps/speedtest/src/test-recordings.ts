import { type Clock, type Transport, WINDOW_MS } from "./engine";

/**
 * Test data: three measured runs on a fibre line, a DSL line and a mobile network. Each entry is
 * `[milliseconds since the phase began, Mbit/s of the window that ended then]`.
 */
export type Recording = { download: readonly (readonly [number, number])[]; upload: readonly (readonly [number, number])[] };

export const recordings = {
  fibre: {
    download: [
      [210, 3.94],
      [450, 103],
      [710, 451],
      [980, 337],
      [1240, 326],
      [1530, 425],
      [1790, 415],
      [2070, 340],
      [2300, 308],
      [2550, 631],
      [2830, 259],
      [3090, 297],
      [3360, 334],
      [3650, 147],
      [3890, 212],
      [4170, 170],
      [4430, 343],
      [4680, 310],
      [4940, 436],
      [5190, 276],
      [5450, 499],
      [5700, 655],
    ],
    upload: [
      [230, 245],
      [490, 174],
      [740, 224],
      [1030, 158],
      [1270, 150],
      [1570, 174],
      [1780, 212],
      [2040, 255],
      [2310, 70.2],
      [2550, 163],
      [2800, 150],
      [3080, 179],
      [3300, 470],
      [3560, 378],
      [3810, 503],
      [4070, 294],
      [4320, 406],
      [4570, 378],
      [4840, 419],
      [5090, 304],
      [5360, 313],
    ],
  },
  dsl: {
    download: [
      [280, 18.2],
      [650, 19.6],
      [870, 163],
      [1160, 81.1],
      [1410, 102],
      [1660, 95.7],
      [1910, 95.5],
      [2170, 95],
      [2420, 94.7],
      [2690, 86.8],
      [2960, 82.1],
      [3280, 88.5],
      [3510, 105],
      [3760, 91],
    ],
    upload: [
      [380, 47.1],
      [640, 47.1],
      [880, 23.5],
      [1130, 35.4],
      [1380, 47.1],
      [1630, 47.2],
      [1880, 47.1],
      [2150, 47],
      [2390, 47.1],
      [2640, 0],
      [2890, 58.7],
      [3140, 47.2],
      [3400, 47.2],
      [3650, 35.4],
      [3910, 47],
      [4160, 11.8],
      [4410, 47.1],
      [4670, 47.2],
      [4940, 44.8],
      [5190, 34.6],
      [5450, 23.2],
      [5700, 47.1],
    ],
  },
  mobile: {
    download: [
      [260, 7.14],
      [520, 24.7],
      [790, 25],
      [1040, 24],
      [1300, 25.1],
      [1550, 24.6],
      [1800, 24.5],
      [2060, 25],
      [2350, 23.6],
      [2600, 25.8],
      [2860, 24.7],
      [3110, 24.9],
      [3370, 25.1],
      [3640, 24.5],
    ],
    upload: [
      [220, 47.1],
      [470, 0],
      [730, 0],
      [990, 0],
      [1250, 0],
      [1510, 0],
      [1740, 46.3],
      [1990, 0],
      [2250, 0],
      [2510, 0],
      [2770, 0],
      [3030, 0],
      [3260, 47],
      [3510, 0],
      [3770, 0],
      [4030, 0],
      [4290, 0],
      [4550, 0],
      [4780, 47.2],
      [5040, 0],
      [5300, 0],
      [5560, 0],
      [5820, 0],
    ],
  },
} satisfies Record<string, Recording>;

/** A clock that only moves when a test moves it. */
export class FixedClock implements Clock {
  time = 0;
  private tasks = new Set<{ at: number; run: () => void }>();
  now = () => this.time;
  schedule = (run: () => void, ms: number) => {
    const task = { at: this.time + ms, run };
    this.tasks.add(task);
    return () => this.tasks.delete(task);
  };
  async advance(ms: number) {
    const end = this.time + ms;
    for (;;) {
      for (let turn = 0; turn < 15; turn++) await Promise.resolve();
      let next: { at: number; run: () => void } | undefined;
      for (const task of this.tasks) if (task.at <= end && (!next || task.at < next.at)) next = task;
      if (!next) break;
      this.time = next.at;
      this.tasks.delete(next);
      next.run();
    }
    this.time = end;
    for (let turn = 0; turn < 15; turn++) await Promise.resolve();
  }
}

/** A transport that reports the bytes of a recorded run at the recorded times. */
export function replayTransport(recording: Recording, clock: FixedClock, pingMs = 10): Transport {
  const started = new Set<string>();
  const until = (signal: AbortSignal) =>
    new Promise<void>((_, reject) => {
      if (signal.aborted) return reject(signal.reason);
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  const transfer = (phase: "download" | "upload", count: (bytes: number) => void, signal: AbortSignal) => {
    // one stream reports for all of them, as the recording holds their sum
    if (!started.has(phase)) {
      started.add(phase);
      const rows = recording[phase];
      let index = 0;
      let stop = () => {};
      // the recorded times drift by a few milliseconds: each window of the recording fills one window of the engine.
      // Past its end the last six windows repeat (one upload block of the mobile line), until the engine ends the phase.
      const next = () => {
        const [, mbps] = rows[index < rows.length ? index : rows.length - 6 + ((index - rows.length) % 6)]!;
        stop = clock.schedule(
          () => {
            count(Math.round((mbps * 1_000 * WINDOW_MS) / 8));
            index++;
            next();
          },
          index === 0 ? WINDOW_MS - 20 : WINDOW_MS,
        );
      };
      next();
      signal.addEventListener("abort", () => stop(), { once: true });
    }
    return until(signal);
  };
  return {
    ping: (signal) =>
      new Promise<void>((resolve, reject) => {
        if (signal.aborted) return reject(signal.reason);
        const stop = clock.schedule(resolve, pingMs);
        signal.addEventListener(
          "abort",
          () => {
            stop();
            reject(signal.reason);
          },
          { once: true },
        );
      }),
    download: (_, count, signal) => transfer("download", count, signal),
    upload: (_, count, signal) => transfer("upload", count, signal),
  };
}
