import { createHmac, timingSafeEqual } from "node:crypto";
import { CAPABILITY_MAX_RESULT_BYTES, type CapabilityPage, capabilityPage } from "@k2b/cloud/contracts";
import { appKey } from "@k2b/cloud/server";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import { z } from "zod";
import type { Row } from "../engine/base";
import { scaleOf, type Table } from "../engine/model";
import { type PageFilter, type PageReading, tablePage } from "../engine/page";
import type { BaseCaller } from "./access";
import { people, type V2Person } from "./people";
import { openTable, personIds, type RecordRefusal, refused } from "./records";

/**
 * The records of a table for callers of capabilities (`records.list`), page after page. A page goes on at an `offset`,
 * as it always did, or after a mark: the place of the last record read. Records written, changed or deleted elsewhere
 * do not move that place, so a reader neither repeats nor misses one that keeps its own.
 */

/** Records of a page that goes on with `offset`. Its callers count in steps of this size, so such a page is never cut. */
export const OFFSET_LIST_MAX = 50;
/** Records of a page at most. */
export const LIST_MAX = 200;
/** What carries a result further may wrap it, so a page leaves a little of `CAPABILITY_MAX_RESULT_BYTES`. */
const RESULT_BYTES = CAPABILITY_MAX_RESULT_BYTES - 1024;

export type RecordListQuery = {
  filters?: PageFilter[];
  search?: string;
  sort?: { field: string; direction: "asc" | "desc" };
  limit: number;
  offset: number;
  cursor?: string;
};
export type RecordList = {
  data: {
    rows: Row[];
    matching: number;
    total: number;
    people: Record<string, V2Person>;
    titles: Record<string, Record<string, string>>;
    /** The one record this page is about, too large to be in it; the page after it goes on behind it. */
    tooLarge?: string;
  };
  summary: string;
  page: CapabilityPage;
};

/** What a mark holds: the table's incarnation, the last record's place, and what the first page counted. */
const Mark = z.tuple([z.string(), z.union([z.string(), z.number(), z.null()]), z.number(), z.number(), z.number()]);

/** Signs a mark for one question: the base, the table, the filters, the search and the order it continues. */
const signature = (baseId: string, table: Table, query: RecordListQuery, body: string) => {
  const sort = query.sort ?? { field: "id", direction: "desc" };
  const field = table.fields.find((f) => f.name === sort.field);
  // a field that changed its type or its decimals orders other values than the mark holds
  const kind = field && [field.type, scaleOf(field)];
  const question = [baseId, table.name, query.filters ?? [], query.search ?? null, sort.field, sort.direction, kind ?? null];
  return createHmac("sha256", appKey("records.list.cursor"))
    .update(`${JSON.stringify(question)}\n${body}`)
    .digest();
};

const refusedMark = () =>
  fail({
    code: "INVALID_CURSOR",
    message:
      "This cursor does not continue this list. Pass page.nextCursor unchanged, with the same table, filters, search and sort, or start again without a cursor.",
    status: 400,
  });

const repeats = (id: number) =>
  fail({
    code: "CURSOR_REPEATS",
    message: `The list cannot go on: the page after record ${id} would begin with it again. Start again without a cursor and sort by id or created_at.`,
    status: 409,
  });

const readMark = (baseId: string, table: Table, query: RecordListQuery, cursor: string): z.infer<typeof Mark> | null => {
  const [body, signed, ...rest] = cursor.split(".");
  if (!body || !signed || rest.length) return null;
  const given = Buffer.from(signed, "base64url");
  const expected = signature(baseId, table, query, body);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const mark = Mark.safeParse(JSON.parse(Buffer.from(body, "base64url").toString("utf8")));
  return mark.success ? mark.data : null;
};

export const listRecords = async (
  baseId: string,
  tableName: string,
  query: RecordListQuery,
  caller: BaseCaller,
): Promise<Result<RecordList, RecordRefusal>> => {
  const { cursor, offset, limit, ...rest } = query;
  if (offset > 0 && cursor !== undefined) return fail(err.badInput("Go on with cursor or with offset, not with both."));
  if (offset > 0 && limit > OFFSET_LIST_MAX)
    return fail(
      err.badInput(
        `offset goes with a limit of at most ${OFFSET_LIST_MAX}. A larger page can end early: go on with page.nextCursor as cursor.`,
      ),
    );
  const opened = await openTable(baseId, tableName, caller, "read");
  if (!opened.ok) return opened;
  const { base, table } = opened.data;
  const mark = cursor === undefined ? undefined : readMark(opened.data.baseId, table, query, cursor);
  if (mark === null) return refusedMark();
  // Callers of `offset` skip a whole page to reach the next one: a page they could already ask for is given whole or refused.
  const cut = cursor !== undefined || limit > OFFSET_LIST_MAX;
  try {
    const sort = query.sort ?? { field: "id", direction: "desc" as const };
    const page = await tablePage(base, tableName, {
      ...rest,
      limit,
      ...(mark ? { after: { ...sort, sort: mark[1], id: mark[2] } } : { offset }),
      reading: { ...(cut ? { room: RESULT_BYTES } : {}), ...(mark ? { counted: { matching: mark[3], total: mark[4] } } : {}) },
    });
    const reading = page.reading as PageReading;
    if (mark && mark[0] !== reading.tableId) return refusedMark();
    // Every page lies behind its mark. If a value ever sorted beside the place it gave, a script would read in a circle.
    if (mark && reading.places.some(({ id, sort }) => id === mark[2] && sort === mark[1])) return repeats(mark[2]);
    const names = await people(personIds(table, page.rows));
    const references = table.fields.filter((f) => f.type === "reference").map((f) => f.name);

    /** The answer with the first `count` records; without any, the first one is too large and the answer names it. */
    const answer = (count: number): RecordList => {
      const rows = page.rows.slice(0, count);
      const titles = references.flatMap((field) => {
        const per = page.titles[field] ?? {};
        // a record without a title, such as a draft that has no number yet, is named by its ID, as one without a title field
        const own = Object.fromEntries(
          rows.flatMap((row) => {
            const title = per[String(row[field])];
            return typeof title === "string" ? [[String(row[field]), title]] : [];
          }),
        );
        return Object.keys(own).length ? [[field, own]] : [];
      });
      const last = reading.places[Math.max(count, 1) - 1];
      const goesOn = last && (reading.follows || Math.max(count, 1) < reading.found);
      return {
        data: {
          rows,
          matching: page.matching,
          total: page.total,
          people: Object.fromEntries([...personIds(table, rows)].flatMap((id) => (names.has(id) ? [[id, names.get(id)!]] : []))),
          titles: Object.fromEntries(titles),
          ...(count === 0 && last ? { tooLarge: String(last.id) } : {}),
        },
        summary: `${rows.length}/${page.matching}`,
        page: capabilityPage(goesOn ? writeMark([reading.tableId, last.sort, last.id, page.matching, page.total]) : undefined),
      };
    };
    const writeMark = (value: z.infer<typeof Mark>) => {
      const body = Buffer.from(JSON.stringify(value)).toString("base64url");
      return `${body}.${signature(opened.data.baseId, table, query, body).toString("base64url")}`;
    };

    if (!cut) return ok(answer(page.rows.length));
    let most = page.rows.length;
    const fits = (count: number) => Buffer.byteLength(JSON.stringify(answer(count))) <= RESULT_BYTES;
    if (most > 0 && fits(most)) return ok(answer(most));
    // The most records whose whole answer fits, with the people and titles they name.
    let whole = 0;
    while (most - whole > 1) {
      const middle = Math.floor((whole + most) / 2);
      if (fits(middle)) whole = middle;
      else most = middle;
    }
    return ok(answer(whole));
  } catch (error) {
    return refused(error, table);
  }
};
