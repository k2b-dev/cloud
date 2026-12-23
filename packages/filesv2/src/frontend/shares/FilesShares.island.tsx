import { refreshCurrentPath, replaceUrl } from "@k2b/ssr/nav";
import { formatDateKey, text } from "@k2b/stdlib";
import { mutation, query } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  Bar,
  Button,
  type Column,
  confirm,
  Failed,
  HeadSearch,
  Icon,
  Illustration,
  Inline,
  Menu,
  Notice,
  navRail,
  Pane,
  Prose,
  RecordHead,
  Row,
  Section,
  Spark,
  Table,
  Tabs,
  Text,
  Tools,
  useToast,
  Workspace,
} from "@k2b/ui/v2";
import { createMemo, createSignal, For, Show } from "solid-js";
import { apiClient } from "../../api/client";
import type { ShareView } from "../../contracts";
import { apiFailure } from "../file-preview";
import { focusSearch } from "../search-focus";
import { useStartMessages } from "../start/start-messages";
import { useStateMessages } from "../state-messages";
import { filesUrl } from "../urls";
import { entrySign, rowPicture } from "../v2/entry-sign";
import { createAction, FilesNav } from "../v2/files-nav";
import { createQuickAccess } from "../v2/quick-access";
import { useSharesMessages } from "./shares-messages";
import { ACCESS_DAYS, CONTENT_SHOWN, type FilesSharesProps, hasShareStorage } from "./shares-model";

const DAY = 86_400_000;
/** Links that end within this many days stand in the line above the list. */
const SOON_DAYS = 3;
const sharesUrl = (tab: FilesSharesProps["tab"], open?: string, q?: string) => {
  const params = new URLSearchParams({ view: "shares" });
  if (tab === "ended") params.set("tab", "ended");
  if (q) params.set("q", q);
  if (open) params.set("share", open);
  return `/app/filesv2?${params}`;
};
const kindColor = (share: ShareView) => (share.kind === "inbox" ? "#c2410c" : "#2563eb");
const kindIcon = (share: ShareView) => (share.kind === "inbox" ? "inbox" : "link");
/** The paths a link shares: its items, or the folder an inbox fills. */
const pathsOf = (share: ShareView) => (share.kind === "inbox" ? [share.scope] : share.items);
const nameOf = (path: string, fallback: string) => path.split("/").at(-1) || fallback;

/**
 * The person's links and upload inboxes on v2 (cloud-dev/files-v2-mockup v4, image 18): the active ones and those that
 * ended, what each shares, when it expires and how often it was opened, a search over them; one open beside the list
 * with its facts in its head, its accesses of the last 30 days, its content with pictures and sizes, its note, and
 * "Widerrufen".
 */
export default function FilesShares(props: FilesSharesProps) {
  const t = useSharesMessages();
  const s = useStartMessages();
  const again = useStateMessages();
  const locale = useLocale();
  const toast = useToast();
  const quick = createQuickAccess(() => props.quick);

  // a first page the server could not read loads in the browser, and a failure there offers to try again
  const pages = query.createInfinite({
    source: () => "shares",
    initial: props.page ? { source: "shares", pages: [props.page] } : undefined,
    loadPage: async (_source, { cursor, abortSignal }) => {
      const response = await apiClient.shares.$get({ query: cursor ? { after: cursor } : {} }, { init: { signal: abortSignal } });
      if (!response.ok) await apiFailure(response, t().moreFailed);
      return response.json();
    },
    getNextCursor: (page: { next: string | null }) => page.next,
  });
  // the search filters the links loaded so far; the address keeps it, so reload and back show the same
  const [search, setSearch] = createSignal(props.q);
  const find = (value: string) => {
    setSearch(value);
    const url = new URL(window.location.href);
    if (value) url.searchParams.set("q", value);
    else url.searchParams.delete("q");
    replaceUrl(url);
  };
  const matches = (share: ShareView) => {
    const words = search().trim().toLocaleLowerCase(locale());
    return !words || [share.title, ...pathsOf(share)].some((value) => value.toLocaleLowerCase(locale()).includes(words));
  };
  const all = createMemo(() => pages.pages().flatMap((page) => page.items));
  const active = createMemo(() => all().filter((share) => share.state === "active"));
  const ended = createMemo(() => all().filter((share) => share.state !== "active"));
  const shown = () => (props.tab === "ended" ? ended() : active()).filter(matches);
  const loaded = () => pages.pages().length > 0;
  const counted = (count: number) => (!loaded() ? undefined : pages.hasMore() ? `${count}+` : count);
  /** Calendar days from today to a link's end, in the zone the page shows its times in. */
  const calendarDay = (iso: string) => Date.parse(formatDateKey(iso, { timeZone: props.timeZone })) / DAY;
  const daysLeft = (expiresAt: string) => calendarDay(expiresAt) - calendarDay(props.now);
  const soon = createMemo(() => active().filter((share) => share.expiresAt && daysLeft(share.expiresAt) <= SOON_DAYS));
  // the open link names everything it shares; another link is another page and starts short again
  const [fullContent, setFullContent] = createSignal(false);

  const date = (iso: string) =>
    new Intl.DateTimeFormat(locale(), { timeZone: props.timeZone, day: "2-digit", month: "2-digit", year: "numeric" }).format(
      new Date(iso),
    );
  const shortDate = (iso: string) =>
    new Intl.DateTimeFormat(locale(), { timeZone: props.timeZone, day: "2-digit", month: "2-digit" }).format(new Date(iso));
  const time = (iso: string) =>
    new Intl.DateTimeFormat(locale(), { timeZone: props.timeZone, hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
  const bytes = (value: number) => text.pprintBytes(value, { mode: "si", locale: locale() });
  /** When a link ends: soon ones in days, in the warning tone; ended ones say how. */
  const expiry = (share: ShareView) => {
    if (share.state === "revoked") return <Text muted>{t().revoked}</Text>;
    if (share.state === "expired") return <Text muted>{t().expired}</Text>;
    if (!share.expiresAt) return t().never;
    const days = daysLeft(share.expiresAt);
    if (days <= 0) return <Text tone="warn">{t().todayAt(time(share.expiresAt))}</Text>;
    if (days === 1) return <Text tone="warn">{t().tomorrow}</Text>;
    if (days <= SOON_DAYS) return <Text tone="warn">{t().inDays(days)}</Text>;
    return shortDate(share.expiresAt);
  };
  const author = (share: ShareView) => {
    if (share.createdByKind === "standalone") return t().byService(share.createdBy);
    if (share.createdByKind === "agent") return t().byAgent(share.createdBy);
    return t().byYou;
  };
  const retry = () => ({ label: t().retry, onClick: () => void refreshCurrentPath() });
  const kindWord = (share: ShareView) => (share.kind === "inbox" ? t().uploadLink : t().downloadLink);
  /** Paths are relative to the storage. Current file information only belongs to the open link. */
  const readNow = (share: ShareView, path: string) =>
    share.id === props.open?.id ? props.openEntries.find((entry) => entry.path === path) : undefined;
  /**
   * Whether a shared thing is a folder, from the data only: as it is now where it was read, else as recorded when the
   * link was made; an inbox fills a folder. undefined where neither says (older links): it then has no link.
   */
  const isFolder = (share: ShareView, path: string): boolean | undefined =>
    readNow(share, path)?.directory ??
    share.targets?.find((target) => target.path === path)?.directory ??
    (share.kind === "inbox" ? true : undefined);
  /** What a link shares in one line: its one file or folder, several entries, or the folder an inbox fills. */
  const content = (share: ShareView) => {
    if (share.kind !== "inbox" && share.items.length !== 1) return { name: t().entries(share.items.length), directory: false };
    const path = pathsOf(share)[0] ?? "";
    return { name: nameOf(path, share.base.name), directory: isFolder(share, path) ?? false };
  };
  const contentHref = (share: ShareView, path: string) => {
    if (!hasShareStorage(props.bases, share)) return undefined;
    const folder = isFolder(share, path);
    if (folder === undefined) return undefined;
    const parent = path.split("/").slice(0, -1).join("/");
    return folder ? filesUrl(share.base.id, path) : filesUrl(share.base.id, parent, null, path);
  };

  const revoke = mutation.create<unknown, ShareView>({
    onBefore: async (share, { cancel }) => {
      if (
        !(await confirm({
          title: t().revokeQuestion(share.title),
          description: t().revokeText,
          confirm: t().revoke,
          danger: true,
          cancel: t().cancel,
        }))
      )
        return cancel();
    },
    mutation: async (share, { abortSignal }) => {
      const response = await apiClient.shares[":id"].revoke.$post({ param: { id: share.id } }, { init: { signal: abortSignal } });
      if (!response.ok) await apiFailure(response, t().revokeFailed);
      return response.json();
    },
    onSuccess: () => {
      toast(t().revokedToast, { status: "ok" });
      refreshCurrentPath();
    },
    onError: (error, _share, run) => toast(error.message, { status: "bad", retry: run.retry }),
  });
  const askRevoke = (share: ShareView) => revoke.mutate(share);
  /** The deeds of a link: open it beside the list, and revoke it while it works. */
  const deeds = (share: ShareView) => [
    { label: t().open, icon: "layout-sidebar-right", href: sharesUrl(props.tab, share.id, search()) },
    ...(share.state === "active"
      ? [
          {
            label: t().revoke,
            icon: "link-off",
            danger: true,
            disabled: revoke.status() === "pending" || revoke.loading(),
            onClick: () => void askRevoke(share),
          },
        ]
      : []),
  ];

  /** A link's title, with a lock where it needs a password: in its row on every width. */
  const titled = (share: ShareView) => (
    <>
      {share.title}
      <Show when={share.passwordProtected}>
        {" "}
        <Icon name="lock" tone="muted" label={t().passwordProtected} />
      </Show>
    </>
  );
  /** A link's "…", at the small size of a row's deeds. */
  const rowMenu = (share: ShareView) => (
    <Tools>
      <Menu variant="ghost" label={t().moreFor(share.title)} items={deeds(share)} />
    </Tools>
  );

  const columns: Column<ShareView>[] = [
    {
      title: t().link,
      rest: true,
      width: { min: 200, default: 240 },
      mark: (share) => ({ icon: kindIcon(share), color: kindColor(share) }),
      cell: (share) => ({
        lines: [titled(share), `${kindWord(share)} · ${author(share)}`],
      }),
    },
    {
      title: t().content,
      width: { min: 160, default: 220 },
      drop: true,
      mark: (share) => entrySign(content(share)),
      cell: (share) => content(share).name,
    },
    { title: t().expires, width: { min: 110, default: 120 }, cell: expiry },
    { title: t().accesses, width: { fixed: 80 }, align: "end", drop: true, cell: (share) => String(share.accessCount) },
    {
      title: "",
      width: { fixed: 52 },
      align: "end",
      cell: rowMenu,
    },
  ];

  /** The accesses of the open link per day of the last 30, oldest first, from the counted buckets. */
  const accessDays = () => {
    const days = Array.from({ length: ACCESS_DAYS }, () => 0);
    const first = Date.parse(`${props.access?.from ?? ""}T00:00:00Z`);
    for (const bucket of props.access?.timeline.items ?? []) {
      const index = Math.floor((Date.parse(bucket.date) - first) / DAY);
      if (index >= 0 && index < ACCESS_DAYS) days[index]! += bucket.pages + bucket.downloads;
    }
    return days;
  };
  const calls = (share: ShareView) =>
    props.access && props.access.networks.known > 0
      ? t().callsFrom({ count: share.accessCount, networks: props.access.networks.known })
      : String(share.accessCount);
  const detail = (share: ShareView) => (
    <Pane
      detail
      headScrolls
      label={share.title}
      back={{ label: t().backToList, href: sharesUrl(props.tab, undefined, search()) }}
      head={
        <RecordHead
          name={share.title}
          mark={{ icon: kindIcon(share), color: kindColor(share) }}
          meta={`${kindWord(share)} · ${t().madeBy({ author: author(share), date: date(share.createdAt) })}`}
          facts={[
            share.state === "active"
              ? { label: t().validUntil, value: share.expiresAt ? date(share.expiresAt) : t().never }
              : { label: t().status, value: share.state === "revoked" ? t().revoked : t().expired },
            { label: t().calls, value: calls(share) },
            { label: t().password, value: share.passwordProtected ? t().passwordSet : t().passwordNone },
          ]}
          // the link's one deed under its facts, with its words, as in the mockup (#6056); an ended link has none
          deeds={
            share.state === "active" ? (
              <Button danger icon="link-off" action={() => askRevoke(share)}>
                {t().revoke}
              </Button>
            ) : undefined
          }
          actions={<Button icon="x" variant="ghost" label={t().close} href={sharesUrl(props.tab, undefined, search())} closes />}
        />
      }
    >
      <Section title={t().accessesTitle} level={3} meta={t().accessesDays}>
        <Show when={props.access} fallback={<Failed quiet text={t().accessesFailed} onRetry={retry().onClick} />}>
          <Inline>
            <Spark values={accessDays()} label={t().accessesLabel(accessDays().reduce((sum, value) => sum + value, 0))} />
          </Inline>
        </Show>
      </Section>
      <Section title={t().contentTitle} level={3} count={pathsOf(share).length}>
        <For each={fullContent() ? pathsOf(share) : pathsOf(share).slice(0, CONTENT_SHOWN)}>
          {(path) => {
            // the thing as it is now, with its picture and size where the server could read it
            const found = readNow(share, path);
            const sign = entrySign({ name: nameOf(path, share.base.name), directory: isFolder(share, path) ?? false });
            return (
              <Row
                mark={{ ...sign, image: found ? rowPicture(share.base.id, found) : undefined }}
                lines={[nameOf(path, share.base.name)]}
                meta={found && !found.directory ? bytes(found.size) : undefined}
                href={contentHref(share, path)}
              />
            );
          }}
        </For>
        <Show when={pathsOf(share).length > CONTENT_SHOWN && !fullContent()}>
          <Button variant="text" onClick={() => setFullContent(true)}>
            {t().allEntries(pathsOf(share).length)}
          </Button>
        </Show>
      </Section>
      <Show when={share.publicNote}>
        {(note) => (
          <Section title={t().visitorNote} level={3}>
            <Prose>{note()}</Prose>
          </Section>
        )}
      </Show>
    </Pane>
  );

  return (
    <Workspace
      sidebar={<FilesNav bases={props.bases ?? []} shareCount={props.shareCount} quick={quick} current="shares" />}
      collapsible={navRail}
      primary={createAction(props.bases ?? [], s().create)}
      // the open link stands beside the list; without one the list has the whole width
      detail={props.open ? 400 : undefined}
    >
      <Pane.Split>
        <Pane
          label={t().title}
          // beside an open link the list keeps a width of its own, as in the mockup; alone it has the whole page
          width={props.open ? { min: 420, default: 740 } : undefined}
          head={
            <Bar
              start={
                <Tabs
                  label={t().tabs}
                  items={[
                    {
                      label: t().active,
                      count: counted(active().length),
                      href: sharesUrl("active", undefined, search()),
                      current: props.tab === "active",
                    },
                    {
                      label: t().ended,
                      count: counted(ended().length),
                      href: sharesUrl("ended", undefined, search()),
                      current: props.tab === "ended",
                    },
                  ]}
                />
              }
              end={
                <>
                  <Text muted>{t().intro}</Text>
                  <HeadSearch label={pages.hasMore() ? t().searchLoaded : t().search} value={search()} onInput={find} />
                </>
              }
            />
          }
          status={
            props.tab === "active" && soon().length > 0 && !search() ? (
              <Bar
                start={
                  <Inline>
                    <Text tone="warn">{t().expiringSoon(soon().length)}</Text>
                    <Text muted>
                      {soon()
                        .map((share) => share.title)
                        .join(" · ")}
                    </Text>
                  </Inline>
                }
              />
            ) : undefined
          }
        >
          <Show when={props.bases === null}>
            <Notice tone="warn" actions={[retry()]}>
              {t().storageFailed}
            </Notice>
          </Show>
          <Show when={props.openFailed}>
            <Notice tone="warn" actions={[retry()]}>
              {t().openFailed}
            </Notice>
          </Show>
          <For each={props.issues}>
            {(issue) => <Notice tone="warn">{issue.area === "freeipa" ? s().freeipaUnavailable : s().cloudUnavailable}</Notice>}
          </For>
          <Show
            when={!(pages.error() && !loaded())}
            fallback={
              <Failed title={t().failed} text={again().againText} retryLabel={again().again} onRetry={() => void pages.refresh()} />
            }
          >
            <Table
              loading={!loaded() && pages.loading()}
              label={t().title}
              rowKey={(share) => share.id}
              columns={columns}
              rows={shown()}
              current={props.open?.id}
              open={(share) => ({ href: sharesUrl(props.tab, share.id, search()) })}
              paging={pages}
              empty={
                search()
                  ? {
                      fill: true,
                      illustration: <Illustration name="search" />,
                      title: t().noMatch(search()),
                      text: again().can,
                      inlineAction: {
                        label: again().clearSearch,
                        onClick: () => {
                          find("");
                          focusSearch(document);
                        },
                      },
                    }
                  : props.tab === "ended"
                    ? { fill: true, illustration: <Illustration name="welcome" />, text: t().emptyEnded }
                    : { fill: true, illustration: <Illustration name="welcome" />, title: t().emptyActive, text: t().emptyActiveText }
              }
              // on the phone too, with its lock and its "…" (mockup v4, image 18 at 390)
              phone={(share) => ({
                lines: [titled(share), `${kindWord(share)} · ${content(share).name}`],
                mark: { icon: kindIcon(share), color: kindColor(share) },
                time: expiry(share),
                marks: rowMenu(share),
              })}
            />
          </Show>
        </Pane>
        <Show when={props.open}>{(share) => detail(share())}</Show>
      </Pane.Split>
    </Workspace>
  );
}
