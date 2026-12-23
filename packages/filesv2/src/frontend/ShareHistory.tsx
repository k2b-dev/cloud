import { type InfiniteQueryResult, query } from "@k2b/stdlib/solid";
import { Button, DetailPanel, prompts, Section, Skeleton, toast, useLocale } from "@k2b/ui";
import { type Accessor, createMemo, createSignal, For, Match, mapArray, Show, Switch } from "solid-js";
import type { ShareAccessCounts, ShareAccessPeriod } from "../activity-contracts";
import type { ShareView } from "../contracts";
import { useBrowserMessages } from "./browser-messages";
import { FilesApiError } from "./file-preview";
import HistoryUnavailable, { isHistoryUnavailable } from "./HistoryUnavailable";
import { formatDate, type HistoryEnvironment } from "./history-actions";
import { useHistoryMessages } from "./history-messages";
import ShareNetworks, { NETWORK_PREVIEW } from "./ShareNetworks";

export type ShareAccessRequest = { shareId: string; networkAfter?: string; timelineAfter?: string };

export type ShareAccessLoad = (request: ShareAccessRequest, signal: AbortSignal) => Promise<ShareAccessCounts>;

/**
 * One public link with its access counts. The first page holds the link's facts and newest access periods; further
 * pages follow the timeline cursor. The facts and the item's history read this one query, so neither repeats a request.
 */
export type ShareAccess = {
  share: ShareView;
  creatorName: string | null;
  access: InfiniteQueryResult<ShareAccessCounts> & {
    networks: (cursor: string, signal: AbortSignal) => Promise<ShareAccessCounts["networks"]>;
  };
};

/**
 * Access queries for exactly the links the parent loaded. Only shares the person created, or every share for an
 * administrator, reach this; nothing here widens it. Each link loads once when it appears; a removed link or a new
 * period aborts its request.
 */
export function createShareAccess(options: {
  shares: Accessor<readonly { share: ShareView; creatorName: string | null }[]>;
  /** Calendar dates of the counted window, inclusive; the load adds them to every request. */
  period: Accessor<{ from: string; to: string }>;
  initial?: Readonly<Record<string, ShareAccessCounts>>;
  load: ShareAccessLoad;
}): Accessor<readonly ShareAccess[]> {
  const ids = createMemo(() => options.shares().map((item) => item.share.id));
  const queries = createMemo(
    mapArray(ids, (shareId) => {
      const source = () => JSON.stringify([shareId, options.period().from, options.period().to]);
      const initial = options.initial?.[shareId];
      // The totals, the item timeline and the network list share one permission check.
      // Suppress a denied page even when the query would keep it during a retry.
      const [denied, setDenied] = createSignal<{ first: ShareAccessCounts; error: FilesApiError }>();
      const read = async (request: ShareAccessRequest, signal: AbortSignal): Promise<ShareAccessCounts> => {
        try {
          return await options.load(request, signal);
        } catch (error) {
          const first = access.pages()[0];
          if (
            !signal.aborted &&
            first?.source === source() &&
            error instanceof FilesApiError &&
            (error.code === "not_found" || error.code === "forbidden" || isHistoryUnavailable(error))
          ) {
            setDenied({ first: first.page, error });
          }
          throw error;
        }
      };
      const access = query.createInfinite({
        source,
        initial:
          initial && initial.from === options.period().from && initial.to === options.period().to
            ? { source: source(), pages: [{ source: source(), page: initial }] }
            : undefined,
        loadPage: async (key, { cursor, abortSignal }) => ({
          source: key,
          page: await read(cursor ? { shareId, timelineAfter: cursor } : { shareId }, abortSignal),
        }),
        getNextCursor: (result: { source: string; page: ShareAccessCounts }) => result.page.timeline.next,
      });
      const refusal = () => {
        const first = access.pages()[0];
        return first?.source === source() && first.page === denied()?.first ? denied()?.error : undefined;
      };
      const pages = createMemo(() =>
        refusal()
          ? []
          : access
              .pages()
              .filter((result) => result.source === source())
              .map((result) => result.page),
      );
      const networks = async (cursor: string, signal: AbortSignal) => {
        try {
          return (await read({ shareId, networkAfter: cursor }, signal)).networks;
        } catch (error) {
          if (!signal.aborted && error instanceof FilesApiError && error.code === "share_access_cursor_expired") {
            await access.refresh();
          }
          throw error;
        }
      };
      return [
        shareId,
        { ...access, pages, networks, error: () => refusal() ?? access.error(), hasMore: () => pages().at(-1)?.timeline.next != null },
      ] as const;
    }),
  );
  return createMemo(() => {
    const byId = new Map(queries());
    return options.shares().flatMap((item) => {
      const access = byId.get(item.share.id);
      return access ? [{ ...item, access }] : [];
    });
  });
}

export type ShareHistoryProps = {
  env: HistoryEnvironment;
  shares: readonly ShareAccess[];
  /** Calendar dates of the counted window, inclusive. */
  period: { from: string; to: string };
  /** Existing revoke action; without it the button is not shown. */
  onRevoke?: (share: ShareView) => Promise<void>;
};

/** Public link facts for its creator and administrators: page views, released downloads and shortened networks. */
export default function ShareHistory(props: ShareHistoryProps) {
  const h = useHistoryMessages();
  return (
    <Show when={props.shares.length > 0}>
      <DetailPanel.Group label={h().publicLink}>
        <Section title={h().publicLink} icon="ti ti-world" tone="neutral" count={props.shares.length}>
          <div class="filesv2-share-history">
            <For each={props.shares}>
              {(item) => (
                <ShareFacts
                  share={item.share}
                  creatorName={item.creatorName}
                  access={item.access}
                  env={props.env}
                  period={props.period}
                  onRevoke={props.onRevoke}
                />
              )}
            </For>
          </div>
        </Section>
      </DetailPanel.Group>
    </Show>
  );
}

function ShareFacts(props: {
  share: ShareView;
  creatorName: string | null;
  access: ShareAccess["access"];
  env: HistoryEnvironment;
  period: { from: string; to: string };
  onRevoke?: ShareHistoryProps["onRevoke"];
}) {
  const h = useHistoryMessages();
  const b = useBrowserMessages();
  const locale = useLocale();
  // The first page holds the facts; older timeline pages only extend the item's history.
  const facts = {
    data: () => props.access.pages()[0],
    error: () => props.access.error(),
    refresh: () => props.access.refresh(),
  };
  const [revoking, setRevoking] = createSignal(false);
  const [revokeError, setRevokeError] = createSignal<string | null>(null);
  const days = () => Math.round((Date.parse(props.period.to) - Date.parse(props.period.from)) / 86_400_000) + 1;
  const state = () => {
    if (props.share.state === "revoked") return h().revoked;
    if (props.share.state === "expired") return h().expired;
    return props.share.expiresAt ? h().validUntil.replace("{date}", formatDate(props.share.expiresAt, locale(), props.env)) : h().noExpiry;
  };
  const byline = () => [props.creatorName ? h().byCreator.replace("{name}", props.creatorName) : null, state()].filter(Boolean).join(" · ");
  const revoke = async () => {
    if (!props.onRevoke || revoking()) return;
    const confirmed = await prompts.confirm(b().revokeQuestion, { title: h().revokeLink, variant: "danger", confirmText: b().revoke });
    if (!confirmed) return;
    setRevoking(true);
    setRevokeError(null);
    try {
      await props.onRevoke(props.share);
      toast.success(b().revoked);
    } catch (error) {
      setRevokeError(error instanceof Error && error.message ? error.message : b().revokeFailed);
    } finally {
      setRevoking(false);
    }
  };
  return (
    <div class="filesv2-share-facts">
      <p class="filesv2-share-facts__title">
        <strong>{props.share.title}</strong>
        <span>{byline()}</span>
      </p>
      <Switch>
        <Match when={isHistoryUnavailable(facts.error())}>
          <HistoryUnavailable />
        </Match>
        <Match when={!facts.data() && facts.error()}>
          <p class="filesv2-item-history__line" role="alert">
            <i class="ti ti-alert-triangle" aria-hidden="true" />
            {h().accessFailed}
            <Button size="xs" variant="text" class="filesv2-history-link" onClick={() => void facts.refresh()}>
              {h().retry}
            </Button>
          </p>
        </Match>
        <Match when={!facts.data()}>
          <p class="sr-only" role="status">
            {h().accessLoading}
          </p>
          <div class="filesv2-share-facts__skeleton" aria-hidden="true">
            <Skeleton />
            <Skeleton />
            <Skeleton />
          </div>
        </Match>
        <Match when={facts.data()}>
          {(data) => (
            <>
              {/* Flat figures as approved: the number above its label, no cards. */}
              <dl class="filesv2-share-facts__stats">
                <div>
                  <dt>{h().pageViews}</dt>
                  <dd>{data().pages}</dd>
                </div>
                <div>
                  <dt>{h().downloadsReleased}</dt>
                  <dd>{data().downloads}</dd>
                </div>
                <div>
                  <dt>{h().networks}</dt>
                  <dd>
                    {data().networks.overflow
                      ? h().moreThanNetworks.replace("{count}", String(data().networks.known))
                      : data().networks.known}
                  </dd>
                </div>
              </dl>
              <p class="filesv2-share-facts__note">{h().periodNote.replace("{days}", String(days()))}</p>
              <Show when={data().networks.incomplete}>
                <p class="filesv2-share-facts__note">{h().networksIncomplete}</p>
              </Show>
              <Show when={data().passwordFailed > 0}>
                <p class="filesv2-share-facts__note">{h().wrongPasswords.replace("{count}", String(data().passwordFailed))}</p>
              </Show>
              <Show when={data().networks.items.length > 0 ? data().networks : undefined} keyed>
                {(first) => {
                  const [expanded, setExpanded] = createSignal(false);
                  const unseen = first.known - NETWORK_PREVIEW;
                  return (
                    <>
                      <div class="filesv2-share-facts__networks k2-ui" data-expanded={expanded() ? "" : undefined}>
                        <ShareNetworks first={first} expanded={expanded()} env={props.env} load={props.access.networks} />
                      </div>
                      <Show when={unseen > 0}>
                        <Button
                          size="xs"
                          variant="text"
                          class="filesv2-history-link"
                          aria-expanded={expanded()}
                          onClick={() => setExpanded(!expanded())}
                        >
                          {expanded() ? h().showLess : h().moreNetworks.replace("{count}", String(unseen))}
                        </Button>
                      </Show>
                    </>
                  );
                }}
              </Show>
            </>
          )}
        </Match>
      </Switch>
      <Show when={props.onRevoke && props.share.state === "active"}>
        <div class="filesv2-share-facts__revoke">
          <Button size="sm" variant="secondary" loading={revoking()} onClick={() => void revoke()}>
            <i class="ti ti-link-off" aria-hidden="true" />
            {h().revokeLink}
          </Button>
        </div>
      </Show>
      <Show when={revokeError()}>
        {(message) => (
          <p class="filesv2-history-row__error" role="alert">
            {message()}
          </p>
        )}
      </Show>
    </div>
  );
}

/** Whether a period holds anything to say; empty buckets stay out of the history. */
export const periodHasAccess = (period: ShareAccessPeriod) => period.pages + period.downloads + period.passwordFailed > 0;
