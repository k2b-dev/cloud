import { query } from "@k2b/stdlib/solid";
import { prompts, toast, useLocale } from "@k2b/ui";
import { Button, Chip, Digest, Failed, Loading, VisuallyHidden } from "@k2b/ui/v2";
import { createMemo, createSignal, For, Show } from "solid-js";
import type { ActivityEntry, ShareAccessPeriod } from "../activity-contracts";
import type { MarkedEntry, ShareView } from "../contracts";
import {
  actorOf,
  actorParts,
  type ChainHop,
  fill,
  formatDate,
  formatTime,
  formatWhen,
  type HistoryActions,
  type HistoryEnvironment,
  type HistoryRowModel,
  hopSentence,
  isDirectory,
  type MetaPart,
  metaParts,
  noteSentence,
  type Part,
  plain,
  type RestoreOutcome,
  type RowAction,
  rowAction,
  runDestination,
  runSentence,
  type SentenceContext,
  sentence,
  subjectName,
  viaLabel,
} from "./history-actions";
import { type HistoryMessages, useHistoryMessages } from "./history-messages";
import { HistoryStatus, MetaLine, Sentence } from "./history-text";
import { filesUrl } from "./urls";

/**
 * Restores a trashed item to its old place. When something with the same name is there by now, asks for a new name
 * and tries again; cancelling leaves the item in the trash.
 */
export async function restoreFromTrash(
  entry: ActivityEntry,
  restore: (entry: ActivityEntry, options?: { name: string }) => Promise<RestoreOutcome>,
  h: HistoryMessages,
): Promise<void> {
  const name = subjectName(entry) ?? "";
  let outcome = await restore(entry);
  while (outcome.status === "name_conflict") {
    const values = await prompts.form({
      title: h.conflictTitle,
      icon: "ti ti-arrow-back-up",
      confirmText: h.restoreItem,
      fields: {
        name: {
          type: "text",
          label: h.newName,
          description: h.conflictText,
          default: `${name} ${h.restoredCopy}`,
          required: true,
          maxLength: 255,
        },
      },
    });
    if (!values) return;
    outcome = await restore(entry, { name: String(values.name) });
  }
  toast.success(h.restored.replace("{name}", name));
}

/** Runs one row action, keeps the row's button busy, and leaves a visible error beside the row on failure. */
export function useRowAction(onChanged?: () => void) {
  const h = useHistoryMessages();
  const [pending, setPending] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const run = async (action: RowAction) => {
    if (pending()) return;
    setPending(true);
    setError(null);
    try {
      await action.run();
      onChanged?.();
    } catch (caught) {
      setError(caught instanceof Error && caught.message ? caught.message : h().actionFailed);
    } finally {
      setPending(false);
    }
  };
  return { pending, error, run };
}

export type HistoryRowProps = {
  connected?: boolean;
  row: HistoryRowModel;
  env: HistoryEnvironment;
  actions?: HistoryActions;
  context: SentenceContext;
  /** Rows under a day heading show the time alone. */
  dated: boolean;
  /** Compact event sentences name the object first. */
  variant: "list" | "detail" | "compact";
  /** Names and folders of current sides become links, and vanished items say so; only for the viewer's own reader. */
  links?: boolean;
  /** The previous line names the same actor, so this compact row leaves the name out. */
  repeat?: boolean;
  /**
   * Compact rows only. `all` names the actor before the change; `me` is the reader's own activity
   * and shows no actor at all.
   */
  mode?: "me" | "all";
  /** `short`: a line inside a run whose line names the destination, so a rename shows only its names. */
  member?: "short";
  directory?: boolean;
  /** Replaces the sentence or meta for rows that describe a state instead of a change. */
  sentence?: readonly Part[];
  meta?: readonly MetaPart[];
  action?: RowAction | null;
  others?: number;
  /** A virtual window can unmount an expanded batch and later bring it back. */
  expanded?: boolean;
  onToggle?: (expanded: boolean) => void;
  onChanged?: () => void;
};

/** One activity row: who, one sentence, quiet facts, at most one action, and the visible members of a batch. */
export function HistoryRow(props: HistoryRowProps) {
  const h = useHistoryMessages();
  const locale = useLocale();
  const versions = query.create({
    source: () => props.row.lead,
    enabled: () =>
      !!props.actions?.loadVersion &&
      !props.actions.version &&
      props.row.lead.state === "done" &&
      (props.row.lead.action === "file.overwrite" || props.row.lead.action === "file.edit"),
    load: async (entry, { abortSignal }) => ({ entry, value: await props.actions!.loadVersion!(entry, abortSignal) }),
  });
  const version = () => (versions.data()?.entry === props.row.lead ? versions.data()?.value : null);
  const actions = createMemo<HistoryActions | undefined>(() =>
    props.actions?.version
      ? props.actions
      : {
          ...props.actions,
          version: () => version() ?? null,
          onRestoreVersion: async () => {
            const restore = version()?.restore;
            if (!restore) throw new Error(h().actionFailed);
            await restore();
          },
        },
  );
  const actor = createMemo(() => actorOf(props.row.lead, h(), props.env));
  const compact = () => props.variant === "compact";
  // Compact rows read in note style, the item first; an action without a note form keeps its full sentence.
  const note = createMemo(() =>
    compact() && !props.sentence ? noteSentence(props.row, h(), props.env, { links: props.links, short: props.member === "short" }) : null,
  );
  const parts = createMemo(
    () =>
      props.sentence ??
      note() ??
      sentence(props.row, h(), props.env, {
        context: props.context,
        directory: props.directory,
        links: props.links,
      }),
  );
  const showsActor = () => props.mode !== "me" && !props.repeat && !!note();
  const meta = createMemo(
    () =>
      props.meta ??
      metaParts(props.row, h(), locale(), props.env, {
        context: props.context,
        dated: props.dated,
        actions: actions(),
        others: props.others,
      }),
  );
  const action = createMemo(() => {
    const chosen = props.action !== undefined ? props.action : rowAction(props.row, h(), actions() ?? {}, { links: props.links });
    const trashed = chosen?.restoresTrash;
    const restore = props.actions?.onRestoreTrash;
    return trashed && restore ? { ...chosen, run: () => restoreFromTrash(trashed, restore, h()) } : chosen;
  });
  const runner = useRowAction(() => props.onChanged?.());
  const members = () => (props.row.kind === "batch" || props.row.kind === "looks" ? props.row.entries : []);
  const status = () => meta().find((part) => part.kind === "status");
  const facts = createMemo(() => meta().filter((part) => part.kind !== "via" && part.kind !== "time" && part.kind !== "status"));
  const at = () => meta().find((part) => part.kind === "time");
  const via = () => meta().find((part) => part.kind === "via");
  return (
    <Digest.Event
      timeline
      connected={props.connected}
      entry={{
        id: props.row.key,
        person: showsActor() && actor().kind === "person" ? { name: actor().label } : undefined,
        icon: historyIcon(props.row.lead),
        tone:
          props.row.lead.state === "failed"
            ? "bad"
            : props.row.lead.state === "unclear" || props.row.lead.actor.kind === "observed"
              ? "warn"
              : undefined,
        actor: showsActor() ? plain(actorParts(actor(), h())) : undefined,
        text: (
          <>
            <Sentence parts={parts()} compact={compact()} onNavigate={props.env.onNavigate} />
            {/* how it stands follows the sentence, so an upload under way is one line like every other row */}
            <Show when={status()}>{(state) => <HistoryStatus status={state()} />}</Show>
          </>
        ),
        at: at()?.iso,
        time: at()?.text ?? "",
        tag: <Show when={via()}>{(source) => <Chip yours>{source().text}</Chip>}</Show>,
        count: members().length || undefined,
        get open() {
          return props.expanded;
        },
        onOpenChange: props.onToggle,
        description:
          facts().length || versions.loading() || versions.error() || runner.error() ? (
            <HistoryFacts
              parts={facts()}
              loading={versions.loading()}
              error={versions.error()}
              onRetry={() => void versions.refresh()}
              actionError={runner.error()}
            />
          ) : undefined,
        detail: members().length
          ? () => (
              <Digest
                timeline
                label={plain(parts())}
                activity={members().map((entry) => ({
                  id: entry.id,
                  icon: isDirectory(entry) ? "folder" : "file",
                  // the row above names the storage; its own name there is the account's identifier
                  text: props.row.kind === "looks" ? h().whatAdminRead : <strong>{subjectName(entry)}</strong>,
                  at: entry.time,
                  time: formatTime(entry.time, locale(), props.env),
                }))}
              />
            )
          : undefined,
        end: action() ? (
          <Button
            variant="secondary"
            icon={action()!.icon.replace(/^ti ti-/, "")}
            busy={runner.pending()}
            onClick={() => {
              const current = action();
              if (current) void runner.run(current);
            }}
          >
            {action()!.label}
          </Button>
        ) : undefined,
      }}
    />
  );
}

/** File history owns permissions, links and status text. Digest owns every row and disclosure. */
function HistoryFacts(props: {
  parts: readonly MetaPart[];
  loading: boolean;
  error: unknown;
  onRetry: () => void;
  actionError: string | null;
}) {
  const h = useHistoryMessages();
  return (
    <>
      <Show when={props.parts.length}>
        <MetaLine parts={props.parts} />
      </Show>
      <Show when={props.loading}>
        <VisuallyHidden>
          <span role="status">{h().loading}</span>
        </VisuallyHidden>
      </Show>
      <Show when={props.error}>
        <Failed text={props.error instanceof Error ? props.error.message : h().historyFailed} onRetry={props.onRetry} />
      </Show>
      <Show when={props.actionError}>{(message) => <p role="alert">{message()}</p>}</Show>
    </>
  );
}

function historyIcon(entry: ActivityEntry) {
  switch (entry.action) {
    case "folder.create":
      return "folder";
    case "file.create":
      return "file-plus";
    case "file.upload":
      return "upload";
    case "file.overwrite":
    case "file.edit":
    case "item.rename":
      return "pencil";
    case "item.move":
      return "arrow-move-right";
    case "item.copy":
      return "copy";
    case "item.trash":
    case "item.purge":
      return "trash";
    case "item.restore":
    case "version.restore":
      return "restore";
    case "share.create":
      return "link";
    case "share.revoke":
      return "link-off";
    case "item.missing":
      return "file-off";
    case "item.differs":
      return "file-diff";
    default:
      return isDirectory(entry) ? "folder" : "file";
  }
}

export type HistoryRunRowProps = {
  connected?: boolean;
  rows: readonly HistoryRowModel[];
  env: HistoryEnvironment;
  actions?: HistoryActions;
  links?: boolean;
  repeat?: boolean;
  mode?: "me" | "all";
  expanded: boolean;
  onToggle: (expanded: boolean) => void;
  onChanged?: () => void;
};

/**
 * Many changes of one person at one time as one line that opens them. The toggle keeps its place and size; its
 * rows follow below it, so opening moves nothing above. Grouping is presentation only.
 */
export function HistoryRunRow(props: HistoryRunRowProps) {
  const h = useHistoryMessages();
  const locale = useLocale();
  const lead = () => props.rows[0]!.lead;
  const actor = createMemo(() => (props.mode !== "me" && !props.repeat ? actorOf(lead(), h(), props.env) : undefined));
  const via = () => viaLabel(lead(), h(), props.env);
  const short = () => (runDestination(props.rows, props.env) ? ("short" as const) : undefined);
  const keyed = createMemo(() => new Map(props.rows.map((row) => [row.key, row])));
  return (
    <Digest.Event
      timeline
      connected={props.connected}
      entry={{
        icon: historyIcon(lead()),
        person: actor()?.kind === "person" ? { name: actor()!.label } : undefined,
        actor: actor() ? plain(actorParts(actor()!, h())) : undefined,
        text: <Sentence parts={runSentence(props.rows, h(), props.env, locale())} compact />,
        count: props.rows.length,
        tag: <Show when={via()}>{(source) => <Chip yours>{source()}</Chip>}</Show>,
        at: lead().time,
        time: formatTime(lead().time, locale(), props.env),
        get open() {
          return props.expanded;
        },
        onOpenChange: props.onToggle,
        detail: () => (
          <Digest label={plain(runSentence(props.rows, h(), props.env, locale()))}>
            <For each={[...keyed().keys()]}>
              {(key) => (
                <HistoryRow
                  row={keyed().get(key)!}
                  env={props.env}
                  actions={props.actions}
                  context="activity"
                  dated
                  variant="compact"
                  mode={props.mode}
                  links={props.links}
                  repeat
                  member={short()}
                  onChanged={props.onChanged}
                />
              )}
            </For>
          </Digest>
        ),
      }}
    />
  );
}

/**
 * A file the person opened, in their own activity only. The recent list resolves each pointer against current access
 * on every read, so its name and folders lead there directly.
 */
export function OpenedRow(props: {
  connected?: boolean;
  item: MarkedEntry;
  env: HistoryEnvironment;
  bases: readonly { id: string; label: string }[];
  /** `relative` for a list without day headings: "yesterday" or a date instead of the time. */
  when?: "time" | "relative";
}) {
  const h = useHistoryMessages();
  const locale = useLocale();
  const parts = createMemo<Part[]>(() => {
    const { base, entry } = props.item;
    const folders = entry.path.split("/").filter(Boolean).slice(0, -1);
    const href = entry.directory ? filesUrl(base.id, entry.path) : filesUrl(base.id, folders.join("/"), null, entry.path);
    const label = props.bases.find((candidate) => candidate.id === base.id)?.label ?? base.name;
    const segments = [label, ...folders];
    return fill(h().memberOpened, {
      object: [{ kind: "name", text: entry.name, href }],
      at: [{ kind: "place", segments, hrefs: segments.map((_, index) => filesUrl(base.id, folders.slice(0, index).join("/"))) }],
    });
  });
  // Under a day heading the time alone; in a list without headings the same "Today, 14:32" as the change rows.
  const time = () =>
    props.when === "relative"
      ? formatWhen(props.item.markedAt, locale(), h(), props.env)
      : formatTime(props.item.markedAt, locale(), props.env);
  return (
    <Digest.Event
      timeline
      connected={props.connected}
      entry={{
        icon: props.item.entry.directory ? "folder" : "file",
        text: <Sentence parts={parts()} compact onNavigate={props.env.onNavigate} />,
        at: props.item.markedAt,
        time: time(),
      }}
    />
  );
}

export function SkeletonRows(props: { count: number }) {
  return <Loading rows={props.count} lines={2} lead="timeline" />;
}

export function MoveRow(props: { hop: ChainHop; env: HistoryEnvironment }) {
  const h = useHistoryMessages();
  const locale = useLocale();
  return (
    <Digest.Event
      timeline
      entry={{
        icon: "arrow-move-right",
        text: <Sentence parts={hopSentence(props.hop, h(), props.env)} />,
        at: props.hop.time,
        time: formatWhen(props.hop.time, locale(), h(), props.env),
      }}
    />
  );
}

function periodLabel(period: ShareAccessPeriod, h: HistoryMessages, locale: string, env: HistoryEnvironment) {
  const date = formatDate(period.date, locale, env);
  if (period.granularity === "day") return h.periodDay.replace("{date}", date);
  const end = new Date(Date.parse(period.date) + 3_600_000).toISOString();
  return h.periodHour
    .replace("{date}", date)
    .replace("{from}", formatTime(period.date, locale, env))
    .replace("{to}", formatTime(end, locale, env));
}

/**
 * One access period of a public link as a history row: the link avatar, what visitors did, the bucket's time range and
 * the link. Counts and shortened networks only; a network is never a person, and the row has no action.
 */
export function AccessRow(props: { share: ShareView; period: ShareAccessPeriod; env: HistoryEnvironment }) {
  const h = useHistoryMessages();
  const locale = useLocale();
  const text = () => {
    const period = props.period;
    if (period.pages > 0) {
      const count = period.pageNetworks;
      return count === null ? h().accessPages(period.pages) : h().accessPagesNetworks({ pages: period.pages, networks: count });
    }
    if (period.downloads > 0) return h().accessDownloads(period.downloads);
    return h().accessPasswords(period.passwordFailed);
  };
  const meta = (): MetaPart[] => {
    const period = props.period;
    const parts: MetaPart[] = [
      { kind: "time", iso: period.date, text: periodLabel(period, h(), locale(), props.env) },
      { kind: "text", text: props.share.title ? h().linkNamed.replace("{title}", props.share.title) : h().publicLink },
    ];
    if (period.pages > 0 && period.downloads > 0) parts.push({ kind: "text", text: h().periodDownloads(period.downloads) });
    if ((period.pages > 0 || period.downloads > 0) && period.passwordFailed > 0)
      parts.push({ kind: "text", text: h().periodPasswords(period.passwordFailed) });
    return parts;
  };
  return (
    <Digest.Event
      timeline
      entry={{
        icon: "link",
        text: text(),
        description: <MetaLine parts={meta().filter((part) => part.kind !== "time")} />,
        time: periodLabel(props.period, h(), locale(), props.env),
        at: props.period.date,
      }}
    />
  );
}
