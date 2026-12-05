import { highlight } from "@k2b/stdlib";
import { Button, Menu, type MenuEntry, useToast } from "@k2b/ui/v2";
import { createSignal, For, onCleanup, Show } from "solid-js";
import { invokeCapabilityWithDataSchema } from "../../../capabilities/client";
import { CodeVersions } from "../CodeVersions";
import type { CodePageData, CodePageInvoke, CodePageReady } from "../data";
import { withQuery } from "../page-kit";
import {
  type CodeSourceTabInitial,
  type CodeSourceTabReady,
  type CodeSourceTabSelection,
  loadSourceTabInitial,
  loadSourceTabView,
} from "../source-tab-load";
import type { CodeProjectText } from "./CodeProject";
import { copyText, Empty } from "./parts";

/** The browser asks Core with the person's own session, like the rest of the page. */
const browserInvoke: CodePageInvoke = (invocation, schema) => invokeCapabilityWithDataSchema(invocation, schema);
const ACTIVE = "active";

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
 * Files (mockup `files()`): the tree on the left, one file on the right, read only with colours, the version that
 * is on or a comparison with an earlier one. File and comparison live in the address (`?file=`, `?compare=`); the
 * browser reads a new choice itself, so the head and the tree stay. The version switcher in the file's bar also leads
 * to all versions (`?tab=versions`): their history, what changed, approval and switching on, under the same bar.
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
 * All versions under the files' bar: the switcher names them and leads back to the running version's files. Readers,
 * who see no files, get the versions alone.
 */
function AllVersions(props: { data: CodePageData; state: CodePageReady; text: CodeProjectText; onActivate: () => void }) {
  const v = props.text.v;
  const editor = () => props.state.permission === "editor";
  return (
    <div class="cp-fileview cp-versions">
      <Show when={editor()}>
        <div class="cp-fbar">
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
        </div>
      </Show>
      <div class="cp-legacy">
        <CodeVersions data={props.data} state={props.state} text={props.text} onActivate={props.onActivate} />
      </div>
    </div>
  );
}

function Files(props: { data: CodePageData; state: CodePageReady; text: CodeProjectText }) {
  const v = props.text.v;
  const toast = useToast();
  const [view, setView] = createSignal<CodeSourceTabInitial | null>(props.state.sourceTab ?? null);
  const [pending, setPending] = createSignal(false);
  let request = 0;
  onCleanup(() => request++);
  const ready = (): CodeSourceTabReady | null => {
    const current = view();
    return current?.state === "ready" ? current : null;
  };
  const href = (selection: CodeSourceTabSelection) => {
    const url = new URL(props.data.href, "https://cloud.invalid");
    url.searchParams.set("tab", "code");
    if (selection.file) url.searchParams.set("file", selection.file);
    if (selection.compare) url.searchParams.set("compare", selection.compare);
    return `${url.pathname}${url.search}`;
  };
  const show = async (selection: CodeSourceTabSelection) => {
    const token = ++request;
    setPending(true);
    window.history.replaceState(window.history.state, "", href(selection));
    const result = await loadSourceTabView(browserInvoke, props.state.code.id, selection).catch(() => ({ state: "error" }) as const);
    if (token !== request) return;
    setPending(false);
    if (result.state === "ready")
      window.history.replaceState(window.history.state, "", href({ file: result.file, compare: result.compare }));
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
    return compared === null ? v().versionActive({ version: current.enabled.number }) : v().compareWith({ version: compared });
  };
  const files = () => {
    const current = ready();
    if (!current) return [];
    // A comparison may name a file that only the earlier version has.
    const listed = new Set(current.enabled.files);
    if (current.diff?.kind === "rows") for (const file of current.diff.files) listed.add(file.path);
    return [...listed];
  };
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
        />
      }
    >
      <Show
        when={ready()}
        fallback={
          // Without a running version the versions are what there is to see: a waiting one, its history.
          <div class="cp-fileview cp-versions">
            <div class="cp-fbar">
              <Button variant="secondary" icon="history" href={withQuery(props.data.href, { tab: "versions" })}>
                {v().versionsAll}
              </Button>
            </div>
            <Empty icon="code" title={v().filesNone} text={null} />
          </div>
        }
      >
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
                      href={href({ file: entry.path, compare: current().compare })}
                      style={{ "padding-left": `${8 + entry.depth * 18}px` }}
                      aria-current={entry.path === current().file ? "page" : undefined}
                      onClick={(event) => {
                        if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
                        event.preventDefault();
                        void show({ file: entry.path, compare: current().compare });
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
                      choice: current().compare ?? ACTIVE,
                      onChoose: (value) =>
                        void show({
                          file: current().file,
                          compare: value === ACTIVE ? null : value,
                        }),
                      items: [
                        { label: v().versionActive({ version: current().enabled.number }), value: ACTIVE },
                        ...current().versions.map((version) => ({
                          label: v().compareWith({ version: version.number }),
                          value: version.versionId,
                        })),
                      ],
                    },
                    allVersionsEntry(props.data, props.text, false),
                  ]}
                >
                  {versionLabel()}
                </Menu>
                <span class="cp-path cp-hide-phone">
                  <b>{current().file}</b>
                </span>
                <span class="cp-sp" />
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
