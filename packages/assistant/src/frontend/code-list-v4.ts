import { codeOverviewContracts } from "@k2b/cloud/contracts";
import { z } from "zod";

/**
 * What Gustav › Code on v2 shows beside the person's own Code (mockup cloud-dev/code-ueberall v4, `gustavList`): Code of
 * places the person manages, and per Code its runs of 30 days and its failures of seven. Core's overview reads
 * (`codeOverview` of `@k2b/cloud/server`) answer them; the server reads them for the first picture, the browser through
 * Gustav's API for further pages and "Try again".
 */

/** One local day of a Code's runs; failed counts cancelled runs too. */
const DaySchema = z.object({ day: z.string(), succeeded: z.number().int(), failed: z.number().int() });
export type CodeListDay = z.infer<typeof DaySchema>;

export const CodeListStatsSchema = z.object({
  /** 30 local days up to today, oldest first; null when Core could not count them. */
  days: z.array(DaySchema).nullable(),
  /** Failed and cancelled runs of seven rolling days and the newest of them; null when Core could not count them. */
  failures: z
    .object({
      failed: z.number().int(),
      latest: z.object({ runId: z.string(), at: z.string(), reason: z.string().nullable() }).nullable(),
    })
    .nullable(),
  /** Core could not answer for this Code (a timeout, its rate limit, a refused request): the list offers to read again. */
  unavailable: z.literal(true).optional(),
});
export type CodeListStats = z.infer<typeof CodeListStatsSchema>;
export const CodeListStatsMapSchema = z.record(z.string(), CodeListStatsSchema);
export type CodeListStatsMap = z.infer<typeof CodeListStatsMapSchema>;

/** Code of a place the person manages, as its row shows it: the place in words, its app's mark and its Code page. */
export const ManagedCodeRowSchema = z.object({
  id: z.string(),
  title: z.string(),
  /** "Grids · Base Werkstatt": the owner's app, its type and its title. */
  place: z.string(),
  /** The owner app's symbol (a Tabler name without prefix) and colour; no colour when the app declares none. */
  mark: z.object({ icon: z.string(), color: z.string().optional() }),
  /** The place's own Code page; null when its app names none. */
  href: z.string().nullable(),
  state: z.enum(["draft", "active", "paused"]),
  pauseReason: z.string().nullable(),
  lastRunAt: z.string().nullable(),
  waitingVersion: codeOverviewContracts.managed.data.shape.items.element.shape.waitingVersion,
  pages: codeOverviewContracts.managed.data.shape.items.element.shape.pages,
  pageCount: codeOverviewContracts.managed.data.shape.items.element.shape.pageCount,
});
export type ManagedCodeRow = z.infer<typeof ManagedCodeRowSchema>;

export const ManagedCodePageSchema = z.object({
  items: z.array(ManagedCodeRowSchema),
  nextCursor: z.string().nullable(),
  /** Some places did not answer: the group says so and offers to read the list again from its start. */
  partial: z.boolean(),
  stats: CodeListStatsMapSchema,
});
export type ManagedCodePage = z.infer<typeof ManagedCodePageSchema>;

/** The runs of 30 days in two numbers, for the line under the bars. */
export const runTotals = (days: readonly CodeListDay[]) =>
  days.reduce((sum, day) => ({ runs: sum.runs + day.succeeded + day.failed, failed: sum.failed + day.failed }), { runs: 0, failed: 0 });

const API = "/api/assistant/code-list";

const read = async <T extends z.ZodType>(response: Response, schema: T): Promise<z.output<T>> => {
  if (!response.ok) throw new Error(`Code list request failed with ${response.status}`);
  return schema.parse(await response.json());
};

/** One page of Code the person manages; `cursor` reads the next page, none the first. */
export const fetchManagedCode = async (cursor?: string): Promise<ManagedCodePage> =>
  read(
    await fetch(`${API}/managed${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`, {
      credentials: "same-origin",
      headers: { accept: "application/json" },
    }),
    ManagedCodePageSchema,
  );

/** Runs and failures of listed Code the first picture did not carry, or could not read. */
export const fetchCodeStats = async (codeIds: readonly string[]): Promise<CodeListStatsMap> =>
  read(
    await fetch(`${API}/stats`, {
      method: "POST",
      credentials: "same-origin",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({ codeIds }),
    }),
    CodeListStatsMapSchema,
  );
