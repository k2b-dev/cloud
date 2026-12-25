/** Lets a stop signal end an application start, whatever the start waits for. */

import { logger } from "../services/logging";

export type StartupStop = {
  /** Ends this instance in the registry; set as soon as the start may have written it. */
  withdraw?: () => Promise<unknown>;
  /** Passes until the signal comes. Then it stays pending, so the start goes no further while the process ends. */
  checkpoint: () => Promise<void>;
};

/**
 * Run `start` with the only SIGTERM and SIGINT listener there is until it has installed the handlers of the running
 * application. In a container the application is process 1, and the kernel drops a signal that process 1 does not
 * listen for. The signal therefore does what it does to every other process, at any moment: it ends the start.
 * Only the farewell of the instance comes first, which bounds itself; nothing else is waited for.
 */
export const endOnStopSignal = async <T>(appId: string, start: (stop: StartupStop) => Promise<T>): Promise<T> => {
  let signaled = false;
  const stop: StartupStop = {
    checkpoint: () => (signaled ? new Promise(() => {}) : Promise.resolve()),
  };
  const end = () => {
    if (signaled) return;
    signaled = true;
    logger("app").info(`Stopping: ${appId}`);
    void Promise.resolve(stop.withdraw?.()).finally(() => process.exit(0));
  };
  process.on("SIGTERM", end);
  process.on("SIGINT", end);
  try {
    return await start(stop);
  } finally {
    // The start has installed its own handlers by now, in the same turn, so no signal falls between them.
    process.off("SIGTERM", end);
    process.off("SIGINT", end);
  }
};
