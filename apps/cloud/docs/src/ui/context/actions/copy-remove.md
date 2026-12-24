# CopyButton and remove buttons

`CopyButton` copies known text with short success feedback. `RemoveButton` provides a compact remove action. The parent owns removal confirmation and the mutation.

## Use copy and remove actions

Use `CopyButton` for identifiers, commands, links, or tokens already present in the UI.

Use `RemoveButton` for a compact row or token action. Use a labeled danger button when removal is the page's primary destructive action.

## Import

```tsx
import {
  CopyButton,
  RemoveButton,
} from "@k2b/ui";
```

## CopyButton

Pass the exact clipboard value through `text`. With `label`, or with `iconOnly={false}` for the default “Copy”, the component shows text and changes it to “Copied” for about two seconds; the button keeps the width of the longer word, so a field beside it does not move. Without `label`, it renders an icon button with a tooltip. An icon-only button gives a compact confirmation unless the caller handles success through `onCopied`. A button with a visible label confirms the copy in place. Both forms announce success to screen readers. The default action is neutral rather than primary.

`class` adds classes. Use `variant` (default `"ghost"`) and `size` (default `"sm"`) to change the button treatment. `iconOnly` overrides the default derived from whether `label` is present; `copiedLabel` overrides the success text.

A failed write clears the check mark and shows an error toast. If the caller provides `onCopyError(error: unknown)`, that handler owns the error feedback. `onCopied(): void` reports success. `resetAfter` sets the feedback duration in milliseconds (default `2000`). `text` or its `value` alias is required; `text` wins when both are set.

## RemoveButton

`ariaLabel` is required and should name the affected item. `onClick` runs immediately; the component does not ask for confirmation or perform a mutation.

`loading` replaces the icon with a spinner and disables the button. `disabled` prevents the action without showing progress.

Normal native button attributes pass through. `ariaLabel: string` is required; there is no `label` alias. `loading` defaults to false.

## Accessibility

Use a specific remove label such as “Remove Alice from project”, not “Delete”. Clipboard success is announced in both forms.

If removal is destructive or difficult to reverse, confirm it before calling the mutation.

## Runtime

Both components require browser code. `CopyButton` uses the browser clipboard helper and transient state; `RemoveButton` delegates to its click handler.

## Example

```tsx typecheck
import { CopyButton, RemoveButton } from "@k2b/ui";
import { createSignal } from "solid-js";

export function AttachmentActions(props: { url: string; remove: () => void }) {
  const [status, setStatus] = createSignal("");
  return (
    <div>
      <CopyButton text={props.url} label="Copy attachment link"
        onCopied={() => setStatus("Link copied")}
        onCopyError={() => setStatus("Clipboard access failed")} />
      <RemoveButton ariaLabel="Remove attachment" onClick={props.remove} />
      <span role="status">{status()}</span>
    </div>
  );
}
```
