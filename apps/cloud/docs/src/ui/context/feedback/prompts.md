# Prompts

`prompts` opens modal alert, confirmation, input, search, form, and custom-dialog flows. Every method returns a promise, so the calling action can continue from the result.

The application owns the decision, validation rules, and side effect. The prompt owns modal stacking, focus, dismissal, and shared presentation.

## Use prompts

Use a prompt when the user must acknowledge information, choose a result, or provide a small amount of data before work continues.

Use a toast for non-blocking feedback. Use `PanelDialog` for a persistent editor with tabs, sections, or a larger application workflow.

Use `prompts.error` only when the user must read a failure and decide how to continue. A failed one-click action gets an error toast with Retry, and invalid input stays inline next to its field; [Toast](/en/ui/feedback/toast#use-toast) lists the whole rule. Validate a `prompts.form` field with `validate`, so the form stays open with the message under the field instead of closing and opening an error dialog. A field shows its errors from the first submit on and then updates them with every change, so a check that fails mid-input, such as a URL still being typed, does not interrupt the user.

## On a phone

Below 64rem a prompt rises from the bottom edge as a sheet, within thumb reach. It has the sheet's handle and motion: it slides in and follows the handle, and the handle or a drag down slides it out and dismisses it the way Escape does, instantly with reduced motion. A dismiss handler that decides later keeps the sheet out until it answers; a prompt with `cancelBehavior: "ignore"` keeps its sheet and shows no handle bar. On a phone the title wraps to up to three lines instead of ending in an ellipsis. A form focuses its first field. From 64rem every prompt stays the dialog in the middle. A `size: "full"` prompt keeps its edge-to-edge frame, a `surface: "bare"` prompt or a `prompts.dialog` without its header keeps its own chrome, and a [question before something is taken away](#question-before-something-is-taken-away) stands in the middle there too. The choice is made when the prompt opens and needs no option.

## Import

```tsx
import {
  Button,
  DialogHeader,
  openSpotlightSearch,
  prompts,
  SpotlightButton,
  type PromptSearchItem,
} from "@k2b/ui";
```

## Properties

### Choose a prompt

| Method | Result | Use |
| --- | --- | --- |
| `prompts.alert(content, options)` | resolves when closed | Information that requires acknowledgement. |
| `prompts.success(content, options)` | resolves when closed | Successful result that requires acknowledgement. With `celebrate: true`, a finished result such as an issued invoice: the header draws its check once when the dialog opens; see [Celebrate a finished result](#celebrate-a-finished-result). |
| `prompts.error(content, options)` | resolves when closed | Failure details that must be read. |
| `prompts.confirm(content, options)` | `boolean \| undefined` | One confirm-or-cancel decision. |
| `prompts.prompt(content, defaultValue, options)` | `string \| null` | One text value. |
| `prompts.promptNumber(content, defaultValue, options)` | `number \| null` | One numeric value with optional `min` and `max`. |
| `prompts.form(config)` | typed values or `null` | A small declarative form. |
| `prompts.search(resolver, options)` | selected item or `undefined` | An asynchronous picker. |
| `prompts.dialog(component, options)` | caller-defined result | Custom content and actions. |

Cancellation returns `false`, `null`, or `undefined` according to the method. Handle it before starting a mutation.

### Dialog options

| Property | Purpose |
| --- | --- |
| `title`, `icon` | Name the dialog and add a muted Tabler icon. The header sits flat on the dialog surface like the `PanelDialog` header. A long title stays on one line and ends with an ellipsis; the native hint shows all of it. |
| `confirmText`, `cancelText` | Override action labels. `cancelText: false` hides the cancel button in `prompts.form`. |
| `confirmationPhrase` | Requires an exact typed phrase before `prompts.confirm` can confirm. |
| `variant` | Selects `primary`, `success`, `warning`, or `danger` treatment. A question that deletes, removes, revokes, or discards something uses `danger`; see [Question before something is taken away](#question-before-something-is-taken-away). `success` and `warning`, and `danger` on every prompt but `prompts.confirm`, also give the prompt that [dialog tone](/en/ui/layout/panel-dialog#tone): a 2 px edge in its colour and the tone's icon instead of `icon`. `success` and `danger` colour the action button too; `warning` keeps a primary button, because it asks for care, not for a destructive act. `prompts.success` has the success tone and `prompts.error` the danger tone. |
| `size` | Selects `small`, `medium`, `large`, `wide`, or `full`. `full` fills the viewport minus a small margin and goes edge to edge below 64rem, with safe-area padding. Its frame never scrolls: the header stays at the top and the content fills the rest of the height. |
| `surface` | Uses the standard panel or a caller-owned `bare` surface. |
| `header` | Set to `false` when a custom dialog owns its header. |
| `cancelBehavior` | `prompts.alert` can use `"ignore"` to keep Escape and backdrop clicks from closing it. |
| `followContent` | Holds and animates content height changes after first rest. Defaults to `true` for `form`, `prompt`, and `promptNumber`; `false` for other prompts. |
| `history` | Back closes the prompt like Cancel instead of leaving the page; see [Close dialogs with Back](#close-dialogs-with-back). `prompts.form` does not take it. |

Use `surface: "bare"` with `header: false` only when the custom content supplies complete visible panel structure and a close control.

### Celebrate a finished result

`prompts.success` takes `celebrate: true` for a success that ends a piece of work for good, such as an issued invoice or a created SEPA file. The header draws its check once when the dialog opens: the ring closes, the check follows, and the mark springs up a little, in under a second. The check takes the tone icon's place at the same size and colour, nothing else moves, and screen readers hear the same tone and title. With reduced motion, the check is finished at once. Leave it off for routine results; the same option exists for [toasts](/en/ui/feedback/toast#celebrate-a-finished-result) and a success [PanelDialog](/en/ui/layout/panel-dialog#tone).

```ts
await prompts.success("The invoice is ready to send.", { title: "Invoice issued", celebrate: true });
```

## Question before something is taken away

`prompts.confirm` with `variant: "danger"` looks like `Dialog.confirm` with `danger` from `@k2b/ui/v2`: the title, the words, and two buttons, of which only the agreeing one is red. It has no coloured edge and no icon, so `icon` has no effect, and it is 480 px wide whatever its `size`. Escape, a click beside it, and **Cancel** answer no. Below 64rem it stands in the middle with 16 px beside it instead of rising as a sheet. A question with a `confirmationPhrase` has the same look and stays a sheet on a phone, so its field and buttons sit above the keyboard. Screen readers still hear "Caution" as the dialog's description.

```tsx
const confirmed = await prompts.confirm("It stays in the trash for 30 days.", {
  title: "Move “Offer.pdf” to the trash?",
  confirmText: "Move to trash",
  variant: "danger",
});
```

## Warning confirmation

Use `variant: "warning"` when the action is allowed and reversible but probably not what the user meant, for example completing a to-do before it is due. The dialog shows the warning edge and icon; the confirm button stays primary.

```tsx
const confirmed = await prompts.confirm(
  "This to-do isn't due for another 2 days (Sat., Nov 7). Do you still want to complete it?",
  { title: "Complete early?", confirmText: "Complete", variant: "warning" },
);
```

## Typed confirmation

Use a non-empty, single-line `confirmationPhrase` for unusually consequential actions where an ordinary confirm-or-cancel decision does not provide enough friction. Empty, whitespace-only, multiline, and tab-containing phrases are rejected. The confirmation input receives focus, and the primary action remains disabled until the value matches the configured phrase exactly, including capitalization and spaces. Cancellation does not require entering the phrase.

The input label follows the document locale (`<html lang>`), like other `@k2b/ui` built-in strings: "Type Project Atlas to confirm" in English, "Gib Project Atlas zur Bestätigung ein" in German. The phrase itself is shown verbatim, so pass the value the user must type, not a translated word.

`confirmText` continues to label the action button; it does not configure the phrase.

```tsx
const confirmed = await prompts.confirm(
  "Delete Project Atlas and all stored data?",
  {
    title: "Delete project",
    confirmText: "Delete project",
    confirmationPhrase: "Project Atlas",
    variant: "danger",
  },
);

if (!confirmed) return;
await deleteProject("atlas");
```

## Forms

`prompts.form` infers its return type from the field schema. Supported field types are:

- `text`, including multiline, password, and markdown options;
- `number`;
- `image`;
- `pin`;
- `select`, with a search in the open list from 8 options on or as `searchable` says (see [select inputs](/en/ui/input/select#select));
- `tags`;
- `boolean`;
- `datetime`, with a date-only mode (`dateOnly`) or an optional time (`optionalTime`, see [date pickers](/en/ui/input/date-picker#add-a-time-only-when-needed));
- `info`, which displays content and is excluded from the result.

Fields share `label`, `description`, `placeholder`, `required`, `default`, and a `validate` function where applicable. Form-state validation checks required values, text-length and tag-count constraints, and the custom validator. Errors appear when the form is first submitted and follow each change after that. A required boolean field must be checked. A `dateOnly` field that refuses its typed text says why, and the dialog stays open until the text is a date or empty. Number bounds and PIN length configure their controls but do not create additional form-state error messages. The built-in messages follow the document locale ("At least 3 characters" / "Mindestens 3 Zeichen"); a `validate` result is shown as returned, so the app localizes it.

The field components of `prompts.form`, `prompts.prompt`, `prompts.promptNumber`, and a `confirmationPhrase` confirmation load on demand, so an island that only confirms or alerts does not carry them in its first script. The browser loads them when it is idle after the page starts (without idle callbacks, as in WebKit, on the first press or key), and a prompt opened earlier opens as soon as they arrive, fully drawn. If they cannot load, an error dialog says so and the prompt resolves like a cancel: `null` for a form, `false` for a confirmation. The next open requests them again; a browser that keeps the failed request answers the same until the page reloads, and the message shows each time.

```tsx
const values = await prompts.form({
  title: "Add member",
  icon: "ti ti-user-plus",
  fields: {
    name: {
      type: "text",
      label: "Name",
      required: true,
    },
    role: {
      type: "select",
      label: "Role",
      options: [
        { id: "admin", label: "Admin" },
        { id: "user", label: "User" },
      ],
    },
    active: {
      type: "boolean",
      label: "Active",
      default: true,
    },
  },
});

if (!values) return;
```

## Search

The search resolver receives the current query and an `AbortSignal`. It returns items with a `label` and optional `id`, `desc`, `icon`, root-relative `previewUrl`, or `value`. Give each result a stable `id`, such as its record ID. Then a newer answer that contains the same result keeps its row, so a click in progress still lands. Without an `id`, each answer replaces the rows. Results without `desc` use a compact single-line row; adding `desc` expands only that result to the two-line layout. `descriptionVisual`, such as a colored `Tag`, shows in place of the `desc` text, which screen readers still read; see [Show a visual in place of the description](../input/select#show-a-visual-in-place-of-the-description). Handle the selected value after the returned promise resolves; result items do not own application side effects.

Search options include `placeholder`, `initialQuery`, `minQueryLength`, `debounceMs`, `emptyText`, and `noResultsText`.

Honor the abort signal when the resolver calls a remote API:

```tsx
const selected = await prompts.search(
  async ({ query, abortSignal }) => {
    const response = await fetch(`/api/users?q=${encodeURIComponent(query)}`, {
      signal: abortSignal,
    });
    const users = await response.json();

    return users.map((user) => ({
      label: user.name,
      desc: user.email,
      value: user,
      icon: "ti ti-user",
    }));
  },
  {
    title: "Assign owner",
    minQueryLength: 1,
    noResultsText: "No matching people.",
  },
);
```

Use `openSpotlightSearch` for application or workspace navigation. It supplies search-oriented defaults around `prompts.search`. `SpotlightButton` provides matching triggers for ordinary, compact, chip, sidebar, mobile-sidebar, and icon placements.

The host owns keyboard bindings. `SpotlightButton` does not assume a shortcut;
set `shortcutLabel` only for a binding the host actually registers. Cloud apps
use context Commands to expose actions and shortcuts through search.

## Custom dialogs

`prompts.dialog` passes a typed `close(result)` callback to the component. Use it when the standard methods cannot express the content or actions.

The second argument is the `DialogRender` context. Register a handler with
`context.setDismissHandler` to guard Escape, backdrop clicks and the supplied
header's close button while saving or checking unsaved changes. Call `close`
when dismissal is allowed; explicit `close(result)` bypasses the guard. Disable
custom Cancel buttons while busy, or route them through `context.requestDismiss`.
Without a handler, existing dismissal behavior stays unchanged.

Every prompt keeps its header, with the title and close button, in view. When the content is taller than the dialog, only the body scrolls; the action row of `alert`, `success`, `error`, `confirm`, `prompt`, `promptNumber`, and `form` stays below it. In `prompts.dialog`, the component keeps its natural height and scrolls under the header, together with any actions it renders. A root that sets `min-h-0` or its own overflow shrinks to the dialog instead. As a flex column, it can then scroll a list with `min-h-0`, such as `ScrollArea`, above an action row that stays in view. `PanelDialog` with `PanelDialog.Footer` provides that structure ready-made. A child that should fill a `full` dialog sets its own flex sizing, for example `flex-1 min-h-0`.

The standard surface can provide the title and close row:

```tsx
const result = await prompts.dialog<"publish" | "draft">(
  (close) => (
    <div class="flex justify-end gap-2">
      <Button variant="secondary" onClick={() => close("draft")}>
        Save draft
      </Button>
      <Button onClick={() => close("publish")}>
        Publish
      </Button>
    </div>
  ),
  { title: "Publish changes", icon: "ti ti-rocket" },
);
```

For a bare surface, the caller owns all visible panel structure. `DialogHeader` remains available for that structure. A prompt opened from inside another prompt replaces it in the same frame; the underlying Solid state stays mounted until the nested prompt closes, so its inputs and scroll position are there again afterwards. See [One dialog replaces another](#one-dialog-replaces-another).

## One dialog replaces another

Dialogs never lie on top of each other. A dialog, prompt, or confirmation opened from an open dialog takes the same frame: the old content fades out in 80 ms, the frame changes to the new size in `--k2b-motion-morph` with `--k2b-ease-morph`, and the new content fades in from 110 ms, already at its final width, so it never rewraps. The backdrop stays. Focus moves into the new content at once, without waiting for the morph. Closing it, by its own button, Escape, or Back, runs the same morph backwards and returns focus to the control that opened it. A change that is interrupted turns around from where it is. On a phone, between sheets, only the height changes, from the bottom edge. With reduced motion the content and size change in one frame. The dialog announces the new level's title, and for an `alertdialog` its sentence too, through a live region inside the dialog. `panelDialogFixedOptions` keeps one size for flows that should not change size.

## The frame follows its content

A dialog takes the height of its content and reserves no room for messages. Content following is opt-in: pass `followContent: true` to `dialogCore.open` or a prompt's options for forms whose notices or fields come and go. `prompts.form`, `prompts.prompt`, and `prompts.promptNumber` enable it by default; pass `followContent: false` to disable it. General `panelDialogOptions` and `panelDialogWideOptions` keep it off; there is no separate PanelDialog form opener. For a custom form, use `{ ...panelDialogOptions, followContent: true }`.

Without opt-in, content changes use their natural layout immediately: the core neither holds the frame height nor observes content for folding. Use that default for viewers, pickers, and dialogs that read layout immediately after changing content. The morph between dialog levels works independently of this option.

For an opted-in dialog, once its entrance has finished and it has first come to rest, a notice, extra fields, or growing text folds the frame from the height you see to the new one in `--k2b-motion-fold` with `--k2b-ease-glide`. New content fades in over `--k2b-motion-fast` from 40 % of that time. Moved content and content containing or inside the focus stay visible. After first rest, while a text input (text, search, email, URL, phone, password or number), textarea, or editable text region in the level has focus, the frame may grow but does not animate a shrink; it folds to its natural height when focus leaves those fields. Checkboxes and switches do not hold height. Focusing a text field during a shrink stops it at the visible height. If a pointer is pressed inside the dialog, a running content fold stops at its visible height and further content folds wait until release or cancellation and the next frame, so a footer click lands before the footer moves. A lost release does not hold the frame indefinitely: window blur, lost pointer capture, a hidden document, or a later pointer event with no buttons pressed releases the hold. Between changes the frame holds its height; a natural size change during a fold retargets it from where the frame is, before its previous target is reached. A running child height or grid-row animation finishes before the frame folds once to its final height; paused animations do not block following or viewport and anchor corrections.

The top edge stays, so the field under the pointer stays put. If the new height would put the footer below the view, the top and height animate together from their visible positions, moving up only as far as needed. Both the first and last bottom edges stay in view. A sheet grows from its bottom edge. At its largest height the body scrolls, the footer stays, and the frame stands still. The page behind never moves.

Loading changes take their new height at once, including the change that ends loading. Mark a loading region with `aria-busy="true"`; a busy level or non-control busy region inside it suppresses folding. A loading button, including a control with `role="button"`, does not suppress the fold of a failed save notice. Changes before the first rest take their height at once; centred frames stay centred. After that, the same top-edge and footer rules apply. Frames with a size of their own do not follow: `panelDialogFixedOptions`, the workspace frame, `size: "full"`, and sheets with detents on a phone (from 64rem an adaptive sheet is a dialog and follows). Opening, closing, a window resize, and the on-screen keyboard do not start a fold; a resize releases and measures the held height again, keeping the top edge and only clamping the frame into the visible area. A resize during a fold retargets that motion from the visible geometry. Pinch zoom does not reposition the frame. Loading and pre-rest changes take their natural height even when a text field has focus. When an adaptive dialog becomes a phone sheet, its desktop top placement is released before measuring the sheet. A frame placed with `setPosition`, or anchored by its stylesheet at its top edge, keeps its place. Repeating the current `setPosition` value does nothing. A changed explicit `setPosition` during a fold ends that fold at its visible height; the new position wins, and `setPosition(null)` restores stylesheet positioning. With reduced motion the height changes in one frame.

A bare frame takes the height of its content, up to the dialog's height budget; only `size: "full"` gives it a fixed height. Content that needs a fixed height, such as a settings modal, sets that height itself, for example `height: min(86dvh, 40rem)`. A percentage such as `h-full` does not fill the dialog: the frame's height depends on the content, so the percentage has nothing to resolve against and the content keeps its own height.

```tsx
await prompts.dialog<void>(
  (close) => (
    <section class="my-dialog-surface">
      <DialogHeader
        title="Review changes"
        icon="ti ti-file-check"
        close={() => close()}
      />
      <p>The caller owns this panel background, spacing, and boundary.</p>
      <Button
        variant="secondary"
        onClick={() => void prompts.confirm("Return to the review?")}
      >
        Open nested confirmation
      </Button>
    </section>
  ),
  { surface: "bare", header: false },
);
```

## API reference

```ts
interface DialogOptions {
  signal?: AbortSignal; title?: string; ariaLabel?: string; icon?: string; confirmText?: string;
  cancelText?: string | false; variant?: "danger" | "primary" | "success" | "warning";
  size?: "small" | "medium" | "large" | "wide" | "full"; surface?: "default" | "bare"; header?: false;
  cancelBehavior?: OpenDialogOptions["cancelBehavior"]; history?: boolean; followContent?: boolean;
}

interface ConfirmOptions extends DialogOptions {
  confirmationPhrase?: string;
}

type SuccessDialogOptions = Omit<DialogOptions, "variant"> & {
  celebrate?: boolean;
};

type PromptSearchInput = {
  query: string; abortSignal: AbortSignal;
};

type PromptSearchItem<T = unknown> = {
  id?: string; label: string; desc?: string; descriptionVisual?: () => JSX.Element; icon?: string; previewUrl?: string; value?: T;
};

type PromptSearchOptions = DialogOptions & {
  placeholder?: string; icon?: string; initialQuery?: string; minQueryLength?: number; debounceMs?: number;
  emptyText?: string; noResultsText?: string;
};

type PromptFieldBase<T> = {
  label?: string | false; description?: string; placeholder?: string; required?: boolean; default?: T;
  validate?: (value: T | undefined) => string | null;
};

type FieldSchema =
  | (PromptFieldBase<string> & {
      type: "text";
      multiline?: boolean;
      lines?: number;
      maxLength?: number;
      minLength?: number;
      icon?: string;
      activeIcon?: string;
      password?: boolean;
      markdown?: boolean;
    })
  | (PromptFieldBase<number> & {
      type: "number";
      min?: number;
      max?: number;
      step?: number;
    })
  | (PromptFieldBase<string> & {
      type: "image";
      round?: boolean;
      ariaLabel?: string;
      accept?: string;
    })
  | (PromptFieldBase<string> & {
      type: "pin";
      length?: number;
      stretch?: boolean;
    })
  | (PromptFieldBase<string> & {
      type: "select";
      options: string[] | { id: string; label?: string; description?: string; icon?: string }[];
      icon?: string;
      activeIcon?: string;
      clearable?: boolean;
      searchable?: boolean;
    })
  | (PromptFieldBase<string[]> & {
      type: "tags";
      maxTags?: number;
      minTags?: number;
      icon?: string;
      activeIcon?: string;
    })
  | (PromptFieldBase<boolean> & {
      type: "boolean";
    })
  | (PromptFieldBase<string> & {
      type: "datetime";
      dateOnly?: boolean;
      optionalTime?: boolean;
    })
  | {
      type: "info";
      content: string | JSX.Element | (() => JSX.Element);
    };

type PromptFormOptions<T extends Record<string, FieldSchema>> = {
  signal?: AbortSignal; title?: string; ariaLabel?: string; icon?: string; fields: T; confirmText?: string;
  cancelText?: string | false; variant?: "danger" | "primary" | "success" | "warning"; size?: DialogOptions["size"];
  cancelBehavior?: DialogOptions["cancelBehavior"]; followContent?: boolean;
};
```

`PromptFormOptions` describes the options passed to `prompts.form`; form output has the same non-info keys, with values inferred from each field type. Optional fields can be `undefined`. `validate(value)` returns an error string or `null`, synchronously. A required boolean must be true.

`prompts.search<T>(resolve, options?)` accepts `(input: PromptSearchInput) => PromptSearchItem<T>[] | Promise<PromptSearchItem<T>[]>` and resolves to the selected **item** or `undefined`, not just its value. `openSpotlightSearch` uses that same result. Use `result?.value` for the application payload. Search cancellation aborts the resolver's signal. `minQueryLength` defaults to 0 and `debounceMs` to 180 milliseconds.

`cancelBehavior` uses `"resolve-undefined" | "ignore"` from the dialog host. Low-level `dialogCore.open(render, options?)` returns a promise for the result or `undefined`; use the [dialog host contract](#dialog-host) when composing a custom modal.

## Dialog host

Use `dialogCore` for custom dialog composition; ordinary confirmation,
forms, and search should use `prompts`.

```ts
type DialogClose<T> = (result?: T) => void;

type OpenDialogOptions = {
  primary?: "blue" | "ai";
  signal?: AbortSignal; panelClassName?: string; contentClassName?: string; followContent?: boolean;
  initialFocus?: "first-input" | "none" | ((dialog: HTMLDialogElement) => HTMLElement | null);
  cancelBehavior?: "resolve-undefined" | "ignore"; ariaLabel?: string;
  history?: boolean; historyUrl?: string;
  role?: "dialog" | "alertdialog"; ariaDescribedBy?: string;
};

type DialogRender<T> = (
  close: DialogClose<T>,
  context: {
    dialog: HTMLDialogElement;
    setModal: (modal: boolean) => void;
    setPosition: (position: { x: number; y: number } | null) => void;
    requestDismiss: () => Promise<void>;
    setDismissHandler: (handler: () => void | Promise<void>) => void;
    /** Content that arrives after opening is there: focus `target` or `initialFocus`, unless the person took it. */
    focusReady: (target?: HTMLElement | null) => void;
    /** A new view begins to load: the person's earlier actions no longer hold the focus for `focusReady`. */
    focusPending: () => void;
  },
) => JSX.Element;

type DialogCore = {
  open: <T>(view: DialogRender<T>, options?: OpenDialogOptions) => Promise<T | undefined>;
  close: (result?: unknown) => void; isOpen: () => boolean;
};
```

Use `role: "alertdialog"` for a consequential confirmation that requires a
response. Pass `ariaDescribedBy` with the ID of its consequence text so assistive
technology announces it when the dialog opens. Ordinary dialogs keep the default
`dialog` role. Both are labelled by their heading unless `ariaLabel` supplies a name.

Dialogs inherit their opener's [primary scope](../primary-scope). Use
`primary: "blue"` for an ordinary global question that can appear over AI work;
`primary: "ai"` explicitly chooses the AI palette. The dialog keeps the inherited
light or dark theme in either case. A warning tone changes the frame and icon,
while the main action keeps the chosen primary palette.

`dialogCore.open` resolves when that dialog closes. Escape/backdrop resolves
`undefined` by default; `cancelBehavior="ignore"` disables those dismissals.
`initialFocus` defaults to `"first-input"` and applies in the next animation
frame after the dialog opens. Focus that the content or a person moved before
that frame stays where it went. Until then, a dialog that opens over the page
has the browser's own pick: the content's `autofocus` element, or else its
first focusable element. A target that must take keys as the dialog opens,
such as a document that Page Down scrolls, carries `autofocus` as well as
being the `initialFocus` target. `setDismissHandler` routes Escape
and backdrop through the application's async guard; that handler must call
`close()` to complete dismissal. `dialogCore.close` addresses the top dialog.
Opening requires a browser and throws without `document`.

Custom windows can call `setModal(false)` to allow interaction with the page,
then `setModal(true)` to restore modality. This retains mounted content and
focus inside the window; the host updates page scroll locking and Escape
handling. A modeless window has no native backdrop. Escape respects handled
keyboard events and the same dismissal guard. Nested dialogs start modal and
restore the parent's mode when closed.

A dialog can open above an open `Dialog` of `@k2b/ui/v2`, such as a file
chooser above a form. A press in the upper dialog or beside it never reaches the
one below, and Escape closes the upper one first. The dialog below keeps its
values, and the focus returns to the button that opened the upper one. A window
set to `setModal(false)` lies below an open v2 dialog instead, which then takes
Escape and the press beside it.

`setPosition({ x, y })` uses viewport coordinates and fixed positioning;
`setPosition(null)` restores the panel stylesheet's positioning. Mode and
position belong to each stack entry. The caller owns dragging, responsive
limits, persistence, and modeless stacking styles. `data-k2b-follow-content` marks a frame with content following enabled. With `followContent: true`, automatic positioning that depends on the frame size must react to `k2b-frame-resize`, not to every size report: skip intermediate reports while the dialog has `data-k2b-frame-motion`, then clamp against the final size when that event fires. A changed explicit `setPosition` still takes effect during a fold. Frame heights use the fractional layout border box; CSS zoom and transforms affect its visible rectangle, not the CSS height held or animated. Do not call the native
`show()`, `showModal()`, or `close()` methods to switch modes.

### Close dialogs with Back

Pass `history: true` when Back should close a dialog instead of leaving the
page, as people expect in a phone app:

```tsx
const add = await dialogCore.open((close) => <PairingSheet close={close} />, {
  ...bottomSheetOptions,
  history: true,
});
```

Prompts take the same option, for example
`prompts.confirm("Sign out of the app?", { history: true })`; Back then
answers the prompt with `undefined`, like Cancel.

The dialog adds a same-URL history entry while it is open. Back, or the
Android back gesture, closes it and every dialog opened after it; nested
history dialogs close one Back at a time. Closing it normally removes the
entry again, and the returned promise settles only after that, so the caller
can navigate or open the next dialog right away. Dialogs closed together leave
the history in one step. After a reload, a leftover entry never reopens a
dialog or its transient state.

A dialog the URL can name passes `historyUrl` as well, such as the page
address with `?map=<id>`. Its entry then carries that address, and Back or
closing returns to the page entry beneath with its own address. After a reload
on that entry, the host may open the same dialog again with the same
`historyUrl`; the dialog then resumes the entry instead of adding one, so one
Back still leaves the dialog. `MapTile` works this way; see
[MapTile and MapDialog](/en/ui/content/map-dialog#back-and-reload). Like a
same-address traversal, the move between the dialog's entry and the page
beneath does not reach application `popstate` listeners when the browser
supports the Navigation API.

Application `popstate` listeners do not receive a Back or Forward that keeps
the address and only moves between dialog or sheet entries and the page beneath
them when the browser supports the Navigation API. Without it, only the
synthetic Back on close is suppressed; user Back and Forward still reach listeners.
A Back or Forward that changes the address still reaches them, also when
the application pushed or replaced an address while a dialog was open. If
the application replaces the address with a filtered view, closing the
dialog preserves the filter. This also applies when another dialog opens
on top or the person returns to the filtered view and opens a new dialog.

When the page leaves during a dialog's return, the caller stops waiting for
Back. Closing a dialog on `pagehide` never starts a second navigation.

When islands are disposed, for example because navigation replaces the page
content, every open dialog closes, top first, whichever code opened it. The
dismiss guard does not apply. A dialog that waits for an earlier Back never
opens once islands were disposed in the meantime. Disposal never moves
history: the entries of these dialogs, and of history dialogs closed just
before, stay in the browser for the router. The dialog core then treats them
like page entries, so a later Back onto one closes only dialogs opened after
it.

Use the option for dialogs a person opens on purpose. Leave it off for
confirmations inside another dialog, which Back closes together with their
parent. Back closes the dialog directly: the dismiss guard of
`setDismissHandler` and `cancelBehavior: "ignore"` do not apply to it. Leave
`history` off for dialogs with unsaved input and for dialogs a person must
answer.

## Accessibility

Use specific titles and action labels. Destructive confirmations should name the object and consequence. Do not hide the cancel action when cancellation is a valid path.

The shared dialog core focuses the first input, textarea, select, or button by default and owns Escape handling. Custom bodies still need semantic headings, labelled controls, native buttons, and an explicit close path.

Search results need unique, descriptive labels. A preview or icon may supplement the label but cannot replace it.

## Runtime

Prompts are browser interactions and must be called from browser code. Their content is mounted through the shared `@k2b/ui` portal into one modal dialog stack at runtime.

Do not call a prompt during server rendering. Await it from an event handler, then start the mutation only after a confirmed result.

Each dialog is a Solid root of its own, outside the island that opened it, and has its own error boundary. When the content throws while it opens or on a later update, the dialog shows "This content could not be displayed." with **Close** in a plain small frame, also for a `bare` or custom panel class, and passes the error to `reportError()`. The page and the opening island keep working, and the promise resolves `undefined` when the notice closes. Do not wrap dialog content in an `ErrorBoundary` for protection.

## Example

```tsx
const removeProject = async () => {
  const confirmed = await prompts.confirm(
    "Delete Project Atlas and its stored data?",
    {
      title: "Delete project",
      confirmText: "Delete project",
      variant: "danger",
    },
  );

  if (!confirmed) return;
  await deleteProject("atlas");
};
```

## Operation cancellation

All prompts accept an optional `signal: AbortSignal`. Aborting resolves the
prompt as cancellation and closes only that prompt, including when another
prompt has replaced it. An already-aborted signal does not mount a dialog.
Use this to tie a prompt to an operation or component lifetime; it does not
confirm or submit the form. Normal dismissal and unmount remove the listener.

Repeated Escape does not bypass an ignored or guarded dismissal. If the browser
forces the native window closed, the shared dialog core restores retained
content, including an underlying dialog after its child closes. Close custom
dialogs through the supplied callback, not the native element's `close()` method.
