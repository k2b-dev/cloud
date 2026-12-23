import type { LinkNavigateEvent } from "@k2b/ssr/nav";
import { mutation, query } from "@k2b/stdlib/solid";
import {
  Button,
  Chip,
  Dialog,
  Empty,
  Failed,
  Illustration,
  Inline,
  Input,
  Loading,
  Row,
  TagsInput,
  useLocale,
  VirtualList,
} from "@k2b/ui/v2";
import { createMemo, createSignal, For, Show } from "solid-js";
import { apiClient } from "../api/client";
import { ENTRY_TAG_LENGTH, ENTRY_TAG_LIMIT, type TagPage, tagKey, tagLabel } from "../contracts";
import { baseLabel } from "./base-label";
import { useBrowserMessages } from "./browser-messages";
import { apiFailure } from "./file-preview";
import { filesUrl } from "./urls";

// Suggestions and exact results are both permission-filtered. A page may be empty
// when some of its entries are no longer readable. Only the cursor decides the end.
function createTagPages(baseId: string, enabled: () => boolean, tag?: string) {
  const t = useBrowserMessages();
  const pages = query.createInfinite({
    source: () => JSON.stringify([baseId, tag]),
    enabled,
    loadPage: async (_source, { cursor, abortSignal }) => {
      const response = await apiClient.tags.$get(
        { query: { baseId, ...(tag ? { tag } : {}), ...(cursor ? { cursor } : {}) } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) return apiFailure(response, t().tagLoadFailed);
      return response.json();
    },
    getNextCursor: (page: TagPage) => page.next,
  });
  const suggestions = createMemo(() => {
    const labels = new Map<string, string>();
    for (const page of pages.pages())
      for (const label of page.suggestions) {
        const key = tagKey(label);
        if (!labels.has(key)) labels.set(key, label);
      }
    return [...labels.values()];
  });
  const results = createMemo(() => pages.pages().flatMap((page) => page.items));
  const FirstPage = () => (
    <Show when={!pages.pages().length}>
      <Show when={!pages.error()} fallback={<Failed text={t().tagLoadFailed} onRetry={() => void pages.refresh()} />}>
        <Loading rows={1} />
      </Show>
    </Show>
  );
  return { suggestions, results, paging: pages, FirstPage };
}

function TagOptions(props: { pages: ReturnType<typeof createTagPages>; labels: readonly string[]; onPick: (tag: string) => void }) {
  const t = useBrowserMessages();
  return (
    <Show when={props.pages.paging.pages().length} fallback={<props.pages.FirstPage />}>
      <Show
        when={props.labels.length || props.pages.paging.hasMore()}
        fallback={<Empty text={t().noTags} illustration={<Illustration name="search" />} />}
      >
        <VirtualList label={t().tags} items={props.labels} rowKey={tagKey} paging={props.pages.paging}>
          {(label) => <Row icon="tag" lines={[label]} onOpen={() => props.onPick(label)} />}
        </VirtualList>
      </Show>
    </Show>
  );
}

type Change = { tag: string; attached: boolean };

export function FileTags(props: {
  baseId: string;
  id: string;
  tags: readonly string[];
  write: boolean;
  onNavigate: (event: LinkNavigateEvent) => Promise<void>;
  onRefresh: () => void;
}) {
  const t = useBrowserMessages();
  const [find, setFind] = createSignal("");
  const [editing, setEditing] = createSignal(false);
  const [confirmed, setConfirmed] = createSignal<{ source: readonly string[]; tags: readonly string[] }>();
  // Read the inspector’s reactive permission under the component owner, including for later key presses.
  const writable = createMemo(() => props.write);
  const current = createMemo(() => {
    const saved = confirmed();
    return saved && saved.source === props.tags ? saved.tags : props.tags;
  });
  const [failed, setFailed] = createSignal<Change>();
  const [invalid, setInvalid] = createSignal(false);
  const [denied, setDenied] = createSignal(false);
  let container: HTMLDivElement | undefined;
  const field = () => container?.querySelector<HTMLInputElement>('input:not([type="hidden"])');
  const focus = () =>
    queueMicrotask(() => (field() ?? container?.querySelector<HTMLButtonElement>("button:last-child"))?.focus({ preventScroll: true }));
  const command = mutation.create({
    abortOnCleanup: true,
    mutation: async (change: Change, { abortSignal }) => {
      const response = await apiClient.entries[":id"].tags.$post(
        { param: { id: props.id }, json: change },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) {
        if ([403, 404, 401].includes(response.status)) return null;
        return apiFailure(response, t().tagSaveFailed);
      }
      return response.json();
    },
    onSuccess: (result) => {
      if (result === null) {
        setDenied(true);
        props.onRefresh();
      } else setConfirmed({ source: props.tags, tags: result.tags });
    },
  });
  const pending = () => command.loading() || command.status() === "pending";
  const save = async (change: Change) => {
    if (pending() || !writable() || denied()) return;
    const restoreFocus = container?.contains(document.activeElement);
    setFailed(undefined);
    const outcome = await command.mutate(change);
    if (outcome === "error") setFailed(change);
    if (restoreFocus && container?.isConnected && document.activeElement === document.body) focus();
  };
  const update = (values: string[]) => {
    if (pending()) return;
    const before = current();
    const added = values.find((tag) => !before.includes(tag));
    const removed = before.find((tag) => !values.includes(tag));
    setInvalid(false);
    if (added) {
      const label = tagLabel(added);
      if (!label || label.length > ENTRY_TAG_LENGTH || /\p{Cc}/u.test(added)) return setInvalid(true);
      if (!before.some((tag) => tagKey(tag) === tagKey(label))) void save({ tag: label, attached: true });
    } else if (removed) void save({ tag: removed, attached: false });
  };
  const Editor = () => {
    const pages = createTagPages(props.baseId, () => editing() && writable() && !denied());
    const [browse, setBrowse] = createSignal(false);
    const suggestions = createMemo(() => pages.suggestions().filter((tag) => !current().some((value) => tagKey(tag) === tagKey(value))));
    return (
      <>
        <TagsInput
          value={current()}
          onChange={update}
          onDone={() => {
            setEditing(false);
            setFailed(undefined);
            setInvalid(false);
            focus();
          }}
          suggestions={suggestions().slice(0, ENTRY_TAG_LIMIT)}
          max={ENTRY_TAG_LIMIT}
          label={t().tags}
          placeholder={t().tagAdd}
          disabled={pending()}
        />
        <Show when={invalid()}>
          <span role="alert">{t().tagInvalid(ENTRY_TAG_LENGTH)}</span>
        </Show>
        <Show when={failed()}>
          {(change) => <Failed quiet text={t().tagSaveFailedFor(change().tag)} onRetry={() => void save(change())} />}
        </Show>
        <pages.FirstPage />
        <Show when={current().length < ENTRY_TAG_LIMIT && (pages.paging.hasMore() || suggestions().length > ENTRY_TAG_LIMIT || browse())}>
          <Button variant="text" disabled={pending()} onClick={() => setBrowse(true)}>
            {t().allTags}
          </Button>
          <Dialog open={browse()} onOpenChange={setBrowse} title={t().allTags} foot={null}>
            <TagOptions
              pages={pages}
              labels={suggestions()}
              onPick={(tag) => {
                setBrowse(false);
                update([...current(), tag]);
              }}
            />
          </Dialog>
        </Show>
      </>
    );
  };
  return (
    <Show when={!denied() && (current().length > 0 || writable())}>
      <div ref={container} data-file-tags="" aria-busy={pending()}>
        {/* The workspace makes everything outside this detail inert on a phone. */}
        <Show when={find()} keyed>
          {(tag) => <TagSearch baseId={props.baseId} initial={tag} onNavigate={props.onNavigate} onClose={() => setFind("")} />}
        </Show>
        <Show
          when={editing() && writable()}
          fallback={
            <Inline wrap>
              <For each={current()}>{(label) => <Chip onClick={() => setFind(label)}>{label}</Chip>}</For>
              <Show when={writable()}>
                {/* Alone, its sign stands on the edge of the column; behind the tags it is one more sign in the row. */}
                <Button
                  variant="ghost"
                  flush={!current().length}
                  icon={current().length ? "pencil" : "tag-plus"}
                  label={current().length ? t().tagEdit : t().tagAdd}
                  onClick={() => {
                    setEditing(true);
                    focus();
                  }}
                >
                  {current().length ? undefined : t().tagAdd}
                </Button>
              </Show>
            </Inline>
          }
        >
          <Editor />
        </Show>
      </div>
    </Show>
  );
}

export function TagSearch(props: {
  baseId: string;
  initial: string;
  onClose: () => void;
  onNavigate: (event: LinkNavigateEvent) => Promise<void>;
}) {
  const t = useBrowserMessages();
  const locale = useLocale();
  const [text, setText] = createSignal(props.initial);
  const [submitted, setSubmitted] = createSignal(props.initial);
  const submit = (value: string) => {
    const label = tagLabel(value);
    setText(label);
    setSubmitted(label);
  };
  const Suggestions = () => {
    const pages = createTagPages(props.baseId, () => !submitted());
    const filtered = createMemo(() => pages.suggestions().filter((tag) => tagKey(tag).includes(tagKey(text()))));
    return <TagOptions pages={pages} labels={filtered()} onPick={submit} />;
  };
  const Results = (result: { tag: string }) => {
    const pages = createTagPages(props.baseId, () => submitted() === result.tag, result.tag);
    return (
      <>
        <pages.FirstPage />
        <Show when={pages.results().length || pages.paging.hasMore()}>
          <VirtualList
            label={t().tagResults(result.tag)}
            items={pages.results()}
            lines={2}
            rowKey={({ base, entry }) => entry.resourceId ?? JSON.stringify([base.id, entry.path])}
            paging={pages.paging}
          >
            {({ base, entry }) => (
              <Row
                icon={entry.directory ? "folder" : "file"}
                lines={[entry.name, [baseLabel(base, t(), locale()), ...entry.path.split("/").slice(0, -1)].join(" / ")]}
                href={
                  entry.directory
                    ? filesUrl(base.id, entry.path)
                    : filesUrl(base.id, entry.path.split("/").slice(0, -1).join("/"), null, entry.path)
                }
                onNavigate={async (event) => {
                  await props.onNavigate(event);
                  props.onClose();
                }}
              />
            )}
          </VirtualList>
        </Show>
        <Show when={pages.paging.pages().length && !pages.paging.hasMore() && !pages.results().length}>
          <Empty text={t().tagNotFound(result.tag)} illustration={<Illustration name="search" />} />
        </Show>
      </>
    );
  };
  return (
    <Dialog
      open
      title={t().tagSearch}
      foot={null}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          submit(text());
        }}
      >
        <Input
          type="search"
          label={t().tagSearch}
          placeholder={t().tagSearch}
          maxLength={ENTRY_TAG_LENGTH}
          value={text()}
          onInput={(value) => {
            setText(value);
            setSubmitted("");
          }}
        />
      </form>
      <Show when={submitted()} keyed fallback={<Suggestions />}>
        {(tag) => <Results tag={tag} />}
      </Show>
    </Dialog>
  );
}
