import { type Action, announce, Button, FileDropTarget, type FourActions, Menu, Notice, Popover, Tools } from "@k2b/ui/v2";
import { children, createEffect, type JSX, onMount, Show } from "solid-js";

/**
 * The v2 controls of the note editor. The editor itself is drawing (the note's pill, the offer of an empty note, the
 * comments margin, all measured against the text); their buttons and notices stay v2 primitives with their own look, as
 * the comments' controls do (comments/comment-controls.tsx).
 */

/**
 * The pill's comments button: their number, a hint with the key that writes a new one, v2's small place (28 px). The
 * key also stands in `aria-keyshortcuts`, which v2's Button has no prop for.
 */
export const PillCommentsButton = (props: { label: string; tip: string; keys: string; open: number; onOpen: () => void }) => {
  const resolved = children(() => (
    <Popover tip={props.tip}>
      <Button variant="ghost" icon="message-circle" label={props.label} onClick={() => props.onOpen()}>
        {props.open || undefined}
      </Button>
    </Popover>
  ));
  createEffect(() => {
    for (const node of resolved.toArray()) if (node instanceof HTMLButtonElement) node.setAttribute("aria-keyshortcuts", props.keys);
  });
  return <Tools>{resolved()}</Tools>;
};

/** A template the empty note offers: its sign and name; busy while it fills the note. */
export const TemplateRow = (props: { icon: string; label: string; busy?: boolean; disabled?: boolean; onClick: () => void }) => (
  <Tools>
    <Button variant="ghost" icon={props.icon} busy={props.busy} disabled={props.disabled} onClick={() => props.onClick()}>
      {props.label}
    </Button>
  </Tools>
);

/** The quiet retry beside a sentence that says what could not be loaded. */
export const QuietRetry = (props: { label: string; onClick: () => void }) => (
  <Tools>
    <Button variant="text" onClick={() => props.onClick()}>
      {props.label}
    </Button>
  </Tools>
);

/**
 * A notice above the note: something wrong (`bad`) or waiting (`warn`), its title and what follows, at most one deed.
 * The server's preview draws the same notice, so nothing moves when the editor takes its place. A `bad` notice is an
 * alert; a `warn` notice that comes while the note is open (`announce`) says its title to assistive technology, as the
 * status region it replaces did.
 */
export const EditorNotice = (props: {
  tone: "bad" | "warn";
  title: string;
  children: JSX.Element;
  action?: { label: string; onClick: () => void };
  announce?: boolean;
}) => {
  onMount(() => {
    if (props.announce && props.tone === "warn") announce(props.title);
  });
  return <EditorNoticeBand {...props} />;
};

const EditorNoticeBand = (props: {
  tone: "bad" | "warn";
  title: string;
  children: JSX.Element;
  action?: { label: string; onClick: () => void };
}) => (
  <Show
    when={props.action}
    fallback={
      <Notice tone={props.tone} title={props.title}>
        {props.children}
      </Notice>
    }
  >
    {(action) => (
      <Notice tone={props.tone} title={props.title} actions={[{ label: action().label, onClick: () => action().onClick() }]}>
        {props.children}
      </Notice>
    )}
  </Show>
);

/**
 * Files dropped anywhere on the note's page: while they are dragged, the note's frame (its nearest positioned part)
 * shows where they go, with `label` in a pill; a drop hands them to `onFiles`, which inserts them at the cursor.
 */
export const NoteDropTarget = (props: { label: string; disabled: boolean; onFiles: (files: File[]) => void }) => (
  <FileDropTarget label={props.label} disabled={props.disabled} onFiles={(files) => props.onFiles(files)} />
);

/** Up to four deeds as a notice takes them; none gives none. */
const upToFour = (list: readonly Action[]): FourActions | undefined => {
  const [first, second, third, fourth] = list;
  if (!first) return undefined;
  if (!second) return [first];
  if (!third) return [first, second];
  if (!fourth) return [first, second, third];
  return [first, second, third, fourth];
};

/**
 * What this device could not save or still holds of the note: what went wrong (`bad`, an alert) or what waits, and up
 * to four ways on, the first the one thing to do (try again, edit in this tab, keep the copy), then copy the text or
 * discard. The device copy's text itself stands in its field above it.
 */
export const DeviceNotice = (props: { bad: boolean; text: string; note?: string; deeds: readonly Action[] }) => (
  <Notice tone={props.bad ? "bad" : "warn"} deeds={upToFour(props.deeds)}>
    {props.text}
    <Show when={props.note}>{(note) => ` ${note()}`}</Show>
  </Notice>
);

/**
 * The pill's text style: a choice in a menu that leaves the focus in the note (`Menu keepFocus`). A press or a tap
 * opens it and picks a style while the caret, the selection and a phone's keyboard stay; keys on its button still move
 * the focus into it. Its button shows the style now and is named "<title>: <style>"; it keeps the width of the longest
 * style it can show, so a new style never moves a tool beside it.
 */
export const TextStyleMenu = (props: {
  /** The menu's name and its section's heading, such as "Text style". */
  title: string;
  /** The words of the style now, one of `labels`. */
  current: string;
  /** The words of every style the button can show, also those the menu does not offer (H4 to H6). */
  labels: readonly string[];
  /** The value of the style chosen now. */
  choice: string;
  /** The styles to choose, with the key that sets each. */
  options: readonly { value: string; label: string; keys?: string }[];
  onChoose: (value: string) => void;
}) => (
  <Menu
    keepFocus
    variant="ghost"
    name={props.title}
    values={props.labels}
    items={[
      {
        title: props.title,
        choice: props.choice,
        onChoose: (value) => props.onChoose(value),
        items: props.options.map((option) => ({ value: option.value, label: option.label, meta: option.keys })),
      },
    ]}
  >
    {props.current}
  </Menu>
);
