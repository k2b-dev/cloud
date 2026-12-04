import { hc } from "hono/client";
import type v2BasesApi from "../../../api/v2-bases";
import type { Row } from "../../../engine/base";
import type { Page, PageQuery } from "../../../engine/page";
import type { ViewKind } from "./view-kind";
import type { V2Display, V2View, ViewConfig } from "./view-model";

const client = hc<typeof v2BasesApi>("/api/grids/v2/bases");

/** A refusal of the views' calls: the server's words, and its code, such as `RECORD_CHANGED` for a newer revision. */
export class ViewsApiError extends Error {
  constructor(
    message: string,
    readonly code: string | undefined,
  ) {
    super(message);
  }
}

/** A refusal in the words the server gave it, or the screen's own words when it gave none. */
const refusal = async (response: { status: number; json(): Promise<unknown> }, fallback: string) => {
  const body = (await response.json().catch(() => null)) as { message?: unknown; code?: unknown } | null;
  return new ViewsApiError(
    typeof body?.message === "string" && response.status < 500 ? body.message : fallback,
    typeof body?.code === "string" ? body.code : undefined,
  );
};

/** A page of records as the views read it after the first picture, with the names of what it points to. */
export type RecordsPage = Page & { people: Record<string, { name: string }> };

/** The calls a table's views make in the browser; the server pages read the services directly. */
export const viewsApi = {
  page: async (base: string, table: string, query: PageQuery, failed: string, signal?: AbortSignal): Promise<RecordsPage> => {
    const response = await client[":id"].tables[":table"].records.query.$post(
      { param: { id: base, table }, json: query },
      { init: { signal } },
    );
    if (!response.ok) throw await refusal(response, failed);
    return (await response.json()) as RecordsPage;
  },
  create: async (
    base: string,
    table: string,
    view: { name: string; kind: ViewKind; config: ViewConfig },
    failed: string,
  ): Promise<V2View> => {
    const response = await client[":id"].tables[":table"].views.$post({ param: { id: base, table }, json: view });
    if (!response.ok) throw await refusal(response, failed);
    return response.json();
  },
  update: async (
    base: string,
    table: string,
    view: string,
    change: { name?: string; config?: { query?: string; columns?: string[] | null } },
    failed: string,
  ): Promise<V2View> => {
    const response = await client[":id"].tables[":table"].views[":view"].$patch({ param: { id: base, table, view }, json: change });
    if (!response.ok) throw await refusal(response, failed);
    return response.json();
  },
  remove: async (base: string, table: string, view: string, failed: string) => {
    const response = await client[":id"].tables[":table"].views[":view"].$delete({ param: { id: base, table, view } });
    if (!response.ok) throw await refusal(response, failed);
  },
  display: async (base: string, table: string, display: V2Display, failed: string): Promise<V2Display> => {
    const response = await client[":id"].tables[":table"].display.$put({ param: { id: base, table }, json: display });
    if (!response.ok) throw await refusal(response, failed);
    return response.json();
  },
  /** What one record of the table is called, a rename of the table at the base's schema `version` (Manage). */
  recordName: async (base: string, table: string, change: { version: number; name: string; recordName: string }, failed: string) => {
    const response = await client[":id"].tables[":table"].$patch({ param: { id: base, table }, json: change });
    if (!response.ok) throw await refusal(response, failed);
    return (await response.json()).schemaVersion;
  },
  /** Changes fields of a record at the revision the screen saw; a rule's refusal comes back in its words. */
  move: async (base: string, table: string, record: string, revision: number, values: Row, failed: string, signal?: AbortSignal) => {
    const response = await client[":id"].tables[":table"].records[":record"].$patch(
      { param: { id: base, table, record }, json: { revision, values } },
      { init: { signal } },
    );
    if (!response.ok) throw await refusal(response, failed);
    return (await response.json()).record;
  },
};
