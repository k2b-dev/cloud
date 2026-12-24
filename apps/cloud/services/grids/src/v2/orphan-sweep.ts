import { backgroundWork, logger, stopRuntimeJobs } from "@k2b/cloud/services";
import { PURGE_SWEEP_MS, sweepOrphanObjects, sweepPendingBasePurges } from "./bases";

const log = logger("grids:v2-orphans");
/** One page of objects a minute: a full pass over every base takes 16 pages or more, nothing grows per tick. */
const TICK_MS = PURGE_SWEEP_MS;
let timer: ReturnType<typeof setInterval> | null = null;
let active: Promise<unknown> | null = null;

const tick = () => {
  if (backgroundWork.paused() || active) return;
  active = sweepPendingBasePurges()
    .then(() => {
      if (!backgroundWork.paused()) return sweepOrphanObjects();
    })
    .catch((error) => {
      log.warn("Grids v2 maintenance failed; the next tick retries", {
        error: error instanceof Error ? error.message : String(error),
      });
    })
    .finally(() => {
      active = null;
    });
};

/** Recover committed base purges and remove orphaned rsql objects, in bounded pages. */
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
