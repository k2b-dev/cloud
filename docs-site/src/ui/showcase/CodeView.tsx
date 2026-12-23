import { Button } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js";

const token =
  /("(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`)|\b(import|from|export|default|function|return|const|type|as)\b|(<\/?[A-Z][\w.]*|<\/?>)|(\b[a-z]\w*)(?==[{"])|(\b\d+(?:\.\d+)?\b)/g;
const kinds = ["string", "word", "tag", "attribute", "number"];

const paint = (line: string) => {
  const parts: { kind?: string; text: string }[] = [];
  let at = 0;
  for (const match of line.matchAll(token)) {
    if (match.index > at) parts.push({ text: line.slice(at, match.index) });
    parts.push({ kind: kinds[match.slice(1).findIndex((group) => group !== undefined)], text: match[0] });
    at = match.index + match[0].length;
  }
  if (at < line.length) parts.push({ text: line.slice(at) });
  return parts;
};

const SHOWN = 18;

/** The code of the example. A line an option changed lights up; `run` says when a new variant starts without that. */
export function CodeView(props: { code: string; run: number }) {
  const [all, setAll] = createSignal(false);
  const [copied, setCopied] = createSignal(false);
  let before = { run: props.run, lines: props.code.split("\n") };
  const lines = createMemo(() => {
    const next = props.code.split("\n");
    const old = before.run === props.run ? new Set(before.lines) : undefined;
    before = { run: props.run, lines: next };
    return next.map((text) => ({ text, fresh: old ? !old.has(text) : false }));
  });
  createEffect(
    on(
      () => props.run,
      () => setAll(false),
      { defer: true },
    ),
  );
  const long = () => lines().length > SHOWN + 5;
  const cut = () => long() && !all();
  const words = () => (copied() ? "Copied" : "Copy the code");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(props.code);
    } catch {
      return;
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };
  return (
    <section class="ui-demo__code" aria-label="Code">
      <div class="k2-ui ui-demo__copy">
        <Button variant="ghost" icon={copied() ? "check" : "copy"} label={words()} title={words()} onClick={copy} />
      </div>
      <pre tabindex="0" data-cut={cut() ? "" : undefined}>
        <For each={cut() ? lines().slice(0, SHOWN) : lines()}>
          {(line) => (
            <code data-fresh={line.fresh ? "" : undefined}>
              <For each={paint(line.text)}>{(part) => <span data-token={part.kind}>{part.text}</span>}</For>
              {"\n"}
            </code>
          )}
        </For>
      </pre>
      <Show when={long()}>
        <button type="button" class="ui-demo__more" onClick={() => setAll(!all())}>
          {all() ? "Show less" : `Show all ${lines().length} lines`}
        </button>
      </Show>
    </section>
  );
}
