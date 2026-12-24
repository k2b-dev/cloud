import type { LookupItem } from "@k2b/ui/v2/list-query";
import { hc } from "hono/client";
import { z } from "zod";
import type v2RecordsApi from "../../api/v2-records";
import type { Row } from "../../engine/base";
import type { PageQuery } from "../../engine/page";
import type { V2RecordChanges } from "../../v2/record-views";
import type { V2RecordPage } from "../../v2/records";
import { fileHref } from "./file-href";

/** A refusal of the records API as the screens word it: its code, and the record as it is now after a conflict. */
export class RecordsApiError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string,
    readonly current?: Row,
  ) {
    super(message);
  }
}

const FileAnswerSchema = z.object({ ref: z.string(), name: z.string(), type: z.string(), size: z.number() });
const RefusalSchema = z
  .object({ code: z.string().optional(), message: z.string().optional(), current: z.record(z.string(), z.unknown()).optional() })
  .catch({});

const client = (base: string, table: string) =>
  hc<typeof v2RecordsApi>(`/api/grids/bases/${encodeURIComponent(base)}/tables/${encodeURIComponent(table)}/records`);

const failed = async (response: { status: number; statusText: string; json: () => Promise<unknown> }): Promise<never> => {
  const body = RefusalSchema.parse(await response.json().catch(() => ({})));
  throw new RecordsApiError(body.code ?? `HTTP_${response.status}`, response.status, body.message ?? response.statusText, body.current);
};

/**
 * The calls the table and record pages make in the browser: a page of records, one record's writes, and the titles a
 * reference filter offers. The server pages read the services directly (`v2/record-views.ts`).
 */
export const recordsApi = {
  page: async (base: string, table: string, query: PageQuery, signal?: AbortSignal): Promise<V2RecordPage> => {
    const response = await client(base, table).query.$post({ param: { id: base, table }, json: query }, { init: { signal } });
    if (!response.ok) return failed(response);
    return response.json();
  },
  create: async (base: string, table: string, values: Row): Promise<Row> => {
    const response = await client(base, table).index.$post({ param: { id: base, table }, json: { values } });
    if (!response.ok) return failed(response);
    return (await response.json()).record;
  },
  /** Changes a record at the revision the page shows; with `finalize`, the same write finalises it at the number it shows. */
  update: async (
    base: string,
    table: string,
    record: string,
    revision: number,
    values: Row,
    finalize?: { expectNumber: string },
    signal?: AbortSignal,
  ): Promise<Row> => {
    const response = await client(base, table)[":record"].$patch(
      {
        param: { id: base, table, record },
        json: { revision, values, ...(finalize ? { options: { finalize: true, expectNumber: finalize.expectNumber } } : {}) },
      },
      { init: { signal } },
    );
    if (!response.ok) return failed(response);
    return (await response.json()).record;
  },
  /** The number the next finalised record of the table takes, without taking it. */
  /** A page of a record's writes as summaries, newest first; `before` is the cursor of the page shown last. */
  changes: async (
    base: string,
    table: string,
    record: string,
    page: { before?: number; limit: number; signal?: AbortSignal },
  ): Promise<V2RecordChanges> => {
    const response = await client(base, table)[":record"].changes.$get(
      {
        param: { id: base, table, record },
        query: { limit: String(page.limit), ...(page.before === undefined ? {} : { before: String(page.before) }) },
      },
      { init: { signal: page.signal } },
    );
    if (!response.ok) return failed(response);
    return response.json();
  },
  nextNumber: async (base: string, table: string): Promise<string> => {
    const response = await client(base, table)["next-number"].$get({ param: { id: base, table } });
    if (!response.ok) return failed(response);
    return (await response.json()).number;
  },
  /** A new draft that cancels a finalised record (its reversal); answers the draft. */
  reverse: async (base: string, table: string, record: string, revision: number): Promise<Row> => {
    const response = await client(base, table)[":record"].reversal.$post({ param: { id: base, table, record }, json: { revision } });
    if (!response.ok) return failed(response);
    return (await response.json()).record;
  },
  remove: async (base: string, table: string, record: string, revision: number): Promise<void> => {
    const response = await client(base, table)[":record"].$delete({
      param: { id: base, table, record },
      query: { revision: String(revision) },
    });
    if (!response.ok) return failed(response);
  },
  /** Stores a file for a file field and answers its reference, which the record's next save sets. */
  upload: async (
    base: string,
    table: string,
    field: string,
    file: File,
    signal?: AbortSignal,
  ): Promise<{ ref: string; name: string; type: string; size: number }> => {
    // the body is the file itself, read by the server as it arrives; its name and field stand in the address
    // a plain address: the typed client's `$url` needs an absolute origin, which a page's relative API path has not
    const url = `/api/grids/bases/${encodeURIComponent(base)}/tables/${encodeURIComponent(table)}/files?${new URLSearchParams({ field, name: file.name })}`;
    const response = await fetch(url, {
      method: "POST",
      body: file,
      headers: { "content-type": file.type || "application/octet-stream" },
      signal,
    });
    if (!response.ok) return failed(response);
    return FileAnswerSchema.parse(await response.json());
  },
  /** Where a stored file of a record downloads from. */
  download: (base: string, table: string, record: string, field: string) => fileHref(base, { table, record, field }),
  /**
   * Records of `table` whose title field holds `search`, ordered by it, as a reference filter or picker offers them;
   * a table without a title field offers its newest records by number. The server sends only their titles, cut.
   */
  titles: async (
    base: string,
    target: { table: string; title?: string },
    search: string,
    limit: number,
    signal?: AbortSignal,
  ): Promise<LookupItem[]> => {
    const { table, title } = target;
    const response = await client(base, table).titles.$get(
      { param: { id: base, table }, query: { ...(title && search.trim() ? { search: search.trim() } : {}), limit: String(limit) } },
      { init: { signal } },
    );
    if (!response.ok) return failed(response);
    const { items } = await response.json();
    return items.map((item) => ({
      value: String(item.id),
      label: item.title !== null && item.title !== "" ? String(item.title) : `#${item.id}`,
    }));
  },
};
