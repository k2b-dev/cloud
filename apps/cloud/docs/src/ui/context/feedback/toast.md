# Toast

`toast` shows transient feedback in a responsive stack. The application supplies the message and decides whether the result is informational, successful, or failed. `announce` tells screen readers about an outcome without showing anything, through the same live regions.

The card stays white in both light and dark themes. A distinct glyph identifies each tone (`ti-info-circle`, `ti-circle-check`, `ti-alert-triangle`, `ti-alert-circle`). A [celebrated](#celebrate-a-finished-result) success animates the check. A short, timed success or information message with no title, link, progress or action shows just the glyph and text. This compact form fits up to three words and 32 characters. Other toasts show a close button on the right. When there is a title, a muted description sits underneath it. Underlines distinguish actions and links.

On a page with a v2 workspace, the workspace leaves room for document-wide toasts and file uploads. Each stack keeps its own actions and timers.

## Use toast

Use a toast after a non-blocking action when the user can continue without responding. Choose the feedback for an outcome by what the user needs next:

| Outcome | Feedback |
| --- | --- |
| Success that shows where the user acted: a ticked item that stays in view, a new comment, a card dropped in place, a saved field | No visible message; the changed screen is the confirmation. When the focused control does not say what changed, because a shortcut acted, the control was busy, or it was replaced, call `announce` with the result. |
| An optimistic, reversible change that takes the item out of view where the user acted: deleted to Trash, archived, moved to another folder | `toast.success` with an Undo action as soon as the item leaves, before the server answers. If the server refuses or fails the change, now or later, the item returns in its place and `toast.error` names the reason, with a Retry action when repeating the request is safe. A lost answer, such as a timeout, is handled the same way when the request is safe to repeat, for example with the same idempotency key. When the server reports that the outcome is unclear, or a request that is not safe to repeat lost its answer, reconcile and ask the user to check the item, with no Retry. A change that grants access or exposes data waits for the server instead. A hard delete gets no Undo: `prompts.confirm` first, then a pending row until the server answers. |
| Success whose effect is not on screen: sent, an item the active filter now hides, a card a shortcut moved to another column, created outside the current view, finished in the background | `toast.success`, with an Undo action when the server can reverse the operation. |
| A single action failed and the user can try again: a toggle, a move, a save, a refresh after a saved change | `toast.error` that names what failed, with a Retry action when repeating the same request is safe. |
| Input that blocks a form or composer, or a failed save from a dialog | An inline error next to the field or in the dialog, such as the field's `error` state or `InlineGuidance`. The dialog stays open until the server answers, so the input stays. |
| A destructive action that cannot be undone, or a failure that cannot be recovered and needs a decision | A dialog: `prompts.confirm` before the action, `prompts.error` when the user must read the failure before continuing. |

Toasts confirm only what the user cannot see. A toast for every visible change teaches people to ignore the rail, including its errors. An error dialog for a one-click action interrupts more than the failure deserves: the toast names it and offers the retry. "Visible" includes screen readers: a change that only the screen shows still needs a polite announcement when focus is elsewhere.

Retry repeats the failed request with the intent captured when it started: the target, such as the item or Space ID, the values, and any follow-up such as a return address. It then still applies to the same object after the user has moved on. Offer it when repeating cannot do harm, such as setting a value, deleting, refreshing, or a request that reuses its idempotency key, or when the input would otherwise be lost because its form or picker has already closed. In that second case, a create without an idempotency key can create the object twice if the first request reached the server, the same risk as entering it again.

Prefer a dialog that stays open until the server answers over Retry after it closed. The announcement of a toast does not include its action, and a keyboard user must find the rail before the toast times out, so Retry is a shortcut for pointer users, not the only way to recover input. When a form or picker cannot wait, such as `prompts.form`, keep a Retry toast that carries its input until it is closed (`duration: 0`). When a change was saved but the view could not refresh, say that the change was saved and let Retry refresh the view as it is now, not repeat the change or its navigation. Dismiss the error toast when its Retry starts, so a second failure shows a fresh one. A toast outlives the component that showed it, so dismiss its Retry toasts when that component is cleaned up and show none for a failure that arrives later; a late click then cannot act on a view that is gone:

```ts
// In the component's setup:
const notices = new Set<ToastHandle>();
let disposed = false;
onCleanup(() => {
  disposed = true;
  for (const notice of notices) notice.dismiss();
});

const reportFailedCompletion = (taskId: string) => {
  if (disposed) return;
  const notice = toast.error("The server did not answer.", {
    title: "Task not completed",
    action: {
      label: "Retry",
      onClick: () => {
        notice.dismiss();
        void completeTask({ taskId, completed: true });
      },
    },
  });
  notices.add(notice);
  // The rail keeps at most three toasts open, so older handles are closed already.
  for (const older of notices) {
    if (notices.size <= 3) break;
    notices.delete(older);
  }
};
```

A toast over a modal dialog is not announced and cannot be reached until the dialog closes. Show feedback for work inside a dialog in the dialog itself, and keep a failure that prevents the current task visible in the page.

## Import

```ts
import {
  announce,
  type AnnounceOptions,
  isPointInsideToast,
  toast,
  type ToastAction,
  type ToastHandle,
  type ToastLink,
  type ToastOptions,
  type ToastSlot,
  type ToastSlotOptions,
} from "@k2b/ui";
```

## Show a toast

```ts
toast("Settings were updated");
toast.success("File uploaded");
toast.error("Upload failed");
```

The first argument is the message. A toast has a short title for the outcome and the message as its description:

- **Title:** the outcome in one to three words, at most 32 characters ("Sent", "Draft saved", "Could not save"). It stays on one line beside the icon on a 390 px phone. Name the concrete outcome, not a generic "Success" or "Error": the icon and colour already say the tone.
- **Description:** what happened or what comes next, one sentence of about 80 characters ("The message will be sent in 20 s.").
- **No title** only when the whole message is that short ("Link copied"). The toast then sets the message in the title's type itself. A longer message without a title stays calm body text, never a bold paragraph; give it a title.
- **Icon:** comes from the tone (`variant`); pass `iconClass` only for a glyph that says more than the tone, such as `ti-send`, never a tone glyph.
- **At most one action**, such as Undo or Try again. A second action is for decisions that need both answers in the toast.

```ts
// Not: a whole sentence as the only line, so it reads as a bold paragraph.
toast.success("This browser is now a shared workstation. It signs out after 10 minutes without input and when it closes.");
// Better: a short title for the outcome, the explanation as the description.
toast.success("Signs out after 10 minutes without input and when the browser closes.", { title: "Shared workstation on" });
// A failure names what failed in the title and the reason in the description.
toast.error("The server is not reachable.", { title: "Could not save", action: { label: "Try again", onClick: retry } });
```

The repository rule `toast-copy` checks these limits for literal and catalogue texts in Cloud; its baseline lists the toasts that do not follow the contract yet.

Text is never cut off, so it stays readable and can be selected and copied. Aim for about 80 characters, two lines at most.

## Properties

| Property | Type | Default | Purpose |
| --- | --- | --- | --- |
| `variant` | `"default" \| "success" \| "warning" \| "error"` | `"default"` | Selects the semantic treatment. A warning is announced politely, like info and success. |
| `title` | `string` | none | Names the outcome in one to three words, at most 32 characters. The message becomes the description under it. |
| `duration` | `number` | by variant, length, and action | Sets auto-dismiss time in milliseconds. `0` keeps the toast until it is closed. |
| `iconClass` | `string` | variant icon | Replaces the tone glyph with one that says more, such as `ti-send`; never another tone glyph. |
| `celebrate` | `boolean` | `false` | With the success variant, draws the check once for a finished result; see [Celebrate a finished result](#celebrate-a-finished-result). Other variants and running progress ignore it. |
| `action` | `ToastAction`, or `null` | none | Adds a link or callback below the message. Pass `null` to remove it. |
| `secondaryAction` | `ToastAction`, or `null` | none | Adds a second action. Both then sit in a row under the message, `action` first as the primary button. |
| `link` | `{ label: string; href: string }`, or `null` | none | Adds a link at the end of the message, such as "Open settings". Following it closes the toast. |
| `progress` | `number \| "indeterminate" \| null` | none | Progress from 0 to 1 with a bar, or a spinner in place of the glyph for work of unknown length; `null` restores ordinary dismissal. |
| `dismissLabel` | `string` | "Close: {title or message}" / "Close: {…}" from the document locale | Names the close button. |

`ToastAction` is `{ label: string; variant?: "secondary" | "ghost" } & ({ href: string } | { onClick: () => void })`. A single action uses the same underlined label for both variants. A second action moves both below the message and gives the first one more weight.

## Celebrate a finished result

Some successes end a piece of work for good: an invoice is issued, a customer is created, a SEPA file is written. Pass `celebrate: true`, and the toast draws its check once as it appears: the ring closes, the check follows, and the mark springs up a little, in under a second, without sound. The circled check takes the glyph's place at the same size and colour, and it moves only by transform, so nothing around it shifts. It plays once: a later `update` that keeps the success, a hover, or a re-render leaves it still. With reduced motion, the check is finished at once.

Leave it off for routine results such as "Saved". A celebration on every save soon means nothing. Screen readers hear the same message with or without it.

```ts
toast.success("RE-2026-0142 · 1,480.00 EUR", { title: "Invoice issued", celebrate: true });

// Running work keeps its spinner; the check draws when the result arrives.
const sepa = toast("14 payments", { title: "Creating SEPA file …", progress: "indeterminate" });
sepa.update("14 payments · 18,240.00 EUR", { variant: "success", title: "SEPA file created", progress: null, celebrate: true });
```

`prompts.success` and a `PanelDialog` with `tone="success"` take the same option for a result that needs acknowledgement; see [Prompts](/en/ui/feedback/prompts) and [PanelDialog](/en/ui/layout/panel-dialog#tone).

## Timing

Without a `duration`, a toast stays long enough to read and reach:

- success and info: 4 seconds, plus about one second per 30 characters over 40, up to 12 seconds;
- an error or any toast with an action: at least 8 seconds;
- an error longer than 120 characters, and a toast with progress: until it is closed.

An explicit `duration` wins. All timers pause together while the pointer rests on a toast or custom slot, focus is in the stack, a touch holds the stack, a swipe is in progress or the tab is hidden. Tapping outside releases a touch hold. A toast that appears under a stationary pointer keeps counting down until the pointer moves.

## Stacking

The newest toast sits nearest the screen edge, normally at the bottom. The stack shows each message with an 8 px gap. When the available height cannot fit the stack, older cards fold behind the newest one with 10 px of each edge visible. Folded cards hide their contents and are `inert`. Hover, keyboard focus or a tap spreads them out as far as the viewport allows. Only transform and opacity animate. Reduced motion skips the transition.

At most three toasts are in the stack at every width. When another arrives, older timed success, info, and warning toasts leave first, then older errors and toasts that stay until closed (`duration: 0`, or a long error). Running progress, the newest toast, and a toast under the pointer or with keyboard focus stay; while only such toasts remain, the stack holds more than the limit until the pointer or focus leaves. The limit applies again when an update ends a toast's progress or changes its duration.

The same toast again does not stack a twin. A plain toast in front, without an action, link, or progress, is renewed when one arrives with the same message, title, variant, and close label, such as a second "Link copied". It stays as it is, without moving or fading. Its timer starts again with the new toast's duration, and the live region announces it once more, so a screen reader hears that the second attempt worked too. `toast()` returns the front toast's handle. Toasts with another text, with an action, or behind a newer toast still stack.

A swipe towards the nearest screen edge dismisses a toast: right or down at the bottom edge, up or sideways at the top edge. It dismisses past 45 px or above 0.11 px/ms; a swipe the other way resists and springs back. With a mouse, a swipe starts on the glyph or the card's padding, so the text stays selectable. Keyboard users can always reach the close button.

## Update or dismiss

Every call returns a handle:

```ts
const upload = toast("0%", {
  title: "Uploading",
  duration: 0,
});

upload.update("50%");
upload.update("Upload complete", {
  variant: "success",
  title: "Done",
  duration: 2_000,
});

upload.dismiss();
```

`update` always replaces the description. Only option keys that are present replace existing options; pass `title: undefined` to remove a title. Changing `variant` also changes the icon unless that update supplies `iconClass`. Updating resets the auto-dismiss timer.

A loading toast turns into its result in place. Show work of unknown length with `progress: "indeterminate"`, a title, the message, and its Cancel action; when it ends, update the same handle with the result's variant, title, message, and action, and `progress: null`. The rows stay, so the toast keeps its height; only the glyph and the text change, and the new text fades in.

```ts
const saving = toast("Budget 2027.grid", {
  title: "Saving …",
  progress: "indeterminate",
  action: { label: "Cancel", onClick: cancel },
});
saving.update("Budget 2027.grid", {
  variant: "success",
  title: "Saved",
  progress: null,
  action: { label: "Open", href: "/grids/budget-2027" },
});
```

`update` returns `false` when the toast is already gone, because the person closed it or a timer did. A result that must not be lost, such as a failure, then needs a new toast:

```ts
if (saving.update(message, { variant: "error", progress: null }) === false) toast.error(message);
```

Use `toast.dismissAll()` when navigation or a major context change would make existing messages stale.

## Announce without a toast

`announce(message)` reads a message to screen readers and shows nothing, so the layout never changes. Use it for a result the screen shows but the focused control does not say: a comment posted from a composer that then closes or clears, a note deleted together with the button that had focus, a summary saved from a form that returned focus to its opener, a task assigned with a keyboard shortcut.

```ts
announce("Comment posted");
announce("Assigned to you");
```

| Option | Type | Default | Purpose |
| --- | --- | --- | --- |
| `politeness` | `"polite" \| "assertive"` | `"polite"` | `polite` waits until the screen reader is idle; `assertive` interrupts it. |

Announce an optimistic, reversible change when the screen shows it, and an irreversible outcome only after the server has confirmed it. Announce each outcome once, through one channel: a toast, such as the Undo notice of a removed item, is already announced, so do not call `announce` for its outcome too. When the screen shows the change only after a follow-up refresh, announce it when that refresh succeeds; when the refresh fails, the error toast says that the change was saved, so skip the announcement. A failure that the user must act on belongs in an error toast, which is already announced assertively with the error word, or in an inline error with `role="alert"`, such as a field's `error` or the `Discussion.Composer` reason. Calling `announce` as well would read it twice. Reserve `assertive` for the rare outcome that must interrupt and has no visible counterpart.

The message is the app's own localized text and names the outcome ("Comment deleted"), like a toast message. `announce` and every toast share a pair of live regions, polite and assertive. If the page also uses a v2 Workspace, they use its regions. Each confirmation has its own line, so copying a link twice produces two confirmations. A v2 progress update leaves both lines intact. While a modal dialog is open, the browser makes the regions inert like the rest of the page, so report work inside a dialog in the dialog itself. Calls without `document`, including during SSR, do nothing.

## Custom content in the rail

When feedback needs more than a description, a bar, and one action, such as a
list of files in an upload, `toast.custom(element)` places an
application-owned element in the same rail. Its surface follows the host theme.
It keeps its own layout, 0.75rem padding and the same enter and leave motion.
The slot stays pinned to the edge, 8 px from ordinary toasts.
It cannot be swiped away.

```ts
const slot = toast.custom(panelElement, {
  label: "Upload",
  closable: false,
  onClose: () => uploads.close(),
});
// once nothing runs any more
slot.update({ closable: true });
// when the owner closes it
slot.dismiss();
```

| Option | Type | Default | Purpose |
| --- | --- | --- | --- |
| `label` | `string` | "Notifications" | Names the close button: "Close: Upload". |
| `closable` | `boolean` | `false` | Shows the round close button and allows a swipe and Escape to close it. |
| `onClose` | `() => void` | dismisses the slot | Called by the close button, a swipe, or Escape; the owner closes the slot with `dismiss`. |

Leave `closable` off while work runs, so running work never disappears
silently: the slot then has no close button and cannot be swiped, and Escape
folds the stack and returns focus. Turn it on with `slot.update` once nothing
runs. The application owns everything inside: layout, a live region for
announcements, and when to dismiss. A custom slot has no timer, does not count
toward the visible limit, and `toast.dismissAll()` leaves it in place.

Inside the slot, compose the toast's own parts: `k2b-toast__icon
k2b-icon-tile` with a `data-tone`, `k2b-toast__title` and
`k2b-toast__description`, and the bar `k2b-toast__bar` with one or more
`k2b-toast__bar-fill` children. A fill moves by transform only:
`--k2b-toast-bar-value` is its fraction from 0 to 1, `--k2b-toast-bar-start`
where it begins, and `data-tone` (`success`, `danger`, `muted`) its colour.
The Files upload is the reference: every file with its progress, the total,
the remaining time of a long upload, Cancel all, collapsing to one line, a
retry for failed files, and View when done. When a later toast arrives, the rail
keeps the scroll offsets and the keyboard focus inside the slot, so a
scrolled list or a focused control stays where it was. In Solid, create the element inside a
component or effect so it keeps the locale and other context, and call
`dismiss` from `onCleanup`.

## Hit-testing the toast rail

Toasts render in the top layer above every application surface, so an
outside-click handler will see clicks that landed on a toast as clicks outside
its own surface. `isPointInsideToast(x, y)` answers whether viewport
coordinates fall inside a live toast, so those clicks can be ignored:

```ts
element.addEventListener("pointerdown", (event) => {
  if (isPointInsideToast(event.clientX, event.clientY)) return;
  closeOverlay();
});
```

The package's own dialogs already use it; it is exported for applications that
build their own light-dismiss surfaces. It returns `false` on the server.

## Actions

Use `action.href` for navigation or `action.onClick` for a callback such as Undo or Cancel. Supply exactly one behavior. The underlined action starts on a new line below the message. A `secondaryAction` follows it on the same row when space allows. Keep labels short. Callbacks return `void` and leave the toast open. The application handles any asynchronous work and its errors. Use `link` for a destination in the message itself, such as "Open settings".

Do not place a destructive action in a toast. Undo is not destructive: it puts back what the action changed. Offer it only when the server can really reverse the operation: the item still exists, for example in Trash, or the server holds the queued command and can still cancel it. For such an operation, Undo may also cancel a request the browser has not sent yet; holding a request in the browser never makes an operation eligible for Undo. A destructive action that cannot be reversed, such as a hard delete, asks for confirmation before it starts and offers no Undo. [Show mutation state](/en/docs/frontend/forms-prompts-and-feedback#show-mutation-state) holds the rule.

## Accessibility

The rail is a region named "Notifications, Alt+T" (German "Benachrichtigungen, Alt+T") with `aria-keyshortcuts="Alt+T"`. Alt+T focuses the stack from anywhere on the page and expands it if folded. Tab then reaches each toast's controls, and Escape on the stack returns focus to where it was. On Apple keyboards Option+T types a character, so there the shortcut leaves text fields alone. No browser, operating system, or Cloud shortcut uses Alt+T: Firefox's Tools menu on Alt+T yields to the page. Two persistent, empty live regions outside it, shared with `announce`, announce toasts: default and success toasts politely, errors assertively with the localized word "Error:" (German "Fehler:") before the message. The announcement holds the title and the message, never the action label. A progress toast is announced when it starts, when it passes half way, and when it ends, each time only if its message changed; it is not announced at every update. A change to the error variant is announced even when the text stays the same. The regions are not atomic, so each announcement is read once on its own.

A toast closes only through its close button, through Escape while it has focus, through a swipe, through its link or link action, or when its time runs out. Clicking the text does not close it, so an error message can be selected and copied. When a focused toast closes, focus moves to the next toast or back to where it was before the toast appeared. When an update replaces or removes the focused action, focus stays in the toast, on the new action or on the close button.

The first control is the close button, named after the toast ("Close: Export finished"). It sits inside the right edge. On a compact confirmation the close button appears in place of the glyph when focused by keyboard. A swipe can also dismiss it. On a coarse pointer the visible close button and each action have separate tap targets of at least 44 px (2.75rem).

Messages must identify the affected operation. Do not write "Success" or "Error" as the message; the glyph and the announcement already state the tone.

## Runtime

`toast` is a browser API. Calls made without `document`, including during SSR, return a no-op handle.

The toast rail uses the browser top layer when available so feedback remains visible above dialogs. Over a [v2 dialog](/en/ui/v2/dialogs-and-overlays) a toast stays usable, also one from before the dialog: a click in it leaves the dialog open, and Escape goes to the dialog. A toast displayed over another modal is read-only until the modal closes because the browser makes content outside the modal inert. For the same reason, screen readers do not announce toasts that appear while a modal dialog is open; show a failure that belongs to a dialog in the dialog itself.

The rail sits at the bottom right, 1rem from the edges. Regular cards are up
to 345 px wide. At 550 px or narrower they span the available width with
10 px margins inside the safe area. `MobileShell` reserves space above the
tab bar. In a narrow or short viewport, a modal moves the rail to the top
to leave room for its footer. Outside `MobileShell`, a pinned custom panel
also uses the top edge in these viewports.

On a wide screen a toast never lands on the control that was pressed just
before it, such as the Send button of a reply whose send failed, so the
person can press it again. When that control reaches into the stack's place
at the bottom edge, the stack rises to 8 px above it. The lift is decided when
a toast arrives and kept while toasts show, so nothing moves under the person
reading; the first toast lands there at once, and a later one moves the stack
with its other moves. A new window size measures the lift again. Where the
lifted stack would not stand whole below the window's top, also after the
window shrank or a toast grew, it stays at rest. A press inside the rail, such as its Retry, keeps the
lift. On a phone the stack keeps its place. The app sets nothing for this.

A host with a fixed header at the top sets `--k2b-toast-offset-top` to the
header's height on an ancestor, such as `:root`, so toasts at the top edge
start below it instead of covering its menu. Cloud's shell does this on phones.

## Example

```ts
toast.success("Message archived", {
  action: { label: "Undo", onClick: () => restore(messageId) },
});
toast("Reload the page to use it.", {
  title: "New version available",
  action: { label: "Reload", onClick: () => location.reload() },
  duration: 0,
});
```

## Progress and cancellation

Pass `progress: 0` through `1` for a determinate bar, or `"indeterminate"` while the total is unknown. A progress toast shows a small spinning ring in place of the glyph. A number adds the bar of the Files upload panel: a rounded track in the border colour with an action-coloured fill, green once the variant is `success`. With a title it follows the panel's order: the title, the bar, then the message as a summary line ("6 of 12 files"); without a title, the message comes first and the bar follows. The action stays beside them. `"indeterminate"` shows no bar, so the result that replaces it keeps the same rows. The message uses tabular digits, so a changing count does not move, and with a title the bar's accessible value is the message instead of a bare percentage. It does not time out. Update the existing handle instead of creating one toast per batch. Pass `progress: null` on completion; ordinary duration behavior resumes.

```ts
const controller = new AbortController();
const notice = toast("Preparing import", {
  title: "Import",
  progress: "indeterminate",
  action: { label: "Cancel", onClick: () => controller.abort() },
  dismissLabel: "Close import notice",
});
notice.update("500 / 1000 records saved", { progress: 0.5 });
notice.update("1000 records saved", {
  title: "Import completed", variant: "success", progress: null, action: null,
});
```

Callback actions do not dismiss automatically; existing `{ label, href }` actions retain their link behavior. Closing the toast only hides feedback, so cancellation must be explicit. The app owns localized descriptions, action labels, and any `title` or `dismissLabel`; the close button's default name, the rail's name, and the announced error word follow the document locale. Throttle frequent progress updates to meaningful milestones. Keep any important partial-result state in the application too, since users can dismiss the toast.
