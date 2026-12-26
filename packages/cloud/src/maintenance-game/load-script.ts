import type { startMaintenanceGame } from "./game";

/** Under this name the built script leaves its start function, see `entry.ts`. */
export const GAME_GLOBAL = "__k2bMiniGame";
const isStart = (value: unknown): value is typeof startMaintenanceGame => typeof value === "function";

/**
 * Loads the game as a script from an address of this Cloud. Only for the gateway's page, which is one document without a
 * module loader and allows scripts by nonce only. Cloud pages use `import()` instead.
 */
export const loadGameScript = (src: string, nonce: string) => async (): Promise<typeof startMaintenanceGame> => {
  const script = document.createElement("script");
  script.src = src;
  script.nonce = nonce;
  await new Promise<void>((resolve, reject) => {
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("The mini game could not be loaded."));
    document.head.append(script);
  }).finally(() => script.remove());
  const start: unknown = Reflect.get(window, GAME_GLOBAL);
  if (!isStart(start)) throw new Error("The mini game could not be started.");
  return start;
};
