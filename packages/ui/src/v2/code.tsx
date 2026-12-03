import { createEffect, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { useUiMessages } from "../intl/messages";
import { announce } from "./announce";
import { Button } from "./button";
import { custom } from "./marks";

export type CodeProps = {
  /**
   * What the code is, such as "Befehl" or "Ausgabe des Tests": the name of the block for assistive technology and of
   * its copy button ("Kopieren: Befehl").
   */
  label: string;
  /** The code: a command or a line of code, or several lines (each on a line of its own), as written. */
  children: string;
  /**
   * The copy button: what it copies and its name, such as the command alone beside its output; the code and `label`
   * by default. `false`: no copy button.
   */
  copy?: false | { text: string; label: string };
  /** A program's output: dark, `rows` lines high, scrolling by pointer and keys. */
  terminal?: { rows: number };
  /**
   * What came of a copy, for the app's own state, such as the help to select the text by hand where copying failed:
   * `true` when the clipboard took the text, `false` when it refused it (no clipboard, no permission). Called once per
   * press of the copy button, when the clipboard has answered; a copy that a later press overtook, or that answers
   * after the block went away, calls nothing. The button itself already shows and says the outcome.
   */
  onCopy?: (copied: boolean) => void;
};

/** How long "Kopiert" stays beside the button. */
const SAID_MS = 2000;

/**
 * A command, a line of code or a program's output in monospace, with a button that copies it. Words break between
 * words only, as a terminal writes them: a path, an address or a flag (`--json`) always stands whole, and a word wider
 * than the line makes the block scroll sideways instead of breaking it, so nothing reads as two words. A line that
 * wraps goes on a little further in, so a wrapped line never looks like a new one. Where it goes on beyond the block's
 * edge (a long word, a terminal's earlier or later lines), that edge fades out. After a copy the button shows a tick
 * (or a warning) for two seconds and is named "Kopiert" (or "Nicht kopiert") as its hint; assistive technology hears
 * it, all in the inherited locale. Nothing floats over the block and nothing moves.
 */
export const Code = (props: CodeProps) => {
  const lines = () => props.children.split("\n");
  const copy = () => (props.copy === false ? undefined : (props.copy ?? { text: props.children, label: props.label }));
  // where the text goes on beyond the block's edge (right, below), the block says so and that edge fades (v2.css)
  let text: HTMLPreElement | undefined;
  const mark = () => {
    if (!text) return;
    const more = `${text.scrollLeft + text.clientWidth < text.scrollWidth - 1 ? "x" : ""}${text.scrollTop + text.clientHeight < text.scrollHeight - 1 ? "y" : ""}`;
    if (more) text.dataset.more = more;
    else delete text.dataset.more;
  };
  onMount(() => {
    const sizes = new ResizeObserver(mark);
    if (text) sizes.observe(text);
    onCleanup(() => sizes.disconnect());
  });
  // a terminal's output grows
  createEffect(() => {
    void props.children;
    queueMicrotask(mark);
  });
  return (
    <div
      class="k2-codeline"
      data-k2-part="Code"
      data-terminal={props.terminal ? "" : undefined}
      style={custom({ "--k2-codeline-rows": props.terminal ? String(props.terminal.rows) : undefined })}
    >
      {/* the block scrolls by keyboard too: a word wider than the line, a terminal's earlier lines */}
      <pre ref={text} class="k2-codeline-text" role="group" aria-label={props.label} tabindex="0" onScroll={mark}>
        <For each={lines()}>
          {(line, index) => (
            // the empty line after a closing line end draws nothing: the code ends with its line end
            <span class="k2-codeline-line" data-end={line === "" && index() > 0 && index() === lines().length - 1 ? "" : undefined}>
              {/* each word whole in a span of its own: a browser would also break after a hyphen ("--json") */}
              <For each={line.split(/(\s+)/).filter((part) => part !== "")}>
                {(part) => (/^\s+$/.test(part) ? part : <span class="k2-codeline-word">{part}</span>)}
              </For>
              {/* the line's end, as written: the text of the block (a selection, `textContent`) is the code; at the end
                  of its line it draws nothing */}
              {index() < lines().length - 1 ? "\n" : ""}
            </span>
          )}
        </For>
      </pre>
      <Show when={copy()}>
        {(what) => <CopyCode text={what().text} label={what().label} onCopy={(copied) => props.onCopy?.(copied)} />}
      </Show>
    </div>
  );
};

/** The copy button of a `Code`, with what became of the copy beside it and for assistive technology. */
const CopyCode = (props: { text: string; label: string; onCopy: (copied: boolean) => void }) => {
  const t = useUiMessages();
  const [said, setSaid] = createSignal<"copied" | "failed">();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // a copy answers only while its button is there, and only the latest copy answers
  let gone = false;
  let latest = 0;
  onCleanup(() => {
    gone = true;
    clearTimeout(timer);
  });
  const copy = async () => {
    const run = ++latest;
    let done = false;
    try {
      await navigator.clipboard.writeText(props.text);
      done = true;
    } catch {
      done = false;
    }
    if (gone || run !== latest) return;
    setSaid(done ? "copied" : "failed");
    props.onCopy(done);
    // the app may take the block away in its answer: then nothing more is said or kept
    if (gone || run !== latest) return;
    announce(`${done ? t().copied : t().notCopied}: ${props.label}`, { assertive: !done });
    clearTimeout(timer);
    timer = setTimeout(() => setSaid(), SAID_MS);
  };
  return (
    <span class="k2-codeline-copy" data-said={said()}>
      {/* the outcome in the button's own place: its sign, and its name as its hint; `announce` says it */}
      <Button
        variant="ghost"
        icon={said() === "copied" ? "check" : said() === "failed" ? "alert-triangle" : "copy"}
        label={said() === "copied" ? t().copied : said() === "failed" ? t().notCopied : `${t().copy}: ${props.label}`}
        onClick={() => void copy()}
      />
    </span>
  );
};
