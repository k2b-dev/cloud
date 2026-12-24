import type { BaseSummary } from "../../contracts";

// Plain helpers about the person's storages, shared by the v2 pages and their server loaders (no browser code).

/** The sign of a storage, the same in the sidebar's tree, before a row's place and in a page's head: a home or a group. */
export const storageIcon = (base: { kind: BaseSummary["kind"] }) => (base.kind === "users" ? "home" : "users");

/** The person's own storage: a home that belongs to no machine. "Neu" leads there; without one it is not offered. */
export const personalBase = (bases: readonly BaseSummary[]) =>
  bases.find((base) => base.kind === "users" && !base.owner && base.status === "existing");
