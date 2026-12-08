import { hc } from "hono/client";
import { workspaceFetch } from "../frontend/_components/workspace/workspace-live-state";
import type { LegacyApiType } from "./legacy-routes";

// The public Cloud client has no transport hook. Keep this workspace-specific
// stale-write guard in Grids, using Hono's supported typed fetch adapter.
export const apiClient = hc<LegacyApiType>("/api/grids", { fetch: workspaceFetch });
