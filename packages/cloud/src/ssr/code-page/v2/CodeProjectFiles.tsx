import { highlight } from "@k2b/stdlib";
import { mutation } from "@k2b/stdlib/solid";
import { Button, Menu, type MenuChoiceItem, type MenuEntry, useToast } from "@k2b/ui/v2";
import { createSignal, For, onCleanup, Show } from "solid-js";
import { invokeCapabilityWithDataSchema } from "../../../capabilities/client";
import type { CodePageData, CodePageInvoke, CodePageReady, CodePageVersion } from "../data";
import { versionStatus, withQuery } from "../page-kit";
import {
  type CodeSourceTabInitial,
  type CodeSourceTabReady,
  type CodeSourceTabSelection,
  loadSourceTabInitial,
  loadSourceTabView,
  readVersionFiles,
} from "../source-tab-load";
import type { CodeProjectText } from "./CodeProject";
import { CodeProjectVersions } from "./CodeProjectVersions";
import { copyText, Empty } from "./parts";

/** The browser asks Core with the person's own session, like the rest of the page. */
const browserInvoke: CodePageInvoke = (invocation, schema) => invokeCapabilityWithDataSchema(invocation, schema);

/** A version in the switcher, with its number for the order. */
type Choice = { id: string; number: number; entry: MenuChoiceItem };

type TreeEntry = { kind: "folder"; name: string; depth: number } | { kind: "file"; path: string; name: string; depth: number };

/** The files as a tree: each folder once before its files, files in the order the version lists them. */
export const fileTree = (paths: readonly string[]): TreeEntry[] => {
  const entries: TreeEntry[] = [];
  const seen = new Set<string>();
  const sorted = [...paths].sort((a, b) => {
    const da = a.split("/").length;
    const db = b.split("/").length;
    // Files at the top level first, then each folder with its files, as a repository shows them.
    if ((da === 1) !== (db === 1)) return da === 1 ? -1 : 1;
    return a.localeCompare(b);
  });
  for (const path of sorted) {
    const parts = path.split("/");
    for (let depth = 0; depth < parts.length - 1; depth++) {
      const folder = parts.slice(0, depth + 1).join("/");
      if (seen.has(folder)) continue;
      seen.add(folder);
      entries.push({ kind: "folder", name: parts[depth]!, depth });
    }
    entries.push({ kind: "file", path, name: parts.at(-1)!, depth: parts.length - 1 });
  }
  return entries;
};

const fileIcon = (name: string) =>
  name.endsWith(".md")
    ? "file-text"
    : name.endsWith(".json")
      ? "braces"
      : name.endsWith(".ts") || name.endsWith(".tsx")
        ? "brand-typescript"
        : "file";

/**
 * Files (mockup `files()`): the tree on the left, one file on the right, read only with colours. The version switcher
 * in the file's bar lists each version with its state, when it ran and who switched it on or made it; choosing one
 * shows that version's files (`?version=`). Beside it, an earlier version can be compared with the version that is on
 * (`?compare=`). File, version and comparison live in the address; the browser reads a new choice itself, so the head
 * and the tree stay. The switcher also leads to all versions (`?tab=versions`): their history, what changed, approval
 * and switching on, under the same bar.
 */
export function CodeProjectFiles(props: {
  data: CodePageData;
  state: CodePageReady;
  text: CodeProjectText;
  /** The address asks for all versions (`?tab=versions`) instead of the files. */
  versions?: boolean;
  onActivate: () => void;
}) {
  return (
    <Show when={props.versions} fallback={<Files data={props.data} state={props.state} text={props.text} />}>
      <AllVersions data={props.data} state={props.state} text={props.text} onActivate={props.onActivate} />
    </Show>
  );
}

/** The switcher's way to all versions, after the file choices. */
const allVersionsEntry = (data: CodePageData, text: CodeProjectText, open: boolean): MenuEntry => ({
  label: text.v().versionsAll,
  icon: "history",
  href: withQuery(data.href, { tab: "versions" }),
  page: open || undefined,
});

/**
 * All versions: the switcher heads the versions' column, names them and leads back to the running version's files.
 * Readers, who see no files, get the versions alone.
 */
function AllVersions(props: { data: CodePageData; state: CodePageReady; text: CodeProjectText; onActivate: () => void }) {
  const v = props.text.v;
  const editor = () => props.state.permission === "editor";
  return (
    <div class="cp-fileview cp-versions">
      <CodeProjectVersions
        data={props.data}
        state={props.state}
        text={props.text}
        onActivate={props.onActivate}
        head={
          editor() ? (
            <Menu
              variant="secondary"
              label={v().versionsAll}
              items={[
                ...(props.state.active
                  ? [
                      {
                        label: v().versionActive({ version: props.state.active.number }),
                        icon: "file-code",
                        href: withQuery(props.data.href, { tab: "code" }),
                      },
                    ]
                  : []),
                allVersionsEntry(props.data, props.text, true),
              ]}
            >
              {v().versionsAll}
            </Menu>
          ) : undefined
        }
      />
    </div>
  );
}

function Files(props: { data: CodePageData; state: CodePageReady; text: CodeProjectText }) {
  const v = props.text.v;
  const toast = useToast();
  const [view, setView] = createSignal<CodeSourceTabInitial | null>(props.state.sourceTab ?? null);
  const [pending, setPending] = createSignal(false);
  // The shown version's files as one archive, read in Core's bounded chunks, as `cld code pull` would write them.
  // Leaving the files ends the reads in flight, starts no further one and downloads nothing.
  const zip = mutation.create({
    abortOnCleanup: true,
    mutation: async (versionId: string, { abortSignal }) => {
      const invoke: CodePageInvoke = (invocation, schema) =>
        invokeCapabilityWithDataSchema(invocation, schema, {
          fetch: (input, init) => globalThis.fetch(input, { ...init, signal: abortSignal }),
        });
      const [read, { downloadAsZip }] = await Promise.all([
        readVersionFiles(invoke, props.state.code.id, versionId, abortSignal),
        import("./code-zip"),
      ]);
      if (abortSignal.aborted) return;
      if (!read) throw new Error("Code version files unavailable");
      await downloadAsZip(
        Object.entries(read.files).map(([filename, source]) => ({ filename, source })),
        `${props.state.code.id}-v${read.number}.zip`,
      );
    },
  });
  let request = 0;
  onCleanup(() => request++);
  const ready = (): CodeSourceTabReady | null => {
    const current = view();
    return current?.state === "ready" ? current : null;
  };
  const href = (selection: CodeSourceTabSelection) => {
    const url = new URL(props.data.href, "https://cloud.invalid");
    url.searchParams.set("tab", "code");
    if (selection.version) url.searchParams.set("version", selection.version);
    if (selection.file) url.searchParams.set("file", selection.file);
    if (selection.compare) url.searchParams.set("compare", selection.compare);
    return `${url.pathname}${url.search}`;
  };
  /** The address of what a view shows: the version that is on needs no `version`. */
  const selectionOf = (current: CodeSourceTabReady): CodeSourceTabSelection => ({
    file: current.file,
    compare: current.compare,
    version: current.shown?.id ?? null,
  });
  const show = async (selection: CodeSourceTabSelection) => {
    const token = ++request;
    setPending(true);
    window.history.replaceState(window.history.state, "", href(selection));
    const result = await loadSourceTabView(browserInvoke, props.state.code.id, selection).catch(() => ({ state: "error" }) as const);
    if (token !== request) return;
    setPending(false);
    if (result.state === "ready") window.history.replaceState(window.history.state, "", href(selectionOf(result)));
    setView(result);
  };
  const retry = async () => {
    const token = ++request;
    setPending(true);
    const result = await loadSourceTabInitial(browserInvoke, props.state.code.id, new URL(window.location.href)).catch(
      () => ({ state: "error" }) as const,
    );
    if (token !== request) return;
    setPending(false);
    setView(result);
  };
  /** The chosen file's rows: its own lines, or in a comparison the difference with added and removed lines. */
  const rows = (): readonly { kind: "same" | "add" | "del"; text: string }[] => {
    const current = ready();
    if (!current) return [];
    const diff = current.diff;
    if (current.compare && diff?.kind === "rows") return diff.files.find((file) => file.path === current.file)?.lines ?? [];
    return (current.lines ?? []).map((text) => ({ kind: "same" as const, text }));
  };
  const comparedNumber = () => ready()?.versions.find((version) => version.versionId === ready()?.compare)?.number ?? null;
  const versionLabel = () => {
    const current = ready();
    if (!current) return "";
    const compared = comparedNumber();
    if (compared !== null) return v().compareWith({ version: compared });
    return current.shown ? v().versionShown({ version: current.shown.number }) : v().versionActive({ version: current.enabled.number });
  };
  /** The earlier version shown or compared, which the bar's comparison button compares with the version that is on. */
  const earlier = () => {
    const current = ready();
    const id = current?.compare ?? current?.shown?.id;
    return current?.versions.some((version) => version.versionId === id) ? id : null;
  };
  /**
   * One entry per listed version, newest first (mockup `.vers .vr`): its state as a dot, when it ran after its name, and
   * who switched it on or made it below. Its state words stand where it never ran or lost its approval.
   */
  const versionEntry = (version: CodePageVersion): MenuChoiceItem => {
    const t = props.text.t();
    const status = versionStatus(version, props.state.active, t);
    const ran = version.ran;
    const since = version.active ? (ran?.from ?? props.state.code.activatedAt ?? null) : null;
    const aside =
      version.status === "revoked"
        ? status.label
        : since
          ? v().activeSince({ date: props.text.day(since) })
          : !version.active && ran?.until
            ? v().ranFromTo({ from: props.text.day(ran.from), until: props.text.day(ran.until) })
            : status.label;
    const by = version.active ? props.state.code.activatedBy?.name : undefined;
    return {
      label: v().versionShown({ version: version.number }),
      value: version.id,
      status:
        status.tone === "ok"
          ? "ok"
          : status.tone === "warn" || status.tone === "ai"
            ? "warn"
            : status.tone === "danger"
              ? "bad"
              : "neutral",
      aside,
      // the running one says who switched it on; another what it changes, or who made it when it says nothing
      description: by
        ? v().switchedOnBy({ name: by })
        : (version.summary ??
          t.versionMeta({
            name: version.createdBy?.name ?? null,
            date: props.text.short(version.createdAt),
            decision: version.decisionLabel,
          })),
    };
  };
  /**
   * The page's versions (Core's newest page) with the version that is on and the one shown always among them, newest
   * first: past a long history of newer versions, or without Core's list, the way back to the running one stays.
   */
  const choices = (current: CodeSourceTabReady): MenuChoiceItem[] => {
    const listed: Choice[] = props.state.versions.map((version) => ({
      id: version.id,
      number: version.number,
      entry: versionEntry(version),
    }));
    const known = new Set(props.state.versions.map((version) => version.id));
    const since = props.state.code.activatedAt;
    const by = props.state.code.activatedBy?.name;
    const running: Choice = {
      id: current.enabled.id,
      number: current.enabled.number,
      entry: {
        label: v().versionShown({ version: current.enabled.number }),
        value: current.enabled.id,
        status: "ok",
        aside: since ? v().activeSince({ date: props.text.day(since) }) : props.text.t().vOn,
        ...(by ? { description: v().switchedOnBy({ name: by }) } : {}),
      },
    };
    const shown: Choice | undefined = current.shown && {
      id: current.shown.id,
      number: current.shown.number,
      entry: { label: v().versionShown({ version: current.shown.number }), value: current.shown.id, status: "neutral" },
    };
    const missing = [running, shown].filter((item): item is Choice => item !== undefined && !known.has(item.id));
    return [...listed, ...missing].sort((a, b) => b.number - a.number).map((item) => item.entry);
  };
  const files = () => {
    const current = ready();
    if (!current) return [];
    // A comparison may name a file that only the earlier version has.
    const listed = new Set((current.shown ?? current.enabled).files);
    if (current.diff?.kind === "rows") for (const file of current.diff.files) listed.add(file.path);
    return [...listed];
  };
  // Where Files shows no file (none running, or loading failed), the way to all versions stands under the message.
  const versions = () => ({ label: v().versionsAll, href: withQuery(props.data.href, { tab: "versions" }), icon: "history" });
  return (
    <Show
      when={view() && view()!.state !== "error"}
      fallback={
        <Empty
          icon="alert-triangle"
          tone="bad"
          title={v().filesFailed}
          text={v().filesFailedHint}
          retry={{ label: v().tryAgain, onClick: () => void retry() }}
          link={versions()}
        />
      }
    >
      <Show when={ready()} fallback={<Empty icon="code" title={v().filesNone} text={null} link={versions()} />}>
        {(current) => (
          <div class="cp-repo">
            <nav class="cp-tree" aria-label={v().filesLabel}>
              <For each={fileTree(files())}>
                {(entry) =>
                  entry.kind === "folder" ? (
                    <span style={{ "padding-left": `${8 + entry.depth * 18}px` }}>
                      <i class="ti ti-folder" aria-hidden="true" />
                      {entry.name}
                    </span>
                  ) : (
                    <a
                      href={href({ ...selectionOf(current()), file: entry.path })}
                      style={{ "padding-left": `${8 + entry.depth * 18}px` }}
                      aria-current={entry.path === current().file ? "page" : undefined}
                      onClick={(event) => {
                        if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
                        event.preventDefault();
                        void show({ ...selectionOf(current()), file: entry.path });
                      }}
                    >
                      <i class={`ti ti-${fileIcon(entry.name)}`} aria-hidden="true" />
                      {entry.name}
                    </a>
                  )
                }
              </For>
            </nav>
            <div class="cp-fileview" aria-busy={pending() ? "true" : undefined}>
              <div class="cp-fbar">
                <Menu
                  variant="secondary"
                  label={versionLabel()}
                  items={[
                    {
                      title: "",
                      // a comparison shows the version that is on, against the earlier one
                      choice: current().compare ? current().enabled.id : (current().shown ?? current().enabled).id,
                      onChoose: (value) =>
                        void show({ file: current().file, compare: null, version: value === current().enabled.id ? null : value }),
                      items: choices(current()),
                    },
                    "separator",
                    allVersionsEntry(props.data, props.text, false),
                  ]}
                >
                  {versionLabel()}
                </Menu>
                <span class="cp-path cp-hide-phone">
                  {props.state.folder ? `${props.state.folder} / ` : ""}
                  <b>{current().file}</b>
                </span>
                <span class="cp-sp" />
                <Show when={earlier()}>
                  {(id) => (
                    <button
                      type="button"
                      class="cp-ib"
                      aria-label={v().compareActive}
                      aria-pressed={current().compare ? "true" : "false"}
                      onClick={() =>
                        void show(
                          current().compare
                            ? { file: current().file, compare: null, version: id() }
                            : { file: current().file, compare: id() },
                        )
                      }
                    >
                      <i class="ti ti-git-compare" aria-hidden="true" />
                    </button>
                  )}
                </Show>
                <button
                  type="button"
                  class="cp-ib"
                  aria-label={v().copyFile}
                  onClick={() =>
                    void copyText(
                      rows()
                        .filter((row) => row.kind !== "del")
                        .map((row) => row.text)
                        .join("\n"),
                      toast,
                      v(),
                    )
                  }
                >
                  <i class="ti ti-copy" aria-hidden="true" />
                </button>
                {/* a download for a computer, as in the mockup; the phone keeps the copy */}
                <Button
                  icon="file-zip"
                  wideOnly
                  mutation={zip}
                  failed={v().zipFailed}
                  action={() => zip.mutate(current().compare ? current().enabled.id : (current().shown ?? current().enabled).id)}
                >
                  {v().asZip}
                </Button>
              </div>
              {/* The one place outside the admin review where source shows; the no-source check skips exactly this region. */}
              <pre class="cp-code" role="region" aria-label={current().file} data-code-source-region="code-tab">
                <For each={rows()}>
                  {(row) => (
                    // The highlighter escapes the text and adds only its own token spans.
                    <div data-kind={row.kind === "same" ? undefined : row.kind}>
                      <span innerHTML={highlight.presets.code(row.text) || " "} />
                    </div>
                  )}
                </For>
              </pre>
            </div>
          </div>
        )}
      </Show>
    </Show>
  );
}
