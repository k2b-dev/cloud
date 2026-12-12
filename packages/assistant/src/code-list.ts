import type { CapabilityCaller } from "@k2b/cloud/capabilities/server";
import { cloudResourceRefAppId } from "@k2b/cloud/contracts";
import { codeOverview } from "@k2b/cloud/server";
import type { RuntimeContext } from "@k2b/cloud/ssr/runtime";
import type { catalogPerApp } from "./code-place";
import type { CodeListStatsMap, ManagedCodePage, ManagedCodeRow } from "./frontend/code-list-v4";

/**
 * The server's reads for Gustav › Code on v2 beside the person's own Code: Code of places the person manages and every
 * listed Code's runs of 30 days and failures of seven, all through Core's overview reads. One rendered list sends
 * `managed`, `days` and `failures` once each, the budget Core's overview allows per picture.
 */

/** Core's overview reads take at most this many Code at once. */
const STATS_BATCH = 50;
/** The server's first picture reads stats of this many Code: one batch, three overview reads per render. */
export const CODE_STATS_FIRST = STATS_BATCH;

/** Runs of 30 days and failures of seven for every Code, read together; Code of a read that failed are `unavailable`. */
export const loadCodeStats = async (caller: CapabilityCaller, codeIds: readonly string[], timeZone: string): Promise<CodeListStatsMap> => {
  const ids = [...new Set(codeIds)];
  const batches = Array.from({ length: Math.ceil(ids.length / STATS_BATCH) }, (_, index) =>
    ids.slice(index * STATS_BATCH, (index + 1) * STATS_BATCH),
  );
  const answers = await Promise.all(
    batches.map((batch) =>
      Promise.all([
        codeOverview.days({ codeIds: batch, timeZone }, caller).catch(() => null),
        codeOverview.failures({ codeIds: batch }, caller).catch(() => null),
      ]),
    ),
  );
  const days = new Map(answers.flatMap(([read]) => (read?.items ?? []).map((item) => [item.codeId, item.days] as const)));
  const failures = new Map(answers.flatMap(([, read]) => (read?.items ?? []).map((item) => [item.codeId, item] as const)));
  // A batch whose read failed is not a batch without runs: its Code say so, and the list offers to read them again.
  const unavailable = new Set(batches.flatMap((batch, index) => (answers[index]?.every(Boolean) ? [] : batch)));
  return Object.fromEntries(
    ids.map((id) => {
      const failed = failures.get(id);
      return [
        id,
        {
          ...(unavailable.has(id) ? { unavailable: true as const } : {}),
          days: days.get(id) ?? null,
          failures: failed
            ? {
                failed: failed.failed,
                latest: failed.latestFailure
                  ? { runId: failed.latestFailure.runId, at: failed.latestFailure.at, reason: failed.latestFailure.reason }
                  : null,
              }
            : null,
        },
      ];
    }),
  );
};

type Catalog = ReturnType<typeof catalogPerApp>;
type ManagedItem = Awaited<ReturnType<typeof codeOverview.managed>>["items"][number];

/**
 * How a managed Code's place reads: its app's name, the owner's type and title ("Grids · Base Werkstatt"), its app's
 * mark from the shell's runtime, and the owner's Code page as its app declares it (`code.pages`).
 */
const describeManaged = async (item: ManagedItem, catalog: Catalog, apps: RuntimeContext["apps"]): Promise<ManagedCodeRow> => {
  const appId = cloudResourceRefAppId(item.owner);
  const runtime = apps.find((app) => app.id === appId);
  const icon = (runtime?.icon ?? "ti ti-code").replace(/^ti\s+ti-/, "");
  const color = [runtime?.appearance?.iconColor, runtime?.appearance?.accent].find((value) => /^#[0-9a-f]{6}$/i.test(value ?? ""));
  const entry = await catalog(appId).catch(() => null);
  const manifest = entry?.ok && entry.data ? entry.data.manifest : null;
  const localType = item.owner.type.slice(appId.length + 1);
  const typeTitle = manifest?.types.find((type) => type.localId === localType)?.title;
  const page = manifest?.code?.pages?.[localType];
  const appName = (entry?.ok && entry.data?.appName) || runtime?.name || appId;
  return {
    id: item.codeId,
    title: item.title,
    place: `${appName} · ${typeTitle ? `${typeTitle} ${item.ownerTitle}` : item.ownerTitle}`,
    mark: { icon, ...(color ? { color } : {}) },
    href: page ? page.replace("{id}", encodeURIComponent(item.owner.id)) : null,
    state: item.state,
    pauseReason: item.pauseReason,
    lastRunAt: item.lastRunAt,
    waitingVersion: item.waitingVersion,
    pages: item.pages,
    pageCount: item.pageCount,
  };
};

/**
 * One page of Code the person manages, described for its rows, without stats. Throws when Core cannot answer; the group
 * then says so and offers to read the same page again.
 */
export const loadManagedCodeRows = async (
  caller: CapabilityCaller,
  catalog: Catalog,
  apps: RuntimeContext["apps"],
  cursor?: string,
): Promise<Omit<ManagedCodePage, "stats">> => {
  const page = await codeOverview.managed(cursor ? { cursor } : {}, caller);
  return {
    items: await Promise.all(page.items.map((item) => describeManaged(item, catalog, apps))),
    nextCursor: page.nextCursor,
    partial: page.partial,
  };
};

/** A further page of managed Code with its stats, for the browser's "Load more" and "Try again". */
export const loadManagedCodePage = async (
  caller: CapabilityCaller,
  catalog: Catalog,
  apps: RuntimeContext["apps"],
  timeZone: string,
  cursor?: string,
): Promise<ManagedCodePage> => {
  const rows = await loadManagedCodeRows(caller, catalog, apps, cursor);
  return {
    ...rows,
    stats: rows.items.length
      ? await loadCodeStats(
          caller,
          rows.items.map((item) => item.id),
          timeZone,
        )
      : {},
  };
};
