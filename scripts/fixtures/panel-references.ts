import type { CloudResourceRef } from "../../packages/cloud/src/contracts/resource-reference";

/** Run in the browser or a DOM test. Observe the references an island actually publishes to the shell. */
export function publishedDetails(): readonly CloudResourceRef[] | undefined {
  const detail: { sources: { open?: readonly CloudResourceRef[] }[] } = { sources: [] };
  window.dispatchEvent(new CustomEvent("cloud.page-context.collect", { detail }));
  return detail.sources.findLast((source) => source.open !== undefined)?.open;
}
