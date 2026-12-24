import { Button, Dialog, Empty, Failed, Field, Illustration, Input, Kbd, Loading, Menu, type MenuItem, Tools, useToast } from "@k2b/ui/v2";
import { type JSX, Show } from "solid-js";

/**
 * The v2 controls of the inline comments. The cards themselves are drawing beside the note's text in its Canvas (the
 * margin, its popover and the cards measured against the passages); their buttons, menu, fields, states and the
 * phone's sheet stay v2 primitives with their own look, as the note's pickers do (look/picker-controls.tsx).
 */

/** The deeds of a card's corner and its rows of buttons: v2's small place, 28 px. */
export const CommentTools = (props: { children: JSX.Element }) => <Tools>{props.children}</Tools>;

/** The keys of a deed, named as the person's keyboard names them. */
export const CommentKeys = (props: { keys: string }) => <Kbd keys={props.keys} />;

/** One deed in a card's row: the primary one (Comment, Save, Accept) or a quiet one (Cancel, Reject, more replies). */
export const CommentAction = (props: { label: string; primary?: boolean; busy?: boolean; disabled?: boolean; onClick: () => void }) => (
  <Show
    when={props.primary}
    fallback={
      <Button variant="ghost" busy={props.busy} disabled={props.disabled} onClick={() => props.onClick()}>
        {props.label}
      </Button>
    }
  >
    <Button variant="primary" busy={props.busy} disabled={props.disabled} onClick={() => props.onClick()}>
      {props.label}
    </Button>
  </Show>
);

/** Resolve and "…" at the corner of a card. */
export const CommentCorner = (props: {
  resolveLabel: string;
  resolving: boolean;
  onResolve: () => void;
  menuLabel: string;
  items: readonly MenuItem[];
}) => (
  <Tools>
    <Button variant="ghost" icon="check" label={props.resolveLabel} busy={props.resolving} onClick={() => props.onResolve()} />
    <Menu label={props.menuLabel} items={props.items} />
  </Tools>
);

/** A field of a card: the comment, a reply, an edit or a replacement (`shownLabel`: its name stands above it). */
export const CommentField = (props: {
  label: string;
  shownLabel?: boolean;
  placeholder?: string;
  value: string;
  rows: number;
  disabled?: boolean;
  onInput: (value: string) => void;
  onKeyDown?: (event: KeyboardEvent) => void;
}) => {
  const input = (label?: string) => (
    <Input
      multiline
      rows={props.rows}
      label={label}
      placeholder={props.placeholder}
      value={props.value}
      disabled={props.disabled}
      onInput={props.onInput}
      onKeyDown={props.onKeyDown}
    />
  );
  return props.shownLabel ? <Field label={props.label}>{input()}</Field> : input(props.label);
};

/** Comments on their way: a card's shape per row. */
export const CommentsLoading = (props: { rows: number }) => <Loading rows={props.rows} lines={2} lead="avatar" />;

/** The list's states in the sheet: a load that failed with its retry, and no comments yet. */
export const CommentsFailed = (props: { title: string; text: string; retryLabel: string; onRetry: () => void }) => (
  <Failed title={props.title} titleLevel={3} text={props.text} retryLabel={props.retryLabel} onRetry={props.onRetry} />
);
export const CommentsEmpty = (props: { title: string; text: string }) => (
  <Empty illustration={<Illustration name="welcome" />} title={props.title} titleLevel={3} text={props.text} />
);

/** The page's v2 toast for the comments' deeds: it stands above the comments' sheet, so its Undo can be pressed there. */
export const useCommentsToast = () => useToast();

/** A deed that failed, said in a toast. */
export const useFailureToast = () => {
  const toast = useToast();
  return (text: string) => toast(text, { status: "bad" });
};

/**
 * The comments' sheet: a sheet from the bottom on a phone, a dialog in the middle where dots stand beside the lines.
 * Its foot closes it, as the close button of its head does.
 */
export const CommentsDialog = (props: {
  title: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  closeLabel: string;
  children: JSX.Element;
}) => (
  <Dialog
    title={props.title}
    open={props.open}
    onOpenChange={props.onOpenChange}
    foot={<Button onClick={() => props.onOpenChange(false)}>{props.closeLabel}</Button>}
  >
    {props.children}
  </Dialog>
);
