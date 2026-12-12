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
- **No stacking surprises.** One dialog at a time, with its own one primary. Toasts stand above any dialog, at the bottom in the middle, at most three, the newest on top, and nothing on the page moves when one comes. They stand 16 px above the window's bottom. At every width they never stand on what stands at the bottom of a column (a pane's `foot`, a `SelectionBar` with entries chosen, an `UnsavedBar`): when such a bar under them reaches into their place, they rise to 8 px above it, and above the next one that reaches them there, as it is drawn, also in a narrow column, with several toasts, and while the page scrolls. A bar in a column beside them leaves them where they are. Toasts never leave the window: where the lifted toasts would not stand whole in it, 16 px below its top, they stay 16 px above its bottom and stand over the bar. The app sets no offset for this.

## Inside a dialog

The dialog draws its own room, so a screen never adds padding or margins to its content:

- **Off the head.** The content starts 8 px below the head, so its first part, such as a tinted notice, never touches the head's line. That line spans the dialog from edge to edge and shows while the content scrolls.
- **The same room below.** Under its last part the content keeps the room of its sides: 20 px, 16 px on the phone.
- **The title is the largest word.** No words in the content stand larger than the title. Section heads, the title of an `Empty`, a `lead` text and a figure take the title's size there.

Write a dialog with as few words as it needs:

- **No head that repeats the reason.** A head, band or notice that only says why the dialog is open, such as "Für 214 Posten fehlt die Erlaubnis zum Entsorgen", goes. The title and the button that opened it say that already.
- **A state is a sentence.** "Darf ab 16.03.2027 entsorgt werden." is a state. A list of fields with bare values, such as "Erlaubnis: keine" and "Entsorgen: geht", is not.
- **Say it once.** What a button already shows is not written again above it.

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

### Toast

`const toast = useToast()` in the component, then `toast("„Regal Archiv“ gelöscht", { undo })`. One sentence for five seconds; `undo` adds "Rückgängig", `retry` adds "Erneut versuchen" for a deed that failed, `status` adds a sign, and `bad` is announced at once. `action` offers a deed in words of its own (`{ label: "Anzeigen", onClick }`) or a link to what the deed made (`{ label: "Zum Ziel", href }` after a move to another space). The link is a real link, so it opens in a new tab and shows its address. Pressing either closes the toast. A toast has one button: `retry` comes first, then `undo`, then `action`.

While a toast with `undo` stands, Ctrl+Z (⌘Z on a Mac) presses its "Rückgängig", as a click would. With several, the newest one answers. The key does nothing while the person types in a field, in editable text, or in a dialog, where the field or the dialog keeps its own Undo, and nothing once the toast has gone. The app adds no key handler of its own.

`title` puts a short head over the sentence: `toast("Ein Rest steht oben.", { title: "2 Paare zugeordnet", status: "ok" })`. The head is 1–4 words without a full stop and says what happened; the sentence then says what follows from it or what is left to do. The head stands in the weight of a title, the sentence in the toast's normal weight, both in the toast's ink. Assistive technology reads the head first, then the sentence. Give a head only when the deed has a result and a consequence worth two lines, such as a match that left a rest. A deed that one sentence says completely stays one sentence ("Jonas Wolf entfernt"), and without `title` a toast looks and reads as it always has. On the phone a long sentence wraps under its head, and a head beside a long button can take two lines.

`keep` holds a toast with `retry` or `undo` until it is closed (its close button, or Escape after F6 reaches it, or a swipe on the phone; closing runs nothing) or its button is pressed, instead of five seconds. Use it when the deed carries input the person would otherwise lose, such as a text whose dialog has closed. Without `retry` or `undo` it does nothing: a report alone never stays. A kept toast still goes with the page's Workspace, so it never stays across a page change.

A toast floats at the bottom as the floating bars do and has their look: the page's primary blue with white words, sign and button, in every app and in light and dark. A toast with `status: "bad"` keeps the look it had before, in no app's colour: the strongest ink of the theme as its surface (near-black in light, near-white in dark) with the red sign, so a failure never looks like a success. A toast reached with F6 shows a focus ring that stands off its surface.

News that no element shows as it happens, such as a run that changed its state, is only said: `announce("Lauf 3 ist fertig.")` puts it in the live region that every `Workspace` brings; with several Workspaces the first one shown takes it. The same news twice is said twice, a burst is said as its last news and at least once a second, and said news leaves the region after five seconds. `{ assertive: true }` is for news that cannot wait, such as a run that failed.

Pending news stays with its document. Removing a Workspace during a burst lets another region in that document take the news; closing the document cancels it.

<Props of="ToastOptions" />

The call returns an id; `toast.dismiss(id)` closes just that toast without running its action, also before the Workspace's live parts load; gone or unknown ids do nothing.

### Popover

A panel or a hint behind a button; its parts and props are in [Actions and menus](/en/ui/v2/actions-and-menus).

`Popover value` is the field-value trigger for a custom picker. It fills its
`Field`, clips long values visually and keeps their full accessible text.
The caller supplies the picker, selection and form submission.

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

[States and notices](/en/ui/v2/states-and-notices)
