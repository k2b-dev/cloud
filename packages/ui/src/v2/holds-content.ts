import type { ChildrenReturn } from "solid-js";

/**
 * Whether resolved children hold anything to draw: `cond && <Chip/>` passes `false` while the condition is off, and a
 * place holding only `false`, `null` or `undefined` must draw no group, so nothing moves when it comes or goes.
 */
export const holdsContent = (resolved: ChildrenReturn) =>
  resolved.toArray().some((child) => child != null && typeof child !== "boolean" && child !== "");
