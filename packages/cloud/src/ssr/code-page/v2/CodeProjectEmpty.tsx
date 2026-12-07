import { useLocale } from "@k2b/ui";
import { Button, useToast } from "@k2b/ui/v2";
import { For, type JSX, Show } from "solid-js";
import { openPanel } from "../../../browser/panel";
import type { CodePageData } from "../data";
import type { CodeProjectText } from "./CodeProject";
import { codeProjectEmptyMessages } from "./empty-messages";

/**
 * What an owner's page says before it has Code, in the app's words: what Code would bring here and a few things to ask
 * for. The platform adds the title, the panel's deed and the CLI command.
 */
export type CodeProjectEmptyText = {
  /** One or two sentences: what Code gives this kind of resource. */
  text: string;
  /** Requests a person could hand the panel, in the app's words; a click copies one and opens the panel. */
  suggestions?: readonly string[];
  /** Optional `<app>/<reference>` accepted by the owning application's `code.ownerLookup` Query. */
  ownerReference?: string;
};

/** A value for the shell, single-quoted: a quote inside closes, escapes and reopens. */
const quoted = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/**
 * The `cld code init` line for a POSIX shell. A simple owner reference stays readable; all other values are quoted
 * so a pasted name containing spaces, quotes or `$(…)` stays a single argument.
 */
export const codeInitCommand = (title: string, ref: { type: string; id: string }, ownerReference?: string) =>
  ownerReference
    ? `cld code init ${/^[a-zA-Z0-9_./-]+$/.test(ownerReference) ? ownerReference : quoted(ownerReference)}`
    : `cld code init --title ${quoted(title)} --owner-type ${quoted(ref.type)} --owner-id ${quoted(ref.id)}`;

/**
 * An owner's page before it has Code (mockup cloud-dev/code-ueberall v4, `emptyPage`): the head with the Code's name
 * and its place, and for who manages the owner "Create with <panel>", the app's sentence, its suggestions and the CLI
 * command that creates the Code with an example. Others read the title and the sentence.
 */
export function CodeProjectEmpty(props: {
  data: CodePageData;
  text: CodeProjectText;
  empty?: CodeProjectEmptyText;
  footer?: JSX.Element;
  /** The head's name and context line, as a ready Code's head writes them. */
  name: string;
  place: string;
}) {
  const locale = useLocale();
  const toast = useToast();
  const e = () => codeProjectEmptyMessages.resolve([locale()]).t;
  const owner = () => props.data.owner;
  const name = () => props.name;
  const panel = () => (props.data.canManageOwner ? props.data.editor : null);
  const command = () => {
    const ref = owner().ref;
    return ref ? codeInitCommand(name(), ref, props.empty?.ownerReference) : null;
  };
  // k2b gap: a panel cannot be opened with a request; the suggestion goes to the clipboard and the panel opens beside it.
  const suggest = async (suggestion: string, provider: string, label: string) => {
    try {
      await navigator.clipboard.writeText(suggestion);
      toast(e().suggestionCopied({ name: label }), { status: "ok" });
    } catch {
      toast(e().suggestionCopyFailed, { status: "bad" });
    }
    openPanel(provider);
  };
  const copy = async (line: string) => {
    try {
      await navigator.clipboard.writeText(line);
      toast(e().commandCopied, { status: "ok" });
    } catch {
      toast(e().commandCopyFailed, { status: "bad" });
    }
  };
  return (
    <div class="cp" data-state="none">
      <header class="cp-head cp-head-alone">
        <div class="cp-top">
          <div class="cp-title">
            <h1 title={name()}>{name()}</h1>
            <p class="cp-place">{props.place}</p>
          </div>
          <Show when={panel()}>
            {(editor) => (
              <div class="cp-acts">
                {/* Gustav's own deed is plum in every app (`data-k2b-primary="ai"`). */}
                <span class="k2-ui cp-ai" data-k2b-primary="ai">
                  <Button
                    variant="primary"
                    icon="sparkles"
                    label={e().createWith({ name: editor().label })}
                    onClick={() => openPanel(editor().provider)}
                  >
                    <span class="cp-lb">{e().create}</span>
                  </Button>
                </span>
              </div>
            )}
          </Show>
        </div>
      </header>
      <div class="cp-new">
        <h2>{e().title({ name: owner().title })}</h2>
        <Show when={props.empty?.text}>{(text) => <p>{text()}</p>}</Show>
        <Show when={panel() && props.empty?.suggestions?.length ? panel() : null}>
          {(editor) => (
            <ul class="cp-new-sugg" aria-label={e().suggestionsLabel}>
              <For each={props.empty?.suggestions}>
                {(suggestion) => (
                  <li>
                    <button type="button" onClick={() => void suggest(suggestion, editor().provider, editor().label)}>
                      <i class="ti ti-sparkles" aria-hidden="true" />
                      <span>{e().suggestion({ text: suggestion })}</span>
                      <i class="ti ti-arrow-right cp-go" aria-hidden="true" />
                    </button>
                  </li>
                )}
              </For>
            </ul>
          )}
        </Show>
        <Show when={props.data.canManageOwner && command()}>
          {(line) => (
            <p class="cp-new-cli">
              {e().writeYourself}{" "}
              <span class="cp-mono">
                <For each={line().split(" ")}>
                  {(word, index) => (
                    <>
                      {index() > 0 ? " " : ""}
                      <span class="cp-cli-word">{word}</span>
                    </>
                  )}
                </For>
              </span>
              <span class="k2-ui cp-new-copy">
                <Button variant="ghost" icon="copy" label={e().copyCommand} onClick={() => void copy(line())} />
              </span>{" "}
              {e().writeYourselfEnd}
            </p>
          )}
        </Show>
        {props.footer}
      </div>
    </div>
  );
}
