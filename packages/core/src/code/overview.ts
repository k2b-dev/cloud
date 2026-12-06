import { listApps, sql } from "@k2b/cloud";
import {
  CAPABILITY_MAX_RESULT_BYTES,
  CODE_LIST_MAX_ITEMS,
  CODE_OVERVIEW_MAX_PAGES,
  CodeCheckedVersionManifestSchema,
  CodeOverviewDaySchema,
  cloudResourceRefAppId,
  codeOverviewContracts,
} from "@k2b/cloud/contracts";
import { buildAccessPrincipalCondition, type PermissionLevel } from "@k2b/cloud/server";
import { decryptSecret, encryptSecret, usableAppIds } from "@k2b/cloud/services";
import { normalizeTimeZone } from "@k2b/cloud/shared";
import { z } from "zod";
import { type CodeContext, CodeDataError, codePermissionFromGrant, codePerson, readCodeOwner, readCodeOwners } from "./access";
import { describeCodePages } from "./page-links";
import { waitCodeRequest } from "./request-deadline";
import { CodeRequestError } from "./requests";
import { queryCodeRunFailures } from "./run-counts";
import { type CodeRow, mapCode } from "./store";

const overviewBudgetMs = 800;
const ownerConcurrency = 8;
// Two candidate batches cap each page at 100 owner reads, even with immediate refusals.
const managedBatches = 2;

/** Shares the single-Code page's exact seven-day failure semantics and reason projection. */
export async function countOverviewFailures(raw: z.input<typeof codeOverviewContracts.failures.input>, context: CodeContext) {
  const input = codeOverviewContracts.failures.input.parse(raw);
  const codes = await requireOverviewCodes(input.codeIds, context);
  return queryCodeRunFailures(
    codes.map((code) => code.id),
    7,
    context.locale ?? "en",
  );
}

/** One batch statement for Code identity and grants, followed by the ordinary Code permission decision. */
export async function requireOverviewCodes(codeIds: string[], context: CodeContext) {
  const controller = new AbortController();
  const signal = context.signal ? AbortSignal.any([context.signal, controller.signal]) : controller.signal;
  const timer = setTimeout(() => controller.abort(), overviewBudgetMs);
  try {
    return await readOverviewCodes(codeIds, { ...context, signal, ownerCatalogs: new Map() });
  } catch (error) {
    context.signal?.throwIfAborted();
    if (controller.signal.aborted) throw new CodeRequestError("code_request_timeout", 504);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function readOverviewCodes(codeIds: string[], context: CodeContext & { signal: AbortSignal }) {
  const viewer = codePerson(context);
  const ids = [...new Set(codeIds)];
  if (!ids.length) return [];
  const principal = buildAccessPrincipalCondition({
    subject: context.authority.accessSubject,
    columns: {
      userId: sql`a.user_id`,
      groupId: sql`a.group_id`,
      serviceAccountId: sql`a.service_account_id`,
      authenticatedOnly: sql`a.authenticated_only`,
    },
  });
  const rows = await waitCodeRequest(
    sql<(CodeRow & { permission: PermissionLevel })[]>`SELECT c.*, COALESCE(grants.permission,'none') AS permission
    FROM code.codes c LEFT JOIN (
      SELECT j.code_id, (array_agg(a.permission ORDER BY CASE a.permission WHEN 'admin' THEN 4 WHEN 'write' THEN 3 WHEN 'read' THEN 2 ELSE 1 END DESC))[1] AS permission
      FROM code.shares j JOIN auth.access a ON a.id=j.access_id
      WHERE j.code_id=ANY(${sql.array(ids, "text")}) AND ${principal} GROUP BY j.code_id
    ) grants ON grants.code_id=c.id WHERE c.id=ANY(${sql.array(ids, "text")})`,
    context.signal,
  );
  if (rows.length !== ids.length) throw new CodeDataError("NOT_FOUND", "Code not found.");
  const codes = rows.map((row) => mapCode(row, viewer));
  let ownerRead = false;
  let next = 0;
  const owners = new Map<string, ReturnType<typeof readCodeOwner>>();
  const permissions = await Promise.allSettled(
    Array.from({ length: Math.min(ownerConcurrency, rows.length) }, async () => {
      while (next < rows.length) {
        context.signal.throwIfAborted();
        const index = next++;
        const row = rows[index]!;
        const code = codes[index]!;
        const hasRead = row.permission !== "none" || viewer.roles.includes("admin");
        const permission = await codePermissionFromGrant(code, context, row.permission, hasRead ? "skip" : "read", async (owner, ctx) => {
          const key = JSON.stringify(owner);
          let answer = owners.get(key);
          if (!answer) {
            if (ctx.authority.credentialKind === "invocation" && ownerRead)
              throw new CodeDataError("FORBIDDEN", "Read multiple managed Code owners through the top-level Code overview transport.");
            ownerRead = true;
            answer = readCodeOwner(owner, ctx);
            owners.set(key, answer);
          }
          return waitCodeRequest(answer, context.signal);
        });
        if (!permission) {
          next = rows.length;
          throw new CodeDataError("NOT_FOUND", "Code not found.");
        }
      }
    }),
  );
  const failed = permissions.find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
  return codes;
}

/** One grouped range scan; the calendar includes today and respects DST midnight boundaries. */
export async function countOverviewRunDays(raw: z.input<typeof codeOverviewContracts.days.input>, context: CodeContext) {
  const input = codeOverviewContracts.days.input.parse(raw);
  const timeZone = /^[+-]/.test(input.timeZone.trim()) ? "" : normalizeTimeZone(input.timeZone, "");
  if (!timeZone) throw new CodeDataError("BAD_INPUT", "Use an IANA time zone such as Europe/Berlin.");
  const today = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const codes = await requireOverviewCodes(input.codeIds, context);
  if (!codes.length) return { items: [] };
  const rows = await sql<{ code_id: string; days: unknown }[]>`WITH window_days AS (
      SELECT ${today}::date-g AS day FROM generate_series(0,29) AS g
    ), counts AS (
      SELECT r.code_id,(r.created_at AT TIME ZONE ${timeZone})::date AS day,
        count(*) FILTER(WHERE r.state='succeeded')::int AS succeeded,
        count(*) FILTER(WHERE r.state IN ('failed','cancelled'))::int AS failed
      FROM code.runs r WHERE r.code_id=ANY(${sql.array(
        codes.map((code) => code.id),
        "text",
      )})
        AND r.created_at>= ((${today}::date-29)::timestamp AT TIME ZONE ${timeZone})
        AND r.created_at< ((${today}::date+1)::timestamp AT TIME ZONE ${timeZone})
      GROUP BY 1,2
    ) SELECT ids.code_id,jsonb_agg(jsonb_build_object('day',d.day::text,'succeeded',COALESCE(c.succeeded,0),'failed',COALESCE(c.failed,0)) ORDER BY d.day) AS days
    FROM unnest(${sql.array(
      codes.map((code) => code.id),
      "text",
    )}) AS ids(code_id) CROSS JOIN window_days d
    LEFT JOIN counts c ON c.code_id=ids.code_id AND c.day=d.day GROUP BY ids.code_id`.catch((error: unknown) => {
    if (error instanceof Error && (("errno" in error && error.errno === "22023") || ("code" in error && error.code === "22023")))
      throw new CodeDataError("BAD_INPUT", "Use an IANA time zone supported by this installation.");
    throw error;
  });
  return { items: rows.map((row) => ({ codeId: row.code_id, days: CodeOverviewDaySchema.array().parse(row.days) })) };
}

/** Candidate references never leave Core. Only the canonical owning service may admit a managed row. */
export async function listManagedOverviewCode(raw: z.input<typeof codeOverviewContracts.managed.input>, context: CodeContext) {
  codePerson(context);
  const controller = new AbortController();
  const signal = context.signal ? AbortSignal.any([context.signal, controller.signal]) : controller.signal;
  const timer = setTimeout(() => controller.abort(), overviewBudgetMs);
  try {
    return await readManagedOverviewCandidates(raw, context, signal);
  } finally {
    clearTimeout(timer);
  }
}

/** Validate before charging the overview limiter; the service rechecks it for direct callers. */
export async function managedOverviewAfter(cursor: string | undefined, viewerId: string): Promise<string | null> {
  if (!cursor) return null;
  try {
    return z
      .object({
        purpose: z.literal("code-overview"),
        viewer: z.literal(viewerId),
        after: z
          .string()
          .regex(/^c_[a-z0-9]{4,16}$/)
          .nullable(),
      })
      .strict()
      .parse(await decryptSecret(cursor)).after;
  } catch {
    throw new CodeDataError("BAD_INPUT", "Invalid Code overview cursor.");
  }
}

async function readManagedOverviewCandidates(
  raw: z.input<typeof codeOverviewContracts.managed.input>,
  context: CodeContext,
  signal: AbortSignal,
) {
  const input = codeOverviewContracts.managed.input.parse(raw);
  const viewer = codePerson(context);
  if (context.authority.credentialKind === "invocation") throw new CodeDataError("FORBIDDEN", "Use the top-level Code overview transport.");
  let after = await managedOverviewAfter(input.cursor, viewer.id);
  const cursor = (position: string | null) => encryptSecret({ purpose: "code-overview", viewer: viewer.id, after: position });
  let partial = false;
  let appIds: Set<string>;
  try {
    const apps = await waitCodeRequest(listApps(), signal);
    appIds = await waitCodeRequest(
      usableAppIds(context.authority, apps, {
        signal,
        onUnavailable: () => {
          partial = true;
        },
      }),
      signal,
    );
  } catch (error) {
    context.signal?.throwIfAborted();
    if (!signal.aborted) throw error;
    return { items: [], nextCursor: await cursor(after), partial };
  }
  context.signal?.throwIfAborted();
  if (signal.aborted) return { items: [], nextCursor: await cursor(after), partial };
  if (!appIds.size) return { items: [], nextCursor: null, partial };
  const items: ManagedItem[] = [];
  const owners = new Map<string, ReturnType<typeof readCodeOwner>>();
  const ownerCatalogs: NonNullable<CodeContext["ownerCatalogs"]> = new Map();
  const slowApps = new Set<string>();
  let exhausted = false;
  // Unlike waiting.ts's newest-version chat tasks, this badge retains older pending approvals above the active version.
  for (let batch = 0; batch < managedBatches && items.length < CODE_LIST_MAX_ITEMS && !signal.aborted; batch++) {
    let rows: ManagedCandidate[];
    try {
      rows = await waitCodeRequest(
        sql<ManagedCandidate[]>`SELECT c.*, CASE WHEN revoked.version_id IS NULL THEN v.manifest->'entrypoints' END AS active_entrypoints,
      (SELECT pending.number FROM code.versions pending
        JOIN code.version_submissions s ON s.version_id=pending.id
        JOIN approvals.requests a ON a.id=s.approval_id AND a.kind='code_version'
        WHERE pending.code_id=c.id AND pending.number>COALESCE(v.number,0)
          AND a.status='pending' AND a.expires_at>statement_timestamp()
          AND NOT EXISTS(SELECT 1 FROM code.version_decisions d WHERE d.version_id=pending.id)
          AND NOT EXISTS(SELECT 1 FROM code.version_withdrawals w WHERE w.version_id=pending.id)
        ORDER BY pending.number DESC LIMIT 1) AS waiting_version,
      (SELECT r.created_at FROM code.runs r WHERE r.code_id=c.id ORDER BY r.created_at DESC,r.id DESC LIMIT 1) AS last_run_at
    FROM code.codes c LEFT JOIN code.versions v ON v.code_id=c.id AND v.id=c.active_version_id
    LEFT JOIN code.version_revocations revoked ON revoked.version_id=v.id
    WHERE c.owner_kind='resource' AND c.state<>'deleting'
      AND split_part(c.owner_type,'.',1)=ANY(${sql.array([...appIds], "text")})
      AND (${after}::text IS NULL OR c.id>${after}) ORDER BY c.id LIMIT ${CODE_LIST_MAX_ITEMS + 1}`,
        signal,
      );
    } catch (error) {
      context.signal?.throwIfAborted();
      if (!signal.aborted) throw error;
      break;
    }
    const candidates = rows.slice(0, CODE_LIST_MAX_ITEMS);
    const admitted = await admitManagedCandidates(candidates, context, signal, owners, ownerCatalogs, slowApps);
    items.push(...admitted.items);
    partial ||= admitted.partial;
    if (admitted.resolved < candidates.length) {
      if (admitted.resolved) after = candidates[admitted.resolved - 1]!.id;
      break;
    }
    if (candidates.length) after = candidates.at(-1)!.id;
    if (rows.length <= CODE_LIST_MAX_ITEMS) {
      exhausted = true;
      break;
    }
  }
  const visible = items.sort((a, b) => a.codeId.localeCompare(b.codeId)).slice(0, CODE_LIST_MAX_ITEMS);
  const trimmed = trimManagedOverviewItems(visible, partial);
  const nextCursor =
    trimmed || !exhausted || items.length > CODE_LIST_MAX_ITEMS
      ? await cursor(trimmed || items.length > CODE_LIST_MAX_ITEMS ? visible.at(-1)!.codeId : after)
      : null;
  return { items: visible, nextCursor, partial };
}

/** Invalid stored metadata is a server failure, never a cursor/input error that asks the client to restart pagination. */
export class CodeOverviewResultError extends Error {}

/** Measure each row once and reserve the public cursor bound before encrypting the final continuation. */
export function trimManagedOverviewItems(items: ManagedItem[], partial: boolean) {
  const originalLength = items.length;
  const sizes = items.map((item) => Buffer.byteLength(JSON.stringify(item)));
  const envelope = Buffer.byteLength(
    JSON.stringify({ items: [], nextCursor: "x".repeat(codeOverviewContracts.managed.data.shape.nextCursor.unwrap().maxLength!), partial }),
  );
  let bytes = envelope + sizes.reduce((sum, size) => sum + size, 0) + Math.max(0, items.length - 1);
  while (bytes > CAPABILITY_MAX_RESULT_BYTES) {
    if (items.length <= 1) throw new CodeOverviewResultError("Managed Code metadata exceeds the response byte budget.");
    bytes -= sizes.pop()! + 1;
    items.pop();
  }
  return items.length < originalLength;
}

type ManagedCandidate = CodeRow & { last_run_at: Date | null; waiting_version: number | null; active_entrypoints: unknown };

/** The same checked active pages and eligibility as owner navigation, after current Manage is confirmed. */
function managedPages(row: ManagedCandidate, context: CodeContext): Pick<ManagedItem, "pages" | "pageCount"> {
  const empty = { pages: [], pageCount: 0 };
  if (
    !row.service_account_id ||
    !row.active_version_id ||
    (row.state !== "active" && !(row.state === "paused" && row.pause_reason === "manual"))
  )
    return empty;
  const entrypoints = CodeCheckedVersionManifestSchema.shape.entrypoints.safeParse(row.active_entrypoints);
  if (!entrypoints.success) return empty;
  const { pages } = describeCodePages(
    row.id,
    { id: row.active_version_id, manifest: { entrypoints: entrypoints.data } },
    {
      codeId: row.id,
      person: codePerson(context),
      permission: "editor",
    },
  );
  return { pages: pages.slice(0, CODE_OVERVIEW_MAX_PAGES).map(({ title, href }) => ({ title, href })), pageCount: pages.length };
}
type ManagedItem = z.infer<typeof codeOverviewContracts.managed.data>["items"][number];

async function admitManagedCandidates(
  rows: ManagedCandidate[],
  context: CodeContext,
  signal: AbortSignal,
  owners: Map<string, ReturnType<typeof readCodeOwner>>,
  ownerCatalogs: NonNullable<CodeContext["ownerCatalogs"]>,
  slowApps: Set<string>,
) {
  const items: ManagedItem[] = [];
  const resolved = new Set<string>();
  const skipped = new Set<string>();
  type Provider = { appId: string; rows: typeof rows; next: number; signal?: AbortSignal; batch?: ReturnType<typeof readCodeOwners> };
  const byApp = new Map<string, Provider>();
  for (const row of rows.slice(0, CODE_LIST_MAX_ITEMS)) {
    const code = mapCode(row);
    if (code.owner.kind !== "resource" || code.state === "deleting") continue;
    const appId = cloudResourceRefAppId(code.owner.ref);
    let provider = byApp.get(appId);
    if (!provider) {
      provider = { appId, rows: [], next: 0 };
      byApp.set(appId, provider);
    }
    provider.rows.push(row);
  }
  const providers = [...byApp.values()];
  // Reserve lanes for every app in a wave. One slow provider must not occupy
  // all eight slots and suppress later rows from otherwise healthy providers.
  const waves = Math.max(1, Math.ceil(providers.length / ownerConcurrency));
  // Leave half the request budget for healthy providers and another candidate batch.
  const providerBudgetMs = Math.min(overviewBudgetMs / 2, overviewBudgetMs / waves);
  const lanes = providers.flatMap((provider, index) =>
    Array.from(
      {
        length:
          waves > 1
            ? 1
            : Math.min(2, Math.floor(ownerConcurrency / providers.length) + Number(index < ownerConcurrency % providers.length)),
      },
      () => provider,
    ),
  );
  const timers: ReturnType<typeof setTimeout>[] = [];
  let nextLane = 0;
  try {
    await Promise.all(
      Array.from({ length: Math.min(ownerConcurrency, lanes.length) }, async () => {
        while (nextLane < lanes.length) {
          const provider = lanes[nextLane++]!;
          if (!provider.signal) {
            const controller = new AbortController();
            provider.signal = AbortSignal.any([signal, controller.signal]);
            timers.push(setTimeout(() => controller.abort(), providerBudgetMs));
          }
          const ownerSignal = provider.signal;
          if (!slowApps.has(provider.appId)) {
            try {
              provider.batch ??= readCodeOwners(
                provider.rows.flatMap((row) => {
                  const owner = mapCode(row).owner;
                  return owner.kind === "resource" ? [owner.ref] : [];
                }),
                { ...context, signal: ownerSignal, ownerCatalogs },
              );
              const batch = await waitCodeRequest(provider.batch, ownerSignal);
              if (batch)
                for (const row of provider.rows) {
                  const owner = mapCode(row).owner;
                  if (owner.kind === "resource") {
                    const key = JSON.stringify(owner.ref);
                    owners.set(key, Promise.resolve(batch.get(key) ?? null));
                  }
                }
            } catch {
              context.signal?.throwIfAborted();
              if (signal.aborted) break;
              slowApps.add(provider.appId);
            }
          }
          while (provider.next < provider.rows.length) {
            context.signal?.throwIfAborted();
            if (signal.aborted) break;
            const row = provider.rows[provider.next++]!;
            if (ownerSignal.aborted || slowApps.has(provider.appId)) {
              slowApps.add(provider.appId);
              skipped.add(row.id);
              resolved.add(row.id);
              continue;
            }
            const code = mapCode(row);
            if (code.owner.kind !== "resource" || code.state === "deleting") continue;
            const key = JSON.stringify(code.owner.ref);
            try {
              let answer = owners.get(key);
              if (!answer) {
                answer = readCodeOwner(code.owner, { ...context, signal: ownerSignal, ownerCatalogs });
                owners.set(key, answer);
              }
              const owner = await waitCodeRequest(answer, ownerSignal);
              resolved.add(row.id);
              if (owner?.admin)
                items.push({
                  codeId: code.id,
                  owner: code.owner.ref,
                  title: code.title,
                  ownerTitle: owner.title,
                  state: code.state,
                  pauseReason: code.pauseReason,
                  activeVersionId: code.activeVersionId,
                  waitingVersion: row.waiting_version,
                  ...managedPages(row, context),
                  lastRunAt: row.last_run_at?.toISOString() ?? null,
                });
            } catch {
              context.signal?.throwIfAborted();
              if (signal.aborted) break;
              slowApps.add(provider.appId);
              resolved.add(row.id);
              skipped.add(row.id);
            }
          }
        }
      }),
    );
  } finally {
    for (const timer of timers) clearTimeout(timer);
  }
  const gap = rows.findIndex((row) => !resolved.has(row.id));
  const through = gap < 0 ? rows.length : gap;
  const last = rows[through - 1]?.id;
  // Results beyond an unresolved gap are retried on the next page, never duplicated or skipped.
  return {
    items: last ? items.filter((item) => item.codeId <= last) : [],
    partial: last !== undefined && rows.slice(0, through).some((row) => skipped.has(row.id)),
    resolved: through,
  };
}
