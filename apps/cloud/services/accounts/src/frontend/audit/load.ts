import { resolveDisplayNames, resolveHistoryActors } from "@k2b/cloud/server";
import { audit } from "@k2b/cloud/services";
import { historyActorLabel, principalLabel } from "@k2b/cloud/shared";
import { listMessages } from "../list-messages";
import { accountsMessages } from "../messages";
import type { AuditScreenProps } from "./AuditScreen";
import { auditActors, nameAccountTargets } from "./actors";
import { actionLabel } from "./audit-labels";
import { auditMessages } from "./messages";
import { AUDIT_PAGE_PATH, AUDIT_PER_PAGE, auditFilterOf, auditHref, auditQuery, parseAuditAddress } from "./query";
import { auditRows } from "./rows";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The audit log's part of the activity page: reads the address with its declaration, lists the events through the
 * audit service, and names the chosen identities. Returns the screen's data, or the address to go to instead.
 */
export const loadAudit = async (
  url: URL,
  context: { locale: string; timeZone: string; pendingRequests: number; now?: Date },
): Promise<{ redirect: string } | { props: AuditScreenProps }> => {
  const { locale, timeZone } = context;
  const { t } = accountsMessages.resolve([locale]);
  const query = auditQuery(locale);
  const address = parseAuditAddress(query, url.searchParams);
  const { state, page } = address;
  const eventsPage = await audit
    .browse({
      filter: auditFilterOf(state, address.automatic),
      perPage: AUDIT_PER_PAGE,
      // a later page starts at the entry its address names; an address with a number alone counts to it
      at: page > 1 && address.after ? { olderThan: address.after } : page > 1 && address.before ? { newerThan: address.before } : { page },
    })
    .catch(() => null);
  // A page past the end, from an old link or after a narrower filter, opens the last page with the same filters.
  const counted = Math.max(1, Math.ceil((eventsPage?.total ?? 0) / AUDIT_PER_PAGE));
  if (eventsPage && page > 1 && eventsPage.items.length === 0)
    return { redirect: auditHref(query, state, { page: Math.min(page, counted) }) };

  // Chosen identities are named even when no event on this page carries them; some writers record only the actor's
  // user ID, so those actors are named in the same batch.
  const { actor, target, serviceAccountId, action } = state.filters;
  const unnamed = [
    ...new Set((eventsPage?.items ?? []).flatMap((event) => (event.actor.userId && !event.actor.uid ? [event.actor.userId] : []))),
  ];
  const [actors, events, filteredAccount, resolved] = await Promise.all([
    auditActors(eventsPage?.items ?? [], locale),
    nameAccountTargets(eventsPage?.items ?? [], locale),
    // A deleted account still has entries to filter, so it is named as a history names it.
    serviceAccountId && UUID.test(serviceAccountId)
      ? resolveHistoryActors([{ account: { kind: "service_account", id: serviceAccountId } }], { locale })
      : [],
    resolveDisplayNames([
      ...[...new Set([...unnamed, ...(actor && UUID.test(actor) ? [actor] : []), ...(target && UUID.test(target) ? [target] : [])])].map(
        (userId) => ({ principal: { type: "user" as const, userId } }),
      ),
      ...(target && UUID.test(target) ? [{ principal: { type: "group" as const, groupId: target } }] : []),
    ]),
  ]);
  // Only an identity that still exists has a name; the rest keep the localized fallback.
  const named = resolved.filter((entry) => entry.displayName !== undefined);
  const nameOf = (value: string, kinds: readonly string[]): string | undefined => {
    const entry = named.find((candidate) => {
      const principal = candidate.principal;
      return (
        kinds.includes(principal.type) &&
        ((principal.type === "user" && principal.userId === value) || (principal.type === "group" && principal.groupId === value))
      );
    });
    return entry ? principalLabel(entry, locale) : undefined;
  };
  const fallback = (value: string) => (UUID.test(value) ? principalLabel({ principal: { type: "user", userId: value } }, locale) : value);
  const account = filteredAccount[0]?.account;
  // a target the page shows names itself the way its row does
  const targetRow = target ? events.find((event) => event.target.id === target || event.target.label === target)?.target.label : undefined;
  const names = {
    actor: actor ? [{ value: actor, label: nameOf(actor, ["user"]) ?? fallback(actor) }] : [],
    target: target ? [{ value: target, label: nameOf(target, ["user", "group"]) ?? targetRow ?? fallback(target) }] : [],
    serviceAccountId: serviceAccountId
      ? [{ value: serviceAccountId, label: account ? historyActorLabel({ person: null, account }, locale) : serviceAccountId }]
      : [],
    action: action ? [{ value: action, label: actionLabel(action, t) }] : [],
  };
  const auditWords = auditMessages.resolve([locale]).t;
  const rows = eventsPage
    ? auditRows(events, {
        t,
        locale,
        timeZone,
        now: context.now ?? new Date(),
        today: auditWords.today,
        yesterday: auditWords.yesterday,
        actors,
        names: named.flatMap((entry) =>
          entry.principal.type === "user" && entry.displayName !== undefined
            ? [{ userId: entry.principal.userId, name: entry.displayName }]
            : [],
        ),
      })
    : null;

  // Showing automatic app entries keeps every filter of the address and starts at the first page.
  const shown = query.set(state, "automatic", true);

  const words = listMessages.resolve([locale]).t;
  const ignored =
    address.issues.length > 0
      ? words.ignoredPartsDetail({
          params: address.issues.map((issue) => (issue.param ? `${issue.param}=${issue.value}` : issue.code)).join(", "),
        })
      : null;
  return {
    props: {
      state,
      page,
      // entries that arrive while someone pages change the count, never which page is the last one
      pages: !eventsPage ? 1 : eventsPage.hasNext ? Math.max(counted, page + 1) : page,
      morePages: Boolean(eventsPage?.hasNext && eventsPage.countsAreLowerBounds),
      cursors: eventsPage?.cursors ?? null,
      total: eventsPage?.total ?? 0,
      moreEvents: eventsPage?.countsAreLowerBounds ?? false,
      rows,
      names,
      automatic: {
        shown: address.automatic,
        hidden: eventsPage?.hiddenAutomaticCount ?? 0,
        href: shown ? auditHref(query, shown) : AUDIT_PAGE_PATH,
      },
      ignored,
      pendingRequests: context.pendingRequests,
    },
  };
};
