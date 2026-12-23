import { CloudAvatar } from "@k2b/cloud/account/ui";
import { formatRelative } from "@k2b/cloud/shared";
import { refreshCurrentPath } from "@k2b/ssr/nav";
import type { DateContext } from "@k2b/stdlib";
import { isComposingKey } from "@k2b/stdlib/browser";
import { Discussion, IconButton } from "@k2b/ui";
import { CodeDiff, type CodeDiffFile, type CodeDiffLocation } from "@k2b/ui/code-diff";
import { Empty, Illustration } from "@k2b/ui/v2";
import { type Accessor, createMemo, createSignal, For, Show } from "solid-js";
import type { CodeReviewComment } from "../../../code/review-contracts";
import type { CodeVersionDiffFile } from "../../../code/version-contracts";
import type { CodeReviewMessages } from "./review-messages";

/** Comments of one line, in time order; a reply stays under its line even without its root. */
export type ReviewThread = { key: string; path: string; line: number; entries: CodeReviewComment[]; rootId: string };

export type ReviewCodeProps = {
  view: "code" | "diff";
  files: CodeVersionDiffFile[] | null;
  /** Decided, or its outcome unclear: comments can no longer change. */
  closed: Accessor<boolean>;
  threads: Accessor<ReviewThread[]>;
  opened: Accessor<CodeDiffLocation | null>;
  setOpened: (location: CodeDiffLocation | null) => void;
  post: (path: string, line: number, body: string, parentId?: string) => Promise<boolean>;
  remove: (comment: CodeReviewComment) => void;
  deleteFailed: Accessor<string | null>;
  file: Accessor<string | undefined>;
  mark: Accessor<CodeDiffLocation | undefined>;
  setFile: (path: string) => void;
  viewerId: string;
  dateConfig: DateContext;
  t: Accessor<CodeReviewMessages>;
};

/**
 * The code of one version under review with the comments at their lines, read only.
 *
 * k2b-ui gap: v2 has no code view with highlighting and no line threads yet; this keeps the code field of @k2b/ui
 * (CodeDiff with one tab stop, arrow keys and a comment action per line) and its Discussion threads as the inner
 * component of the review, which the v2 frame places in a Canvas.
 */
export function ReviewCode(props: ReviewCodeProps) {
  const t = () => props.t();
  const when = (iso: string) => formatRelative(iso, props.dateConfig);
  const threadAt = (path: string, line: number) => props.threads().find((thread) => thread.path === path && thread.line === line);
  const entry = (comment: CodeReviewComment, editable: boolean) => {
    const mine = comment.author.id === props.viewerId;
    const name = mine ? t().youCap : (comment.author.name ?? t().unknownAuthor);
    return (
      <Discussion.Item
        author={name}
        avatar={
          <CloudAvatar username={comment.author.name ?? name} userId={comment.author.id} avatarHash={comment.author.avatarHash} size="xs" />
        }
        meta={mine ? undefined : t().cloudAdmin}
        timestamp={<time dateTime={comment.createdAt}>{when(comment.createdAt)}</time>}
        actions={
          editable && mine ? (
            <IconButton label={t().deleteComment} size="sm" variant="ghost" onClick={() => props.remove(comment)}>
              <i class="ti ti-trash" aria-hidden="true" />
            </IconButton>
          ) : undefined
        }
      >
        <p class="core-code-review__comment">{comment.body}</p>
        <Show when={props.deleteFailed() === comment.id}>
          <p class="core-code-review__comment-error" role="alert">
            {t().deleteFailed}
          </p>
        </Show>
      </Discussion.Item>
    );
  };

  /** The thread directly under a line: comments flush, "Reply …" as its last line, writing in place. */
  const LineThread = (line: { path: string; line: number }) => {
    const thread = createMemo(() => threadAt(line.path, line.line));
    const writingHere = () => {
      const open = props.opened();
      return open?.path === line.path && open.line === line.line;
    };
    const editable = () => !props.closed();
    let box: HTMLDivElement | undefined;
    return (
      <div class="core-code-review__thread" ref={box}>
        <Discussion.Thread
          label={t().threadLabel({ path: line.path, n: line.line })}
          placeholder={thread() ? t().replyPlaceholder : t().commentPlaceholder({ n: line.line })}
          hint={t().visibleWithDecision}
          submitLabel={t().commentSubmit}
          cancelLabel={t().commentCancel}
          writing={writingHere() ? true : undefined}
          onWritingChange={(writing) => {
            if (writing) return;
            // Sent or cancelled: the focus goes back to the "+" of this line, also when a new thread closes with it.
            const code = box?.closest('[role="region"]');
            if (writingHere()) props.setOpened(null);
            setTimeout(() => code?.querySelector<HTMLElement>(`[data-action-line="${line.line}"]`)?.focus());
          }}
          onSubmit={editable() ? (message) => props.post(line.path, line.line, message, thread()?.rootId) : undefined}
        >
          <For each={thread()?.entries ?? []}>{(comment) => entry(comment, editable())}</For>
        </Discussion.Thread>
      </div>
    );
  };
  /** Lines that carry a thread now, plus the line whose new thread is open; CodeDiff keeps one element per line. */
  const slotLines = createMemo<CodeDiffLocation[]>(() => {
    const lines = props.threads().map((thread) => ({ path: thread.path, line: thread.line, side: "new" as const }));
    const open = props.opened();
    if (open && !lines.some((line) => line.path === open.path && line.line === open.line))
      lines.push({ path: open.path, line: open.line, side: "new" });
    return lines;
  });
  const files = createMemo<CodeDiffFile[]>(() =>
    props.view === "diff"
      ? (props.files ?? []).map((file) => ({ path: file.path, lines: file.lines }))
      : (props.files ?? [])
          .map((file) => ({
            path: file.path,
            lines: file.lines.filter((line) => line.kind !== "del").map((line) => ({ kind: "add" as const, text: line.text })),
          }))
          .filter((file) => file.lines.length > 0),
  );
  const [query, setQuery] = createSignal("");
  const [offset, setOffset] = createSignal(0);
  // Preserve the original file and line numbers. Filtering individual lines would misplace comments.
  const results = createMemo(() => {
    const needle = query().trim().toLowerCase();
    const lines: CodeDiffLocation[] = [];
    const matching = files().filter((file) => {
      if (!needle) return true;
      const start = lines.length;
      let old = 0,
        current = 0;
      for (const row of file.lines) {
        if (row.kind !== "add") old++;
        if (row.kind !== "del") current++;
        if (row.text.toLowerCase().includes(needle))
          lines.push({ path: file.path, line: row.kind === "del" ? old : current, side: row.kind === "del" ? "old" : "new" });
      }
      return lines.length > start || file.path.toLowerCase().includes(needle);
    });
    return { matching, lines };
  });
  const matches = () => results().matching;
  const hit = () => results().lines[offset()];
  const step = (by: number) => {
    const count = results().lines.length;
    if (count) setOffset((index) => (index + by + count) % count);
  };
  return (
    <div class="core-code-review__field" data-code-source-region="admin-approval">
      <Show when={files().length}>
        <div class="ca-file-search">
          <input
            type="search"
            aria-label={t().searchFile}
            placeholder={t().searchFile}
            value={query()}
            onInput={(e) => {
              setOffset(0);
              setQuery(e.currentTarget.value);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !isComposingKey(e)) {
                e.preventDefault();
                step(e.shiftKey ? -1 : 1);
              }
            }}
          />
          <span aria-live="polite">
            {hit() ? offset() + 1 : matches().length} / {hit() ? results().lines.length : files().length}
          </span>
          <Show when={results().lines.length > 1}>
            <IconButton size="sm" variant="ghost" label={t().previousMatch} onClick={() => step(-1)}>
              <i class="ti ti-chevron-up" aria-hidden="true" />
            </IconButton>
            <IconButton size="sm" variant="ghost" label={t().nextMatch} onClick={() => step(1)}>
              <i class="ti ti-chevron-down" aria-hidden="true" />
            </IconButton>
          </Show>
        </div>
      </Show>
      <Show
        when={!query().trim() || matches().length}
        fallback={
          <div role="status">
            <Empty
              illustration={<Illustration name="search" />}
              text={t().noMatch}
              inlineAction={{ label: t().clearQuery, onClick: () => setQuery("") }}
            />
          </div>
        }
      >
        <CodeDiff
          files={matches()}
          mark={query().trim() ? hit() : props.view === "code" ? props.mark() : undefined}
          file={matches().some((f) => f.path === props.file()) ? props.file() : matches()[0]?.path}
          onFileChange={props.setFile}
          status={props.files ? undefined : "error"}
          errorDescription={t().codeFailed}
          onRetry={() => void refreshCurrentPath()}
          label={t().codeLabel}
          toolbarStart={<i class="ti ti-file-code core-code-review__files-icon" aria-hidden="true" />}
          lineAction={
            props.closed()
              ? undefined
              : {
                  label: (location) => t().commentOnLine({ n: location.line }),
                  onSelect: (location) => {
                    if (threadAt(location.path, location.line)) props.setOpened({ ...location });
                    else props.setOpened({ path: location.path, line: location.line, side: "new" });
                  },
                }
          }
          slotLines={slotLines()}
          lineSlot={(location) => <LineThread path={location.path} line={location.line} />}
        />
      </Show>
      <Show when={!props.closed()}>
        <p class="core-code-review__foot">
          <span class="core-code-review__keys">{t().keysHint}</span>
        </p>
      </Show>
    </div>
  );
}
