import { startOfDay } from "@k2b/stdlib";
import { mutation, query } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  Bar,
  Button,
  type Column,
  Dialog,
  Failed,
  Field,
  Illustration,
  Inline,
  Input,
  Mark,
  Menu,
  Notice,
  navRail,
  Pane,
  Table,
  Text,
  Tools,
  useToast,
  Workspace,
} from "@k2b/ui/v2";
import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js";
import { apiClient } from "../../api/client";
import type { BaseSummary, TrashEntry } from "../../contracts";
import { baseLabel } from "../base-label";
import { apiFailure, FilesApiError } from "../file-preview";
import { useStartMessages } from "../start/start-messages";
import { useStateMessages } from "../state-messages";
import { filesUrl } from "../urls";
import { entrySign } from "../v2/entry-sign";
import { createAction, FilesNav } from "../v2/files-nav";
import { storageIcon } from "../v2/files-places";
import { createQuickAccess } from "../v2/quick-access";
import { useTrashMessages } from "./trash-messages";
import type { FilesTrashProps } from "./trash-model";

const trashUrl = (baseId: string) => `${filesUrl(baseId)}&view=trash`;

/**
 * The trash on v2 (cloud-dev/files-v2-mockup v4, image 19): what was deleted from one storage, where it was, who deleted
 * it and when, and a way back for each entry. The head switches to the trash of every other storage the person reaches;
 * every storage keeps its own trash and its own checks. Entries stay until an administrator empties the trash.
 */
export default function FilesTrash(props: FilesTrashProps) {
  const t = useTrashMessages();
  const s = useStartMessages();
  const again = useStateMessages();
  const locale = useLocale();
  const toast = useToast();
  const label = (base: BaseSummary) => baseLabel(base, { personal: s().personal }, locale());
  const quick = createQuickAccess(() => props.quick);

  // the first page came with the page; later ones load as the list reaches its end. A first page the server could not
  // read loads in the browser, and a failure there offers to try again.
  const source = () => props.base.id;
  const pages = query.createInfinite({
    source,
    initial: props.page ? { source: source(), pages: [props.page] } : undefined,
    loadPage: async (baseId, { cursor, abortSignal }) => {
      const response = await apiClient.bases[":baseId"].trash.$get(
        { param: { baseId }, query: cursor ? { after: cursor } : {} },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) await apiFailure(response, t().moreFailed);
      const page = await response.json();
      return { entries: page.entries, next: page.next };
    },
    getNextCursor: (page: { next: string | null }) => page.next,
  });
  const [restored, setRestored] = createSignal<ReadonlySet<string>>(new Set());
  const entries = createMemo(() =>
    pages
      .pages()
      .flatMap((page) => page.entries)
      .filter((entry) => !restored().has(entry.id)),
  );
  const count = () => (pages.hasMore() ? t().countMore(entries().length) : t().count(entries().length));
  const loaded = () => pages.pages().length > 0;

  // One click puts an entry back where it was. Where that is not possible (an entry that only lies in the trash
  // folder has no recorded place; the place is taken now), the person names the place, as before; any other refusal
  // says why and offers the same deed again. Every entry has its own call, and the places still to name wait in turn.
  type Destination = { entry: TrashEntry; path: string; reason: string };
  const [destinations, setDestinations] = createSignal<readonly Destination[]>([]);
  const target = () => destinations()[0];
  const dismiss = (id: string) => setDestinations((all) => all.filter((item) => item.entry.id !== id));
  const restores = mutation.keyed((_id: string) => ({
    // the entry travels with its call, so its success and its refusal name it
    onBefore: (input: { entry: TrashEntry; path?: string }) => ({ input }),
    mutation: async (input: { entry: TrashEntry; path?: string }, { abortSignal }) => {
      const response = await apiClient.bases[":baseId"].trash[":id"].restore.$post(
        { param: { baseId: props.base.id, id: input.entry.id }, query: input.path ? { path: input.path } : {} },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) await apiFailure(response, t().restoreFailed);
      return response.json();
    },
    onSuccess: (result, context) => {
      if (!context) return;
      dismiss(context.input.entry.id);
      setRestored((current) => new Set([...current, context.input.entry.id]));
      toast(t().restored(result.entry.path), { status: "ok" });
    },
    onError: (error, context, run) => {
      if (context && error instanceof FilesApiError && (error.code === "restore_destination_required" || error.code === "path_conflict")) {
        const { entry, path } = context.input;
        const asked = { entry, path: path ?? entry.original ?? entry.name, reason: error.message };
        setDestinations((all) =>
          all.some((item) => item.entry.id === entry.id) ? all.map((item) => (item.entry.id === entry.id ? asked : item)) : [...all, asked],
        );
        return;
      }
      toast(error.message, { status: "bad", retry: run.retry });
    },
  }));

  const time = (iso: string) => {
    const at = new Date(iso);
    const clock = new Intl.DateTimeFormat(locale(), { timeZone: props.timeZone, hour: "2-digit", minute: "2-digit" }).format(at);
    const today = startOfDay(new Date(props.now), { timeZone: props.timeZone });
    const yesterday = startOfDay(new Date(today.getTime() - 1), { timeZone: props.timeZone });
    if (at >= today) return t().today(clock);
    if (at >= yesterday) return t().yesterday(clock);
    return new Intl.DateTimeFormat(locale(), { timeZone: props.timeZone, day: "2-digit", month: "2-digit", year: "numeric" }).format(at);
  };
  /** Where the entry was: its storage and every folder above it, each a link to that folder. */
  const formerly = (entry: TrashEntry) => {
    const folders = (entry.original ?? "").split("/").slice(0, -1);
    return [
      { label: label(props.base), href: filesUrl(props.base.id) },
      ...folders.map((name, index) => ({ label: name, href: filesUrl(props.base.id, folders.slice(0, index + 1).join("/")) })),
    ];
  };
  const placeWords = (entry: TrashEntry) =>
    formerly(entry)
      .map((item) => item.label)
      .join(" › ");

  const state = (entry: TrashEntry) => (
    <Switch
      fallback={
        // the deed of a row at the small size, so the row keeps its height (mockup v4, image 19)
        <Tools>
          <Button
            icon="arrow-back-up"
            label={t().restoreName(entry.name)}
            mutation={restores(entry.id)}
            failed={false}
            disabled={destinations().some((item) => item.entry.id === entry.id)}
            action={() => restores(entry.id).mutate({ entry })}
          >
            {t().restore}
          </Button>
        </Tools>
      }
    >
      <Match when={entry.state === "pending"}>
        <Text tone="warn">{t().unconfirmed}</Text>
      </Match>
      <Match when={entry.state === "restoring"}>
        <Text tone="warn">{t().restoring}</Text>
      </Match>
    </Switch>
  );
  const columns: Column<TrashEntry>[] = [
    { title: t().name, rest: true, mark: (entry) => entrySign(entry), cell: (entry) => entry.name },
    {
      title: t().formerly,
      width: { min: 200, default: 340 },
      drop: true,
      // one link to the folder it was in, its whole way written out (cloud-dev/files-v2-mockup v4, image 19)
      cell: (entry) => (entry.original === null ? "" : <Text href={formerly(entry).at(-1)!.href}>{placeWords(entry)}</Text>),
    },
    {
      title: t().deleted,
      width: { min: 140, default: 170 },
      drop: true,
      avatar: (entry) => (entry.deletedBy ? { name: entry.deletedBy } : undefined),
      cell: (entry) => (entry.deletedAt ? time(entry.deletedAt) : ""),
    },
    // as wide as "Wiederherstellen" with its symbol needs
    { title: "", align: "end", width: { fixed: 196 }, cell: state },
  ];

  const issues = () => (
    <For each={props.issues}>
      {(issue) => <Notice tone="warn">{issue.area === "freeipa" ? t().freeipaUnavailable : t().cloudUnavailable}</Notice>}
    </For>
  );
  const head = () => (
    <Bar
      start={
        <Inline>
          <Mark icon={storageIcon(props.base)} />
          <Text weight="strong">{t().title(label(props.base))}</Text>
        </Inline>
      }
      end={
        <Inline>
          {/* beside the title there is no room for it on the phone */}
          <Show when={loaded()}>
            <span class="filesv2-trash-count">
              <Text muted>
                {count()} · {t().kept}
              </Text>
            </span>
          </Show>
          <Menu
            variant="ghost"
            label={t().switchStorage}
            items={props.bases
              .filter((base) => base.status === "existing")
              .map((base) => ({
                label: label(base),
                icon: storageIcon(base),
                href: trashUrl(base.id),
                disabled: base.id === props.base.id,
              }))}
          >
            {t().storage}
          </Menu>
        </Inline>
      }
    />
  );

  return (
    <Workspace
      sidebar={<FilesNav bases={props.bases} shareCount={props.shareCount} quick={quick} current="trash" />}
      collapsible={navRail}
      primary={createAction(props.bases, s().create)}
    >
      <Pane label={t().title(label(props.base))} head={head()}>
        {issues()}
        <Switch>
          <Match when={pages.error() && !loaded()}>
            <Failed title={t().failed} text={again().againText} retryLabel={again().again} onRetry={() => void pages.refresh()} />
          </Match>
          <Match when={true}>
            <Table
              label={t().title(label(props.base))}
              rowKey={(entry) => entry.id}
              columns={columns}
              rows={entries()}
              loading={!loaded() && pages.loading()}
              paging={pages}
              empty={{ illustration: <Illustration name="done" />, text: t().empty }}
              // when and from which folder in one line, the deed beside both (mockup v4, image 19 at 390)
              phone={(entry) => ({
                lines: [
                  entry.name,
                  [entry.deletedAt ? time(entry.deletedAt) : "", entry.original === null ? "" : formerly(entry).at(-1)!.label]
                    .filter(Boolean)
                    .join(" · "),
                ],
                mark: entrySign(entry),
                marks: state(entry),
              })}
            />
          </Match>
        </Switch>
      </Pane>
      <Show when={target()?.entry.id} keyed>
        {(id) => {
          const restore = restores(id);
          return (
            <Dialog
              title={t().restoreTo(target()?.entry.name ?? "")}
              open
              onOpenChange={(open) => !open && !restore.loading() && dismiss(id)}
              foot={
                <>
                  <Button disabled={restore.loading()} onClick={() => dismiss(id)}>
                    {t().cancel}
                  </Button>
                  <Button
                    variant="primary"
                    mutation={restore}
                    failed={false}
                    disabled={!target()?.path.trim()}
                    action={() => {
                      const chosen = target();
                      if (chosen) return restore.mutate({ entry: chosen.entry, path: chosen.path.trim() });
                    }}
                  >
                    {t().restore}
                  </Button>
                </>
              }
            >
              <Field label={t().restorePath} hint={t().restoreHint} error={target()?.reason}>
                <Input
                  value={target()?.path ?? ""}
                  onInput={(path) => setDestinations((all) => all.map((item) => (item.entry.id === id ? { ...item, path } : item)))}
                  maxLength={4096}
                  disabled={restore.loading()}
                />
              </Field>
            </Dialog>
          );
        }}
      </Show>
    </Workspace>
  );
}
