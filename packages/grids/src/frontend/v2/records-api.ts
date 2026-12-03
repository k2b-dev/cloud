import type { LookupItem } from "@k2b/ui/v2/list-query";
import { hc } from "hono/client";
import { z } from "zod";
import type v2FilesApi from "../../api/v2-files";
import type v2RecordsApi from "../../api/v2-records";
import type { Row } from "../../engine/base";
import type { PageQuery } from "../../engine/page";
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
  hc<typeof v2RecordsApi>(`/api/grids/v2/bases/${encodeURIComponent(base)}/tables/${encodeURIComponent(table)}/records`);

const files = (base: string, table: string) =>
  hc<typeof v2FilesApi>(`/api/grids/v2/bases/${encodeURIComponent(base)}/tables/${encodeURIComponent(table)}/files`);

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
  update: async (base: string, table: string, record: string, revision: number, values: Row): Promise<Row> => {
    const response = await client(base, table)[":record"].$patch({ param: { id: base, table, record }, json: { revision, values } });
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
  upload: async (base: string, table: string, field: string, file: File): Promise<{ ref: string; name: string; type: string; size: number }> => {
    // the body is the file itself, read by the server as it arrives; its name and field stand in the address
    const url = files(base, table).index.$url({ param: { id: base, table }, query: { field, name: file.name } });
    const response = await fetch(url, {
      method: "POST",
      body: file,
      headers: { "content-type": file.type || "application/octet-stream" },
    });
    if (!response.ok) return failed(response);
    return FileAnswerSchema.parse(await response.json());
  },
  /** Where a stored file of a record downloads from. */
  download: (base: string, table: string, record: string, field: string) => fileHref(base, { table, record, field }),
  /**
   * Records of `table` whose title field holds `search`, ordered by it, as a reference filter or picker offers them;
   * a table without a title field offers its newest records by number.
   */
  titles: async (
    base: string,
    target: { table: string; title?: string },
    search: string,
    limit: number,
    signal?: AbortSignal,
  ): Promise<LookupItem[]> => {
    const { table, title } = target;
    const query: PageQuery = title
      ? {
          ...(search.trim() ? { filters: [{ field: title, contains: search.trim() }] } : {}),
          sort: { field: title, direction: "asc" },
          limit,
        }
      : { limit };
    const page = await recordsApi.page(base, table, query, signal);
    return page.rows.map((row) => ({ value: String(row.id), label: title && row[title] ? String(row[title]) : `#${row.id}` }));
  },
};
