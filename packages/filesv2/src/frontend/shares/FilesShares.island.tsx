import { refreshCurrentPath } from "@k2b/ssr/nav";
import { mutation, query } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  Bar,
  Button,
  type Column,
  confirm,
  Facts,
  Inline,
  Mark,
  Notice,
  Pane,
  Prose,
  Row,
  Section,
  Spark,
  Table,
  Tabs,
  Text,
  useToast,
  Workspace,
} from "@k2b/ui/v2";
import { createMemo, For, Show } from "solid-js";
import { apiClient } from "../../api/client";
import type { ShareView } from "../../contracts";
import { apiFailure } from "../file-preview";
import { useStartMessages } from "../start/start-messages";
import { filesUrl } from "../urls";
import { entrySign } from "../v2/entry-sign";
import { createAction, FilesNav } from "../v2/files-nav";
import { useSharesMessages } from "./shares-messages";
import { ACCESS_DAYS, type FilesSharesProps } from "./shares-model";

const DAY = 86_400_000;
/** Links that end within this many days stand in the line above the list. */
const SOON_DAYS = 3;
const sharesUrl = (tab: FilesSharesProps["tab"], open?: string) => {
  const params = new URLSearchParams({ view: "shares" });
  if (tab === "ended") params.set("tab", "ended");
  if (open) params.set("share", open);
  return `/app/filesv2?${params}`;
};

/**
 * The person's links and upload inboxes on v2 (cloud-dev/files-v2-mockup v4, image 18): the active ones and those that
 * ended, what each shares, when it expires and how often it was opened; one open beside the list with its facts, its
 * accesses of the last 30 days, its content and its note, and "Widerrufen".
 */
export default function FilesShares(props: FilesSharesProps) {
  const t = useSharesMessages();
  const s = useStartMessages();
  const locale = useLocale();
  const toast = useToast();
  const now = () => new Date(props.now).getTime();

  const pages = query.createInfinite({
    source: () => "shares",
    initial: { source: "shares", pages: props.page ? [props.page] : [] },
    loadPage: async (_source, { cursor, abortSignal }) => {
      const response = await apiClient.shares.$get({ query: cursor ? { after: cursor } : {} }, { init: { signal: abortSignal } });
      if (!response.ok) await apiFailure(response, t().moreFailed);
      return response.json();
    },
    getNextCursor: (page: { next: string | null }) => page.next,
  });
  const all = createMemo(() => pages.pages().flatMap((page) => page.items));
  const active = createMemo(() => all().filter((share) => share.state === "active"));
  const ended = createMemo(() => all().filter((share) => share.state !== "active"));
  const shown = () => (props.tab === "ended" ? ended() : active());
  const counted = (count: number) => (pages.hasMore() ? `${count}+` : count);
  const soon = createMemo(() => active().filter((share) => share.expiresAt && Date.parse(share.expiresAt) - now() <= SOON_DAYS * DAY));

  const date = (iso: string) =>
    new Intl.DateTimeFormat(locale(), { timeZone: props.timeZone, day: "2-digit", month: "2-digit", year: "numeric" }).format(
      new Date(iso),
    );
  const shortDate = (iso: string) =>
    new Intl.DateTimeFormat(locale(), { timeZone: props.timeZone, day: "2-digit", month: "2-digit" }).format(new Date(iso));
  /** When a link ends: soon ones in days, in the warning tone; ended ones say how. */
  const expiry = (share: ShareView) => {
    if (share.state === "revoked") return <Text muted>{t().revoked}</Text>;
    if (share.state === "expired") return <Text muted>{t().expired}</Text>;
    if (!share.expiresAt) return t().never;
    const days = Math.ceil((Date.parse(share.expiresAt) - now()) / DAY);
    if (days <= 1) return <Text tone="warn">{t().tomorrow}</Text>;
    if (days <= SOON_DAYS) return <Text tone="warn">{t().inDays(days)}</Text>;
    return shortDate(share.expiresAt);
  };
  const kindWord = (share: ShareView) => (share.kind === "inbox" ? t().uploadLink : t().downloadLink);
  const kindIcon = (share: ShareView) => (share.kind === "inbox" ? "inbox" : "link");
  /** What a link shares: its one file or folder, several entries, or the folder an inbox fills. */
  const content = (share: ShareView) => {
    if (share.kind === "inbox") return { name: share.scope.split("/").at(-1) || share.base.name, directory: true };
    if (share.items.length === 1) {
      const path = share.items[0]!;
      return { name: path.split("/").at(-1) || path, directory: !path.includes(".") };
    }
    return { name: t().entries(share.items.length), directory: false };
  };
  const contentHref = (share: ShareView, path: string) => {
    const parent = path.split("/").slice(0, -1).join("/");
    return path.includes(".") ? filesUrl(share.base.id, parent, null, path) : filesUrl(share.base.id, path);
  };

  const revoke = mutation.create<unknown, ShareView>({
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
  const askRevoke = async (share: ShareView) => {
    if (await confirm({ title: t().revokeQuestion(share.title), description: t().revokeText, confirm: t().revoke, cancel: t().cancel }))
      await revoke.mutate(share);
  };

  const columns: Column<ShareView>[] = [
    {
      title: t().link,
      rest: true,
      width: { min: 200, default: 240 },
      mark: (share) => ({ icon: kindIcon(share), color: share.kind === "inbox" ? "#c2410c" : "#2563eb" }),
      cell: (share) => ({ lines: [share.title, `${kindWord(share)} · ${t().byYou}`] }),
    },
    {
      title: t().content,
      width: { min: 160, default: 220 },
      drop: true,
      mark: (share) => entrySign(content(share)),
      cell: (share) => content(share).name,
    },
    { title: t().expires, width: { min: 110, default: 120 }, cell: expiry },
    { title: t().accesses, width: { fixed: 90 }, align: "end", drop: true, cell: (share) => String(share.accessCount) },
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
  const detail = (share: ShareView) => (
    <Pane
      detail
      label={share.title}
      back={{ label: t().backToList, href: sharesUrl(props.tab) }}
      head={
        <Bar
          start={
            <Inline>
              <Mark icon={kindIcon(share)} color={share.kind === "inbox" ? "#c2410c" : "#2563eb"} />
              <Text weight="strong">{share.title}</Text>
            </Inline>
          }
          end={<Button icon="x" variant="ghost" label={t().close} href={sharesUrl(props.tab)} closes />}
        />
      }
    >
      <Section title={kindWord(share)} level={3} meta={t().madeBy(date(share.createdAt))}>
        <Facts
          items={[
            { label: t().validUntil, value: share.expiresAt ? date(share.expiresAt) : t().never },
            {
              label: t().calls,
              value:
                props.access && props.access.networks.known > 0
                  ? t().callsFrom({ count: share.accessCount, networks: props.access.networks.known })
                  : String(share.accessCount),
            },
            { label: t().password, value: share.passwordProtected ? t().passwordSet : t().passwordNone },
          ]}
        />
        <Show when={share.state === "active"}>
          <Button icon="link-off" action={() => askRevoke(share)}>
            {t().revoke}
          </Button>
        </Show>
      </Section>
      <Section title={t().accessesTitle} level={3} meta={t().accessesDays}>
        <Show when={props.access} fallback={<Text muted>{t().accessesFailed}</Text>}>
          <Inline>
            <Spark values={accessDays()} label={t().accessesLabel(accessDays().reduce((sum, value) => sum + value, 0))} />
          </Inline>
        </Show>
      </Section>
      <Section title={t().contentTitle} level={3} count={share.kind === "inbox" ? 1 : share.items.length}>
        <For each={share.kind === "inbox" ? [share.scope] : share.items}>
          {(path) => (
            <Row
              mark={entrySign({ name: path.split("/").at(-1) || path, directory: share.kind === "inbox" || !path.includes(".") })}
              lines={[path.split("/").at(-1) || share.base.name]}
              href={contentHref(share, path)}
            />
          )}
        </For>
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
      sidebar={<FilesNav bases={props.bases} shareCount={props.shareCount} current="shares" />}
      primary={createAction(props.bases, s().create)}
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
                    { label: t().active, count: counted(active().length), href: sharesUrl("active"), current: props.tab === "active" },
                    { label: t().ended, count: counted(ended().length), href: sharesUrl("ended"), current: props.tab === "ended" },
                  ]}
                />
              }
              end={<Text muted>{t().intro}</Text>}
            />
          }
          status={
            props.tab === "active" && soon().length > 0 ? (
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
          <For each={props.issues}>
            {(issue) => <Notice tone="warn">{issue.area === "freeipa" ? s().freeipaUnavailable : s().cloudUnavailable}</Notice>}
          </For>
          <Show when={props.page} fallback={<Notice tone="bad">{t().failed}</Notice>}>
            <Table
              label={t().title}
              rowKey={(share) => share.id}
              columns={columns}
              rows={shown()}
              current={props.open?.id}
              open={(share) => ({ href: sharesUrl(props.tab, share.id) })}
              paging={pages}
              empty={{ icon: "world-share", text: props.tab === "ended" ? t().emptyEnded : t().emptyActive }}
              phone={(share) => ({
                lines: [share.title, `${kindWord(share)} · ${content(share).name}`],
                mark: { icon: kindIcon(share), color: share.kind === "inbox" ? "#c2410c" : "#2563eb" },
                time: expiry(share),
              })}
            />
          </Show>
        </Pane>
        <Show when={props.open}>{(share) => detail(share())}</Show>
      </Pane.Split>
    </Workspace>
  );
}
