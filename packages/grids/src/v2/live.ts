import { defineLive } from "@k2b/cloud/events";
import { GridsV2LiveEventSchema } from "../live-events";

/** Live updates of open Grids pages, keyed by the base they follow. */
export const gridsLive = defineLive({ appId: "grids", event: GridsV2LiveEventSchema });

export const gridsLiveKey = {
  /** A base: its records and its schema, for everyone who reads it (a base has no rights per table). */
  v2Base: (baseId: string) => `v2base:${baseId}`,
};
