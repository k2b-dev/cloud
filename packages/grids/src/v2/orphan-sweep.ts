import { backgroundWork, logger, stopRuntimeJobs } from "@k2b/cloud/services";
import { sweepOrphanObjects } from "./bases";

const log = logger("grids:v2-orphans");
/** One page of objects a minute: a full pass over every base takes 16 pages or more, nothing grows per tick. */
const TICK_MS = 60_000;
let timer: ReturnType<typeof setInterval> | null = null;
let active: Promise<unknown> | null = null;

const tick = () => {
  if (backgroundWork.paused() || active) return;
  active = sweepOrphanObjects()
    .catch((error) => {
      log.warn("Grids v2 orphan sweep failed; the next tick reads the page again", {
        error: error instanceof Error ? error.message : String(error),
      });
    })
    .finally(() => {
      active = null;
    });
};

/** Removes the rsql objects of Grids v2 bases that no longer exist, a page at a time. */
export const startV2OrphanSweep = async (): Promise<void> => {
  if (timer) return;
  // runtime-timer: tick() starts nothing while backgroundWork.paused().
  timer = setInterval(tick, TICK_MS);
};

export const stopV2OrphanSweep = async (): Promise<void> => {
  await stopRuntimeJobs(
    {
      close: () => {
        if (timer) clearInterval(timer);
        timer = null;
      },
      drain: async () => {
        await active;
      },
    },
    [],
  );
};
