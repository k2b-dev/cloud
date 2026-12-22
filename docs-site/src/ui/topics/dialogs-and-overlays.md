---
thumbnail: dialogs
---

# Dialogs and overlays

What stands above the page for a moment: a dialog for a short task, a question before something that cannot be taken back, and a toast that reports a deed with a way back. Each one closes the same way and gives the focus back to where it came from.

## A dialog, a question, a toast

The members of a space. "Einladen" opens a dialog with its fields and its own one primary; on the phone it is a sheet from the bottom. While the invitation is sent the dialog is busy, and an address it cannot send to is said in its foot. Removing a member asks first with `Dialog.confirm` and then answers with a toast and "Rückgängig". Sending an invitation again answers with a toast that says whether it worked. Switch the state to see each one open.

<Example recipe="dialogs" height="560" default="Members" />

Everything above the page keeps these rules:

- **Focus on open.** A dialog puts the focus on its first field, else on the first action of its foot. On the phone's sheet it skips text fields, so the keyboard does not cover the sheet. `Dialog.confirm` starts on the button that says no.
- **Escape closes.** Escape closes a dialog, a menu and a popover, also a dialog with `dismissible={false}`. The one exception is a dialog that is `busy`: while its main action runs (a base being made, an invitation sent), nothing closes it, not Escape, its close button, a press outside or a swipe, so its result has a place to show; the screen keeps its Cancel disabled as long. In `Dialog.confirm`, Escape answers no.
- **What a person works in stays.** From the first press or key in a dialog, it keeps its top: content that grows or shrinks after that, such as the part a choice shows, does not centre it again, so what stands above the change stays where it is and the dialog grows down, as far as its air allows, and only then up. Content that arrives before anyone works in it (it loads) still centres it. A sheet stands on the window's bottom and a `stage` has one size, so neither moves.
- **Destroying says so.** A question before a deed that cannot be taken back, such as "Endgültig löschen", passes `danger: true` to `Dialog.confirm`: its agreeing button is red.
- **The focus returns.** When it closes, the focus goes back to the button that opened it.
- **Dismissible.** A press outside and a swipe down on the sheet close a dialog. With `dismissible={false}` they do not, so nothing is lost by a stray touch (a secret shown once); Escape, the close button and the buttons of the foot still close it. `Dialog.confirm` never closes on a press outside.
- **Stacking.** One dialog opens at a time. Up to three toasts stack above it at the bottom right, newest closest to the bottom. The page stays in place. On a wide screen the stack rests 16 px above the bottom and moves up to clear the foot of a pane, a `SelectionBar` or an `UnsavedBar` by 8 px when they overlap. A bar beside the stack leaves it in place. When there is too little height for both, the stack stays over the bar. On phones the stack makes room for floating controls, the keyboard and the safe area.

## Inside a dialog

The dialog draws its own room, so a screen never adds padding or margins to its content:

- **Off the head.** The content starts 8 px below the head, so its first part, such as a tinted notice, never touches the head's line. That line spans the dialog from edge to edge and shows while the content scrolls.
- **The same room below.** Under its last part the content keeps the room of its sides: 20 px, 16 px on the phone.
- **The title is the largest word.** No words in the content stand larger than the title. Section heads, the title of an `Empty`, a `lead` text and a figure take the title's size there.

Write a dialog with as few words as it needs:

- **No head that repeats the reason.** A head, band or notice that only says why the dialog is open, such as "Für 214 Posten fehlt die Erlaubnis zum Entsorgen", goes. The title and the button that opened it say that already.
- **A state is a sentence.** "Darf ab 16.03.2027 entsorgt werden." is a state. A list of fields with bare values, such as "Erlaubnis: keine" and "Entsorgen: geht", is not.
- **Say it once.** What a button already shows is not written again above it.

## Settings in one window

Use `SettingsDialog` for several sections of one resource. Its `title` and
`meta` identify the dialog for assistive technology. On desktop, the section
list fills the left side. The selected label heads the form on the right
unless the tab supplies a longer `heading`.
On a phone, a section picker takes the place of both the list and the heading.
Give every section a distinct label that makes sense without its group.
Put fields directly in the panel or give groups distinct `Section` titles.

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
- A dialog about one thing carries that thing's sign and one line of facts in its head (`mark`, `meta`): "Werkstatt exportieren" with the base's sign, "Neue Base aus einer Datei" with the file's name and size.

### A page of its own

- A long form, or one a person comes back to: a new order, a record.
- It has an address, so reload, back and a link show it again.
- See [Forms and input](/en/ui/v2/forms-and-input).

## Parts

Each part in one line. Props are generated from the types of `@k2b/ui/v2`, so this list cannot fall behind the code.

### Dialog

The one dialog: 480 px in the middle of the window (560 px by itself when its form puts the labels beside the controls with `Field.Beside`; 720 px with `wide`, for a list, a table or settings in sections; 1120 × 720 px with `stage`, for a whole task in columns such as choosing files, one size that never moves), a sheet from the bottom below 1024 px, with a grip on its top edge (a swipe down closes it) and its close button in the head. Head, content and foot are parts of one thing; the content scrolls, and a hairline shows where more of it lies. `status` puts one quiet line before the buttons of the foot, such as how much of a limit a choice takes, or, in `Text tone="bad"`, why the main action failed: said there, a failure moves nothing, and a long failure wraps as plain words do. `footStart` puts a quiet way to another task at the start of the foot, such as "Aus einer Datei" beside the buttons of "Neue Base"; while the status has words they take its place, and the phone's sheet leaves it out, so the screen offers that task another way there. The status is a live region from the dialog's opening on, so its first words are announced. On the phone's sheet the status always stands on a line of its own above the buttons, which keep their 48 px, size and place whether it comes or goes. A status too long to stand beside the buttons, such as what is left of a payment, takes a line of its own above them and wraps there; the buttons keep their place at the end of the line under it, and a short status brings the foot back to one line. A status that changes while the dialog is open, such as what is left of a payment as a person types, never moves what the person works in: the dialog keeps its top and is not centred again, so the content and its fields stay where they are, and it grows down by the status's lines while it has air under it. Only then does the content give room and scroll, never past the end of the field that has the focus, which stays whole in sight; where even that does not fit, the dialog moves up as far as it must, and only then does the content scroll as little as shows the whole field. A sheet is the one exception to growing: it stands on the window's bottom, so growing would move its top and the field under the finger. Its box stays, and its content gives the room, down to that field, then scrolls as little as shows it; the sheet grows up only where the field itself would not fit. Both protect the field. A short status gives everything back. A window that changes size while the status is long lays the dialog out anew inside it, with the field whole in sight.

<Props of="Dialog" />

### Dialog.confirm

`await Dialog.confirm({ title, confirm })` asks before something that cannot be taken back and resolves `true` when the person agrees. An alert dialog without a close button, never a sheet.

<Props of="ConfirmOptions" />

A question opened from a native popover keeps that popover and its draft open; answering or Escape returns focus to the control inside it, and a second Escape closes the popover.

### SearchDialog

Use this frame for an app-wide search. Supply the field, results and a visible close button. The first text field gets focus when the dialog opens.

<Props of="SearchDialog" />

In this excerpt, `results` renders the matches for the current query. Keep the field mounted while loading and show a retry in the results area if the request fails.

```tsx
import { Bar, Button, Input, Pane, SearchDialog } from "@k2b/ui/v2";
import { createSignal, type JSX } from "solid-js";

export function Search(props: { results: (query: string) => JSX.Element }) {
  const [open, setOpen] = createSignal(false);
  const [query, setQuery] = createSignal("");
  return (
    <>
      <Button onClick={() => setOpen(true)}>Search</Button>
      <SearchDialog label="Search projects" open={open()} onOpenChange={setOpen}>
        <Pane head={
          <Bar
            start={<Input type="search" label="Project name" value={query()} onInput={setQuery} />}
            end={<Button onClick={() => setOpen(false)}>Close</Button>}
          />
        }>
          {props.results(query())}
        </Pane>
      </SearchDialog>
    </>
  );
}
```

On a phone the dialog fills the screen. If a result opens a preview inside it, handle Escape in the preview and call `event.preventDefault()` to return to the results. The next Escape closes the dialog and restores focus to the opener.

### Toast

On phones, a toast moves above an open menu so you can still tap its entries.

Call `const toast = useToast()` in the component. To confirm a deletion, use `toast("„Regal Archiv“ gelöscht", { undo })`. The message stays for five seconds. `undo` adds "Rückgängig" and `retry` adds "Erneut versuchen". For a custom action, pass `action: { label: "Anzeigen", onClick }` or a link such as `action: { label: "Zum Ziel", href }`. The link supports opening in a new tab. Invoking the action closes the toast. If several actions are supplied, only the first of `retry`, `undo` and `action` appears. The `status` option sets the icon. Assistive technology announces `bad` immediately.

While a toast with `undo` stands, Ctrl+Z (⌘Z on a Mac) presses its "Rückgängig", as a click would. With several, the newest one answers. The key does nothing while the person types in a field, in editable text, or in a dialog, where the field or the dialog keeps its own Undo, and nothing once the toast has gone. The app adds no key handler of its own.

Use `title` when a result needs a second line to explain what remains, as in `toast("Ein Rest steht oben.", { title: "2 Paare zugeordnet", status: "ok" })`. The heading uses one to four words without a full stop. The detail wraps underneath in smaller, lighter text. Assistive technology reads the heading first. The action starts on its own line below the message, aligned with the text. The close button stays at the top right.

`keep` holds a toast with `retry` or `undo` until it is closed (its close button, or Escape after F6 reaches it, or a swipe on the phone; closing runs nothing) or its button is pressed, instead of five seconds. Use it when the deed carries input the person would otherwise lose, such as a text whose dialog has closed. Without `retry` or `undo` it does nothing: a report alone never stays. A kept toast still goes with the page's Workspace, so it never stays across a page change.

Toasts have a white surface in both themes. A simple report such as `toast("Kopiert", { status: "ok" })` shows just an icon and the message. Repeating the same report replaces it and starts the five seconds again. Each action keeps its own toast, even if the labels match.

Without a `Workspace`, islands on the same page still share one stack.
The newest Undo action answers the keyboard. When a component leaves,
its messages disappear and the other components keep theirs. If two
components show the same report, the last one to show it owns it.

A toast with a title, an action or an error includes a close button. Closing leaves its action untouched. F6 focuses the stack, Escape closes the focused toast, and hovering or focusing pauses the timer. A green check indicates success, a red alert indicates failure, and a neutral information icon accompanies other reports.

Use `announce("Lauf 3 ist fertig.")` to tell a screen reader about a change that no focused control reports. Reserve `{ assertive: true }` for an urgent update, such as a failed run. A toast already announces its own message.

The first visible `Workspace` receives the update. A page without one prepares its own live regions. All islands in the document share these regions, even when they load the library separately. If a Workspace closes before delivery, the next visible region receives the update. Closing the document cancels pending updates.

Within a burst, only the last update of each priority is announced. A continuous stream produces an update at least once a second. Two separate bursts can repeat the same text. Updates leave the region after five seconds. On pages that also use the original `@k2b/ui` entry, individual confirmations such as copying a link remain independent.

<Props of="ToastOptions" />

The call returns an id; `toast.dismiss(id)` closes just that toast without running its action, also before the Workspace's live parts load; gone or unknown ids do nothing.

### Popover

A panel or a hint behind a button; its parts and props are in [Actions and menus](/en/ui/v2/actions-and-menus).

## Not in v2 yet

A dialog with steps (a wizard) is not there either; write `// k2b-ui gap: dialog steps` at that place.

## Do and don't

### Do

- Give a dialog its own one primary in its foot, the main one last.
- Ask with `Dialog.confirm` only before what cannot be taken back; for the rest, do it and offer `undo` in the toast.
- Keep the open state of a dialog in the screen (`open` and `onOpenChange`).
- Write a toast as one sentence about the deed: "Jonas Wolf entfernt". When it also says what follows, give it a `title` of 1–4 words: "2 Paare zugeordnet" over "Ein Rest steht oben.".

### Don't

- Open a dialog from a dialog; put the next step in the same one.
- Use a toast for a problem at a place; that is a `Notice` or `Failed` there. Nor give it a `title` that repeats its sentence or ends with a full stop.
- Confirm a dialog with `Workspace primary` or with a button on the page behind it.
- Return a Promise from a menu entry that opens `Dialog.confirm`; the menu would stay open and busy while it asks.

## Next

[Record and detail](/en/ui/v2/record-and-detail)
