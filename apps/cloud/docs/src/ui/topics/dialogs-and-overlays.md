---
thumbnail: dialogs
---

# Dialogs and overlays

What stands above the page for a moment: a dialog for a short task, a question before something that cannot be taken back, and a toast that reports an action with a way back. Each one closes the same way and gives the focus back to where it came from.

## A dialog, a question, a toast

The members of a space. "Invite" opens a dialog with its fields and its own one primary; on the phone it is a sheet from the bottom. While the invitation is sent the dialog is busy, and an address it cannot send to is said in its foot. Removing a member asks first with `Dialog.confirm` and then answers with a toast and "Undo". Sending an invitation again answers with a toast that says whether it worked. Switch the state to see each one open.

<Example recipe="dialogs" height="560" default="Members" />

Everything above the page keeps these rules:

- **Focus on open.** A dialog puts the focus on its first field, else on the first action of its foot. On the phone's sheet it skips text fields, so the keyboard does not cover the sheet. `Dialog.confirm` starts on the button that says no.
- **Escape closes.** Escape closes a dialog, a menu and a popover, also a dialog with `dismissible={false}`. A dialog with `dismissible="buttons"` stays open, and so does one that is `busy`: while its main action runs (a base being made, an invitation sent), nothing closes it, not Escape, its close button, a press outside or a swipe, so its result has a place to show; the screen keeps its Cancel disabled as long. In `Dialog.confirm`, Escape answers no.
- **What a person works in stays.** From the first press or key in a dialog, it keeps its top: content that grows or shrinks after that, such as the part a choice shows, does not centre it again, so what stands above the change stays where it is and the dialog grows down, as far as its air allows, and only then up. Content that arrives before anyone works in it (it loads) still centres it. A sheet stands on the window's bottom and a `stage` has one size, so neither moves.
- **Taking away is red.** A question that deletes, removes, revokes, disconnects or discards passes `danger: true` to `Dialog.confirm`, also when a trash can bring the thing back: its agreeing button is red. The primary button of a dialog that does the same takes `danger`, and so do the entry of a menu, the action and the quiet button that ask the question. A question that only leaves, pauses, resets a view or publishes stays blue. In this repository the `confirm-danger` check finds a question, a button, an entry or an action without it.
- **The focus returns.** When it closes, the focus goes back to the button that opened it.
- **Dismissible.** A press outside and a swipe down on the sheet close a dialog. With `dismissible={false}` they do not, so nothing is lost by a stray touch (a secret shown once); Escape, the close button and the buttons of the foot still close it. With `dismissible="buttons"` Escape does not close it either; use it while work is under way in the dialog, such as an event made for a mail. `Dialog.confirm` never closes on a press outside.
- **Stacking.** One dialog opens at a time. Up to three toasts stack above it at the bottom right, newest closest to the bottom. The page stays in place. On a wide screen the stack rests 16 px above the bottom and moves up to clear the foot of a pane, a `SelectionBar` or an `UnsavedBar` by 8 px when they overlap. A bar beside the stack leaves it in place. When there is too little height for both, the stack stays over the bar. On phones the stack makes room for floating controls, the keyboard and the safe area.

## Inside a dialog

The dialog draws its own room, so a screen never adds padding or margins to its content:

- **Off the head.** The content starts 8 px below the head, so its first part, such as a tinted notice, never touches the head's line. That line spans the dialog from edge to edge and shows while the content scrolls.
- **The same room below.** Under its last part the content keeps the room of its sides: 20 px, 16 px on the phone.
- **One edge around the buttons.** The buttons at the foot stand as far from the right and from the bottom as the title stands from the left. This applies to every dialog, also to `Dialog.confirm`, and to the `foot` of a `Popover`. `foot={null}` leaves no empty bar.
- **The title is the largest word.** No words in the content stand larger than the title. Section heads, the title of an `Empty`, a `lead` text and a figure take the title's size there.

Write a dialog with as few words as it needs:

- **No head that repeats the reason.** A head, band or notice that only says why the dialog is open, such as "Permission to dispose of 214 items is missing", goes. The title and the button that opened it say that already.
- **A state is a sentence.** "Can be disposed of from 16 Mar 2027." is a state. A list of fields with bare values, such as "Permission: none" and "Disposal: allowed", is not.
- **Say it once.** What a button already shows is not written again above it.

## Escape in an element of your own

Escape closes only what is on top: what opened last closes first. This holds for up to three things above each other, such as a popover in a dialog that was opened from an unfolded row. An element of yours inside a dialog, drawer, or popover can use the key first, such as a search that empties. Listen with `on:keydown` and call `event.preventDefault()`:

```tsx
<div
  on:keydown={(event) => {
    if (event.key !== "Escape" || isComposingKey(event) || !preview()) return;
    event.preventDefault();
    setPreview();
  }}
>
```

Solid runs `onKeyDown` on an element of your own at the document. The dialog has heard the key by then and closes with what was typed in it. The `onKeyDown` of `Input` runs in time, so a search there needs nothing else. `isComposingKey` comes from `@k2b/stdlib/browser` and leaves the keys of an input method alone.

## Settings in one window

Use `SettingsDialog` for several sections of one resource. Its `title` and
`meta` identify the dialog for assistive technology. On desktop, the section
list fills the left side. The selected label heads the form on the right
unless the tab supplies a longer `heading`.
On a phone, a section picker takes the place of both the list and the heading.
Give every section a distinct label that makes sense without its group.
Put fields directly in the panel or give groups distinct `Section` titles.
For rows of settings that belong together, use a
[`SettingsCategory`](/en/ui/v2/forms-and-input/settings-category): one card with its
title, and a fold for settings that people need rarely.

Render the dialog when the user opens settings and unmount it in `onClose`.
It provides its own window. Give each tab a unique, stable `id` of up to
64 characters. Start with an ASCII letter, then use ASCII letters, digits,
hyphens or underscores. Use `initialTab` for the opening section. If the ID is
missing or unknown, the first available section opens. Arrow keys move between
categories, and Home and End go to the first and last.

For a shortcut inside a panel, read `const dialog = useSettingsDialog()`
in the component. Call `dialog?.openTab(id)` in the click handler to focus
the target tab or the phone picker. The dialog ignores a missing category
and keeps the current panel open during a save, confirmation or detail view.

Visited panels keep their inputs and scroll positions. Discard and Save appear
at the bottom right of the form when any section has changes. A failed save
keeps the draft and the error visible across section changes. The close button
and Escape ask before discarding changes. Closing returns focus to the opener.
Use `settings.openDetail` for a separate item editor and `settings.ask` for an
inline question.

When permissions change, remove the unavailable tab from `tabs`. This
unmounts its panel. If it was selected, the first available tab takes its
place. Adding a tab keeps the current category selected. Register a
category's save inside its component when the save must
end with that category. Other sections keep their drafts.

A linked settings page can keep its own navigation and place `SettingsBar` last
in its pane. Below an `h2` on that page,
wrap a group of fields and sections in `SettingsContent`. It keeps the same
compact spacing and puts section titles at level three. The page still owns
scrolling. Inside a dialog tab, the tab already provides that layout.

```tsx
const settings = createSettings();
const draft = createDraft({ name: project.name });
settings.add({
  changes: () => describeChanges(draft, { name: "Name" }),
  invalid: () => !draft.value().name.trim(),
  discard: draft.discard,
  save: async () => {
    const sent = draft.value();
    draft.saved(await storeName(sent), sent);
  },
});

return (
  <SettingsDialog title="Project settings" meta={draft.stored().name} settings={settings} onClose={close}
    tabs={[{
      id: "general", label: "General", icon: "id",
      content: () => (
        <Field name="name" label="Name" required>
          <Input value={draft.value().name} onInput={name => draft.set("name", name)} />
        </Field>
      ),
    }, {
      id: "access", label: "Access", icon: "shield",
      content: () => <ProjectAccess settings={settings} project={project} />,
    }]}
  />
);
```

Register one part for each independent save. Each part acknowledges its saved
values before returning. If a later part throws, the earlier values stay saved
and a retry skips them. Give `describeChanges` labels only for values safe to
display. Describe a password change by its field name alone.

## Dialog or a page of its own?

### Dialog

- A short task that belongs to the page behind it: invite a person, save as a template.
- A few fields; the page stays where it was when it closes.
- On the phone the same dialog is a sheet.
- A dialog about one thing carries that thing's sign and one line of facts in its head (`mark`, `meta`): "Export workshop" with the base's sign, "New base from a file" with the file's name and size.

### A page of its own

- A long form, or one a person comes back to: a new order, a record.
- It has an address, so reload, back and a link show it again.
- See [Forms and input](/en/ui/v2/forms-and-input).

## Parts

Each part in one line. Props are generated from the types of `@k2b/ui/v2`, so this list cannot fall behind the code.

### Dialog

Use a dialog for one short task that belongs to the page behind it, such as inviting a person. A form with more than about six fields deserves a page of its own.

- Keep the open state in your component and pass it as `open` with `onOpenChange`.
- Put the buttons in `foot`, the main action last.
- Set `busy` while the main action runs. Nothing closes the dialog until you clear it.
- Show a failed save with `status`, right beside the button that failed.
- For a yes-or-no question use [`Dialog.confirm`](/en/ui/v2/dialogs-and-overlays/dialog-confirm), for several groups of settings use [`SettingsDialog`](/en/ui/v2/dialogs-and-overlays#settings-in-one-window).

#### Details

- **Focus.** It starts on the first field, or on the first button in `foot` when there is none. `firstFocus` names another field, such as the name below a question that is answered already. On a phone it skips text fields, so the keyboard does not cover the dialog. When the dialog closes, the focus returns to what opened it.
- **Closing.** Escape, the close button, a press outside and a swipe down on a phone all call `onOpenChange(false)`. With `dismissible={false}` a press outside and a swipe do nothing; use it when something would be lost, such as a secret shown once.
- **While `busy`.** The close button is disabled for you. Disable your own Cancel button yourself.
- **Width.** The default fits a form. Take `wide` for a list or a table, and `stage` for a task in several columns, such as choosing files. A stage keeps one size, and its columns scroll on their own.
- **Phone.** Below 1024 px the dialog comes up from the bottom. `footStart` is not shown there, so offer that action in another place as well.
- **Status.** Screen readers announce it whenever its words change. Write a failure as `<Text tone="bad">…</Text>`. While `status` has words, it takes the place of `footStart`. Keep it to two lines: in a `wide` dialog and on a phone they have their place from the start, so no field moves when the words come or go. Pass `undefined` while there is nothing to say.
- **Changes saved as a whole.** A dialog in which people change a list and save once takes an [UnsavedBar](/en/ui/v2/forms-and-input/unsaved-bar) as its `foot`. It is one low line that keeps its height as long as its `saveLabel` is short, and `idle` says what stands there while nothing is open.
- **Headings.** The title is a level 2 heading, and a `Section` inside starts at level 3.
- **Spacing.** The dialog pads its content. Do not add margins of your own.

<Props of="Dialog" />

### Dialog.confirm

Ask only before something that cannot be undone. For everything else, act at once and offer `undo` in a [toast](/en/ui/v2/dialogs-and-overlays/toast).

`Dialog.confirm` is a function you call, not a component you render. It returns a promise: `true` when the person agrees, `false` for every other way out.

```tsx
const remove = async () => {
  const agreed = await Dialog.confirm({
    title: "Delete invoice IN-1840?",
    confirm: "Delete invoice",
    danger: true,
  });
  if (agreed) await deleteInvoice("IN-1840");
};
```

Put the question in `title`, and name the action on the button: “Delete invoice”, not “OK”. Set `danger` when agreeing deletes, removes, revokes or discards something, also when a trash can bring it back.

#### Details

- **Focus.** It starts on the button that says no, so Enter never agrees by accident. Escape says no. A press outside does nothing.
- **From a menu.** Do not return the promise from a menu entry, or the menu stays open while the question waits. Write `onClick: () => void remove()`.
- **From a popover.** The popover and what was typed in it stay open. After the answer the focus returns to it.
- **Leaving the page.** If the `Workspace` that shows the question is removed, the promise resolves to `false`.

<Props of="ConfirmOptions" />

### SearchDialog

Use it for one search across the whole app. To filter the list on the current page, use a [`FilterBar`](/en/ui/v2/filter-sort-group) or a search field in the head.

The dialog is only the frame. Put a [`SearchHead`](/en/ui/v2/dialogs-and-overlays/search-head) at its top and the results in a [`List`](/en/ui/v2/lists-and-tables/list) with `results` below it. Keep the head mounted while results load, and show a failed search where the results stand.

#### Details

- **Focus.** It starts in the first text field and returns to the opener when the dialog closes.
- **Closing.** Escape and a press outside close it. On a phone it fills the screen, so nobody can press outside: “Cancel” in the head is the way out.
- **A step inside.** If a result opens a preview in the dialog, handle Escape there with [`on:keydown`](#escape-in-an-element-of-your-own) and call `event.preventDefault()`. The first Escape then returns to the results, the next one closes the dialog.
- **Name.** The dialog has no title of its own. `label` is what screen readers say.

<Props of="SearchDialog" />

### SearchHead

Use it as the head of a `SearchDialog`. In the head of a page or a pane, use an [`Input`](/en/ui/v2/forms-and-input/input) with `type="search"` instead.

The focus stays in the field while the arrow keys move a mark through the results. Your code keeps the words and the marked result:

```tsx
const [query, setQuery] = createSignal("");
const [position, setPosition] = createSignal(0);
const marked = () => found()[position()];

<Pane
  head={
    <SearchHead
      label="Search invoices"
      value={query()}
      onInput={(words) => {
        setPosition(0);
        setQuery(words);
      }}
      onKeyDown={onKeyDown}
      results={{ controls: "invoices", expanded: found().length > 0, active: marked() && `invoices-${marked()!.id}` }}
      onCancel={() => setOpen(false)}
    />
  }
>
  <List label="Invoices" results={{ id: "invoices", marked: marked()?.id }}>
    <For each={found()}>{(invoice) => <Row value={invoice.id} lines={[invoice.name]} href={invoice.href} />}</For>
  </List>
</Pane>
```

#### Details

- **Keys.** In `onKeyDown`, move the mark with ↑ and ↓, open the marked result with Enter, and call `event.preventDefault()` for each of them. Return early when `isComposingKey(event)` from `@k2b/stdlib/browser` is true: the person is still composing a character.
- **Marked result.** Mark the first result again after every change of the words. The list scrolls the marked one into view.
- **Screen readers.** They hear the marked result only when `results.active` is the id of its row. A `List` with `results` names each row `<id>-<value>`.
- **Closing.** Escape closes the dialog. Below 1024 px a button “Cancel” stands in place of “Esc” and calls `onCancel`.
- **Before and after the field.** `start` holds what narrows the search, `end` a sign that it runs. Keep the room of that sign while it is hidden, so the field does not change its width.

<Props of="SearchHead" />

### Toast

Use a toast to say that something just happened, and offer the way back. Get the function once in your component, then call it after the action:

```tsx
const toast = useToast();
toast("Invoice archived", { undo: () => restore(invoice) });
```

- A plain confirmation is one short sentence: `toast("Link copied", { status: "ok" })`.
- After an action that failed, set `status: "bad"` and offer `retry`.
- A problem that stays belongs in the page: use a [`Notice`](/en/ui/v2/states-and-notices/notice), or [`Failed`](/en/ui/v2/states-and-notices/failed) when content did not load.

#### Details

- **How long.** A toast stays for five seconds. Hovering or focusing it pauses the time. `keep` holds it until someone closes it or presses its button, but only together with `undo` or `retry`. Use it when the person would lose something they typed.
- **One button.** A toast shows one action. If you pass several, `retry` wins over `undo`, and `undo` over `action`. Pressing it closes the toast. Closing the toast never runs it.
- **Links.** `action: { label: "Open folder", href }` is a real link and opens in a new tab as usual.
- **Title.** Set `title` only when the message needs a second line. Use one to four words without a full stop.
- **Undo by keyboard.** Ctrl+Z, or ⌘Z on a Mac, presses the newest “Undo”, except while the person types in a field or works in a dialog. Do not add a key handler of your own.
- **Focus.** A toast never takes the focus. F6 moves to the toasts, Escape closes the focused one.
- **Several toasts.** At most three show at a time. A plain report that repeats replaces the earlier one.
- **Page change.** Toasts belong to the page’s `Workspace` and leave with it. Without a `Workspace` they leave with the component that called `useToast`.
- **Closing from code.** The call returns an id. `toast.dismiss(id)` closes that toast without running its action, and ignores an id that is gone.

For screen readers, a toast announces itself, and `status: "bad"` is read at once. When something changes that neither a toast nor the focused control reports, call `announce("Run 3 is complete.")`. Add `{ assertive: true }` only for something urgent, such as a failed run. When updates follow each other quickly, only the latest is read, at least once a second.

<Props of="ToastOptions" />

### Popover

Use a popover for a closer look at one thing next to its button: a few facts, a short explanation, some boxes to tick. The page behind it stays usable.

- For a list of actions or choices use a [`Menu`](/en/ui/v2/actions-and-menus/menu).
- For one or two fields, such as a due date, give it a `foot` with the buttons. For a longer form use a [`Dialog`](/en/ui/v2/dialogs-and-overlays/dialog).
- With `tip` instead of `content` it is a short hint on one element. Never put anything in a hint that people must know: it shows on hover and keyboard focus only.

Its props are listed in [Actions and menus](/en/ui/v2/actions-and-menus/popover).

## Not in v2 yet

A dialog with steps (a wizard) is not there either; write `// k2b-ui gap: dialog steps` at that place.

## Do and don't

### Do

- Give a dialog its own one primary in its foot, the main one last.
- Ask with `Dialog.confirm` only before what cannot be taken back; for the rest, do it and offer `undo` in the toast.
- Keep the open state of a dialog in the screen (`open` and `onOpenChange`).
- Write a toast as one sentence about the action: "Jonas Wolf removed". When it also says what follows, give it a `title` of 1–4 words: "2 pairs matched" over "The remaining item is shown above.".

### Don't

- Open a dialog from a dialog; put the next step in the same one.
- Use a toast for a problem at a place; that is a `Notice` or `Failed` there. Nor give it a `title` that repeats its sentence or ends with a full stop.
- Confirm a dialog with `Workspace primary` or with a button on the page behind it.
- Return a Promise from a menu entry that opens `Dialog.confirm`; the menu would stay open and busy while it asks.

## Next

[Record and detail](/en/ui/v2/record-and-detail)
