# Changelog

## 0.105.0

### Minor Changes

- d4380fa: In a dialog that collects changes, such as the one for access, the line with **Discard** and **Save** is low: 44 px instead of 76 px, and 52 px on phones and touch screens. Its buttons still react on 44 px there. The access dialog shows **Close** in the same line while nothing is open, so its foot keeps its height at the first change. After a failed save, the line grows over the end of the content. The buttons and what you read stay where they are, and the field you are writing in is never covered.
  
  In `@k2b/ui/v2`, an `UnsavedBar` that is the `foot` of a `Dialog`, or stands directly in it, gets this line without a change. Inside an element of your own there, such as a `<div>`, the bar looks and works as before. Two options are new. `idle` says what stands in the line while nothing is open, such as a **Close** button, so the first change moves nothing. For that, the words of `saveLabel` have to fit beside the number, for example "Save", "Preview" or "Review changes": longer words take a second row. `onShow` turns the number and its words into one button that shows what changes. In a dialog, Escape belongs to the dialog and not to the bar, so ask in `onOpenChange` before open changes are lost. A bar on a page and dialogs with ordinary buttons look and work as before, with one correction: Escape closes a dialog or a menu that is open above a page and no longer discards the change on the page at the same time.
- e254dd0: Comments in a note stand on cards beside their passage, with a field for replies, wherever 200 pixels are free there. Next to a wide table or a chart, in a narrow window and on a phone, the face of the author stands at the edge instead, and a click opens the same card at the passage. Tables and charts keep the full width of the note when it has comments. While you answer, the cursor stays in the field, also when somebody else comments, resolves the thread, or the window changes.
- d5ce726: A note in Notebooks takes the whole width: the column **Details** beside it is gone, and everything it held has a place in the note. **⋯** in the bar has the actions: favorite, link, **Edit with AI**, the version history, the network of notes, copying, export, print, duplicate, template and delete. The faces in the bar open who is here and lead to where someone writes. Without a connection the bar says when the note was saved last and offers **Reconnect**. The tags stand under the title with the contents to their right. The bar names the style of the line you are in and keeps its width when you move through the text. The list of named tables and lists is gone; charts and queries still use the names.
- 435209a: The color picker has a color wheel, the code, and RGB with a switch to HSL. In browsers that support it, a button picks a color from the screen. The picker loads on its own, so a page does not get heavier at its start.
  
  - A code that is no color stays in its field with the reason below it. It used to go back to the last color without a word.
  - A drag, or an arrow key that is held down, is one change to save. Escape during either brings the old color back.
  - Where a row of colors stands in a form, the code is now in the picker and no longer beside the row. The palette button at the end of the row opens it.
  - With "no color", the wheel starts at blue instead of black.
  - The words of some colored tags are darker, or lighter on a dark page, so they can be read on every color.
  - On a phone, the picker opens as a sheet.

### Patch Changes

- 47791c0: A note, a mail and every other text editor load about 4 KB less code before you can write. Code that nothing used is left out, and in a shared mail the cursors of other people load right after the text: they appear by themselves a moment later. If they cannot load, you go on writing and they come with the next try. Somebody else can add a cell to a short table row while you compose a word there. That word is no longer lost: it goes into the cell if it is empty, and otherwise you get it back.
- da328c6: Long lists and long tables on a phone scroll faster in Chrome and Edge. Since the last release, the browser worked on every row in view again at each step, and not only on the rows that came in. Nothing looks different.
- 7839beb: A mistake in an email template no longer stops sign-in links, password resets, and other emails. Cloud refuses a template with a placeholder that its email does not know, on the page, through the API, and with `cld`, and names the wrong placeholder and the allowed ones. When a template stored earlier cannot be filled, Cloud sends the text it ships with, and the settings page shows what is wrong with it. The same applies to the global instructions of the AI: instructions that cannot be filled are left out instead of reaching the model unfilled.
  
  The reminder about an expiring account names the kind of account in words, and the links and the sentence at the end of an email are in the language of its subject. The link suggestion of `TemplateEditor` inserts an address that the template knows.
  
  For applications: a setting of the kind `template` with `templateVars` refuses a placeholder that `templateVars` does not name, so list every one. `renderTemplateSetting` fills such a setting and falls back to its default. A part that one value does not have, such as the second word of a name, stays empty. Use `renderLiquidTemplate` with `lenient: true` to fill other templates the same way. The entry of a setting can carry `templateProblem`.
- e416da9: **Mail:** What you type stays in the reply you are writing, also while Mail waits for the server. If you take a message back and then answer somebody else or write a note, what you have open stays as it is, and a notice offers the reply that came back. This counts for **Undo** in the notification and at the message, for a cancelled send and for a recovery draft. If you choose **Reply** and **Reply all** shortly after each other, the last choice decides who gets the mail. The reply takes no letters while it changes, and the cursor stays at its place. Half an address in a recipient field stays too. If Mail does not answer, your text and the recipients stay as you see them, and your next choice still counts.
- d838be1: A long table does less work while it scrolls, most of all in Safari. At each step the browser styles only the rows that come into view, where it used to style every row in view again. A row with two actions, or with a "…" that is always in sight, puts less into the page than before, and opening the menu of one row no longer touches the other rows. Nothing looks different.
- Updated dependencies [47791c0]
- Updated dependencies [da328c6]
- Updated dependencies [7839beb]
- Updated dependencies [d4380fa]
- Updated dependencies [435209a]
- Updated dependencies [435209a]
- Updated dependencies [d838be1]
  - @k2b/ui@0.86.0
  - @k2b/cloud@0.94.0
  - @k2b/editor@0.25.1

## 0.104.0

### Minor Changes

- 970eee9: "Find a setting" in your account opens the Cloud search with the filter "My account". It lists every setting your account has, with the page it is on, and opens the page at that setting. From any page, type `#profile` or `#profil` in the Cloud search to get the same list, or just a word such as "passkey" or "quiet". You find only what you have, for example a password only with a FreeIPA account.
- 251d9a4: Cloud shows the icons of Tabler 3.61.0. A page loads only the parts of the icon font whose icons it shows, 41 to 121 KB on a phone and 121 to 162 KB on a desktop instead of 507 KB, so the icons appear earlier on a slow connection. The place of an icon that is still loading stays empty. A note can have one of 466 more icons, and 39 icons have a new drawing. The Cloud app for phones keeps the whole icon font, so an icon you first meet without a network still appears. The stylesheet `@k2b/ui/icons/tabler.css` now names about fifty font files: serve all of them, and keep your bundler from writing them into the stylesheet. Serve `tabler-icons-complete.woff2` with `Cache-Control: no-cache` and an `ETag` or `Last-Modified`, because its name stays the same in every version. The README of `@k2b/ui` has an example for Bun.
- d38697a: A column of a table can lead its words with a small sign (`Column icon`), such as the way of a payment. All words of the column still start on one line.
- 476f13f: A link that stands alone, such as a person in a fact, a name under a title or a value in a table, no longer has a line
  under it at rest. The line comes under the pointer and with keyboard focus. The titles of rows that open work the same way,
  as the names in tables already did. A link in a sentence keeps its line. On touch screens a link that stands alone keeps
  its line, and with forced colours every link does. `Text href`, `Row` and the parts around them decide this by the place
  of the link. Any other element beside the link counts as words, even an empty one. In an element of the application the
  link keeps its line. If it is the whole value there, set `data-link-alone` on the element.
- 18fb791: Rows of settings stay where they are while you type, reset, save or see an error. Each row has three fixed places: its name and sentence, the previous or default value, and the control. In a narrow column the previous value takes the place of the sentence, and an error comes before both. A text that is too long for its place is cut and opens on focus. Pulse, Venue and the health check settings of Observability show the settings of each topic in one card. In a settings row, a text of several lines has three lines at least, such as the description of a notebook.
  
  In `@k2b/ui/v2`, the new `SettingsCategory` shows one topic of settings: `title`, `summary`, an optional `warning`, and a card with its `Setting`s. `rare` folds settings that people need rarely; the fold says how many of them changed and opens when one has an error. `Setting` takes `default` for the value that applies when nobody sets one. In a `Setting`, all number fields have the same width, a unit given as plain text (`end="h"`) is read with the name, a text of several lines keeps its height, and a password never shows its previous value.
- f52bcc7: My account shows the number of waiting approvals beside **Activity** on every page, and it follows your decisions without a
  reload. Picture and name stand on the profile only: each page starts with its title and its own content, and the
  navigation is one list.
- 6e8d714: **My account → Activity** has three tabs: **History**, **Notifications** and **Approvals**, which shows how many requests wait. The history and the notifications are tables with a heading for each day. The numbers of denied and failed entries beside the filters count the whole range; one press shows only those entries, and a second press shows everything again. A list that cannot be loaded says so and offers to try again. Every address of before still opens the right tab.
- 9ca422b: On a phone, the text of an opened message appears sooner. Mail sets up the reply editor after the text now. Whoever taps **Reply** at once can write immediately, and the editor takes over every word. If you leave the conversation before the editor is ready, these first words are lost. **Reply** on another message keeps the reply you started. A double tap on **Reply**, **Forward** or **Internal note** no longer chooses something else, also on the desktop. In the chat view, the messages and the buttons above the reply stay where they are when the editor appears.
- 29d515b: The white field of a switch such as "Day | Week | Month" now glides to the new choice instead of jumping there. This holds for `SegmentedControl` of `@k2b/ui` and `@k2b/ui/v2` and for every place drawn like it. A control an application draws itself from the `--k2-seg-*` tokens does the same with `ref={segmentedGlide}` from `@k2b/ui`. With reduced motion the field stands at the new value at once.
- 6ac0914: Chat no longer shows how many accounts can find a channel. "Create channel" and "Save" work as soon as the form is filled in, because nothing is counted first. When the server refuses a channel, for example because a group was deleted meanwhile, the reason stands at the field that it is about, the focus goes there, and everything you entered stays. The API still answers how many accounts an audience has.
- aa45680: A table column can now be shown only below a width of its pane, with `below`, the counterpart of `from`. So a table shows one column "Amount" where it has little room, and "We receive" and "We pay" in its place where it has more. The browser switches between them with CSS alone, already in the first picture from the server.
  
  With the same number in `below` and `from`, exactly one of the two forms shows at every width. In the column menu, a column that gives way to others at this width says "When space is tight".
- e6d0fa9: Gustav asks before "Answer again" deletes later messages, and says how many. This holds for Answer again, More detailed, More concise and Edit and try again. At the newest answer nothing changes. A host that draws its own "Edit and try again" dialog through `messageDialogs` can pass the words in its field and a `leave` function to `send`, so the question takes the dialog's place.
- 06147c2: Tables in the text editor work like a spreadsheet: one click selects a cell and typing replaces its content, and a
  second click, Enter or F2 opens it. Several cells can be selected, copied, pasted and emptied together. Text that you
  type next to a table stays text. When text cannot go into its cell, it comes back to copy, and you can go on writing
  meanwhile.
- aaa11b2: The head of a group in a table can show sums right below the figures they belong to. `group(row)` takes `sums`, a finished text or element for each column by its `id`. Each sum follows its column when people drag a line, scroll sideways or change the order, and goes where the column is hidden. The one text at the end (`meta`) shows where no sum does, such as on the phone.
  
  A group name that is cut now shows in full on hover, and when the keyboard is on the arrow that folds the group or on the link in the name. A heading that neither folds nor links takes no focus, so there it shows on hover alone.
- 38e6697: In Administration, the questions for a new AI provider, for who may use a model, for an announcement or a banner and for the senders of an app now say what each choice does before you make it. The provider and the announcement show it with a picture. Nothing moves while you choose, type or get an error, and an error stands at its field and keeps your input. A `Disclosure` in a `Field.Swap` starts where the fields do. In a `Field` with a hint, what an `ImageInput` says about a file it cannot read takes the place of the hint, so nothing below it moves. A refused step always shows its reason in view, also on a phone. An extra header with a name or value the server would refuse, or one more than the 32 a provider may have, is marked at its row before a provider is created. A wrong value of a model, a variant or a provider stands at its field in the language of the page, and a change someone else saved first comes into view. The end of an announcement that lies before its start is marked at its field, and the API answers 400 and names the field where it answered 500. An ID of a provider or model that is taken answers 400 with the code `id_taken`. An address of a provider that is not complete answers 400 where it answered 500, and access of a model for someone who no longer exists answers 400 with the code `access_invalid`. `aiRequestHeaderIssues` and `aiExtraBodyIssues` in `@k2b/cloud/shared` name what is wrong with a header or an extra parameter. `connectionMessages` in `@k2b/cloud/browser` holds the words of a lost connection.
- ae4ae20: The profile lists all your groups by name, also those you belong to through another group, in the order of your language. The list has no links or buttons.
  
  `accountsAppService.user.group.named({ userId })` reads them in one query, each with its label.
- f4e4fc5: The settings of Pulse, Venue and a skill show who has access in the same rows as Grids: picture, name, kind and level. Agents, groups and everyone who is signed in now look different from people. A person with several entries stands there once, with the strongest level, and the number above the list counts the rows. The rows of a `List` with `flush` directly in a `Section` now stand in line with the title of the section instead of at the border of the pane.
- 43d2b45: People choose an icon in the same picker in every application. It suggests 338 icons, and German and English words find
  them in both languages. The search also finds every other icon of the font by its English name, and "All icons" opens the
  whole list in the same window. Notes use this picker beside their emojis, with the icons a person used last above the
  suggestions. When a person replaces the symbol of a note, the note shows the new one at once.
  
  `IconInput` accepts `recent`. `IconPicker` is the picker without a field, for a panel of an application's own.
  `isIconName` from `@k2b/ui/icon-names` tells a server whether an icon exists, without a component or a style.
  
  A double click or double tap on an `IconInput` or a `ColorInput` inside a `Popover` opens its picker, and the second press
  no longer lands on what comes in its place.
- 5f7a1a8: A notebook can save how each kind of box looks, such as `> [!recipe]`: an icon, a color or a gradient, and whether a box without a title shows its word. Everyone who can edit the notebook can change a look through the API, and the notebook's history names who changed which kind. Notes do not show the saved looks yet.

### Patch Changes

- 061adec: An export from Contacts keeps the name of the address book or the contact: "Büro – Team" is saved as "Büro – Team.vcf" and not as "B_ro_Team.vcf".
- e9ed094: On a phone with Safari, the content of a sheet no longer jumps on the way back from a color or icon picker when the on-screen keyboard goes at the same moment.
- e1eb748: When you answer a question of the Assistant and it is interrupted again and again, or runs into its time limit, your answer now stays in the chat. Your next message continues from there, and you do not have to give the answer again. This also holds when you declined a request for approval: the chat shows that you declined, and the Assistant knows it.
- d6e8c5b: After **Back** from a record, a long list or table stands where you left it, also near its end: the record you opened is at the same height as before. This holds when the link you opened had the focus, as after a click in most browsers or after Enter. The list also keeps its place when a window or a column gets wider and rows that took two lines take one again. In Chromium, the rows also stay where they are when something above a list without a filter bar grows or shrinks, and when a narrow window that scrolls as a whole gets wide again. None of this holds yet near the end of a list when something in the pane above it, such as tiles or a text, takes more lines in the narrow page.
- 76748bd: A file or a calendar with any name can be downloaded and keeps this name. Before, a file in an Assistant chat and the calendar of a Space failed when the name held a dash, "€", an emoji or letters outside Latin-1. Attachments in Spaces and Notebooks and the export of a notebook now carry the exact name too. Applications write the header with `contentDisposition` from `@k2b/cloud/server`.
- f640eac: Nothing changes for a person using Cloud or the components. The arrow keys of the emoji picker and the shortened lines of a remembered note are calculated in files without components, so their tests no longer load one.
- a1601fa: The name shown on a color no longer takes the first Escape. The press goes to the panel or dialog around the color at once.
- 529f0c9: A person who types a name quickly and presses Enter no longer gets an entry of the earlier search. While a `Combobox` or a `Lookup` still shows the matches for the earlier text, Enter chooses none of them and searches for the typed text at once, and the next Enter chooses, as in a `Select` with a search. A `Combobox` that accepts any text takes the typed text. After a choice in a `Combobox` the old suggestions are gone, and the arrow down searches for the chosen name. The same holds when the text goes back to its last value, or when the application sets another one while nobody types. In a `Lookup` the arrow down goes into the list as soon as the matches are there. A press on a row still chooses this row. Screen readers hear that the list is loading from the first letter on.
- 20c54e7: When somebody moves a row or a column of a table while you type in it, your text now stays whole in its cell, also after several moves in a row, with a slow connection, and when you take the text back at that moment. A row that you add right after you moved a column has each word below the right title. Before, the editor could stop and ask you to reopen the note or the draft.
- c555ac1: Tabs in a page's head fold into "More" also when the head has nothing at its end. Before, on a window from 1024 px on, the tabs narrowed instead, and tabs before the open one could disappear without being in "More". This applies to a `Bar` whose start holds `Tabs` and that has no `end` and no filter bar. A button or an empty `end` added only to work around this can go. Also with an end, a tab no longer drops out of sight at single window widths, or beside a title, a button or a text in the start of a `Bar`.
- 3175a0a: In the details of a file, the first fact, such as the day of the last change in Files, is now as small as the other facts, so the name of the file stays the most prominent text.
- 3ded604: A change to an AI provider, its models or its variants is only saved for the provider you see. If someone deleted that provider and created it again under the same ID, Cloud shows the one that is stored now, keeps your changes, and saves or deletes only after you confirm.
- efa672b: A large table under a `RecordHead` can share its column with other content, such as a search field or a notice. It stands directly below that content, its column head and the row of the current group stay in view, and the scrolled rows stay where they are when content above them comes or goes. In a low window, such as a phone on its side, the head gives way so that the rows can still be read.
- cbfaad6: A Mail file that is stored damaged no longer stops a mailbox. When a new message or a draft brings the same file, Mail keeps the good copy and opens the file in the older messages again. If the file storage answers but does not keep one file, only that message counts a failed attempt and the others load.
- 7cf2ce0: The Assistant loads less code before a chat works: about 450 KB less on its page, 60 KB less in the panel and 30 KB less on the phone. A Code project, the settings, the list of Code and a Project load their code by themselves once the chat works. When you open one by its address, you see the same picture as before, and what you type and set in it before its code arrives stays. Applications can load a whole view the same way with `onDemandView` and `takeOverDrawing`. The server now draws the rows of `VirtualTableBody` with their keys, and a v2 switch shows its new position before the code of the page is there.
- 83bd4ad: A text that cannot be read as Markdown is shown as it was written.
- 6250e75: On a page whose columns come alive one by one, the line between two columns moves its column again, with the mouse, by touch and with the keys. The column keeps the width you gave it while it loads, when it is drawn again and after a reload. A line with nothing to move no longer shows a grip and is no stop for the Tab key.
  
  On the phone and in a narrow window, a column that you open from the "…" menu of a bar stays open until you close it. Before, it closed at once. Afterwards the focus is back on the "…" menu, or on the button if the bar has room for it again.
  
  A panel above its button keeps its lower edge exactly where it is while its height changes.
- 191b833: The notice "Part of this page could not load" about a view now goes as soon as the view is there, also when the page loads it again by itself.
- dae66ea: After a restart, a mailbox no longer waits up to three minutes for its next change, such as moving a message. An application that stops now finishes the work it has received, and within one process the next worker starts only after the old one has finished. An answer of the Assistant or a preview that has not begun goes to the next worker. **If you restrict the subjects of an application's NATS account**, grant it `$JS.API.STREAM.MSG.GET.KV_<bucket>` before you update, for every ephemeral bucket in which it renews or deletes entries and for every pump bucket it uses. Without it, applications can disappear from the gateway. "Upgrade to Sync 7.4.1" in the NATS operations guide lists the buckets.
- fc2a1ec: Names stay readable in narrow lists: a row's button goes below the text when the name would get less than 160 px. Tabs under a scrolling head have the head's colour, the arrow of a tree stands in the middle of its row, and the sort and group buttons of a list are as wide as the value they show.
- bce0086: The testing guide of Grids and the operator pages say when CI runs the full Grids tests and the attack tests of Runner. The applications do not change.
- ca2763a: In the calendar of a Space, the colors now change together with the filter, also while the entries still load: after Back or Forward, after "Try again", and when you choose a color while a filter loads.
- 896a498: The month calendar `Calendar` of `@k2b/ui/v2` shows an event of a day without a time: give it a date as `start` and `allDay: false`, and it shows neither a time nor "All day". The names of the weekdays stay in view while you scroll. On a narrow phone the month, the arrows, "Today" and one button with a symbol and a short name stand in one row, and the symbol of an entry stands beside its first line.
- b4cc9fd: In dark mode a dialog has a visible edge, so you see where it ends and the page begins, also with a second dialog over it. On a phone the edge runs along the top of the sheet. With high contrast colours every dialog has one outline.
- 7b2ac56: When you lose access to a skill that you selected for a message, the Assistant says so right away. Before, the chat worked for minutes and then ended without the reason. The message in the chat names the skill if your message does, and you can send your message again without it. Your message and the results so far stay, also an answer that you had just given to a question of the Assistant. When the app that a skill belongs to is only away for a while, the Assistant keeps trying as before. If you get the skill back, trying the same message again works.
- f35f043: On the phone, a page with tables no longer jumps when it comes alive. After a reload or a step back, the page stands at the row where you left it, and a row that had the focus keeps it.
- d25606d: Update Core first, then your applications: an application of your own that still uses Cloud 0.102.0 now shows the whole reason of a failed save and keeps every selection action within reach.
- f6faeab: A page goes on behind the bar of unsaved changes to the bottom of its column, as behind the other floating bars, instead of ending above it over an empty strip. The field you are in stays above the bar, in a long text the line you write in, and scrolled to the end the last field stands above it.
- 2ac199f: An administrator can now choose the storage for Mail files with `cld admin settings set mail.storage_bucket --app mail`, as the guide says. Mail accepts `default` or the ID of a connected storage bucket.
- e248c7a: A note shows its diagrams, pictures and colored code again by itself after the computer stood still while the editor read the text. Before, a block could keep showing its source until you typed the next letter. After a short stall the drawings no longer flash, and the text below them stays in place.
- c2a87bd: In Safari, a toolbar before a table has its lower line again as soon as something else comes after it, also when the toolbar stands in an island.
- 21b26c6: Lists do what you expect in five places. On the phone, a tap on a button or a link in a row that a tap chooses now goes to that button or link, and every other place of the row still chooses it, also in a list in a panel or a dialog. The second line of a row uses the whole width when nothing stands at its end. A search line with an empty end reaches the edge of the table below it. A tab that has the keyboard's focus shows the same ring as a button. A name and the link beside it stand on one line.
- Updated dependencies [970eee9]
- Updated dependencies [e9ed094]
- Updated dependencies [e1eb748]
- Updated dependencies [06147c2]
- Updated dependencies [d6e8c5b]
- Updated dependencies [970eee9]
- Updated dependencies [251d9a4]
- Updated dependencies [970eee9]
- Updated dependencies [76748bd]
- Updated dependencies [d38697a]
- Updated dependencies [06147c2]
- Updated dependencies [f640eac]
- Updated dependencies [476f13f]
- Updated dependencies [a1601fa]
- Updated dependencies [529f0c9]
- Updated dependencies [20c54e7]
- Updated dependencies [c555ac1]
- Updated dependencies [3175a0a]
- Updated dependencies [18fb791]
- Updated dependencies [476f13f]
- Updated dependencies [a847e10]
- Updated dependencies [3ded604]
- Updated dependencies [efa672b]
- Updated dependencies [a1601fa]
- Updated dependencies [6e8d714]
- Updated dependencies [06147c2]
- Updated dependencies [7cf2ce0]
- Updated dependencies [83bd4ad]
- Updated dependencies [6250e75]
- Updated dependencies [29d515b]
- Updated dependencies [191b833]
- Updated dependencies [dae66ea]
- Updated dependencies [fc2a1ec]
- Updated dependencies [45f2703]
- Updated dependencies [aa45680]
- Updated dependencies [e6d0fa9]
- Updated dependencies [896a498]
- Updated dependencies [b4cc9fd]
- Updated dependencies [06147c2]
- Updated dependencies [aaa11b2]
- Updated dependencies [7b2ac56]
- Updated dependencies [f52bcc7]
- Updated dependencies [f35f043]
- Updated dependencies [d25606d]
- Updated dependencies [38e6697]
- Updated dependencies [f6faeab]
- Updated dependencies [f35f043]
- Updated dependencies [ae4ae20]
- Updated dependencies [f4e4fc5]
- Updated dependencies [43d2b45]
- Updated dependencies [6a444fb]
- Updated dependencies [3ded604]
- Updated dependencies [476f13f]
- Updated dependencies [e248c7a]
- Updated dependencies [c2a87bd]
- Updated dependencies [21b26c6]
  - @k2b/cloud@0.93.0
  - @k2b/ui@0.85.0
  - @k2b/ssr@0.26.5
  - @k2b/editor@0.25.0
  - @k2b/stdlib@0.45.1

## 0.103.0

### Minor Changes

- 754ba83: Scripts read large Grids tables with fewer calls. `records.list` returns up to 200 records per call instead of 50; the default stays 20. To read a whole table, pass `page.nextCursor` of one page as `cursor` of the next until `page.hasMore` is false: records that are added, changed, or deleted meanwhile make no other record repeat or go missing. A page that would be too large ends early and says where to go on, and `tooLarge` names a record that is too large on its own. `offset` works as before with up to 50 records per call. Record lists and table views with reference fields also load faster. For applications, `assertCapabilityManifestEvolution` accepts a higher `maximum` of an input number.
- 2f3f65a: A note in Notebooks opens with its whole first screen. Lists, tasks, tables with their results, callouts, links, tags,
  images, formulas, queries, charts and the table of contents stand in the first response, in the same places as in the
  editor. Links work before the editor has loaded, and a task pressed early is done once the person can write. A press on a
  comment opens it. If someone else has changed the pressed place in the meantime, a message asks to press again.
  
  After an edit, the contents and the results of queries stay as they are until the server has drawn them again, so the text
  below them no longer jumps.
  
  Text that someone else writes above a map, a query, a chart, the contents or a diagram no longer closes a menu that is
  open there, and a button that is held down there still works.
  
  A note stored with Windows line ends reads as in Book: each line end is one line break, its tables stay whole, and it no longer
  says that the saved note changed.
  
  `renderStaticRows()` from `@k2b/editor/markdown` draws an editor state as HTML without a browser, and widgets that extend
  `HtmlWidget` draw the same markup in both places. `tableGridHtml()` from `@k2b/ui/text-editor` does this for the shared
  table grid, `tableCheck()` says what the editor's bar shows about a note's tables, and a `TableHost` accepts `settling` for a document that is still opening.
  
  A Cloud page whose first HTML holds code (`code` or `pre`) also preloads Geist Mono, so the code does not change its
  width after the page has opened.
- 57cdeed: In every table, the column that opens the row now takes the free width, usually the name. Before, the last column took it, or all columns shared it. The other columns keep their widths. The last column is never narrower than 52 px, so its button can always be pressed.
  
  The line between two headings now changes the width of the two columns beside it. The dotted handle is gone. Point at the line until it turns blue, then drag. One column gains what its neighbour gives, and no other column moves. Escape cancels a drag, and a double click or Enter puts both columns back. The arrow keys move the line too. On a touch screen a short line shows where to drag.
  
  If you build an application, check your tables. The free width goes to the column with `rest: true`, else to the first one with `wrap`, else to the first one whose width is not `{ fixed }`. A column without a `width` is now 200 px wide, and narrower where the table has no room. Declare a `width` for a column that needs more. Set `rest: true` on a long text that does not open the row, such as a message after its time.
- 7cb728b: Nothing moves any more when you click on or beside a table of contents, a list of notes, a chart, a map, a data block, a diagram, or a formula on lines of its own in a note. The caret stays where it is, and the arrow keys go past the block. Each of these blocks has the button **Show source** (`</>`), which opens its source and closes it again.
- cadaa36: A note in Notebooks shows under its title who changed it last and when. The line opens a panel with the newest versions,
  the activity, the number of words and the reading time. From three headings on, the contents stand below that line. When
  you scroll past them, short lines at the right edge take their place. Book and notes you can only read show the same.
  
  Text is at most 820 pixels wide, and covers, tables and charts use the whole width of the note. The setting **Full width**
  is gone, because no one has to choose a width any more. The side panel no longer repeats the last change, the activity and
  the contents.
  
  The space bar checks a task in the text when the task has the focus. A task that was checked while the note was still
  opening no longer closes a panel, a menu or a comment that was opened since.
  
  The route state of a note has the new field `detail.head` in place of `noteAuthors`, `initialActivity` and `tocItems`.
  
  `Popover` from `@k2b/ui/v2` accepts `trigger`, a button the page drew itself, and `width`.
- a96db0e: The dialogs for a new API key, for connecting a tool, for a new or changed person, and for extending an account say what each choice does before you make it. Extending an account shows the new last day first, and nothing moves while you choose, type or get an error. Three choice cards stand in one line where they have the room, `Dialog` can name the field that takes the focus first, and a `Button` that names a changing day keeps its width with `evenDigits`.
- de902f4: A table cell with two texts, such as a person and their team, now shows both in one line as soon as the table is 80 px wider than its columns. Its rows are then 40 px high instead of 52 px, or 44 px with a mark, so more rows fit on the screen. In a narrower table the second text stands under the first, as before. All rows change together. If a text is cut, point at it to read both in full. In a column of numbers the second text stands before the number.
  
  In the list of workflows under Operations, the last run has a column of its own.
  
  If you build an application, you change nothing. `{ lines: [first, second] }` stays as it is. Check cells that put more than two facts into it, and give the third fact a column of its own. Tables that wrap text, declare no width, show a tree or select whole rows keep their form.
- 6414be8: The line under the title of a note in Notebooks also shows how many links and files the note has and how many of its tasks
  are done. Each number opens a panel. **Links** lists the notes that link here, with the words around the link, and the notes
  this one links to. **Files** shows a preview, the kind and the size, and leads to the file in the note. **Tasks** lists every
  task, and a task you check there is checked in the text. The side panel no longer repeats the three.
  
  The numbers count what the note shows. A link in code, in a comment or in a formula does not count, and "Linked by" of the
  other note no longer lists it. The same holds for a bare `note://` address without a name, also in the graph. This applies to
  a note from its next save, or from the regular reindex. A link in a table counts, whatever the cells beside it hold.
  
  The text shows more links than before: links and files in notices and in the header of a table, files in the cells of a
  table, links whose name has brackets, links in raised and lowered words, and addresses in angle brackets. A link that names
  its address by a word, such as `[the plan][p]`, is a link in a table and in a notice too. A task with a tab behind its box
  has its box. Book shows links with a backtick in their name. A link around a picture looks in the text as before, and the link
  and its picture count.
  
  The route state of a note has the new fields `tasks`, `fileIds`, `attachments`, `linkedIds`, `outgoing`, `backlinks` and
  `backlinksTotal` in `detail.head`. They replace `taskProgress`, `attachments`, `backlinks`, `backlinksTotal` and `relations`
  in `detail`. Each entry of `backlinks` has the new field `sentence`. `GET /:id/notes/:noteId/links?ids=` returns those of the
  given notes that the person can open.
  
  `@k2b/editor` exports `drawnParts`, which lists the links, files and tasks that the editor draws of a text, and
  `linkedPicturesExtension`, which adds the links around a picture to that list. The new entry
  `@k2b/editor/markdown/static` has it for a server, without the previews. It also has `textPieces`, which cuts out of a long
  text the small piece around one place.
  
  In `@k2b/ui/v2`, the panel of a `Popover` shows every row of a `VirtualList` or a virtual `Table` in it. On a phone it left out
  the rows after the fifth where the whole list fits in the panel.
- aba1de6: Sharing a folder, uploading files whose names are already there, and creating a Space ask with picture cards that say what each choice does. The question about existing files says how many there are, and **All** replaces only those: a file that someone else adds meanwhile is asked about again. A file is not possible where a folder has its name, and a folder not where a file has its name: the question does not count such files as new, and the upload says why, where some were left out without a word before. The dates of a template in a Space are cards as well. **New space** stays open when the window becomes narrow, where it disappeared before. Nothing moves while a person chooses, types, or gets an error, and an error stands at its field. **Share as upload inbox** is now a choice in **Share publicly**. In `@k2b/ui/v2`, a multi-line `Input` with `still` keeps its height and scrolls inside, and a card of `Choice` or a `TileButton` whose sentence can change keeps the room of the other one with `reserve`.
- 9b4a41f: A script can write a large text or CSV file piece by piece, for example 20,000 rows for Files, and hand it to any
  application that accepts files. `core.file.sheet.rowsToCsv.v1` takes rows and `core.file.text.fromPieces.v1` takes text
  from a generator. A file holds up to 50 MiB. Deploy Core, the Assistant and the runner together.
- 29e1c8d: A new message with a large attachment appears in Mail together with its text, as small ones do. Its attachments are listed by name while they load and open once they are there, without a reload. If a download fails, the message says so and offers to try again. A message above 128 MB shows its text and says that its attachments are too large. While attachments load, forwarding with them and opening them say so. Agents can read the text at once with `waitForText` and learn from `attachmentsState` whether the attachments still load.
- 06a58e4: Lists show their figures, tasks, and notices first and the search with its filters directly above the table. Where the search or a filter also changes the figures, it stays above them. An empty search scrolls away with the page and leaves more room for the rows. With a word or a filter in it, it stays in view.
- 627bc11: In a table with groups you now see at a glance where a group starts: the head of a group stands on a light gray with a line under it, its name in regular weight, and the column heads stand on a darker gray, also with groups. Amounts in a table and in its phone form have no badge: an arrow and the figure in the color of the direction, ending on the same edge as the other numbers of their column. Outside tables, amounts look as before. Applications change nothing.
- 7d43b33: "New chat" shows with two pictures who sees a chat and who finds a channel, before you choose. A channel has one right for everyone who joins and starts with reading. The buttons and fields keep their place while you type, switch between chat and channel or get an error, and only the names you choose can add a line. An error says at its field what is wrong and keeps what you entered. In `@k2b/ui/v2`, `Button` keeps its width with `reserve` when its words change, and `Field.Swap` lets a list scroll in the room of the other versions with `scroll`. A `Select` in a `Field.Row` keeps its height beside a taller field.
- 43bcdbb: Six everyday dialogs ask their question with cards that say what each choice does. In Chat it is the one for notifications, in Mail the invitation to an event, in Contacts the check for duplicates. In Venues they are the dialogs for taking a shift and for the public page, and on the home page the one for a shortcut. Nothing moves while a person chooses, types, or gets an error. The list of shifts to take shows only shifts with a free place, so its two filters are gone. Duplicates come one pair after the other, and the dialog says what the other entry hands over. If an answer gets lost while Mail makes a new event or attaches its invitation, trying again no longer makes a second one, also after the person corrected the event, or cancelled and opened the dialog again. After "Cancel" the mail reads its draft again, says so while it takes no input, and shows an invitation that was attached without an answer. If the event was made with its first words, the dialog shows them before it attaches the invitation. The two requests behind this now tell a used idempotency key (`IDEMPOTENCY_CONFLICT`, `IDEMPOTENCY_IN_PROGRESS`, `IDEMPOTENCY_UNCERTAIN`) apart from a draft that changed (`CONFLICT`); the status stays 409. Where an app gave no answer, the dialogs say that it is not certain whether the change was saved, until they learn that it was. The check for duplicates says "Contacts merged" only when the entry that stays shows it, not when somebody else deleted one of the two. Merging two contacts keeps more: where both have the same address, number, website or bank account, the entry that stays now gets the details it lacks from the other one, such as a label, a recipient, a BIC or a note. If one contact has the same entry twice with different details, such as one number as office and as fax, both stay. Two phone entries count as the same only if nothing but their spaces, hyphens, slashes, dots, brackets or capital letters differ, so "0800 FLOWERS" and "0800 TAXI" or a number with a note both stay. Two links that differ in the capital letters of their path both stay, too. This also applies to merges over the API. A refused sign-up in Venues answers with a stable code when the shift has ended, is full or is already taken by the person, or when the venue takes no times of their own; status and message stay the same. In `@k2b/ui/v2`, three choice cards stand in one line where they have the room, and a `Dialog` accepts `dismissible="buttons"`: only its close button and its buttons close it. A two-line `Row` accepts `actionBeside`: its action stays beside the text on the phone instead of going below it.
- 104673b: The calendar of a Space starts at the top of the page. The filter and the colors are two icons in its head, left of "Today". They open the same choices as before, and their names say how many filters are set and what colors the entries. A line stands above the calendar only while a filter is set or tasks are overdue. On a phone, too, it shows each filter and the number of entries. When a page stays open over midnight, the calendar now knows within a minute which tasks have become overdue.
  
  `FilterBar` in `@k2b/ui/v2` has a new form, `statements="only"`. It shows only the filters that are set, for a page that offers its filters elsewhere. Its `onOpenChange` says when one of them is being changed. `choiceWords` names the chosen values in the same words, such as "Open, Paid or 3 more", for the menu of such a page.
  
  When you tick an entry in a submenu of a `Menu`, the entry keeps the focus, so the arrow keys go on from there. An entry with a submenu keeps its name readable: a long value beside it is cut first.
- 9113a8e: The headings of a table now stay in view while its rows scroll, wherever the table stands on the page: in a section, below tiles and notices, in a column beside another one, or in elements of an application. Before, they scrolled away as soon as anything stood around the table. The heading of the current group stays directly below them. A table that is wider than its place scrolls sideways, and its headings stay too.
  
  If you build an application, you need to change nothing. An element of yours with `overflow: hidden` around a table still takes the headings along. Use `overflow: clip` there.
- 682dbfc: The details of a file in the viewer can start with a heading and end with a foot. In Files, the day of the last change is now the heading, with the weekday and time below it, and the folder stands at the lower edge of the panel. A long folder path gives way at its start, so the last folder stays readable, and its tooltip has the whole path. In `Lightbox`, a fact takes `place: "heading"` or `place: "foot"`; a fact without it is a row as before.
- a6a4be6: Notebooks: formulas in tables have the functions SUMIFS, COUNTIFS, LOOKUP, JOIN and RANK, and `&` joins text. `&` and JOIN write a value as its cell shows it, such as "98,34 EUR" for `=C2 & " EUR"` or the words of a link. A condition such as `">" & C2` compares with the value of the cell, as `=B2 > C2` does. Existing formulas calculate as before.
- bd53784: The file viewer has one panel on the right for everything about a file. The small pages of a PDF moved there from the left, and the delimiter and encoding of a CSV file moved there from above the table. The panel also lists the sheets of a workbook with their number of rows, shows a CSV file as text, and says for every file its kind, size, and pages, pixels, or rows and columns. In Files it also says when and by whom a file was changed, and its folder. The "Details" button in the head and the key `i` open and close it. The choice holds for all files until the viewer closes. On a phone the same content comes from below. In `Lightbox`, an item takes `facts` for more lines of your own, and `initialPages` now sets whether the panel is open at first.
  
  On a phone, a swipe down closes the sheets of `@k2b/ui/v2` again in current versions of Chrome.
  
  A file whose name or folder has a "#" or a "?", such as "Offer #12.pdf", is now recognized by its ending everywhere `@k2b/ui` shows files.
- 91c0596: The calendar of a Space and the calendar across all Spaces have a new shape. You zoom from a day over a week, two, three and four weeks to a month, in a Space also to a year, and on to a list of what comes next, without leaving the page: drag or click the slider, press Ctrl and turn the wheel, or pinch with two fingers. You scroll and swipe through time, and days that are still loading or did not load say so instead of looking free. A click shows a small card with the time and the place, and "Open" there opens the entry.
  
  In a Space, a moved event stays where you drop it while the server saves, and Undo takes it back. A double click or a drawn time opens a small window for a new event or task. A right click offers Duplicate and Delete. Deleting an event that repeats asks whether only this one goes, this and the following ones, or the entire series, also in its details. If someone else changed how an event repeats, or deleted it, your move does not overwrite that: the event goes back and a message says why. The filter, the number of entries, what is overdue and the colors stand in one line above the calendar. On a phone, a small month stands above the entries of the chosen day. "New event" beside that day creates there. Back, Forward and a reload return to the same picture.
  
  If the answer to a new event or task gets lost on the way, trying again no longer creates a second one. If you changed the title or something else before that, the entry that is already there stays as it is. A message says so and offers to open it in a new tab, and what you typed stays. That also counts for "More details" and for new entries in the lists and on the board. A copy that failed offers "Try again", and every other copy is one of its own.
  
  When you move a series, an event that you are dragging or reading stays with you, and the next key counts for the event where it stands now. If someone else moves the series, or your move fails, the calendar does not guess which event is which: an event in your hand goes back and a message says why. If you move an event of a series several times quickly and the first move is refused, the others go back with it.
- 9a9cca3: A form in an app's view can ask for a date and for a date with a time, in the chat, in a search preview and on the dashboard. The new field kinds `date` and `datetime` take a first value and an earliest and latest value. People pick or type them in their own time zone. The app receives a day as `YYYY-MM-DD` and a time as one moment in UTC. A Core or a page of an older release shows such a form as text, and so does a browser tab that stayed open during the update until it is reloaded.
- b72efbc: `> [!recipe] Pancakes` is a box now, whatever the word is, as on GitHub and in Obsidian. This also means that a quote that starts with `> [!NOTE]` shows as a box in every application that shows Markdown: Notebooks, Spaces, Chat, Mail, the Assistant, announcements, and your own applications. `note`, `info`, `success`, `warning`, and `danger` look as they do today, `tip`, `important`, and `caution` have an icon and a color of their own, and every other word is gray with a bookmark and shows its name. The older form `:::note` stays readable and looks the same, and no stored text changes. Words that you quote or forward in Mail stay a quotation, also when they start with `[!word]`. For applications, `scanMarkdownInfoBlock()` returns the `word` of such a quote, `renderMarkdownInfoBlock()` takes it, and `findMarkdownInfoBlocks()` finds every box of a document.
- a43fe5f: The calendar over all Spaces starts at the top of the page. The button "Calendars" and the row with the next event are gone. A filter icon in the head of the calendar, left of "Today", opens the same choice of calendars. It says how many are chosen, and carries the mark of a filter while the choice differs from the default. When you remove the last calendar, the head and the open menu stay, so you can choose another one at once. The menu also says which calendar is not complete.
  
  `TimeCalendar` in `@k2b/ui/v2` has two new options: `headControls` is a place in its head for a control of the page, and `instead` stands in place of the days while there is nothing to show. `Menu` has two as well: `marked` for a choice that differs from the usual one, and `onOpenChange`.
- 1f01fe1: Every table now looks the same, with groups, with a long list, with your own columns and on the phone. Lines between rows and columns are easy to see on every ground, also beside a chosen or an open row. The row under the pointer goes one step stronger as a whole and keeps its colour. The name of a row is underlined only where a click opens the row. In a narrow window a table with groups no longer leaves an empty column at its right edge. In a long table with groups, the Home key no longer leaves the first row hidden under the headings.
  
  The table itself sets the first column, the name of a row, in medium weight (500), in every table and also where a click opens nothing. The first line of the `phone` rows has the same weight. If your application wraps the name in strong text, such as `<Text weight="strong">`, that name now stands out more than the names in other tables. Take the strong text out of the first column and out of the `phone` rows. Strong text in other columns stays as you chose it.
  
  A table row may therefore have three text styles: its name, a quiet second line and the other cells. The `k2b-ui` skill says so now, and its mockup check no longer warns about such a row.
- 7dc3be7: A new message in Mail appears together with its text. Until now the row came first and the text followed, on a slow connection seconds later. Its row, the unread count, its place in the list, the work status and the event for agents change in one step. If the text has not arrived after three seconds, or you send or move something in the meantime, the message appears without it and Mail loads the text next.
- 6595be3: In Notebooks one note replaces the other in a single step: the open note stays readable until the next one is complete with its last change, contents, blocks, pictures, diagrams and comments. When that takes longer than a second, the pressed link shows it. Back, Forward and a reload return to where you were reading, also when the address names a heading; a new link to a heading opens there at once, and the focus and the spoken title follow the note. Words that you write in a comment, a reply or another field while another note loads keep the note open, and leaving it with such words asks first. A diagram that cannot be drawn says so at once. The Markdown extensions of `@k2b/editor` can draw the diagrams of a text before an editor shows it with `drawDiagramsAhead`.
- 907c782: A column of the shared `Table` can hold actions that fill their whole cell: one or two in words, or one to three symbols. The table shows the running action, its result with "Undo" and a failure with its reason. A hurried double click acts once and never opens the row. The "…" of a row fills its cell.

### Patch Changes

- 89fc999: Cleaning up old traces costs far less. Core still removes traces and minute counts that are older than `logs.trace_retention_days` every five minutes, but it checks the size limit `logs.trace_max_bytes` only once an hour, in the new job "Trace size check". The tables can therefore be larger than the limit in between. The check no longer loads large values to measure them. Both jobs report to NATS every 24 seconds instead of after every few pages, so large trace tables no longer cause thousands of writes there, and a slow step no longer lets a second worker start the same run. The limit now counts each row a little smaller than before, so slightly more history fits into it.
- 0aaf459: The café template of Venue comes with new pictures for banner, logo and menu.
- d838fcb: A quote inside a box that starts with `> [!word]` shows each of its letters once, also when its last line has no `>`. The search for boxes reads each line of a quote once.
- 28d9453: In the check for duplicates in Contacts, the keyboard focus stands on the next pair after each answer, also after one press or tap too many. Before, a second tap could leave the focus on "Merge", so the next Enter merged a pair that nobody had looked at. The focus also stays on the pair when the list is read again, for example after a merge that was refused or after "Retry reload".
- bc786e5: Chat goes back to a chat you had open without a wait: its last messages show with the click, and what was written since follows. The next chat also opens faster, because the page no longer lays out the whole list again for it. A file you attached to a message you are still writing no longer disappears when somebody writes in that chat, reacts to a message or joins. A message that cannot be sent goes back to the thread you wrote it in, also when you have opened another thread meanwhile.
- c89b3a3: On the phone, the main action of a selection now says what it does in words instead of showing only its symbol. The bar of a selection also stays at the bottom of the screen where a second column moves below a long list, so you can act on the chosen entries and clear the selection without scrolling to the end of the list.
- 2d22d0e: The hours of a day or a week in the new calendar stay exactly where you rolled them when the calendar gets another height, for example when the line "2 overdue" appears above the calendar of a Space. Until now they could jump by one pixel. The same holds for the year where it rolls freely. This affects `TimeCalendar` in `@k2b/ui/v2`.
- 5d9336c: Opening the address of an app that does not exist shows Cloud's “This page does not exist” instead of a bare
  “Bad Gateway” text.
- 85e8001: After a message was moved, archived or deleted, the next new message appears in Mail within seconds. Until now it could
  take up to a minute.
- 9022e4b: On a phone, the window that saves a file into Files shows folder and file names across the whole row instead of cutting them after a few letters.
- e25b178: A click into a text stays a click when somebody else changes the text at that moment. Before, a mouse that moved by one or two pixels with the button down could select everything between the pressed letter and the pointer, and the next letter replaced it. This applies to Notebooks, shared drafts in Mail and every other text editor. A host that mounts the `TextEditor` of `@k2b/ui` without `createEditor()` or `collab()` adds `steadyPress` from `@k2b/editor/collab`.
- 58bd4a4: The "…" menu of a table row is always visible, also on a touch screen wide enough for the table, and gets darker under the pointer. Phone rows work as before.
- 1196de9: A `FilterBar` with `statements="below"` keeps its quick filter in the search line below 768 px, such as on a phone or in
  a list beside an open record. Before, only a grouping button stayed. The search field gets shorter first, then the words
  of the quick filter are cut with "…". On a touchscreen it is 44 px high.
- 06cbc0c: Spaces: deleting an event that was changed on its own no longer brings it back at its old time. You can delete only one event of a series, or one and all following ones, with the Assistant, `cld spaces rm --occurrence` and the API. Before a whole series is deleted, the question says so. A `PATCH` of an item that sends `recurrence` without `exdate` now keeps the removed events; send an empty list to bring them back.
- 2b95837: On list pages, the selection bar keeps its full color while more rows lie below, the search field of the filter line has 16 px text on a phone, and digits in group headers of tables are evenly spaced.
- 79f7430: Contacts closes the menu of an address book before the review of duplicates opens. The menu no longer stays open behind the review and can no longer take the keyboard focus away from it.
- 87b0e40: Typing in a long note is quicker. A key in the text or in a table cell no longer draws the tables again, and the page is laid out less often. In Chrome and Edge, a click into a cell shows its caret sooner, because the page no longer styles the whole note again or waits for the toolbar. The menu after `/` opens a little sooner. In Safari, a table no longer keeps a scrollbar that it does not need. Text pasted into code far down in a long note stays as it is, also on a slow computer. When a key ends the row below a table, such as `~~~` or erasing its only letter, the caret stays in the note.
- c35096f: In Files, an open document now takes the whole workspace, without the page path above it. Closing it brings you back to the list as you left it, with its sorting, search, loaded pages and place, and with the file selected. Back in the browser no longer opens the document again afterwards. A way back to the folder is also there while the editor loads and when it could not be opened. On a phone, a document that cannot be opened from its details now says so. When a folder cannot be read after closing, Files says so, for example that the sign-in has ended, and offers a way on.
- ca26c2b: Cloud uses `ws` 8.23.4, which fixes four published denial-of-service faults of that package.
- 6bfb981: A chat you press opens also when the list sorts itself between press and release, for example because your last message has just gone out. Before, such a press did nothing. The list now stays as it is while you press a chat, and sorts itself right after. For your own lists, `afterPress` from `@k2b/ui` says when a press is over.
- e04e8b4: Mail shows a new message, and a message that another mail program marked as read, within seconds also when another
  message arrived shortly before. Until now it could take up to a minute.
- 0b1bd5f: Subscribed Space calendars and the invitations that Spaces sends show every event at the time and on the day it has in Spaces. A repeating event keeps its time when the clocks change, and an invitation leaves out deleted dates. Both use the time zone that is set for the Cloud. Subscribed calendars correct themselves with their next update. Invitations already sent need an update: open the event, choose **… → Invite again** and send the draft. A Cloud of an earlier version refuses an invitation to an event that repeats every two or more weeks on Sunday and another weekday.
- 08db13c: Moving or deleting an event of a series in Spaces no longer reaches another event when somebody else moved the series or changed how it repeats a moment before. Nothing is saved, the event goes back to its place, and the calendar says why. This holds for "This occurrence" and "This and future", in the calendar and in the details of an event. Deleting events of a series with `cld spaces rm --occurrence` or with the Assistant checks the same.
- b06deb5: Mail no longer starts a job for every folder each minute. It first looks into all folders of a mailbox with one command, and only a folder that may have changed gets a job. A folder without new mail then writes nothing to NATS. A look does not reserve the mailbox, so a send or move never waits for it. This needs a mail server that offers `LIST-STATUS` and `CONDSTORE`. For any other server nothing changes. After a refresh, the refreshed mailbox gets its jobs as before for ten minutes. In an installation with fewer than 500 synchronized folders, Mail also starts the jobs of all mailboxes as before while any mailbox cannot check all its folders within a minute, and for some minutes after somebody refreshed a mailbox with many folders.
- 6efb636: An edit of a named block in Notebooks with a block hash is now refused when somebody changed any line of the block,
  also the first or last one, and `cld notebooks cat --block` prints the whole block. A hash of a table, list or
  section that was read before the update is refused once; read the block again.
- 6a51344: The documentation has a page about backups. It says what belongs to a complete backup of Cloud, what is lost without each part, and in which order you back up and restore.
- a3647c2: A double click or double tap in a field that searches while you type now counts as one press. It chooses the person or entry you pressed, or removes the one chip whose cross you pressed. Before, the list changed after the first press, and the second one could choose somebody else. This applies to the searching `Select`, `Picker`, `Combobox` and `TagsInput`, for example "Assigned" in Spaces. The list keeps its rows while you hold the mouse button or a finger on one, and it stays open when an answer moves the row you are about to press. The mouse only shows which row it is on; Enter takes the row with the ring, which typing or the arrow keys marked.
- e80c4c8: The Assistant loads less code before a chat works: about 196 KB less on its page, 122 KB less on the phone and 93 KB less in the panel. Maps and the files of Skills load when somebody needs them. The list of Skills shows while an import is under way, and an import ends when you leave the list, so it never replaces what you do next.
- 1839ef5: In Safari, pages no longer stand still for a moment or for seconds when they add or remove many elements one after the other, for example while you type in the SQL console of Grids beside a long list of tables. A few parts of a page that kept an old spacing or line in Safari after something before or behind them came or went now follow at once.
- bc0236b: The documentation says how to write the title and description of a capability: what each of them tells a person, how long it may be, and what belongs to an input field or a Skill instead. This is advice, so applications start as before.
- 241677b: An application can show a file in the viewer without a print command: set `print: false` on a `LightboxItem`. It only removes the command. A person who can see a file can still save or print it, so it does not replace a permission check.
- 2cc8020: A click or tap on an entry of a long tree in a sidebar, such as the mailboxes and folders in Mail, now always opens it: the tree no longer scrolls while you press. The arrow keys, Home, End and typing a name show the row of the entry you move to, without jumping to the end of its branch, and closing an entry's menu leaves the tree where it is.
- 9e57712: A double click or double tap on "Start chat" no longer opens a chat that already exists and loses the name. The list of chats stays open, and a double click on "Back" no longer closes the dialog.
- 447a4de: A dialog takes the height of its content when that content is loaded, also when the status beside its buttons changed before it or at the same moment. Before, such a dialog could stay as low as its loading rows and hide most of the content.
- 32a6e66: The assistant of the documentation website no longer loses an answer that is slow to start or pauses. The web server kept Bun's limit of 10 seconds without data, and the assistant gave up after 15 seconds without a first byte, after a pause of 30 seconds, or after 45 seconds in total. It now waits 60 seconds for a model call and allows 120 seconds for an answer. A question may also take up to 5 turns of the model instead of 3, so fewer common questions end at the work limit, and a long answer is no longer cut off after 600 tokens. It answers up to 6 questions at the same time instead of 2, so readers whose connection is gone do not lock out others.
- 998a7b0: The separate Code checker image built from `checker.Dockerfile` now runs on Bun 1.4.4, like the other images, instead of Bun 1.4.2, which a public advisory lists for its brotli decoder. The image build also works again; it stopped with unresolved packages. If you build this image yourself, rebuild it. The checker has no network access, and there is nothing to configure.
- acf3f93: A double click or double tap in a `Lookup` now counts as one press, as in the other fields that search while you type. In "Add people" of a chat and in other lists of people and groups, it adds only the person you pressed. Before, the chosen person moved to the top of the list, and the second press could add the next one. Now a choice moves no row: it gets its tick where it stands, and the chosen ones stand first after the next search, except with several values in a touch workspace. The arrow keys go on from the pressed row and never stop at a row that nobody can choose.
- c87060b: The bars that float at the bottom of a list or a form are a small white pill with one blue number. The main action has blue words, the other actions of a selection show their symbol with a tooltip, and the toolbar of a note has round ends. The changes of an `UnsavedBar` take an optional `failure`, the reason of a save the page made itself; no application needs a change.
- 3acef13: Pages with a text field load less, because the Markdown editor now comes only when a field needs it. This helps most on a phone, for example in Spaces. While the editor is still on its way, you can already write in the field, and your text, the caret, and the focus stay when the toolbar appears. If the editor cannot be loaded, you can still finish and send your text.
- 350a7c9: Enter in a field of the file viewer no longer submits a form around the viewer. In the search of a PDF it only goes to the next match.
- cf7b41f: Mail can read the original of a message from a compact form that names its large attachments instead of repeating them. Nothing changes for stored messages: Mail does not write this form yet. When an attachment that belongs to such an original is missing or was changed, the message inspector and `cld mail message source` say that the original cannot be built, and a download breaks off instead of leaving a wrong file.
- 85031f5: The nightly browser check of Chat runs to its end again. Nothing changes for people who use Chat.
- c62d487: Saving an event from a form that was open for a while no longer brings back a repetition that somebody ended or removed meanwhile. Spaces says how the event repeats now and keeps what you typed. Moving the entire series in the calendar notices such a change too, and programs can send `expectedRecurrence` with an update of an event.
- c17c34e: A message with a large HTML part appears first and shows its text a moment later, so that the other messages of the folder do not wait for it.
- 4da8424: Files stores what people type in office documents, no matter how many documents are open or stored at the same time. Before, all documents together had 20 requests in a minute; after that, documents did not open, and text typed just before closing could be lost.
- 8cef303: A small change on a page no longer makes the browser compute the styles of the whole page again. Rules for divided lists, dialog sections, the month of the calendar, the Markdown preview, forms in answers and the phone shell (`MobileShell`) made every element that came or went do that, and the typography classes did it for every class that changed, in every application. These rules now look only at their own place. One limit is left: in a list whose rows have a `+` rule of their own, such as `.row + .row`, a row that comes or goes still styles that list again, because the typography rules for what follows a heading or an `<hr>` count there. `k2b-divided`, `k2b-divided-inline`, `k2b-panel-dialog__section` and `not-prose` keep their names, their markup and their look. One case looks different: inside `.prose`, a custom element of your own that comes directly after a heading or an `<hr>` and has a top margin now keeps that margin, because the rule names only the standard tags, `solid-island` and `solid-client`. If you want no gap there, set `margin-top: 0` on that element.
- c1fe3d3: Long tables scroll faster again, because the browser tries fewer style rules on every row. Nothing looks different.
- a1acf41: The start button of the speed test stays off until the page can answer it. A click right after the page appeared is no
  longer lost.
- 5dda8f8: In the file viewer, two fingers on a trackpad or a touch screen zoom a picture, a PDF or a text around the point under them, now also on a trackpad in Safari. The point stays in place, also at the edge of a page and in a small picture. Over the bars, the panel and the menus of the viewer they no longer zoom the whole browser page, and a long PDF follows the fingers more smoothly.
- 167a033: In Safari, Enter in a menu does what the arrow keys chose. Before, a menu or a list that moved under a mouse at rest could give the choice to the entry under the mouse, so another action ran, such as "Duplicate" in place of an export. Only a mouse that moves changes the choice now, also in `Select` and in lists that scroll with the arrow keys.
- Updated dependencies [754ba83]
- Updated dependencies [2f3f65a]
- Updated dependencies [57cdeed]
- Updated dependencies [89fc999]
- Updated dependencies [d838fcb]
- Updated dependencies [8e33e09]
- Updated dependencies [2f3f65a]
- Updated dependencies [5108618]
- Updated dependencies [7cb728b]
- Updated dependencies [c89b3a3]
- Updated dependencies [e153c58]
- Updated dependencies [abf645b]
- Updated dependencies [91c0596]
- Updated dependencies [2d22d0e]
- Updated dependencies [5912883]
- Updated dependencies [e153c58]
- Updated dependencies [cadaa36]
- Updated dependencies [ba1d42c]
- Updated dependencies [06a58e4]
- Updated dependencies [9022e4b]
- Updated dependencies [e25b178]
- Updated dependencies [a96db0e]
- Updated dependencies [58bd4a4]
- Updated dependencies [1196de9]
- Updated dependencies [91c0596]
- Updated dependencies [ca26c2b]
- Updated dependencies [2d22d0e]
- Updated dependencies [2b95837]
- Updated dependencies [b70d23e]
- Updated dependencies [87b0e40]
- Updated dependencies [6bfb981]
- Updated dependencies [3852624]
- Updated dependencies [e24b526]
- Updated dependencies [eb38b2f]
- Updated dependencies [de902f4]
- Updated dependencies [2779264]
- Updated dependencies [6414be8]
- Updated dependencies [6efb636]
- Updated dependencies [9086a47]
- Updated dependencies [aba1de6]
- Updated dependencies [a3647c2]
- Updated dependencies [a6fdf75]
- Updated dependencies [9b4a41f]
- Updated dependencies [9a9cca3]
- Updated dependencies [e80c4c8]
- Updated dependencies [1839ef5]
- Updated dependencies [e4a38d9]
- Updated dependencies [241677b]
- Updated dependencies [627bc11]
- Updated dependencies [2cc8020]
- Updated dependencies [447a4de]
- Updated dependencies [1583b75]
- Updated dependencies [7d43b33]
- Updated dependencies [43bcdbb]
- Updated dependencies [7b24989]
- Updated dependencies [104673b]
- Updated dependencies [f3aa920]
- Updated dependencies [e5d4031]
- Updated dependencies [bf4cfde]
- Updated dependencies [acf3f93]
- Updated dependencies [c87060b]
- Updated dependencies [9113a8e]
- Updated dependencies [3acef13]
- Updated dependencies [350a7c9]
- Updated dependencies [8df6be8]
- Updated dependencies [682dbfc]
- Updated dependencies [3c0be2c]
- Updated dependencies [387511f]
- Updated dependencies [a6a4be6]
- Updated dependencies [bd53784]
- Updated dependencies [9a9cca3]
- Updated dependencies [b72efbc]
- Updated dependencies [9a9cca3]
- Updated dependencies [fa2a269]
- Updated dependencies [8ce9bca]
- Updated dependencies [a43fe5f]
- Updated dependencies [1f01fe1]
- Updated dependencies [8cef303]
- Updated dependencies [6595be3]
- Updated dependencies [c1fe3d3]
- Updated dependencies [937b2d7]
- Updated dependencies [907c782]
- Updated dependencies [1cdedc4]
- Updated dependencies [5dda8f8]
- Updated dependencies [167a033]
  - @k2b/cloud@0.92.0
  - @k2b/editor@0.24.0
  - @k2b/ui@0.84.0
  - @k2b/ssr@0.26.4
  - @k2b/stdlib@0.45.0

## 0.102.0

### Minor Changes

- 8cfac9f: Notebooks: formulas in tables can name cells as in a spreadsheet, for example `B4`, `D2:D5`, `E` or `E:E`, beside the titles of columns. The addresses follow their cells when you insert, delete or move rows and columns, and a renamed column keeps its formulas. `=` and `<>` compare, `^` is a power, and a decimal comma works outside the parentheses of a function. New functions: PRODUCT, IFS, ROUNDUP, ROUNDDOWN, DATEADD, YEAR, MONTH, DAY, WEEKDAY and WEEK. Existing formulas calculate as before. Undo and redo of table changes lead back to exactly the text from before, in notes and in mail drafts.
- 9a83476: An option of a `Choice` with `cards` and a `TileButton` can show a picture above its words, drawn from the new shapes in `Picture`. The cards stand beside each other when there is room and below each other on a phone. `Field.Swap` keeps the fields that depend on a choice in one place, so a dialog does not change its height. The hidden fields are not part of the form. `Field.Row` keeps two short fields side by side on a phone with `pair`. A `wide` dialog and the sheet on a phone keep a place of two lines for `status`, so no field moves when its words come or go. Cards without a symbol now keep the same distance to the edge as cards with one.
- 9a83476: "New source" in Pulse shows with two pictures who takes the first step: your system sends, or Pulse fetches. How often data comes is chosen from a few values, nothing moves while you choose or when something goes wrong, and a refused source keeps everything you entered. If you were signed out meanwhile, the dialog says so and leads to the sign-in. The metric filter is now set in the settings of the source.
- 2c7ea47: A document that is made again while people look at it no longer sends them back to its first page. An application gives every version of a file the same `stateOf`, a new optional property of `LightboxItem`. The `Lightbox` and the small viewer then keep the shown version, with its page, place, scale and rotation, until the newer one is drawn. The Markdown to PDF tool uses it: people can read, zoom and keep the large preview open while they create the PDF again. If that fails, the preview shows the error with **Try again** in place of the old PDF. A new optional callback of the `Lightbox`, `onShown`, tells which item it shows now.
- 041b3f8: Administrators now choose how many versions of a file stay. The settings of Files have a new group "Versions" with four numbers: the last versions, days, weeks and months. A sentence below them says what the numbers mean together. They apply to every file in object storage, also to archived storage and to files in the trash. An installation that changes nothing keeps 10, 30, 0 and 12. When you save lower numbers, maintenance also removes versions of files that nobody edits, in small steps; removed versions leave the bucket after the days in "Keep deleted objects". The numbers work the same with `cld filesv2 admin configuration`, a change appears in the audit log with the old and the new numbers, and scripts that do not know them leave them as they are. If two administrators change the numbers at the same time, the second save is refused and shows the new numbers first. A person sees in the details of a file which versions stay. Resetting the configuration of Files also sets these numbers back.

### Patch Changes

- 7e75f24: OAuth programs need the scope `read` or `admin` to read administration. This covers every administration page and API, also for people who manage a group, and for WebSockets and event streams. Without one of these scopes, the administrator role has no effect on other pages and APIs either; for example, `GET /api/me` then omits the role `admin`. A program with `write` alone still changes administration. The browser, the mobile app, API keys, `cld`, and programs that already have `read` or `admin` work as before. The ID token, `/oauth/userinfo`, and `groups` do not change.
- 3826391: Dragging a selection or an entry to the top or bottom edge of the calendar scrolls it on, also when the drag is quick.
- b790e64: On a touch screen, the buttons of a page head and the button that opens the sidebar react to a finger on an area of 44 px. They look as before.
- b790e64: A long file name or other long word in a notice breaks into a further line. Before, it could run out of the screen on a phone.
- c4353f9: The speed test now moves calmly. The gauge, its number, the curve, and the two terminal commands show the speed averaged over about a second, so an upload that a browser sends in large blocks no longer jumps between a far too high value and "0". The arc glides on one fixed scale up to 10 Gbit/s and does not glide with reduced motion. Each phase starts at zero, and at the end the gauge goes back to zero and says "Done". While the ping runs, the gauge shows it in milliseconds, changing at most twice a second, and keeps the finished ping until the download has a speed. The command for Node and Bun is one line, so a paste cannot break it. The time left reads as an upper limit, such as "<14s left". Without `--json`, the downloaded script and `cld tools speedtest` print short readable lines; scripts need `--json` to get JSON. The results and the fields of `--json` are unchanged.
- e0d5e5a: Until now, `reorderPages` and `rotatePages` of `@k2b/stdlib/pdf` could lose things without a notice, although each result promises to list what it could not keep. One page label with a wrong start number, or at a position between two pages, removed the page labels of the whole file. Now the other labels stay, and a value that no label can have is left out and reported.
  
  A field that a form lists below another field which does not know it disappeared. Such a file is now refused with `UNSUPPORTED`.
  
  Pages with layers now also stay visible in every viewer when the file has no list of these layers.
- 63599a4: Tiles and single controls such as buttons, chips, tabs or a code input that stand directly in a dialog, in its form or in a popover no longer touch the sides: they keep the same edge as a field. Selects without a field, icon inputs, row editors and lookups no longer stick out or lose that edge there.
- ed82091: An open menu, list of options, or popover now stays on its side of the button while the page around it moves a little. Before, it could jump from above the button to below it at the moment you pressed an entry. The choice was lost, and the menu covered what was below. In Chat, the dialog for a new channel no longer moves while it counts the audience.
- 7e75f24: Cloud keeps the content of its own mail that gives access to an account only until that mail is sent. This covers email sign-in links and codes, password resets, and the welcome mail with a temporary FreeIPA password. The send log, `cld admin outgoing-mail log show --content`, and the admin API show the entry and the reason, and never the text, also while the mail waits. The content is removed when the mail is sent, fails for good, or is cancelled. Of the mail server's answers, the entry of such a mail keeps the status codes. The update also removes the text, HTML, and headers of such mail from the send log, logs how many entries it found, and keeps the entries. Upgrade Core before the other applications. All other mail keeps its content until content retention, as before.
- 041b3f8: The bar of unsaved changes no longer shows the reason of an earlier save. It goes when a later save succeeds, and also when somebody typed the old value back while the save that then failed was running.
- Updated dependencies [5f6076d]
- Updated dependencies [28844dd]
- Updated dependencies [8cfac9f]
- Updated dependencies [2bee526]
- Updated dependencies [bbfa32a]
- Updated dependencies [9a83476]
- Updated dependencies [7e75f24]
- Updated dependencies [3826391]
- Updated dependencies [b790e64]
- Updated dependencies [b790e64]
- Updated dependencies [e0d5e5a]
- Updated dependencies [63599a4]
- Updated dependencies [01fdb45]
- Updated dependencies [2c7ea47]
- Updated dependencies [ed82091]
- Updated dependencies [ae804f9]
- Updated dependencies [7e75f24]
- Updated dependencies [52e274c]
- Updated dependencies [041b3f8]
- Updated dependencies [5b2e77c]
  - @k2b/ui@0.83.0
  - @k2b/editor@0.23.0
  - @k2b/cloud@0.91.0
  - @k2b/stdlib@0.44.0
  - @k2b/ssr@0.26.3

## 0.101.0

### Minor Changes

- e17ff7e: The whole top line of the search window on the Tools website is now the text field, as in the global search. The arrow keys move the marked tool, Enter opens it, and the found words are highlighted. The window shows tools with the words in their name first. On the website and in the Tools application, a search still finds a tool after a small typing mistake, and no longer lists tools that merely contain the typed letters somewhere.
  
  For applications, `@k2b/ui/v2` offers this head as `SearchHead` and marks the results of such a field with `List results`. `fuzzySearch` in `@k2b/stdlib` searches things with a name and a text word by word.
- 169bf1e: Segmented controls, such as Day, Week and Month in a calendar, now look the same in all of Cloud: a quiet grey track with the chosen value raised in white, as high as the button and the field beside it, and 44 px high on a touch screen. A value that is too long ends with "…" and shows its full text in a tooltip.
  
  Three choices whose words did not fit on a phone are now lists you open: how long a public link in Files stays valid, whether a search in Mail has to match all filters or any, and the kind of a section on a public page in Venue.
- 0dd9f6c: A new mini game waits on the maintenance page, on the page of an app that takes long to restart, and on the generic "not found" and error pages. A small robot drives through the mountains on three lanes, with the keyboard, the mouse, or a finger. It finds things on the road that help for a while, among them a pocket watch, an umbrella, a snowball, a horn, and a magic hat. It replaces the old game. Nothing of it loads before someone starts it, so these pages open as fast as before. If the update finishes during a round, the page says so and waits until the person is done.
- 3d0be51: The address of a Spaces calendar and the server behind it know more steps: `2weeks`, `3weeks`, `4weeks`, and `list`, beside day, week, month, and year. `GET /api/spaces/workspace/view` answers them with their own days. The pages do not offer these steps yet. An address that names one opens the month, except for the list of the calendar across all Spaces, which stays as it is.

### Patch Changes

- e3752ee: Logs, traces, failed jobs, and the console now name the code, the table, and the constraint of a database error, and no longer the values of the row. A PostgreSQL message that can quote a value is replaced by the name of its condition, such as `invalid_text_representation`. Applications pass the error itself to `logger()`; `errorText(error)` and `errorStack(error)` from `@k2b/cloud/services` return the same as text, and `databaseFailure(error)` adds only database errors to a log entry. Failure texts that people read stay as they were. The trace of a failed Sync pump also keeps its text, which can quote a value. Container output can still hold values, because the runtime prints some errors by itself, such as one that ends a streamed answer in development mode.
- 36d0fb8: On a touch screen the actions and deeds of a `Notice`, and a button that is the only element among its words, now take taps in an area at least 44 px high. A message with such a button under a title or with deeds under it is a little higher there.
- 5f7cafd: An app that starts while NATS does not answer waits up to two minutes and tries again, instead of ending after a few seconds. It reports ready only after it is registered, and logs each failed attempt once. If the wait was in vain, one line says what it waited for.
- 636641e: A press on a select with search that is still loading its list now opens the list. Before, the list sometimes stayed closed and you had to press again.
- 73055e1: A video in the large view or the video player now plays on where it stopped when its address was renewed. Before, it could stand still while its controls offered Pause. If the browser refuses to play on, the video waits there paused, and one press plays it.
- dceb3fc: The copy button beside a value, and a button at the end of a field of several lines, stand on the first line of the text,
  also on a phone, and have a 44 px touch area that covers no other control.
- 1b7841f: Dialog buttons with long labels now stand below each other instead of being cut off, also in `prompts.*`, with the main action last.
- 87c666f: `Table` and `DataTable` warn once for each column in development when a render replaces the input a person is typing in. The input loses the focus and the text, and Chrome can save a half-typed value. The documentation of both tables names the three causes and shows a cell that keeps its input. Production builds do not contain the check.
- 8ed0256: Cloud's shared stylesheet is now built directly from `packages/cloud/src/styles/global.css`. The file `styles.css` at the top of the repository, which only pointed there, is gone. Cloud looks the same as before. If you build Cloud from the repository with a Dockerfile of your own, remove the line that copies `styles.css`, and copy `tests/fixtures/*/package.json` instead of `fixtures/*/package.json`.
- 36d0fb8: A `Slider` with 0 between its `min` and `max` now fills its track from 0 to the thumb, so it looks different from before: at 0 nothing is filled.
- 987da27: A `Slider` with 0 between its `min` and `max` now draws its fill from 0 to the thumb on built pages too, such as every page of Cloud. There, a person would have seen the blue part stuck at the start of the track, away from the handle.
- 6c6d4fe: A tooltip closes in the same moment as its button disappears, for example when you turn a phone or make the window smaller. It no longer stands alone on the page for a moment, and the browser no longer reports an error about it.
- 3c31973: Escape closes only what is on top: what opened last closes first, with up to three things above each other. In a floating window, such as a mail you are writing, the first Escape closes the open menu, picker, or popover, also after a click on its edge or on a disabled entry. The window and its text stay. A window that you opened from a popover closes before that popover. In a dialog, Escape puts back a row that you move with the keyboard, empties a search, or ends a rename, and the dialog stays open with your input. In an unfolded table row or timeline entry, an open list or your own field takes the first Escape, the next one folds the row or the entry, and only then the dialog closes. The focus returns to where it was. Escape that ends the composition of an input method no longer closes a floating window.
- ebdb77d: Spaces: a title, description or subtask that you have just typed is now saved however you leave the item: with the browser's Back button, a link to another app, a reload, or by closing the tab.
- Updated dependencies [e17ff7e]
- Updated dependencies [e3752ee]
- Updated dependencies [36d0fb8]
- Updated dependencies [5f7cafd]
- Updated dependencies [636641e]
- Updated dependencies [73055e1]
- Updated dependencies [169bf1e]
- Updated dependencies [0dd9f6c]
- Updated dependencies [dceb3fc]
- Updated dependencies [1b7841f]
- Updated dependencies [87c666f]
- Updated dependencies [8ed0256]
- Updated dependencies [36d0fb8]
- Updated dependencies [987da27]
- Updated dependencies [6c6d4fe]
- Updated dependencies [3c31973]
  - @k2b/ui@0.82.0
  - @k2b/stdlib@0.43.0
  - @k2b/cloud@0.90.4
  - @k2b/editor@0.22.8

## 0.100.0

### Minor Changes

- cf3d033: **Breaking:** The files for running Cloud with Docker Compose are now in `apps/cloud/deploy`. If you run Cloud from a checkout of the repository, move `.env`, `secrets/` and your own Compose files to that folder, and set `COMPOSE_PROJECT_NAME` in this `.env` to the name that `docker compose ls --all` shows. Do this before the start: under another name, Compose starts a second, empty installation. If you run your own copy of the files, copy `compose.prod.yml` and `seccomp.json` from the new folder and place them next to each other. `bun run release:preflight --project-only --compose apps/cloud/deploy/compose.prod.yml` checks the name first; name every Compose file that you start with a `--compose` of its own. All steps and the way back are in [Move to the new deployment folder](https://cloud.k2b.dev/en/docs/operations/deployment-upgrades#move-to-the-new-deployment-folder).

### Patch Changes

- c121692: In a long list, the line under a row with chips or other words below it now stands under them. Before, it ran through the row. A small preview of a picture with transparent parts no longer shows the placeholder symbol through them. In the last row of such a list the symbol no longer sits a little lower than in the other rows.
- b1f3dd4: Mail: forwarding a message and checking a sender address no longer block each other when all database connections of Mail are in use. Before, each of these actions waited for one more connection that only the others could release. In the browser they failed after five seconds, and a check that ran in the background got stuck. An installation with two database connections could reach this with two people.
- 8a985de: In the head of a record, the emphasized amount now stays on one line, also on a phone. The words after it are as small as after other facts, and move below the amount if the two do not fit side by side.
- 58b355c: A mailbox always keeps at least one administrator with an active account. Before, you could remove or lower the last one when the only other administrator was an expired or locked person, a disabled service account, or a group without an active member. Mail now refuses that and says what to do, in English and German. API keys bound to the mailbox no longer count as administrators. Existing mailboxes are not changed.
- c641351: In Mail, when assigning a conversation to yourself, marking it done or open, or showing a selection later works and only the refresh after it fails, the message now says that the view was not refreshed. It no longer says that the action failed. In the events of a mailbox, a filter is shown as set as soon as you choose it, and a second filter chosen while the feed still loads keeps the first one.
- 1ab7ee5: The speed test no longer lets a figure such as 3900 Mbit/s run into the next column, or squeezes the hint beside the terminal into a narrow strip. Narrower windows now show the figures in two columns and the hint on its own line.
- ab91a73: Mail: when you leave a conversation during the first save of a new reply and come back before that save ends, Mail waits for it and shows the reply. Before, the reply box stayed closed, as if you had never written it.
  
  Mail: when a shared draft is saved, the log now says where each change of its text came from: typing, undo, the page, a sync after a reconnect, or the server. A change that emptied the text stands out. The log holds lengths only, never the text. For applications, `createSharedTextProvider` has the new option `updateSource`.
- 9d7c99d: Many slow requests at the same moment no longer pause the gateway. Before, when about 250 requests to an app with several replicas all took longer than 1.5 seconds, requests to every other app could wait for up to half a second too.
- 939321c: The speed test shows its hints in full. On a phone the address of the measurement server has a line of its own. After a
  test limit, the reason goes away once the wait is over.
- Updated dependencies [c121692]
- Updated dependencies [8a985de]
- Updated dependencies [ab91a73]
  - @k2b/ui@0.81.1
  - @k2b/cloud@0.90.3
  - @k2b/editor@0.22.7

## 0.99.2

### Patch Changes

- f419f0e: Administration, Apps: the section "More" of an app now says in a full sentence when you can remove the app from the list.
- 9904d3f: Long lists and tables scroll faster again. Since 0.99.0 the browser checked at every scroll step whether a marked row follows each neighbor. Marked rows look the same as before.
- 7baa48d: Grids: a date on a record that has only its day or only its time, or text that is no date, now counts as an unsaved change. The bar for unsaved changes shows it, and leaving the page asks first. "Discard" empties the field, and a change that someone else saves no longer removes the text.
  
  `createTypedFields` has `pending`, which says whether a typed date or time field shows text that the page does not hold yet. `Fields` takes a `name`, so that `pending` can speak of one field.
- 641b12f: A small panel behind a button stays open, with everything you typed, while you answer a question, choose a file, or use a dialog that you opened from it. Escape and a click beside the dialog close only the dialog. Before, the panel closed as soon as the dialog opened, and your input was lost.
- 95a6bd1: Spaces always says when someone else changed the title or the description you are saving, also when the item cannot be loaded again, in the form that edits an item, and in the mobile app. Saving again replaces only a text that the notice has shown you.
- 15d19b3: When a mailbox's Code uses a personal reminder, the refusal now says that reminders are only for people, and the Code page no longer offers **Give access** for it. Acknowledging a draft consolidation is refused the same way.
- f542799: `Facts`: when a value cannot be copied, the copy button now says so with a "Not copied" message. Before, a press did nothing on a page without `https` or when the browser refused.
- 39262bc: In a form, a color field now ends at the same right edge as the fields above and below it. Before, it stopped at 320 px while the other fields were wider. A transparent color typed into it, such as `rgba(10, 20, 30, 0.4)`, now becomes the same color without transparency, because the picker cannot show or change transparency.
- d0a55b7: A dialog stays open, with everything you typed, while you use what stands above it: a message, a menu, a floating window, a preview, or an open list. Escape closes only what is on top, and the next Escape closes the dialog. Before, a click or Escape there closed the dialog too. A floating window opened from a dialog now stands in front of it.
- 25337f7: Mail: you can go on typing right after "Write large", also while the reply is being saved for the first time. The large window then shows the whole text with the caret behind your last character. Before, these keys were lost, and the space key opened the menu "More" again. On a phone, the open menu "More" of the reply box also keeps the keyboard focus while the draft opens.
- 86e133b: While one replica of an app stops, a page no longer waits for it. If the address of the stopped replica does not answer at all, the gateway sends the reading request to another ready replica after 1.5 seconds. A slow app still gets each request only once.
- e124f03: Saving the form that edits a task or an event in Spaces changes only what you changed in it. What someone else changed in the other fields meanwhile stays. If both of you changed the description, the form shows you the other text before you replace it, as it already does for the title.
- 99dee43: Spaces: when someone else changed the title you are changing, **Discard** keeps their title also while the cursor is still in the title. Before, leaving the title for the button saved your text over theirs. The buttons of the notice can now be reached with Tab as well. A changed title is also saved when you leave the item with the browser's way back.
- Updated dependencies [9904d3f]
- Updated dependencies [7baa48d]
- Updated dependencies [641b12f]
- Updated dependencies [15d19b3]
- Updated dependencies [f542799]
- Updated dependencies [39262bc]
- Updated dependencies [d0a55b7]
- Updated dependencies [25337f7]
  - @k2b/ui@0.81.0
  - @k2b/cloud@0.90.2
  - @k2b/editor@0.22.6

## 0.99.1

### Patch Changes

- c023f1d: The line items of a finalised Grids record keep the same distance to the edge of their column as in a draft. Long names wrap, so the amounts stay in view. In a draft, a name that does not fit ends with "…" until you click it. In `@k2b/ui`, this applies to every `Input` with `variant="subtle"`.
- 0db463e: A click, a tap or Escape in the file chooser or another dialog above a form no longer closes the form and loses what you typed into it.
- 3be210e: Mail keeps every character you type in a message, a reply, or a draft you just opened, also while its lock or its shared document is still loading. The caret stays where it was, also while a menu is open and when the draft moves into the large window. Subject and recipients keep their input too. If someone else wrote in the draft meanwhile, both texts stay. If a shared draft fails to open, "Retry saving" now opens it again and saves what you typed.
- 3cb5adc: Update the bundled libraries, among them Hono, DOMPurify, sanitize-html and Papa Parse.
- 8b64855: An open panel, menu, dialog, list or calendar takes the mouse wherever it was opened. In a Spaces list, "Save" in the due date panel of a task saves the date again. Before, the click went through the panel and opened the task underneath. The cause was a row whose hidden actions take no clicks: what opened from them took none either.
- 9017041: A dialog never saves another date than its field shows. When a typed date or time is none, such as 31.11.2026, the button saves nothing, the field says why and takes the focus. Before, the earlier date was stored, or none, so an API key could end up without an expiry. This affects API keys, account expiry, new and edited people, shifts and opening hours, due dates in Spaces, records in Grids, metrics tokens, alarms, the export of the file history and the choice of older mail for a Code. The example in the message is written as the field writes a date. An emptied field still means no date. In `@k2b/ui`, `createTypedFields` asks all date and time fields before a button outside a form saves, and a `DatePicker` or `DateRangePicker` with refused text now stops a native form.
- 3cb5adc: Every app can build its missing database indexes in the background again. Before, only the first app that built an index could take the shared lock, and the others kept running with slower queries.
- 7d1a39b: Saving no longer drops a date with a time when only its day or only its time is filled in. In Grids, emptying the time and saving deleted the stored date, and a new record was created without it. Now the button saves nothing. The field asks for the missing part and puts the focus there. If both parts are empty, that still means no date. "Discard" in a Grids record also takes back a day without a time and text that is no date. The same rule applies to events in Spaces, free shifts in Venue and date fields on Code pages. Spaces shows a date or time that does not exist at its field. In `@k2b/ui`, `DateTimeInput` with only one part makes `createTypedFields().check()` return `false` and stops a native form.
- 3cb5adc: While an app adds, restarts or stops replicas, requests no longer fail with "app unavailable" as long as one replica accepts connections. This includes saving and uploads.
- 3cb5adc: Mail says over the list when a mailbox cannot reach its mail server or its sign-in was refused. An administrator of the mailbox opens the matching settings from there.
- 1d6607a: The activity log of Accounts keeps its distance to both edges again. Search, day headings, events and page controls start and end on the same lines, on a wide screen and on a phone. The quick filters for failed and automatic entries stand whole beside the search. Before, a wide screen cut them off.
- c023f1d: In a new message, To, Cc and Bcc grow with their recipients and move the subject down. Before, the second line of recipients lay over the subject, and a tap on the subject could remove a recipient. After four lines the field scrolls, so there is always room to write. A tap on the subject now also counts right after you empty a recipient you were changing. In `@k2b/editor`, the label and the end of a `Composer` field stay beside the first line when its value needs several.
- Updated dependencies [788f86c]
- Updated dependencies [b90ddb1]
- Updated dependencies [0643347]
- Updated dependencies [b90ddb1]
- Updated dependencies [c023f1d]
- Updated dependencies [3930ec7]
- Updated dependencies [0db463e]
- Updated dependencies [3cb5adc]
- Updated dependencies [0643347]
- Updated dependencies [8b64855]
- Updated dependencies [9017041]
- Updated dependencies [0643347]
- Updated dependencies [3cb5adc]
- Updated dependencies [7d1a39b]
- Updated dependencies [c023f1d]
  - @k2b/ui@0.80.0
  - @k2b/cloud@0.90.1
  - @k2b/ssr@0.26.2
  - @k2b/editor@0.22.5

## 0.99.0

### Minor Changes

- 2e0bf9e: Tasks and events in Spaces share one calm form with quick values for days and durations, and it says in a sentence how a series repeats. Editing a series keeps the days that were taken out of it.
- 86a17b5: Long selection lists open with a search at the top: from 8 options on, in forms, dialogs and table cells. The closed field looks as before. In `@k2b/ui`, `search={false}` (v2 `Select`) or `searchable={false}` (`Select` and the select field of `prompts.form`) leaves it out, and `Combobox` says when more entries match than it shows. Its `load` is now asked for one entry more than `limit`. On a touch screen the keyboard comes up when someone taps the search, also in lists that already had one. Enter in the search of a list no longer sends the form around it when nothing matches, also in fields with several values.

### Patch Changes

- cb9d1f5: The line items of a Grids record stand under their label and use the whole width of the record. Amounts are no longer cut off.
- ed835c8: `cld admin apps migration status --strict` can succeed again: Core accepts each app's signed key probe, and the Code runner no longer counts as a missing app. For an app without a live instance, the text output says what to do.
- ed835c8: Administration › Apps shows traffic and errors again in installations that run most of the Cloud apps.
- 9402ad3: In a narrow window, the text below a table in a note's Book view keeps its place. Sometimes a sideways scroll bar appeared under the table although it fitted, and everything below moved down.
- 8edd745: Grids names a record by the title you chose under Display, in the table and in the record's head, and shows the facts you chose there. On the phone, a table's amount is always the same field, also when it is zero, and the menu "…" leads to tiles and calendar. A calendar shows the filters that leave out appointments, and the phone's day list says what each color stands for. "Show more" waits while another filter loads, and the counts follow each load. Every page of a base lists your other bases in its switcher, and "New › Pages" opens the assistant.
- 9402ad3: On GitHub, the forms "Report a bug" and "Request a feature" ask which product you mean. Ideas now go into the feature form, no longer into Discussions.
- cb9d1f5: When you delete a field or a list column in Grids, its values now leave the trash too. A restored record no longer fills a later field of the same name with old values.
- 19aed53: On a touch screen, an entry looks as before once you have tapped it. It no longer keeps the colour of a hovering mouse. The focus ring of a path stands whole. The name in the head of a detail can take focus, so a screen reader says what opened. Tabs in the status of a pane start on the text edge, with their words in the middle of the row. A text button or menu as a value of `Facts` stands on the line of its label, its row is as high as the others, and on a touch screen it takes a tap on 44 px. A notice shows its sign once. Long technical values break after signs such as `/` or `.` and not inside a word. Emoji in running text appear in colour.
  
  For application tests: a long `mono` value of `Facts` holds `<wbr>` in its HTML. A test that turns tags into spaces must drop `<wbr>` first.
- 19aed53: The open row and a chosen row of a list or table stand on their tint alone, without a line above or below them. A text button with `flush` starts on the same edge as the value above it.
- cb9d1f5: In a narrow window, a list with a search shows again which entry Enter takes, with the mouse and with the keyboard. A finger on a touch screen still marks nothing.
- a532831: An application that stops closes its open live connections first, so browsers reconnect to a running replica at once. Before, a restart waited up to 30 seconds for open tabs, and a container with a shorter stop time was killed before it had cleaned up. Requests that already run still finish.
- 063f5f6: Files keeps the previews in a folder when a single file changes or is being opened. Before, every preview in the list was built again.
- 571f727: The Cloud repository has a new folder structure: the applications are in `apps/cloud/services`, the `cld` CLI is in `apps/cloud/cli`, and the documentation is in `apps/cloud/docs`. Application names, images, routes, settings and volumes stay the same. If you copy `compose.prod.yml` into a deployment folder, copy `apps/cloud/services/runner/seccomp.json` to the same relative path.
- 3c288ec: The audit log under Accounts no longer opens more slowly every day, and later pages open as fast as the first. A page keeps its entries when you reload it or go back while new ones arrive. If 50,000 or more entries match, including hidden automatic ones, a count ends with a plus sign, such as "5,000+", instead of being exact.
- ed835c8: `bun run release:preflight` accepts the release tag `vX.Y.Z` and compares only the images of Cloud, not those of Postgres or NATS. `.env.prod.example` asks for that release tag. `compose.prod.yml` no longer sets the deprecated `CLOUD_IDENTITY_JWKS_ORIGIN`, and it names the page that describes the services you add yourself.
- 19aed53: A long list that comes back with fewer entries than before, for example after a search on the phone, no longer stays empty. It shows its end.
- 6aa2723: Formulas in Markdown tables read numbers with a decimal comma, thousands separators, a currency before the number and a typographic minus. `89,40` counts as 89.4, no longer as 89. Where a cell cannot be read as one certain number, such as `10-20`, the formula shows an error that names the cell instead of a wrong result.
- 8edd745: Grids keeps what you have entered until it is saved. A record waits for its attachment, keeps unfinished amounts when you remove a line item, and moves to the field that needs a correction. Changing a table's fields shows every value that will be lost, mentions a backup only when Grids makes one, and saves only what it checked. You can now choose what a sum adds up, and name, order, and delete the columns of a list. Closing a dialog no longer hides a table, a query, or an import name that is still being saved. What you type in a line item while the record is being saved stays in that line item. A line item with an empty optional cell can be saved. When you delete a column of a list, Grids now removes its values from every record, and a new field with the name of a deleted one starts empty. In `@k2b/ui`, a quiet `Select` fits into a dense table cell.
- cb9d1f5: A quick value such as "Today" replaces a date that a field refused, also when it is the day from before. In `@k2b/ui`, `DateInput`, `TimeInput` and `DateTimeInput` take a `ref` whose `reset()` does the same for a button of your own. A press in `Presets` does it by itself.
- Updated dependencies [9402ad3]
- Updated dependencies [86a17b5]
- Updated dependencies [ed835c8]
- Updated dependencies [3c288ec]
- Updated dependencies [1c5ea41]
- Updated dependencies [2e0bf9e]
- Updated dependencies [9402ad3]
- Updated dependencies [19aed53]
- Updated dependencies [19aed53]
- Updated dependencies [cb9d1f5]
- Updated dependencies [a532831]
- Updated dependencies [ed835c8]
- Updated dependencies [571f727]
- Updated dependencies [9402ad3]
- Updated dependencies [19aed53]
- Updated dependencies [7513e1a]
- Updated dependencies [86a17b5]
- Updated dependencies [6aa2723]
- Updated dependencies [8edd745]
- Updated dependencies [ed835c8]
- Updated dependencies [cb9d1f5]
- Updated dependencies [571f727]
- Updated dependencies [571f727]
  - @k2b/cloud@0.90.0
  - @k2b/ui@0.79.0
  - @k2b/ssr@0.26.1
  - @k2b/stdlib@0.42.1
  - @k2b/editor@0.22.4

## 0.98.0

### Minor Changes

- 6aa9649: People, tags and dependencies of a task change right on their value, in a list that opens at once. `@k2b/ui` has the new `Picker` for this.

### Patch Changes

- d7eb3b7: Empty and failed places say in one sentence what is the matter and offer at most one underlined action. The titles above these sentences are gone.
- Updated dependencies [d7eb3b7]
- Updated dependencies [6aa9649]
- Updated dependencies [d7eb3b7]
  - @k2b/ui@0.78.0
  - @k2b/cloud@0.89.1
  - @k2b/editor@0.22.3

## [0.97.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.96.0...cloud-v0.97.0) (2026-12-24)


### Features

* **apps:** name empty and failed places in Mail, the Assistant, Chat and Notebooks in a title ([#6585](https://github.com/k2b-dev/cloud/issues/6585)) ([8d5aa27](https://github.com/k2b-dev/cloud/commit/8d5aa2703d12e8114be24cf352d1d375e0db9b74))
* **spaces:** read and change a task on one edge, and show every empty place with its motif ([#6555](https://github.com/k2b-dev/cloud/issues/6555)) ([1b61927](https://github.com/k2b-dev/cloud/commit/1b6192765b477166ba65428ac6546b86598d5295))


### Bug Fixes

* **apps:** show a file in place with the same small viewer everywhere ([#6593](https://github.com/k2b-dev/cloud/issues/6593)) ([173b9d6](https://github.com/k2b-dev/cloud/commit/173b9d60c5d7c2fab4ffc5a5fd7fb01e4bfd35b1))
* **files:** the trash fits the phone, recent files lead somewhere, and storages and apps go by their names ([#6584](https://github.com/k2b-dev/cloud/issues/6584)) ([89d54ae](https://github.com/k2b-dev/cloud/commit/89d54ae474371eb4bf38cb35c9c409efec7b96f2))
* **grids:** list the newest SQL runs first ([#6577](https://github.com/k2b-dev/cloud/issues/6577)) ([2b99b3b](https://github.com/k2b-dev/cloud/commit/2b99b3ba7afe0de86ee6c3c3427f498f23cd6d4c))
* **notebooks:** show a note in Book at the same place as in Edit ([#6586](https://github.com/k2b-dev/cloud/issues/6586)) ([1b0b2c3](https://github.com/k2b-dev/cloud/commit/1b0b2c32ed306bd37fbd74b1fc35165c1695d813))
* **spaces:** keep event and task details compact and editable in place ([#6589](https://github.com/k2b-dev/cloud/issues/6589)) ([e5cc438](https://github.com/k2b-dev/cloud/commit/e5cc43896d3b68f3ff3d1570bc3f788444b51983))
* **ui:** group long action menus by task ([#6590](https://github.com/k2b-dev/cloud/issues/6590)) ([b04bc31](https://github.com/k2b-dev/cloud/commit/b04bc31d2b53b7a93ae629ddd486d28e0bc6214f))
* **ui:** show every delete in red, ask before it with one look, and center an empty search ([#6582](https://github.com/k2b-dev/cloud/issues/6582)) ([21705f1](https://github.com/k2b-dev/cloud/commit/21705f170d5e007b9aea7defd992a33ba4c0247b))
* **ui:** show fields edited in place as plain text ([#6550](https://github.com/k2b-dev/cloud/issues/6550)) ([eff52e3](https://github.com/k2b-dev/cloud/commit/eff52e3a5d132b361331d712d6eda97e4bfa760d))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @k2b/ui bumped to 0.77.0

## [0.96.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.95.0...cloud-v0.96.0) (2026-12-23)


### Features

* **ai:** answer app forms in chat, search and dashboard tiles and approve inside the conversation ([#6524](https://github.com/k2b-dev/cloud/issues/6524)) ([6ce840e](https://github.com/k2b-dev/cloud/commit/6ce840edaa6d4e6b2c7ad8f7850967ac7e460529))
* **apps:** show empty places with a motif, one bar in notebooks, and names and replies that stay in view ([#6563](https://github.com/k2b-dev/cloud/issues/6563)) ([87ab479](https://github.com/k2b-dev/cloud/commit/87ab47922884d7632702a1d9b6bb11311899d789))
* **files:** keep the files of local accounts in object storage ([#6525](https://github.com/k2b-dev/cloud/issues/6525)) ([ba31699](https://github.com/k2b-dev/cloud/commit/ba31699c12069d6a80ea4b5c6eb4c9d29d723da4))
* **mail:** reply to, forward and archive a message from the global search ([#6539](https://github.com/k2b-dev/cloud/issues/6539)) ([6d4ee87](https://github.com/k2b-dev/cloud/commit/6d4ee87709c2fe90633abf057387445b284a521d))
* **spaces:** keep and show the old and new values in an item's history ([#6546](https://github.com/k2b-dev/cloud/issues/6546)) ([58b52bb](https://github.com/k2b-dev/cloud/commit/58b52bb7529d58db36ccd4685c7062dd00e7eba4))
* **ui:** demonstrate every component and touch workflow in the shared Fibel reader ([#6517](https://github.com/k2b-dev/cloud/issues/6517)) ([809b7e4](https://github.com/k2b-dev/cloud/commit/809b7e43acf7bfa4c91bcdc154ea061ee11270d1))
* **ui:** show empty places, questions, icon hints and histories the same way in every app ([#6558](https://github.com/k2b-dev/cloud/issues/6558)) ([0551251](https://github.com/k2b-dev/cloud/commit/05512514139f0ef7b0989faa5c0ef8ed1ac0179b))
* **ui:** show every empty and failed place with a motif ([#6540](https://github.com/k2b-dev/cloud/issues/6540)) ([da1027b](https://github.com/k2b-dev/cloud/commit/da1027b4ac15127287207e5052c6f4b3e77c4904))
* **ui:** show the chapters of a long chat as compact marks that scroll on their own ([#6534](https://github.com/k2b-dev/cloud/issues/6534)) ([12a3c31](https://github.com/k2b-dev/cloud/commit/12a3c310c499a8a0c692852af70033f70307da6b))


### Bug Fixes

* **assistant:** keep queued messages safe and recover failed settings reads ([#6526](https://github.com/k2b-dev/cloud/issues/6526)) ([e16d694](https://github.com/k2b-dev/cloud/commit/e16d694d8a34a6fa6eb878581b78aeade25d1344))
* **files:** empty and failed places say one sentence and rows show no raw parts ([#6575](https://github.com/k2b-dev/cloud/issues/6575)) ([b9a90f3](https://github.com/k2b-dev/cloud/commit/b9a90f3146e6942fb5809664a502481a105e1eb3))
* **files:** keep one sidebar on every page and show your own activity first ([#6557](https://github.com/k2b-dev/cloud/issues/6557)) ([5b6edf3](https://github.com/k2b-dev/cloud/commit/5b6edf3de4f1f3ba07f8002d47cc8e46d55c7717))
* **files:** previews open wherever the storage has its own address ([#6537](https://github.com/k2b-dev/cloud/issues/6537)) ([0bf3fc7](https://github.com/k2b-dev/cloud/commit/0bf3fc7014eaf6c6ee14d9e86b28066b76b84a93))
* **files:** the folder view follows the approved drafts and no work is lost halfway ([#6569](https://github.com/k2b-dev/cloud/issues/6569)) ([7b1173b](https://github.com/k2b-dev/cloud/commit/7b1173bf8b49311d5ac3e85f492eb67decce7192))
* **mail:** keep edits, replies and searches on what the person sees ([#6536](https://github.com/k2b-dev/cloud/issues/6536)) ([0f69037](https://github.com/k2b-dev/cloud/commit/0f690375f06d0088ef8580351dd78016603b4b06))
* **notebooks:** keep drafts, filters, versions and settings where the reader left them ([#6528](https://github.com/k2b-dev/cloud/issues/6528)) ([ea5da5a](https://github.com/k2b-dev/cloud/commit/ea5da5aa30b5386c3d69cc6648e7b892b9713727))
* **spaces:** keep dates, drafts and failed loads correct across calendar, details and settings ([#6531](https://github.com/k2b-dev/cloud/issues/6531)) ([e8ff995](https://github.com/k2b-dev/cloud/commit/e8ff995b071d8bb79290dfed2b13346e5c51c74d))
* **spaces:** keep night events, chosen days and lost connections right on a second look ([#6553](https://github.com/k2b-dev/cloud/issues/6553)) ([d33bd28](https://github.com/k2b-dev/cloud/commit/d33bd28565aa885b0f31fef5ecf0d9d909aa822b))
* **ui:** keep one edge around dialog buttons and in detail columns ([#6533](https://github.com/k2b-dev/cloud/issues/6533)) ([0f708c0](https://github.com/k2b-dev/cloud/commit/0f708c059fbfef7d8108b36fda84ab3dfefa7c7b))
* **ui:** put a table row's open and delete in one cell and show the whole column menu ([#6544](https://github.com/k2b-dev/cloud/issues/6544)) ([5b3e607](https://github.com/k2b-dev/cloud/commit/5b3e60796b66957f1c50ae485e75d8eb80bbe0e0))
* **ui:** show every file in the approved flat viewer ([#6532](https://github.com/k2b-dev/cloud/issues/6532)) ([75e4be0](https://github.com/k2b-dev/cloud/commit/75e4be07afbcf41ca9de6b62257a25d8e867851e))


### Performance Improvements

* **cloud:** start pasted and confirmed searches as soon as the query is ready ([#6521](https://github.com/k2b-dev/cloud/issues/6521)) ([3427307](https://github.com/k2b-dev/cloud/commit/34273079866770f924f2d88ffe5319170fd0a92a))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @k2b/ui bumped to 0.76.0

## [0.95.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.94.0...cloud-v0.95.0) (2026-12-22)


### ⚠ BREAKING CHANGES

* **cloud:** bind resource operations to permission contexts ([#6482](https://github.com/k2b-dev/cloud/issues/6482))

### Features

* **apps:** search filtered activity, operations and feedback lists in place ([#6486](https://github.com/k2b-dev/cloud/issues/6486)) ([db482e0](https://github.com/k2b-dev/cloud/commit/db482e0d0084805d84cc6738085683e70d46b6db))
* **apps:** search filtered spaces, accounts and notes from the list ([#6481](https://github.com/k2b-dev/cloud/issues/6481)) ([bb3a2d4](https://github.com/k2b-dev/cloud/commit/bb3a2d4e6ae277877fa4b9c1823e2b5e0bb7d378))
* **assistant:** keep Skills, their count and editor in sync across settings ([#6479](https://github.com/k2b-dev/cloud/issues/6479)) ([6863fb2](https://github.com/k2b-dev/cloud/commit/6863fb24caba1009c1f5b754d94f3caa30e6677c))
* **cloud:** bind resource operations to permission contexts ([#6482](https://github.com/k2b-dev/cloud/issues/6482)) ([a425bed](https://github.com/k2b-dev/cloud/commit/a425bed0c0ff1adf58dfbc68d5e043b48ee25a95))
* **cloud:** keep opening a search result and its actions in the footer ([#6478](https://github.com/k2b-dev/cloud/issues/6478)) ([4f6561b](https://github.com/k2b-dev/cloud/commit/4f6561bea02b399ad0d437bd320f6ea76f23e395))
* **cloud:** keep work in context across apps and preserve Mail and Grids data ([#6500](https://github.com/k2b-dev/cloud/issues/6500)) ([2454358](https://github.com/k2b-dev/cloud/commit/245435829a3e1b2087ce0eee3f2ec10fba763a02))
* **code:** open interactive pages inside Grids bases ([#6483](https://github.com/k2b-dev/cloud/issues/6483)) ([1d4c7c2](https://github.com/k2b-dev/cloud/commit/1d4c7c29722c8108b4b3bd750ab1a1711222a0eb))
* **mail:** keep mailbox navigation and search stable while reading and refreshing ([#6485](https://github.com/k2b-dev/cloud/issues/6485)) ([8860cef](https://github.com/k2b-dev/cloud/commit/8860cefb35330cf7a0738fbee1402e18513ee9f7))
* **notebooks:** write in sections and preview linked notes in Edit and Book ([#6493](https://github.com/k2b-dev/cloud/issues/6493)) ([5b088e2](https://github.com/k2b-dev/cloud/commit/5b088e240ba1f8a414b750573ec5450ba8fbdebc))
* **settings:** save resource settings and access together ([#6484](https://github.com/k2b-dev/cloud/issues/6484)) ([b5c6082](https://github.com/k2b-dev/cloud/commit/b5c6082991e12929c328ffcb59f8d5fcf716266e))
* **ssr:** ask before Back or Forward drops unsaved input and keep the history intact ([#6505](https://github.com/k2b-dev/cloud/issues/6505)) ([1aa6e8a](https://github.com/k2b-dev/cloud/commit/1aa6e8a7f55f3432909dd06eea54026e18b1d82f))
* **ssr:** respect native link and form targets across navigation ([#6515](https://github.com/k2b-dev/cloud/issues/6515)) ([45df212](https://github.com/k2b-dev/cloud/commit/45df21224868b7dfd5dfa7db80a89050f0579d71))
* **ui:** keep applied filters visible below search and use a phone sheet ([#6244](https://github.com/k2b-dev/cloud/issues/6244)) ([f04f907](https://github.com/k2b-dev/cloud/commit/f04f907cb198a1137ed5735051b0e431fe0b69de))
* **ui:** keep filtered lists in place while previewing a row ([#6492](https://github.com/k2b-dev/cloud/issues/6492)) ([44fde4f](https://github.com/k2b-dev/cloud/commit/44fde4f37a731739557ba368652c40680e648a98))
* **ui:** keep key record values and chart labels readable in split panes ([#6491](https://github.com/k2b-dev/cloud/issues/6491)) ([51884a6](https://github.com/k2b-dev/cloud/commit/51884a64a50870a9d2a4a213b084a709bae6bea1))
* **ui:** keep suggested input values subtle until hover or focus ([#6496](https://github.com/k2b-dev/cloud/issues/6496)) ([0c7ccc0](https://github.com/k2b-dev/cloud/commit/0c7ccc020abb4740d6108c9bc3b0ca0b362d1ce7))
* **ui:** keep tables, tiles and activity in sync across collection views ([#6499](https://github.com/k2b-dev/cloud/issues/6499)) ([2c7c074](https://github.com/k2b-dev/cloud/commit/2c7c0747b8b1554e9ee73ce28d69c062ef906561))
* **ui:** link record identifiers and keep headings, actions and list edges legible ([#6476](https://github.com/k2b-dev/cloud/issues/6476)) ([216814d](https://github.com/k2b-dev/cloud/commit/216814d02d3caf36377e5e57167f129715879a50))


### Bug Fixes

* **assistant:** keep open previews in place during chat updates ([#6504](https://github.com/k2b-dev/cloud/issues/6504)) ([60143c4](https://github.com/k2b-dev/cloud/commit/60143c44a229dbb9ce3302aee248450bd0224d3e))
* **cloud:** keep a phone menu filter when opening a result ([#6509](https://github.com/k2b-dev/cloud/issues/6509)) ([544b727](https://github.com/k2b-dev/cloud/commit/544b7278f14188f44ef1139f6c91556da335f3ee))
* **cloud:** retire outage notices when the app returns or its shell closes ([#6475](https://github.com/k2b-dev/cloud/issues/6475)) ([e04cd44](https://github.com/k2b-dev/cloud/commit/e04cd44d3ec3a5670b0636260862e25d8e9bbfd4))
* **contacts:** manage address book access from the shared admin table ([#6511](https://github.com/k2b-dev/cloud/issues/6511)) ([638fdc7](https://github.com/k2b-dev/cloud/commit/638fdc73adb92368fc4071ffc07ebf5b792e6d64))
* **files:** align template icons with the dialog search ([#6518](https://github.com/k2b-dev/cloud/issues/6518)) ([f04b391](https://github.com/k2b-dev/cloud/commit/f04b391ecf34a5abf2d1133f0accc9551fcf14a0))
* **files:** keep personal shares available when storage is missing ([#6514](https://github.com/k2b-dev/cloud/issues/6514)) ([6c00afa](https://github.com/k2b-dev/cloud/commit/6c00afaf50ba0e89911ff0fb17e484a8f7e6adfb))
* **files:** offer templates only from the current search ([#6510](https://github.com/k2b-dev/cloud/issues/6510)) ([c5dd8d8](https://github.com/k2b-dev/cloud/commit/c5dd8d83f3367f8190e782dfd585ca3304fa078e))
* **grids:** run browser certification alongside database tests ([#6488](https://github.com/k2b-dev/cloud/issues/6488)) ([729baf8](https://github.com/k2b-dev/cloud/commit/729baf810dcfb375e7f171dd333b35656eae4a04))
* **mail:** keep mailbox views linkable in the More menu ([#6512](https://github.com/k2b-dev/cloud/issues/6512)) ([8add88e](https://github.com/k2b-dev/cloud/commit/8add88e5295bd10d2901cec338012874cd08692b))
* **mail:** show recent mailbox work in the shared activity timeline ([#6508](https://github.com/k2b-dev/cloud/issues/6508)) ([8902e66](https://github.com/k2b-dev/cloud/commit/8902e66098e772faff463421d017e97b214494ce))
* **notebooks:** keep note details in place and recover editor suggestions ([#6490](https://github.com/k2b-dev/cloud/issues/6490)) ([ae0f797](https://github.com/k2b-dev/cloud/commit/ae0f79715330658f5e3827ecf5ce3a224c1d90d8))
* **notebooks:** open the graph with isolated notes and compact the sidebar filters ([#6477](https://github.com/k2b-dev/cloud/issues/6477)) ([bdf5dc1](https://github.com/k2b-dev/cloud/commit/bdf5dc19ab93bbe0b50ff980c4847ff440eb700d))
* **settings:** keep mailbox tabs and access roles in view ([#6489](https://github.com/k2b-dev/cloud/issues/6489)) ([4523521](https://github.com/k2b-dev/cloud/commit/4523521ed263da6f913f7242077de859d8507a7b))
* **ui:** align the required SSR version with each release ([#6507](https://github.com/k2b-dev/cloud/issues/6507)) ([55db260](https://github.com/k2b-dev/cloud/commit/55db260481f13bff8b2696baed8cb6fb7fcc0b15))
* **ui:** fit two filters in a narrow desktop toolbar ([#6494](https://github.com/k2b-dev/cloud/issues/6494)) ([0aee044](https://github.com/k2b-dev/cloud/commit/0aee044ec6a810e84f2f55ff02b2374dfe6d84d8))
* **ui:** keep the first navigation and filter count visible as lists load ([#6501](https://github.com/k2b-dev/cloud/issues/6501)) ([0b062a4](https://github.com/k2b-dev/cloud/commit/0b062a49be5872deb38310049c7364da3418a9cb))
* **ui:** recognise intentional ellipses on pane back links ([#6503](https://github.com/k2b-dev/cloud/issues/6503)) ([838b4b8](https://github.com/k2b-dev/cloud/commit/838b4b8918498343f9ebf71306d78a704062526d))
* **ui:** separate calendar weeks and agenda days without a closing rule ([#6487](https://github.com/k2b-dev/cloud/issues/6487)) ([7f4c93e](https://github.com/k2b-dev/cloud/commit/7f4c93eee3bfb85d7989a637fd5c77b90abf09a0))
* **ui:** show full choice labels in flush menus and phone filters ([#6495](https://github.com/k2b-dev/cloud/issues/6495)) ([b159435](https://github.com/k2b-dev/cloud/commit/b15943574fb04939acde02c800eda3f0a7dcedf4))


### Performance Improvements

* **cloud:** open Spaces lists and Chat with less work ([#6502](https://github.com/k2b-dev/cloud/issues/6502)) ([ce8c4a3](https://github.com/k2b-dev/cloud/commit/ce8c4a325ac3995f407a281bf8e106518d53efb2))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @k2b/stdlib bumped to 0.42.0
    * @k2b/ui bumped to 0.75.0

## [0.94.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.93.1...cloud-v0.94.0) (2026-12-16)


### Features

* **ai:** preserve usage and prevent repeated tool effects with Nessi 2 ([#6459](https://github.com/k2b-dev/cloud/issues/6459)) ([1751ed5](https://github.com/k2b-dev/cloud/commit/1751ed5929eae4448aa817f9a524f33582361335))
* **cloud:** streamline Code reviews and navigation and add an event calendar and HTML controls ([#6467](https://github.com/k2b-dev/cloud/issues/6467)) ([b82e155](https://github.com/k2b-dev/cloud/commit/b82e155c944053629a5ab4d3dc9d926a7d9aef94))
* **code:** send a file from a private page to an approved processor ([#6469](https://github.com/k2b-dev/cloud/issues/6469)) ([e71b2d7](https://github.com/k2b-dev/cloud/commit/e71b2d7cb839915699db6897d0084618e0c0d467))
* **mail:** keep replies, shared drafts and summary history in the mailbox workspace ([#6470](https://github.com/k2b-dev/cloud/issues/6470)) ([94ad980](https://github.com/k2b-dev/cloud/commit/94ad980a1365b5b51929f3436ee85f79b71aff9a))
* **ui:** place a photo or map beside record facts and show actions on the map ([#6468](https://github.com/k2b-dev/cloud/issues/6468)) ([6264e38](https://github.com/k2b-dev/cloud/commit/6264e3892614345649e3100296c3cb6a089e259d))
* **ui:** show the weekday alongside an editable date ([#6471](https://github.com/k2b-dev/cloud/issues/6471)) ([964fe27](https://github.com/k2b-dev/cloud/commit/964fe27326c0c73c60b16890f4519b9c3a237b29))


### Bug Fixes

* **admin:** give highlighted routes and host links room on both sides ([#6464](https://github.com/k2b-dev/cloud/issues/6464)) ([67ea212](https://github.com/k2b-dev/cloud/commit/67ea212e2b735c94ad522328af0dcb385f132e13))
* **cloud:** make the Code entry usable in standalone installations ([#6474](https://github.com/k2b-dev/cloud/issues/6474)) ([cc82a05](https://github.com/k2b-dev/cloud/commit/cc82a0526a1e1de6db0f75fc6b2bb31da35d6cf6))
* **ui:** accept SSR 0.25 alongside earlier supported versions ([#6472](https://github.com/k2b-dev/cloud/issues/6472)) ([59dd5a6](https://github.com/k2b-dev/cloud/commit/59dd5a62d85983cc5a82924f415f3856d23ee0fd))
* **ui:** keep record facts, dialog titles and selected labels readable ([#6457](https://github.com/k2b-dev/cloud/issues/6457)) ([d4dda6d](https://github.com/k2b-dev/cloud/commit/d4dda6d16dd3a96c0844c1ceb43082636bbaaf7d))
* **ui:** show a pointer across clickable v2 controls ([#6463](https://github.com/k2b-dev/cloud/issues/6463)) ([c2601b2](https://github.com/k2b-dev/cloud/commit/c2601b2a49b111f1854fd9a93edaaec8d0573b67))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @k2b/ui bumped to 0.74.0

## [0.93.1](https://github.com/k2b-dev/cloud/compare/cloud-v0.93.0...cloud-v0.93.1) (2026-12-13)


### Bug Fixes

* **stdlib:** keep a union-key error assignable to the error contract with large catalogs ([#6450](https://github.com/k2b-dev/cloud/issues/6450)) ([26c9c7d](https://github.com/k2b-dev/cloud/commit/26c9c7dcd383e1cd161a3d405a8e1982eae620ea))
* **ui:** centre controls in v2 heads ([#6447](https://github.com/k2b-dev/cloud/issues/6447)) ([6f5de2e](https://github.com/k2b-dev/cloud/commit/6f5de2e1d572fa8f35bf4ef2d86c0d3a82cf69a6))
* **ui:** name the file dropzone by its text and ignore content under a rolled head ([#6448](https://github.com/k2b-dev/cloud/issues/6448)) ([01d1886](https://github.com/k2b-dev/cloud/commit/01d1886a05d2893e73811f36c689aee59ce7d3a0))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @k2b/stdlib bumped to 0.41.2
    * @k2b/ui bumped to 0.73.1

## [0.93.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.92.0...cloud-v0.93.0) (2026-12-12)


### Features

* **assistant:** simplify pending tasks and show complete chat suggestions ([#6306](https://github.com/k2b-dev/cloud/issues/6306)) ([f3e79f0](https://github.com/k2b-dev/cloud/commit/f3e79f0790671a13feaa5a939956f92b89307f79))
* **cloud:** page through AI memories with an offset ([#6342](https://github.com/k2b-dev/cloud/issues/6342)) ([7377d7e](https://github.com/k2b-dev/cloud/commit/7377d7e86c965ac4730e30979c05e4a2b3317343))
* **ui:** lighter lines, a muted neutral and calm surfaces in v2 ([#6434](https://github.com/k2b-dev/cloud/issues/6434)) ([e16097b](https://github.com/k2b-dev/cloud/commit/e16097b98a46929df422eecd36b31ef5367005ca))


### Bug Fixes

* **assistant:** keep chat searches and failed pages recoverable ([#6300](https://github.com/k2b-dev/cloud/issues/6300)) ([f14826b](https://github.com/k2b-dev/cloud/commit/f14826b1761bbec7a90c99e8ae83a4afa5676ba1))
* **assistant:** keep Code pages reachable on phones ([#6302](https://github.com/k2b-dev/cloud/issues/6302)) ([b7d2e5e](https://github.com/k2b-dev/cloud/commit/b7d2e5ec8953e9542262d28d0851167e28093a0d))
* **assistant:** protect project edits and keep Back in sync ([#6301](https://github.com/k2b-dev/cloud/issues/6301)) ([c8adbb8](https://github.com/k2b-dev/cloud/commit/c8adbb860a2515ba515487baa6e6c8c14735094f))
* **assistant:** show chat history focus and make file actions clear ([#6303](https://github.com/k2b-dev/cloud/issues/6303)) ([bfb4e2c](https://github.com/k2b-dev/cloud/commit/bfb4e2cb1742be505a731dd83185240c7696955a))
* **cloud:** honor application scopes and enforce preview permissions ([#6449](https://github.com/k2b-dev/cloud/issues/6449)) ([5159e63](https://github.com/k2b-dev/cloud/commit/5159e63b275ed3d99d7434cad222efd05da35fd2))
* **spaces:** keep the phone calendar on the day it shows when the view menu opens ([#6343](https://github.com/k2b-dev/cloud/issues/6343)) ([929e0f8](https://github.com/k2b-dev/cloud/commit/929e0f88d9b0100fd7963eb619ec18a8bb1b373b))
* **stdlib:** keep type checking fast with large error catalogs ([#6380](https://github.com/k2b-dev/cloud/issues/6380)) ([fe6291f](https://github.com/k2b-dev/cloud/commit/fe6291fc0d13917e3e4262b9cce8cac4160f373c))
* **ui:** keep stacked panes inside the phone viewport ([#6294](https://github.com/k2b-dev/cloud/issues/6294)) ([9c37791](https://github.com/k2b-dev/cloud/commit/9c3779136828be58a213793bb25582b9550bd33b))
* **ui:** prevent navigation through disabled segment links ([#6296](https://github.com/k2b-dev/cloud/issues/6296)) ([c5a1bcc](https://github.com/k2b-dev/cloud/commit/c5a1bccb2b53c301e979274495b4dcdf9b8e5574))
* **ui:** remove extra lines below table groups and final rows ([#6298](https://github.com/k2b-dev/cloud/issues/6298)) ([5ce4448](https://github.com/k2b-dev/cloud/commit/5ce44480934ab1d1e1fc8efc4e1ba7f06b048d70))
* **ui:** share one line between a filter bar and its table ([#6299](https://github.com/k2b-dev/cloud/issues/6299)) ([424d1d3](https://github.com/k2b-dev/cloud/commit/424d1d3b7c6e60ee23476db31467faddf5f909e2))
* **ui:** show the full keyboard focus ring on table links ([#6297](https://github.com/k2b-dev/cloud/issues/6297)) ([cf40e2f](https://github.com/k2b-dev/cloud/commit/cf40e2fdbac2cf4a13e9a8914981a24ac75af256))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @k2b/stdlib bumped to 0.41.1
    * @k2b/ui bumped to 0.73.0

## [0.92.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.91.0...cloud-v0.92.0) (2026-12-12)


### Features

* **cloud:** check resource permissions once per request with typed proofs ([#6307](https://github.com/k2b-dev/cloud/issues/6307)) ([01e11bf](https://github.com/k2b-dev/cloud/commit/01e11bf8b1142256fcff87587ffb6647b10a67aa))
* **cloud:** let a permission context honour the application's own credential scopes ([#6310](https://github.com/k2b-dev/cloud/issues/6310)) ([f91b407](https://github.com/k2b-dev/cloud/commit/f91b407eda09434db14b5e3bbcd1c00b2c18dbe9))
* **cloud:** resolve entry-established permission minimums ([#6268](https://github.com/k2b-dev/cloud/issues/6268)) ([b0e4d11](https://github.com/k2b-dev/cloud/commit/b0e4d11d0ee366c3d5ee96f18bb909c084eb84af))
* **stdlib:** let service errors carry a catalog key and parameters ([#6308](https://github.com/k2b-dev/cloud/issues/6308)) ([14e0533](https://github.com/k2b-dev/cloud/commit/14e05337e056bb7d088bbd82b953c1c0ab72a47e))
* **ui:** let a Nav fold start open ([#6277](https://github.com/k2b-dev/cloud/issues/6277)) ([55fbcd1](https://github.com/k2b-dev/cloud/commit/55fbcd1f19fc5676f7a178076a60795068906784))


### Bug Fixes

* **contacts:** check book access after taking the book lock ([#6314](https://github.com/k2b-dev/cloud/issues/6314)) ([79acb6d](https://github.com/k2b-dev/cloud/commit/79acb6d87ae58d2671785192e5b8015b2bc1b6d3))
* **ui:** browser tests name the setup step that stalled ([#6317](https://github.com/k2b-dev/cloud/issues/6317)) ([df508c1](https://github.com/k2b-dev/cloud/commit/df508c10fecba6bcdd62ecded470f5274a7e83f7))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @k2b/stdlib bumped to 0.41.0
    * @k2b/ui bumped to 0.72.0

## [0.91.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.90.0...cloud-v0.91.0) (2026-12-11)


### Features

* **cloud:** a group's members and a Code's version history draw only the rows in view ([#6228](https://github.com/k2b-dev/cloud/issues/6228)) ([edfc68a](https://github.com/k2b-dev/cloud/commit/edfc68a0d6dc3aaa72c1fa5886094b1800280e79))
* **cloud:** resolve resource permissions once at entry ([#6262](https://github.com/k2b-dev/cloud/issues/6262)) ([113f25a](https://github.com/k2b-dev/cloud/commit/113f25a03f53b7dfaabf8b58a2460841a8a58d8f))
* **grids:** complete confirmed destruction across retained content ([#6256](https://github.com/k2b-dev/cloud/issues/6256)) ([b4660ba](https://github.com/k2b-dev/cloud/commit/b4660ba06dfeddfc42d151dd931b99cb7f048a81))
* **grids:** erase confirmed audit images with preserved event metadata ([#6242](https://github.com/k2b-dev/cloud/issues/6242)) ([ccdc058](https://github.com/k2b-dev/cloud/commit/ccdc058f7591c1483eb398d4166117de8c764e57))
* **grids:** persist reviewed draft removals as bounded jobs ([#6253](https://github.com/k2b-dev/cloud/issues/6253)) ([dc927b2](https://github.com/k2b-dev/cloud/commit/dc927b2b7e3e8a0daaf64e684dc1dde1956769c5))
* **grids:** prevent backup restore after content destruction ([#6247](https://github.com/k2b-dev/cloud/issues/6247)) ([e94322a](https://github.com/k2b-dev/cloud/commit/e94322aac24cecabded3cbfcbea79b23e061c06e))
* **ui:** the v2 layout check flags an app wrapper that breaks the spacing between v2 parts ([#6230](https://github.com/k2b-dev/cloud/issues/6230)) ([bf8d641](https://github.com/k2b-dev/cloud/commit/bf8d641ca6154ba3fc9b7d1a561f932b72745d5b))


### Bug Fixes

* **core:** a code database counts as removed only when rsql says it does not exist ([#6259](https://github.com/k2b-dev/cloud/issues/6259)) ([c3b80ae](https://github.com/k2b-dev/cloud/commit/c3b80ae243d7728748391195f57cc06e5e6e2938))
* **ui:** keep buttons usable when their disabled reason clears ([#6261](https://github.com/k2b-dev/cloud/issues/6261)) ([69f4910](https://github.com/k2b-dev/cloud/commit/69f49107430a0ee333b94bc54286889096817c36))
* **ui:** table text centres on its mark and a head's menu stands after its actions ([#6231](https://github.com/k2b-dev/cloud/issues/6231)) ([4d05800](https://github.com/k2b-dev/cloud/commit/4d058002a0c89ff33323089e0d2c4e8a996c8f7e))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @k2b/ui bumped to 0.71.0

## [0.90.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.89.0...cloud-v0.90.0) (2026-12-09)


### ⚠ BREAKING CHANGES

* **grids:** the old Grids is switched off without a data migration; export old bases, forms, documents, apps and workflows before upgrading. Code made with the Grids preview must be linked to its base again.

### Features

* a moved calendar entry offers Undo, and Ctrl+Z presses the newest Undo of a toast ([#6130](https://github.com/k2b-dev/cloud/issues/6130)) ([a8a4520](https://github.com/k2b-dev/cloud/commit/a8a452068369bbc134be04445c27d0fe89a44b6b))
* **accounts:** the request list draws only the rows in view and loads on at its end ([#6164](https://github.com/k2b-dev/cloud/issues/6164)) ([4533e1d](https://github.com/k2b-dev/cloud/commit/4533e1dd37714a5f2415ba05a8e35078e33ddb3d))
* **apps:** use the shared nothing-selected placeholder and Done for nothing to do ([#5892](https://github.com/k2b-dev/cloud/issues/5892)) ([73f1d87](https://github.com/k2b-dev/cloud/commit/73f1d871e8e16511fb864e0ad4361c28b1ac5fc7))
* **assistant:** a personal Code shows the shared v4 Code page as its only head, and names itself when no Code can show ([#5750](https://github.com/k2b-dev/cloud/issues/5750)) ([852391a](https://github.com/k2b-dev/cloud/commit/852391a41ad82e76a6ed428921562738a611b286))
* **assistant:** a Project's chats and Code load on at their end and draw only the rows in view ([#6158](https://github.com/k2b-dev/cloud/issues/6158)) ([94e8de5](https://github.com/k2b-dev/cloud/commit/94e8de572a4adf28d331a4d07561bb63b1f7d898))
* **assistant:** Gustav's Code list shows Code of places you manage with runs and failures ([#5773](https://github.com/k2b-dev/cloud/issues/5773)) ([08b02c2](https://github.com/k2b-dev/cloud/commit/08b02c26cbd391d2fc76aa7673957c2e7b1237b0))
* **assistant:** open and send real Mail drafts from Gustav's results ([#5864](https://github.com/k2b-dev/cloud/issues/5864)) ([338beb5](https://github.com/k2b-dev/cloud/commit/338beb544249443ba935edd4b9b20ec5d6a2e9cb))
* **checks:** a v2 island's first data never waits for a load the browser starts ([#5978](https://github.com/k2b-dev/cloud/issues/5978)) ([5be59dc](https://github.com/k2b-dev/cloud/commit/5be59dc78e5fd8146340f3535d1e379daf31216d))
* **checks:** v2 lists that page draw only the rows in view, never by a load-more button ([#5977](https://github.com/k2b-dev/cloud/issues/5977)) ([cafd932](https://github.com/k2b-dev/cloud/commit/cafd93220cc14d3c0eaf7c4132a20ebf5477dbaf))
* **cli:** initialize Code with readable owner references ([#5872](https://github.com/k2b-dev/cloud/issues/5872)) ([fbdff41](https://github.com/k2b-dev/cloud/commit/fbdff41f272422d97bbb89f337d80de8c83ea703))
* **cloud:** a Code page carries its own title ([#5895](https://github.com/k2b-dev/cloud/issues/5895)) ([932b4bc](https://github.com/k2b-dev/cloud/commit/932b4bcdb36301a9d2db6ef252ee4076eae988dd))
* **cloud:** a deletion delay and an object probe let apps survive a database restore ([#6076](https://github.com/k2b-dev/cloud/issues/6076)) ([cd151b4](https://github.com/k2b-dev/cloud/commit/cd151b410243bf9cc5fa773bde35a2419b5bd270))
* **cloud:** a reused capability ID pauses mandates and Code approved for its earlier meaning ([#6139](https://github.com/k2b-dev/cloud/issues/6139)) ([e00b54d](https://github.com/k2b-dev/cloud/commit/e00b54dd3799fa10d35f5b58ff4b737e125e2fa2))
* **cloud:** a v2 page's phone bar names the page above it as its way up ([#5775](https://github.com/k2b-dev/cloud/issues/5775)) ([a3e6154](https://github.com/k2b-dev/cloud/commit/a3e6154eaf7d177cd7313055b2c02b4238f9d7b0))
* **cloud:** align Code handler paths with route matching ([#5914](https://github.com/k2b-dev/cloud/issues/5914)) ([766fedf](https://github.com/k2b-dev/cloud/commit/766fedf3c487e023888e1a3013d162af9be9c7eb))
* **cloud:** all versions on the v2 Code page are a flat list beside the chosen version, with the same approval as Rights ([#5861](https://github.com/k2b-dev/cloud/issues/5861)) ([24ccb69](https://github.com/k2b-dev/cloud/commit/24ccb69eccceb2e872e12de2ccf89dc01047e26b))
* **cloud:** an account source writes accounts and groups through one Core contract ([#5874](https://github.com/k2b-dev/cloud/issues/5874)) ([d79014a](https://github.com/k2b-dev/cloud/commit/d79014aa561469fd0a4204b79c25c5969df5d389))
* **cloud:** an application declares an account source with Core-only sign-in checks ([#5880](https://github.com/k2b-dev/cloud/issues/5880)) ([94f1019](https://github.com/k2b-dev/cloud/commit/94f1019fca13fe1890c0f008024a0c7aac3a5d83))
* **cloud:** applications draft a message for people through a messageDrafts role that Mail offers ([#6209](https://github.com/k2b-dev/cloud/issues/6209)) ([74f0897](https://github.com/k2b-dev/cloud/commit/74f0897b5c60727e288b5665d897fb34300f53d3))
* **cloud:** bound pool connection waits on request paths ([#5957](https://github.com/k2b-dev/cloud/issues/5957)) ([a5ec87d](https://github.com/k2b-dev/cloud/commit/a5ec87dd9cf638ef424fd82690bf2f10ac645ef7))
* **cloud:** carry visitor locale and time zone to Code routes ([#5927](https://github.com/k2b-dev/cloud/issues/5927)) ([367d62a](https://github.com/k2b-dev/cloud/commit/367d62a3c05f8ce5c1e34be8d592640737c4e4fb))
* **cloud:** CodeProjectAccessRequest says what kind each right is ([#5993](https://github.com/k2b-dev/cloud/issues/5993)) ([f9bceb3](https://github.com/k2b-dev/cloud/commit/f9bceb3b29801436d805bb441cdae8fd80d92be7))
* **cloud:** follow a live channel from an island with live.create ([#5973](https://github.com/k2b-dev/cloud/issues/5973)) ([22ae6f2](https://github.com/k2b-dev/cloud/commit/22ae6f2bcc4274d756eea5d7813fe259ba5120de))
* **cloud:** live channels notice when Core's identity events go quiet ([#6210](https://github.com/k2b-dev/cloud/issues/6210)) ([dcc347a](https://github.com/k2b-dev/cloud/commit/dcc347a0073af12aee230360b2d70f960f40593e))
* **cloud:** object store writes stream with bounded memory and a provable end ([#6075](https://github.com/k2b-dev/cloud/issues/6075)) ([8512001](https://github.com/k2b-dev/cloud/commit/851200173092e86fb16cfd5fea5b36551a31ed23))
* **cloud:** resolve resource Code accounts for explicit access grants ([#5717](https://github.com/k2b-dev/cloud/issues/5717)) ([3b66b53](https://github.com/k2b-dev/cloud/commit/3b66b530eac49292450df2cd59ef557e97b8d2b0))
* **cloud:** return HTML error pages and count failed requests ([#5920](https://github.com/k2b-dev/cloud/issues/5920)) ([f150133](https://github.com/k2b-dev/cloud/commit/f150133d7fb9c751aa8ad5799a030abfa317e08d))
* **cloud:** the Code page's failures fact counts with Core's code.run.failures ([#5759](https://github.com/k2b-dev/cloud/issues/5759)) ([37e6260](https://github.com/k2b-dev/cloud/commit/37e6260f2d0969121992296ea608a4d145f9ba48))
* **cloud:** the Code page's version switcher lists each version with when it ran and opens its files ([#5875](https://github.com/k2b-dev/cloud/issues/5875)) ([acfc130](https://github.com/k2b-dev/cloud/commit/acfc130eaef2e01c174b1cc0a095280ef230c1f3))
* **cloud:** the v2 Code overview shows its pages, each automation's last run and the last runs as in code-ueberall v4, and Files holds all versions ([#5747](https://github.com/k2b-dev/cloud/issues/5747)) ([08acec7](https://github.com/k2b-dev/cloud/commit/08acec7f3cb60032fdffbead2352234b2f0e8326))
* **cloud:** the v2 Code page has Routes and Rights tabs, room for an app's own tabs, and the head and words of code-ueberall v4 ([#5716](https://github.com/k2b-dev/cloud/issues/5716)) ([c22f5fd](https://github.com/k2b-dev/cloud/commit/c22f5fd26e392d985718be9646e8d4557eb98d00))
* **cloud:** the v2 Code page's Rights tab shows what the Code runs as and may do, missing access with a way on, the approval, who sees it and its secrets ([#5744](https://github.com/k2b-dev/cloud/issues/5744)) ([bfbac40](https://github.com/k2b-dev/cloud/commit/bfbac4037d3095a4031fa5188e4861faab03815b))
* **cloud:** the v2 Rights tab adds, replaces, rebinds and deletes secrets in v2 dialogs ([#5789](https://github.com/k2b-dev/cloud/issues/5789)) ([6470a37](https://github.com/k2b-dev/cloud/commit/6470a374b6b31df4852346df1c7ce68cdd1376dd))
* **cloud:** the v2 Routes tab groups a Code's routes and shows calls and failures of seven days ([#5754](https://github.com/k2b-dev/cloud/issues/5754)) ([cb10caf](https://github.com/k2b-dev/cloud/commit/cb10caf097b9f85291d3ebce97b16c578eb2d25a))
* **cloud:** the v2 runs tab lists runs by day in pages of 50, with v4's rows, filters and run detail ([#5802](https://github.com/k2b-dev/cloud/issues/5802)) ([7087585](https://github.com/k2b-dev/cloud/commit/70875852ff9d71078f5137d4a6ee0f6baa85c9f9))
* **code:** a route path under /code/ is a route of its Code at every caller ([#5760](https://github.com/k2b-dev/cloud/issues/5760)) ([bd31e9b](https://github.com/k2b-dev/cloud/commit/bd31e9b4ba908c2e09fac09f132989a830a410ba))
* **code:** a version carries its author's one-line summary into the version switcher ([#5881](https://github.com/k2b-dev/cloud/issues/5881)) ([9d0f3d0](https://github.com/k2b-dev/cloud/commit/9d0f3d0d6b54e4ca0aef469637ce3b6a398c1142))
* **code:** the checker marks file routes as downloads, and the v2 Code overview offers them ([#5989](https://github.com/k2b-dev/cloud/issues/5989)) ([76f1aeb](https://github.com/k2b-dev/cloud/commit/76f1aeb50750f95ee100eaff2a149321e22b7581))
* **code:** the files bar names the pull folder and downloads a version as ZIP ([#5884](https://github.com/k2b-dev/cloud/issues/5884)) ([ff0cd5e](https://github.com/k2b-dev/cloud/commit/ff0cd5e3b08107c95dd4a7fc7833d40c1db4ca70))
* **core:** admin storage shows its last test and retest at the row, and model classes show price and 14-day use ([#5795](https://github.com/k2b-dev/cloud/issues/5795)) ([9fc44bf](https://github.com/k2b-dev/cloud/commit/9fc44bfb91682875aafc1e1a0b68a8e15c60e2bb))
* **core:** batch managed Code owner reads by application ([#5774](https://github.com/k2b-dev/cloud/issues/5774)) ([e24f0f3](https://github.com/k2b-dev/cloud/commit/e24f0f3a2e94e346cf67e3b43e907f2e00939c2f))
* **core:** drop the unused Help schema on setup ([#5839](https://github.com/k2b-dev/cloud/issues/5839)) ([f26e847](https://github.com/k2b-dev/cloud/commit/f26e847d1267659f89546d7ed0a5f6832c4d1d66))
* **core:** expose seven-day Code failure and route counts ([#5719](https://github.com/k2b-dev/cloud/issues/5719)) ([663ebd7](https://github.com/k2b-dev/cloud/commit/663ebd74ea6e97dec343ce87c387497fc7fed7c3))
* **core:** include waiting versions and pages in the managed Code overview ([#5797](https://github.com/k2b-dev/cloud/issues/5797)) ([b9d471d](https://github.com/k2b-dev/cloud/commit/b9d471dd090ee8b0c6635fe03c5d65964d47179d))
* **core:** members of a resource see its Code's pages in navigation ([#5736](https://github.com/k2b-dev/cloud/issues/5736)) ([8576bc1](https://github.com/k2b-dev/cloud/commit/8576bc1499231a94eb296e43afb2a11ac2c5fdb1))
* **core:** preserve group display names ([#5828](https://github.com/k2b-dev/cloud/issues/5828)) ([175a005](https://github.com/k2b-dev/cloud/commit/175a005bc731f5c0718ac9a7bfc078521c8e9452))
* **core:** provide authorized Code overview reads ([#5730](https://github.com/k2b-dev/cloud/issues/5730)) ([9865fe7](https://github.com/k2b-dev/cloud/commit/9865fe7a21cde81aa217234fbff13f30e9d9d214))
* **core:** show provenance for each Code right ([#5847](https://github.com/k2b-dev/cloud/issues/5847)) ([da77709](https://github.com/k2b-dev/cloud/commit/da77709cc3be4165880667bfc242a05cd68d5b80))
* **core:** storage tests name their cause and need bucket listing; model costs show when partial ([#5815](https://github.com/k2b-dev/cloud/issues/5815)) ([8d865e4](https://github.com/k2b-dev/cloud/commit/8d865e444ed18fc8849ea99603ac36d10412441c))
* **core:** the Code overview shows today's AI cost against the Code's daily allowance ([#5988](https://github.com/k2b-dev/cloud/issues/5988)) ([cb3c429](https://github.com/k2b-dev/cloud/commit/cb3c429a5f3e98329f390194e52e221276c3665c))
* **core:** the send log, review comments and paired devices draw only the rows in view and load on at their end ([#6097](https://github.com/k2b-dev/cloud/issues/6097)) ([8f04f31](https://github.com/k2b-dev/cloud/commit/8f04f31e6511dcd468c48ca8af50653b584b74df))
* **editor:** a composer can rest as one line ([#6079](https://github.com/k2b-dev/cloud/issues/6079)) ([3ebe564](https://github.com/k2b-dev/cloud/commit/3ebe56446bd70236c398e77e4a5acb0d4dd10f03))
* **filesv2:** a Cloud base bound to S3 stays there, and previews, capability reads, the PDF viewer and downloads use S3 ([#6198](https://github.com/k2b-dev/cloud/issues/6198)) ([32962dc](https://github.com/k2b-dev/cloud/commit/32962dcd36ba2bbba5726fe58aa55ca6c73eb222))
* **filesv2:** a shared folder and an inbox's names load their next page at the end of the list ([#5987](https://github.com/k2b-dev/cloud/issues/5987)) ([7b67323](https://github.com/k2b-dev/cloud/commit/7b67323b418a38a7e48eddf9d5daea760855f6fb))
* **filesv2:** browser uploads reach S3 storage through the session protocol ([#6085](https://github.com/k2b-dev/cloud/issues/6085)) ([b869cb2](https://github.com/k2b-dev/cloud/commit/b869cb25c171f6e49d7f93e6c521d50ab15a5890))
* **filesv2:** Files keeps a tree and revisions for S3 storage behind tests ([#6081](https://github.com/k2b-dev/cloud/issues/6081)) ([cc4612d](https://github.com/k2b-dev/cloud/commit/cc4612db66b5cc11686e9fc2bcc5730c680a38dd))
* **filesv2:** S3 storage keeps versions and moves and copies files like Filegate ([#6098](https://github.com/k2b-dev/cloud/issues/6098)) ([d1a4b15](https://github.com/k2b-dev/cloud/commit/d1a4b15a7a8394da34ec4870610b3ddb905b7ab4))
* **filesv2:** S3 storage searches, ranks and highlights names like Filegate ([#6100](https://github.com/k2b-dev/cloud/issues/6100)) ([5d151b2](https://github.com/k2b-dev/cloud/commit/5d151b243b4e948ba8fc67c9a1c897e8371936d5))
* **filesv2:** the root named s3:cloud is S3, and its searches receive their storage ([#6186](https://github.com/k2b-dev/cloud/issues/6186)) ([6289404](https://github.com/k2b-dev/cloud/commit/6289404923b9a9e12e7e7e3ad999f345dc3c5d47))
* **grids:** a new base comes from an exported file, with a resumable upload and its checks ([#5763](https://github.com/k2b-dev/cloud/issues/5763)) ([91c50bd](https://github.com/k2b-dev/cloud/commit/91c50bd1ae27a0f4c7e90e457dcf7ad167a3ab9c))
* **grids:** a new base starts from a template, with or without its examples ([#5711](https://github.com/k2b-dev/cloud/issues/5711)) ([175fef1](https://github.com/k2b-dev/cloud/commit/175fef19b75ced3c4d62833538feccc81c50f726))
* **grids:** a v2 base has a SQL console with saved queries and a history ([#5680](https://github.com/k2b-dev/cloud/issues/5680)) ([2400e72](https://github.com/k2b-dev/cloud/commit/2400e72b5df08711206ca817b7388b375a0a2ff1))
* **grids:** a v2 base's Code has its own page, Automationen, in the sidebar's group Seiten ([#5866](https://github.com/k2b-dev/cloud/issues/5866)) ([f507b07](https://github.com/k2b-dev/cloud/commit/f507b0709f7f03af09c8756a81813283a8ab1f30))
* **grids:** a v2 base's settings say what it holds and keeps, and list who has access ([#5690](https://github.com/k2b-dev/cloud/issues/5690)) ([582e129](https://github.com/k2b-dev/cloud/commit/582e129804e216dbee865535c908530a26ce66d6))
* **grids:** add a pipeline report to CRM templates ([#5933](https://github.com/k2b-dev/cloud/issues/5933)) ([a02ae13](https://github.com/k2b-dev/cloud/commit/a02ae13e96766e2557d3d7c1977aea57cbefe797))
* **grids:** add a read-only project timeline to project templates ([#5932](https://github.com/k2b-dev/cloud/issues/5932)) ([24cc6a9](https://github.com/k2b-dev/cloud/commit/24cc6a9ca0340d7186a767295c75470ab9057a9e))
* **grids:** add DATEV export to receipt templates ([#5918](https://github.com/k2b-dev/cloud/issues/5918)) ([a76d009](https://github.com/k2b-dev/cloud/commit/a76d009187d2be23808ea144a606eeb97ea55d19))
* **grids:** add inventory lending and return Code ([#5889](https://github.com/k2b-dev/cloud/issues/5889)) ([d4d5fd5](https://github.com/k2b-dev/cloud/commit/d4d5fd545a47a64c22243579af6008110ac23c22))
* **grids:** add personal bookings to appointment templates ([#5922](https://github.com/k2b-dev/cloud/issues/5922)) ([6c27026](https://github.com/k2b-dev/cloud/commit/6c270267149ad99501bc00bbbe74ad3d89465c0a))
* **grids:** an import says the tables and records it read and why it failed, in its own words for every stable code ([#5799](https://github.com/k2b-dev/cloud/issues/5799)) ([a521971](https://github.com/k2b-dev/cloud/commit/a5219715579ebe66b9f6e952a4af5cffefd5ba3d))
* **grids:** capture receipts with attachments and approvals ([#5708](https://github.com/k2b-dev/cloud/issues/5708)) ([1a59dc7](https://github.com/k2b-dev/cloud/commit/1a59dc7fbf04e2c0f5a90b9f4e6ee767d70f8c18))
* **grids:** cld grids access lists, grants, changes, and revokes who may open a base ([#6183](https://github.com/k2b-dev/cloud/issues/6183)) ([385497c](https://github.com/k2b-dev/cloud/commit/385497c77ed156c7e1b665839e1e1a778b05b0a1))
* **grids:** edit uniqueness and overlap rules in a v2 table's rules tab ([#5737](https://github.com/k2b-dev/cloud/issues/5737)) ([57587c9](https://github.com/k2b-dev/cloud/commit/57587c982d8f08c883566e07f5827610fe7207b3))
* **grids:** enforce compound and conditional uniqueness ([#5694](https://github.com/k2b-dev/cloud/issues/5694)) ([a730476](https://github.com/k2b-dev/cloud/commit/a7304767fadfc1173954e75a96d7cd50447056e7))
* **grids:** expose import check counts and stable transfer errors ([#5702](https://github.com/k2b-dev/cloud/issues/5702)) ([d37982d](https://github.com/k2b-dev/cloud/commit/d37982da2cce3598252f4f9b91122068313edee3))
* **grids:** expose preservation holds and reviewed draft destruction ([#5686](https://github.com/k2b-dev/cloud/issues/5686)) ([02d905f](https://github.com/k2b-dev/cloud/commit/02d905f594fa6d7620a923941123407441c4aa70))
* **grids:** Grids drops the v2 names from its tables, API, capabilities, events and CLI ([#6109](https://github.com/k2b-dev/cloud/issues/6109)) ([8d0203f](https://github.com/k2b-dev/cloud/commit/8d0203fe509b30f31d9af854b03e74d7faa93c5a))
* **grids:** Grids is the new Grids; the old Grids and its Code are switched off ([#6014](https://github.com/k2b-dev/cloud/issues/6014)) ([3e2c88d](https://github.com/k2b-dev/cloud/commit/3e2c88d9087922d53bf2d38c091b80bd848e0dde))
* **grids:** install invoice preparation Code with templates ([#5876](https://github.com/k2b-dev/cloud/issues/5876)) ([f5fc208](https://github.com/k2b-dev/cloud/commit/f5fc208fc06d39de8ce28a42bce57c8619c3aaeb))
* **grids:** inventory retained audit images without loading their contents ([#5735](https://github.com/k2b-dev/cloud/issues/5735)) ([a5a285a](https://github.com/k2b-dev/cloud/commit/a5a285ad1d921d989bfb1143470aef5c148c0181))
* **grids:** list overdue invoices with their dunning status ([#5945](https://github.com/k2b-dev/cloud/issues/5945)) ([05f95b5](https://github.com/k2b-dev/cloud/commit/05f95b54dd2237d6224a03f401164ef26e8a6af1))
* **grids:** plan resource bookings from a template ([#5734](https://github.com/k2b-dev/cloud/issues/5734)) ([763c6f7](https://github.com/k2b-dev/cloud/commit/763c6f7c885766982b4feacf570d8b829729adc6))
* **grids:** prevent overlapping bookings for the same resource ([#5695](https://github.com/k2b-dev/cloud/issues/5695)) ([4ced94f](https://github.com/k2b-dev/cloud/commit/4ced94fdf67fd0faebd6ea65b48b5b452d3d4acc))
* **grids:** report checked table counts for imports ([#5723](https://github.com/k2b-dev/cloud/issues/5723)) ([6472756](https://github.com/k2b-dev/cloud/commit/64727569e353bd8fb8dbfb2070a15d90fa530bd6))
* **grids:** set each table’s trash retention period in its rules ([#5755](https://github.com/k2b-dev/cloud/issues/5755)) ([8517c32](https://github.com/k2b-dev/cloud/commit/8517c32052153de4156007a3a0bb9f1999a6a777))
* **grids:** show draft totals and export bases from settings ([#5777](https://github.com/k2b-dev/cloud/issues/5777)) ([15fdba8](https://github.com/k2b-dev/cloud/commit/15fdba8a921a4934a530c4c142f87918a04ebf23))
* **grids:** start project planning with tasks and dependencies ([#5705](https://github.com/k2b-dev/cloud/issues/5705)) ([8ea26c7](https://github.com/k2b-dev/cloud/commit/8ea26c7fb334c56b2bc9d74125828b634f622095))
* **grids:** start tracking contacts and deals from a template ([#5722](https://github.com/k2b-dev/cloud/issues/5722)) ([7cf5624](https://github.com/k2b-dev/cloud/commit/7cf5624ae78dd7cf13a3ae2b53a081938bfc730e))
* **grids:** support invoice preparation through Code ([#5831](https://github.com/k2b-dev/cloud/issues/5831)) ([1765416](https://github.com/k2b-dev/cloud/commit/1765416d8184f43014cb2e0eae939ded00f3b882))
* **grids:** the old Grids backend, its workflow setting and its metrics are removed ([#6090](https://github.com/k2b-dev/cloud/issues/6090)) ([37a33cd](https://github.com/k2b-dev/cloud/commit/37a33cde415824065373b465cff4e524bb8266e7))
* **grids:** the SQL console's editor is the console itself, with Ausführen and its menu above it ([#5713](https://github.com/k2b-dev/cloud/issues/5713)) ([c823a4d](https://github.com/k2b-dev/cloud/commit/c823a4d381b332b615c939b4d99bc9d0b6cd925a))
* **grids:** the v2 table loads N more after its last row and keeps only the rows in view ([#5714](https://github.com/k2b-dev/cloud/issues/5714)) ([7c9e30a](https://github.com/k2b-dev/cloud/commit/7c9e30a78df191842b4db292b02b1a7f93d64ae3))
* **grids:** those who manage a v2 base set and release its holds and destroy drafts past their period ([#5696](https://github.com/k2b-dev/cloud/issues/5696)) ([e589f28](https://github.com/k2b-dev/cloud/commit/e589f284ee633b13daeea19d8986dbb8dd7fb17a))
* **grids:** track inventory movements and open loans ([#5709](https://github.com/k2b-dev/cloud/issues/5709)) ([8691731](https://github.com/k2b-dev/cloud/commit/8691731004c4b1d8cd0040802951909efe05d1b1))
* **mail:** a mailbox's automations open in the shared Code view; "Frühere Regeln" lists the retired rules with their last run ([#5743](https://github.com/k2b-dev/cloud/issues/5743)) ([7201631](https://github.com/k2b-dev/cloud/commit/720163173949fb4341f34d9d5a2f22183655887c))
* **mail:** a new message has one Send, with Send later in its menu ([#6088](https://github.com/k2b-dev/cloud/issues/6088)) ([d68e79f](https://github.com/k2b-dev/cloud/commit/d68e79f3b1787693a5ebfe8f615bb9e145579464))
* **mail:** a row's menu on the phone is headed by the subject and who it is from ([#5859](https://github.com/k2b-dev/cloud/issues/5859)) ([7d81e67](https://github.com/k2b-dev/cloud/commit/7d81e67b84da035c1c6baac3a2183e00545aebdd))
* **mail:** a search says its hits in the list's head row, marks them in the rows, and keeps the mailbox marked ([#6107](https://github.com/k2b-dev/cloud/issues/6107)) ([22ea77e](https://github.com/k2b-dev/cloud/commit/22ea77e8e7d3bb98a5730e7f6e53b545333d43b7))
* **mail:** new messages in the v2 mailbox open in the mockup's composer frame ([#5901](https://github.com/k2b-dev/cloud/issues/5901)) ([04121d3](https://github.com/k2b-dev/cloud/commit/04121d39d4d9c0a45f730a54db60518776898a25))
* **mail:** the Assistant's draft panel frames Mail's composer on UI v2 ([#5888](https://github.com/k2b-dev/cloud/issues/5888)) ([88ec3cc](https://github.com/k2b-dev/cloud/commit/88ec3ccb9e603cacf5cc8c510962346870583853))
* **mail:** the mailbox list starts under one head row, is wide while no mail is open, and an emptied inbox says all is done ([#6103](https://github.com/k2b-dev/cloud/issues/6103)) ([5aa6383](https://github.com/k2b-dev/cloud/commit/5aa63832f41c51f67884f3a182ddcf1a67f688be))
* **mail:** the mailbox shows nine views; Recent activity sorts All, Kept filters it, and Events opens from the mailbox's menu ([#6122](https://github.com/k2b-dev/cloud/issues/6122)) ([64172a7](https://github.com/k2b-dev/cloud/commit/64172a7868d9977d2f63e38ae237698f56ccf014))
* **mail:** the phone sheet's Send and the Assistant's draft panel follow the compose mockup's v2 frame ([#5908](https://github.com/k2b-dev/cloud/issues/5908)) ([86ec03c](https://github.com/k2b-dev/cloud/commit/86ec03c318ab163d5c40b85215ffd2c6e3a0e547))
* **mail:** the reader puts the mail first: the reply rests as one line, rare deeds wait under … ([#6080](https://github.com/k2b-dev/cloud/issues/6080)) ([ff74804](https://github.com/k2b-dev/cloud/commit/ff74804525a1eca69cb36299bff87413b07afed0))
* **notebooks:** versions, backlinks and activity load as they are read ([#6138](https://github.com/k2b-dev/cloud/issues/6138)) ([5e8d919](https://github.com/k2b-dev/cloud/commit/5e8d919080cf14ff2517349d5bfd4031a3601467))
* **pulse:** the admin's bases, orphan databases and targets draw only the rows in view and load on at their end ([#6108](https://github.com/k2b-dev/cloud/issues/6108)) ([75c7918](https://github.com/k2b-dev/cloud/commit/75c79187694bbca414b79aa0282a5bdcfe5c5684))
* **search:** enrich recently opened app resources ([#5843](https://github.com/k2b-dev/cloud/issues/5843)) ([cbe4e46](https://github.com/k2b-dev/cloud/commit/cbe4e46635c7976cb538b4830f55120e13ce04f4))
* **spaces:** a calendar entry dragged with Alt is copied, and the original stays ([#6145](https://github.com/k2b-dev/cloud/issues/6145)) ([a10625b](https://github.com/k2b-dev/cloud/commit/a10625bb722d749b395cda31ac5662a86f959eb1))
* **spaces:** a calendar's first page carries only the days it shows ([#6091](https://github.com/k2b-dev/cloud/issues/6091)) ([c6bdf38](https://github.com/k2b-dev/cloud/commit/c6bdf382beee42b07c8236efefd5fe85ba45ce37))
* **spaces:** a move through a wormhole and a ticked task confirm in the page's v2 toast, the move with a link to its destination ([#5721](https://github.com/k2b-dev/cloud/issues/5721)) ([470a340](https://github.com/k2b-dev/cloud/commit/470a340b0f988f53d185df61ea39199c79765acd))
* **spaces:** a new task outside a Space asks for its Space in a v2 search dialog ([#6016](https://github.com/k2b-dev/cloud/issues/6016)) ([20f5b6c](https://github.com/k2b-dev/cloud/commit/20f5b6c678489c013a088c5bc252b5d0e2f207df))
* **spaces:** comments and items are written in the v2 editor ([#6004](https://github.com/k2b-dev/cloud/issues/6004)) ([cd5fe60](https://github.com/k2b-dev/cloud/commit/cd5fe60b60bec1a7230f83f43b41b815b83232e0))
* **spaces:** failures on the v2 screens offer "Try again" in the page's v2 toast, and a v2 toast with Retry can stay until closed ([#5739](https://github.com/k2b-dev/cloud/issues/5739)) ([093420f](https://github.com/k2b-dev/cloud/commit/093420f738ba00e3473e2621c61a9f206a8654ab))
* **spaces:** the Cloud calendar's month sends a crowded day's first picture and reads the rest after hydration ([#6106](https://github.com/k2b-dev/cloud/issues/6106)) ([d7fb0c8](https://github.com/k2b-dev/cloud/commit/d7fb0c8601c46d7cb6d691347d3316233d6d4f73))
* **spaces:** the Spaces PWA asks before a take-over in the v2 question ([#6029](https://github.com/k2b-dev/cloud/issues/6029)) ([44dc549](https://github.com/k2b-dev/cloud/commit/44dc5494d4c272596804af9b1459867d1a41024f))
* **stdlib:** an infinite query can refresh only its first page and keep the later pages ([#6048](https://github.com/k2b-dev/cloud/issues/6048)) ([abb918b](https://github.com/k2b-dev/cloud/commit/abb918b18581a994f2ec61c23d566f835fb5530b))
* **ui:** a fact can carry an action or amount at its row's end ([#6044](https://github.com/k2b-dev/cloud/issues/6044)) ([eced377](https://github.com/k2b-dev/cloud/commit/eced3779c7fcbb4cfd90fe925c3c5bdb058c8b7c))
* **ui:** a floating main action with entries ends in a menu's chevron ([#6069](https://github.com/k2b-dev/cloud/issues/6069)) ([e264703](https://github.com/k2b-dev/cloud/commit/e264703780a682732ba6fea11985bf87c391b600))
* **ui:** a focused calendar entry moves with Alt and an arrow key ([#6173](https://github.com/k2b-dev/cloud/issues/6173)) ([ec85361](https://github.com/k2b-dev/cloud/commit/ec85361a77de6a28cd733a4c437d3c6e763a29e9))
* **ui:** a list can keep every line of its rows on one line ([#6136](https://github.com/k2b-dev/cloud/issues/6136)) ([e2249d3](https://github.com/k2b-dev/cloud/commit/e2249d33a78124cec2e11d92cc0ac273284fd54f))
* **ui:** a mark in a data color keeps its contrast in both themes, and Spaces calendar dots and task rings use it ([#6031](https://github.com/k2b-dev/cloud/issues/6031)) ([6e1d72e](https://github.com/k2b-dev/cloud/commit/6e1d72e7f0d5e0c7112f57c32a73440c364cd158))
* **ui:** a media tile shows a video's first frame, and Spaces task attachments stand on v2 tiles ([#6012](https://github.com/k2b-dev/cloud/issues/6012)) ([02567bd](https://github.com/k2b-dev/cloud/commit/02567bd6ab6850aa7a51bb39d18314f6564a868e))
* **ui:** a notice is a band from line to line, and a note stands calm grey ([#6082](https://github.com/k2b-dev/cloud/issues/6082)) ([86c0c72](https://github.com/k2b-dev/cloud/commit/86c0c7216ce0901ca87b74b7ea625997b44e4d26))
* **ui:** a pane with its own head carries that head's deeds at the way back's end on the phone ([#6083](https://github.com/k2b-dev/cloud/issues/6083)) ([5f8bf2a](https://github.com/k2b-dev/cloud/commit/5f8bf2a2e15ac4e44aed8dbbd842f8183714f7f5))
* **ui:** a partly done step is the running step, its pie filled to the share it is given ([#6028](https://github.com/k2b-dev/cloud/issues/6028)) ([e7f1d2f](https://github.com/k2b-dev/cloud/commit/e7f1d2ff15ebeac3e71151bee1e57bf8f69c1af2))
* **ui:** a plain v2 CodeField is the area it stands in, without a frame of its own ([#5712](https://github.com/k2b-dev/cloud/issues/5712)) ([2e76f53](https://github.com/k2b-dev/cloud/commit/2e76f536ecc13956891e241f164e031966984669))
* **ui:** a record's deeds stand with their words under its facts ([#6086](https://github.com/k2b-dev/cloud/issues/6086)) ([af6411e](https://github.com/k2b-dev/cloud/commit/af6411ee17ace677cc875e28cb4b0d37e89e4c19))
* **ui:** a record's head gives way to the rows of a large table as they scroll ([#5954](https://github.com/k2b-dev/cloud/issues/5954)) ([0a44d5d](https://github.com/k2b-dev/cloud/commit/0a44d5df30930f136aeb70e26ff6d56eb168f962))
* **ui:** a record's head shows its way under its facts ([#6067](https://github.com/k2b-dev/cloud/issues/6067)) ([d1bf5ef](https://github.com/k2b-dev/cloud/commit/d1bf5eff0288d99a1199b15cd2f95d0bd9509192))
* **ui:** a record's head stands in one line while a column under it scrolls ([#6051](https://github.com/k2b-dev/cloud/issues/6051)) ([cc09d1f](https://github.com/k2b-dev/cloud/commit/cc09d1fe3b8cf7a01610a6a7bc27d645f088fe2f))
* **ui:** a record's own head shows its whole name at every width ([#6054](https://github.com/k2b-dev/cloud/issues/6054)) ([6b66c14](https://github.com/k2b-dev/cloud/commit/6b66c14c4bf55e903efdbb431aa0ca6ddc16751d))
* **ui:** a split that is all its column holds scrolls each column on its own on a wide screen ([#6070](https://github.com/k2b-dev/cloud/issues/6070)) ([51a015b](https://github.com/k2b-dev/cloud/commit/51a015b1c960ffe09272cb3ef133d062fc8e02c1))
* **ui:** a stacked context column opens as a drawer from its Button opensSide ([#6203](https://github.com/k2b-dev/cloud/issues/6203)) ([5d49b6f](https://github.com/k2b-dev/cloud/commit/5d49b6fa3fda87595e39dc61c696bc864238d9bc))
* **ui:** a titled toast's sign stands on its title line ([#6052](https://github.com/k2b-dev/cloud/issues/6052)) ([7f74b55](https://github.com/k2b-dev/cloud/commit/7f74b5558bd0176bca2237b77182046a3adec80c))
* **ui:** a v2 CodeField draws a table's name in green, and has a foot and a popup with a foot and icons ([#5697](https://github.com/k2b-dev/cloud/issues/5697)) ([f3eaef9](https://github.com/k2b-dev/cloud/commit/f3eaef9d413f8b5d6830070ba0c061da67f21832))
* **ui:** a v2 Lightbox whose frame loads when it opens ([#6155](https://github.com/k2b-dev/cloud/issues/6155)) ([27dd490](https://github.com/k2b-dev/cloud/commit/27dd490bdca3e145a22a81c16a6717e834440e7e))
* **ui:** a v2 section's head carries no symbol ([#4869](https://github.com/k2b-dev/cloud/issues/4869)) ([3b6d445](https://github.com/k2b-dev/cloud/commit/3b6d44510fd1fae20e43f3e3b3e96b10ca183039))
* **ui:** a v2 table can leave out its head where its columns explain themselves ([#6042](https://github.com/k2b-dev/cloud/issues/6042)) ([b92fa21](https://github.com/k2b-dev/cloud/commit/b92fa219a97c1da45e8271673c89f4768cf3ea3e))
* **ui:** a v2 toast can carry a short title over its sentence ([#6047](https://github.com/k2b-dev/cloud/issues/6047)) ([b4cb8f7](https://github.com/k2b-dev/cloud/commit/b4cb8f7535837f891e303d0555bc1f49e24b856b))
* **ui:** a v2 way of steps runs down where its words do not fit across ([#6055](https://github.com/k2b-dev/cloud/issues/6055)) ([19151af](https://github.com/k2b-dev/cloud/commit/19151afd31412f03f39b8b2d8215d02d1df73850))
* **ui:** a virtual list's loading rows take the app's row shape, and a retry that brings its page focuses the first new row ([#6002](https://github.com/k2b-dev/cloud/issues/6002)) ([3d1aa1e](https://github.com/k2b-dev/cloud/commit/3d1aa1ecc7d78976b6491c36c541b43816b0c3b1))
* **ui:** all-day entries move by days in the day and week views ([#6099](https://github.com/k2b-dev/cloud/issues/6099)) ([fca4d5b](https://github.com/k2b-dev/cloud/commit/fca4d5b387c4aef377a6bdf202cac1125ae0899f))
* **ui:** an app reveals and focuses a row by its key, a list may keep no place, and a retry keeps the focus ([#5984](https://github.com/k2b-dev/cloud/issues/5984)) ([25119e5](https://github.com/k2b-dev/cloud/commit/25119e590df5706cd83e7431603978c88fda4150))
* **ui:** an app's own table keeps only the rows in view, with the engine of VirtualList ([#5704](https://github.com/k2b-dev/cloud/issues/5704)) ([c20b037](https://github.com/k2b-dev/cloud/commit/c20b037f725e7f71e8243c44f5d7342b64b04dcb))
* **ui:** an empty detail place can give its width to the list, whose rows then stand on one line ([#6094](https://github.com/k2b-dev/cloud/issues/6094)) ([9e1cf2d](https://github.com/k2b-dev/cloud/commit/9e1cf2d33d173bd1a1f3d04d4803c482427d44ea))
* **ui:** Button variant "ai", a plum deed of the assistant beside the page's one primary action ([#5778](https://github.com/k2b-dev/cloud/issues/5778)) ([eab0594](https://github.com/k2b-dev/cloud/commit/eab059419d27aa42b7214c3e2bbc3de526d3de98))
* **ui:** floating bars keep the same room on every side of their controls, read by readFloatingBars ([#5896](https://github.com/k2b-dev/cloud/issues/5896)) ([19545dd](https://github.com/k2b-dev/cloud/commit/19545dd0396a95fc9e06d4fb4857cdad81007857))
* **ui:** floating bars wear the primary blue in every app, with a plain option for always-present toolbars ([#5891](https://github.com/k2b-dev/cloud/issues/5891)) ([5a3f608](https://github.com/k2b-dev/cloud/commit/5a3f608f42eb3fc3c64f139a7051c76405ee1e0a))
* **ui:** Input sets code values in mono and shows a password with its eye ([#5786](https://github.com/k2b-dev/cloud/issues/5786)) ([a5f2104](https://github.com/k2b-dev/cloud/commit/a5f2104395487f6e86695a04f6e058c92f551ffc))
* **ui:** Loading.Text and Loading.Lead hold the places of an own drawing while it loads ([#5999](https://github.com/k2b-dev/cloud/issues/5999)) ([9923d3d](https://github.com/k2b-dev/cloud/commit/9923d3dc79a94de5877bc1616e0fb0fffaa383bc))
* **ui:** on the phone a record's head scrolls away with the rows of a large table ([#5961](https://github.com/k2b-dev/cloud/issues/5961)) ([d6597b0](https://github.com/k2b-dev/cloud/commit/d6597b02f631c15d27fa892ab92e58cd4863127e))
* **ui:** one placeholder for nothing selected, Done for nothing to do, and dialog room defaults ([#5887](https://github.com/k2b-dev/cloud/issues/5887)) ([7e53456](https://github.com/k2b-dev/cloud/commit/7e53456904e3c261752c7e809263913c379584c0))
* **ui:** plum AI buttons in Mail and Grids show their verb alone ([#5894](https://github.com/k2b-dev/cloud/issues/5894)) ([67a8d87](https://github.com/k2b-dev/cloud/commit/67a8d87b44cbf5e040308e378ecc5558b6134141))
* **ui:** RowBox, a v2 editor for rows of several fields with add, move and remove ([#5762](https://github.com/k2b-dev/cloud/issues/5762)) ([68eaab2](https://github.com/k2b-dev/cloud/commit/68eaab2cd4cfcc81398935826d3ce598a93e748a))
* **ui:** stand tabs on their line and give filter rows edge room above ([#5897](https://github.com/k2b-dev/cloud/issues/5897)) ([e4eb173](https://github.com/k2b-dev/cloud/commit/e4eb1739f68d02df46a58c6cab4f43607472bfd7))
* **ui:** the assistant's plum button shows its verb alone ([#5893](https://github.com/k2b-dev/cloud/issues/5893)) ([f9d78cf](https://github.com/k2b-dev/cloud/commit/f9d78cfab6561222c82396390ff5aaf5d179b9e6))
* **ui:** the calendar title zooms out to the next larger view ([#6195](https://github.com/k2b-dev/cloud/issues/6195)) ([34dbb34](https://github.com/k2b-dev/cloud/commit/34dbb34ca2ab08fc3b1d016b797b2e40f7d02437))
* **ui:** the keyboard changes a calendar entry's length and moves all-day entries ([#6189](https://github.com/k2b-dev/cloud/issues/6189)) ([c4810ef](https://github.com/k2b-dev/cloud/commit/c4810efd4b545cbeab0292d2d7f53beb54c27784))
* **ui:** the phone layout reaches up to 1024 px and the tablet shell goes ([#6216](https://github.com/k2b-dev/cloud/issues/6216)) ([f455ad2](https://github.com/k2b-dev/cloud/commit/f455ad289c2ee7c6cfa34a4c5548ac0ad03ccdaf))
* **ui:** the v2 Lightbox draws a PDF with pages of its own, on any v2 page ([#6174](https://github.com/k2b-dev/cloud/issues/6174)) ([f4d8d7d](https://github.com/k2b-dev/cloud/commit/f4d8d7df00cbcdba6281a3dc149ce1169a381a28))
* **ui:** v2 tabs can carry links to other places after the views, behind one quiet line ([#5757](https://github.com/k2b-dev/cloud/issues/5757)) ([8796938](https://github.com/k2b-dev/cloud/commit/8796938fe49a7a800ca4927b21bd93cef4f496d1))


### Bug Fixes

* **access:** render asynchronous dialog sections within their owner ([#5845](https://github.com/k2b-dev/cloud/issues/5845)) ([9252553](https://github.com/k2b-dev/cloud/commit/9252553bb7c35746b4b6f9b276ccf98a883f6c20))
* **accounts:** distinguish groups with matching membership labels ([#5882](https://github.com/k2b-dev/cloud/issues/5882)) ([e6d67d7](https://github.com/k2b-dev/cloud/commit/e6d67d7062c6fed064ca6132e378d94931aaf9d8))
* **accounts:** resolve and order groups by their display labels ([#5871](https://github.com/k2b-dev/cloud/issues/5871)) ([060856a](https://github.com/k2b-dev/cloud/commit/060856a91dfe3cfeef9ed014983d7d1c871fe290))
* **apps:** Assistant and Contacts searches read %, _ and \ as text ([#6035](https://github.com/k2b-dev/cloud/issues/6035)) ([d2eba09](https://github.com/k2b-dev/cloud/commit/d2eba0926b09ed095df3794e9487a3dc3a95ced2))
* **apps:** Spaces and Notebooks searches read %, _ and \ as text, not as wildcards ([#6008](https://github.com/k2b-dev/cloud/issues/6008)) ([a71eeb0](https://github.com/k2b-dev/cloud/commit/a71eeb0b08d85cb6d5b324b8a817934ec52129c4))
* **assistant:** keep sidebar and project actions within their owners ([#5836](https://github.com/k2b-dev/cloud/issues/5836)) ([a7cb2c4](https://github.com/k2b-dev/cloud/commit/a7cb2c430e3f7f80065b80e3fb048553c867e8d7))
* **assistant:** the Gustav v2 test shell keeps Layout's order, so its phone pictures show one bar as the real shell does ([#5729](https://github.com/k2b-dev/cloud/issues/5729)) ([f9a826e](https://github.com/k2b-dev/cloud/commit/f9a826e5897d556293ead7557f613edc6afbb169))
* **chat:** avoid rebuilding unchanged message actions on live updates ([#5902](https://github.com/k2b-dev/cloud/issues/5902)) ([2f9da66](https://github.com/k2b-dev/cloud/commit/2f9da66b3a7e272ddb160a7ad0fbe5c52e19e8fe))
* **chat:** Chat loads the capability manifest schemas only with the first catalog ([#6180](https://github.com/k2b-dev/cloud/issues/6180)) ([81cd721](https://github.com/k2b-dev/cloud/commit/81cd721588949b6a95d42e7c20cee365718fa661))
* **ci:** enforce database readiness across workflows ([#5865](https://github.com/k2b-dev/cloud/issues/5865)) ([858e8c2](https://github.com/k2b-dev/cloud/commit/858e8c2e55efc2982f0fa030c88ff3c7a6cfe17f))
* **ci:** keep grown UI unit suites within their shard budgets ([#5841](https://github.com/k2b-dev/cloud/issues/5841)) ([b73b28f](https://github.com/k2b-dev/cloud/commit/b73b28f371e3e45a1712fe510ded1f99554353d0))
* **ci:** split Grids before it spends the shared shard deadline ([#5857](https://github.com/k2b-dev/cloud/issues/5857)) ([8ef78ec](https://github.com/k2b-dev/cloud/commit/8ef78ec310c2d283e186483935b4700d5321b6a5))
* **ci:** wait for the target PostgreSQL database before SQL ([#5862](https://github.com/k2b-dev/cloud/issues/5862)) ([eecac3f](https://github.com/k2b-dev/cloud/commit/eecac3f9f1ed03283d44916c37b478b374b2af02))
* **cloud:** a Code test's import of its generated module says when it stalls ([#6102](https://github.com/k2b-dev/cloud/issues/6102)) ([1554a6f](https://github.com/k2b-dev/cloud/commit/1554a6f674ff1fcd0af434b74e11d37e69031083))
* **cloud:** a v2 focus page's content stands in the v2 scope ([#5784](https://github.com/k2b-dev/cloud/issues/5784)) ([29bdcff](https://github.com/k2b-dev/cloud/commit/29bdcffe731b3bc65e5fe3398c3606e073865d33))
* **cloud:** clarify access conditions on Code routes ([#5919](https://github.com/k2b-dev/cloud/issues/5919)) ([6f45e81](https://github.com/k2b-dev/cloud/commit/6f45e81d296a2c5351ce6fe1f69b0e233ac42a05))
* **cloud:** live channels hear an ended session at once ([#6207](https://github.com/k2b-dev/cloud/issues/6207)) ([208f286](https://github.com/k2b-dev/cloud/commit/208f2866fa106d95c3c89d8b6294364528f5d61c))
* **cloud:** live.create counts a read its query replaced as covered ([#5990](https://github.com/k2b-dev/cloud/issues/5990)) ([769a9b3](https://github.com/k2b-dev/cloud/commit/769a9b3ea22334bd02c504ec07900dc93f48719f))
* **cloud:** own deferred access and launchpad props ([#5830](https://github.com/k2b-dev/cloud/issues/5830)) ([eaf6ea7](https://github.com/k2b-dev/cloud/commit/eaf6ea79aa800a8e45b16e9fda9c347afd0e6bde))
* **cloud:** read access policies inside the caller's transaction ([#5960](https://github.com/k2b-dev/cloud/issues/5960)) ([dea9c4f](https://github.com/k2b-dev/cloud/commit/dea9c4f0aaa75ea8649be27a4e2da30f8877b093))
* **cloud:** read settings inside the caller's transaction ([#5965](https://github.com/k2b-dev/cloud/issues/5965)) ([35fd8da](https://github.com/k2b-dev/cloud/commit/35fd8da7a9233bdd7f3474d0e3c7292687239bd3))
* **cloud:** read the recent-session policy inside its transaction ([#5958](https://github.com/k2b-dev/cloud/issues/5958)) ([f2af494](https://github.com/k2b-dev/cloud/commit/f2af4945f00e5cb033dc23e346b763920ba418e1))
* **cloud:** service account, machine group and signing key changes reach live channels at once ([#6211](https://github.com/k2b-dev/cloud/issues/6211)) ([5dcc5b3](https://github.com/k2b-dev/cloud/commit/5dcc5b363339eb8c5c7f437ff9b4c78d40528068))
* **cloud:** tests that run the real Code checker use a measured default timeout ([#6156](https://github.com/k2b-dev/cloud/issues/6156)) ([8f17a3c](https://github.com/k2b-dev/cloud/commit/8f17a3c0e3097bbf645b801c4d23725e841a2191))
* **cloud:** the Code page's automation trigger stays on one line ([#5905](https://github.com/k2b-dev/cloud/issues/5905)) ([cd595c3](https://github.com/k2b-dev/cloud/commit/cd595c31c218e094a82c1260c09dbb0d29dc1310))
* **cloud:** wait for Code Launch harness readiness ([#5810](https://github.com/k2b-dev/cloud/issues/5810)) ([e097e70](https://github.com/k2b-dev/cloud/commit/e097e70effadee0f4d082e9e263b9da8ca16fb02))
* **code:** disambiguate owner commands with resource IDs ([#5883](https://github.com/k2b-dev/cloud/issues/5883)) ([fdf4a3c](https://github.com/k2b-dev/cloud/commit/fdf4a3cc8578a701a5900e2fcf2b80ce0509886a))
* **code:** route URLs on the Code overview follow the page-link rule ([#5733](https://github.com/k2b-dev/cloud/issues/5733)) ([3d09c9b](https://github.com/k2b-dev/cloud/commit/3d09c9b3e9d82f662a59fbcfdc3770c77024831f))
* **contacts:** keep favorite selection within the detail owner ([#5834](https://github.com/k2b-dev/cloud/issues/5834)) ([0ad93fa](https://github.com/k2b-dev/cloud/commit/0ad93fa0ac1cced52a7aad35b468c0fc7673e24f))
* **core:** admin lists show state at the row instead of summary lines and echo groups ([#5790](https://github.com/k2b-dev/cloud/issues/5790)) ([787d166](https://github.com/k2b-dev/cloud/commit/787d1665678b9e7899cc32b81e00e5f9d989f94a))
* **core:** admin routes show their window whole and name their figures; forms keep room between fields ([#5822](https://github.com/k2b-dev/cloud/issues/5822)) ([42374dd](https://github.com/k2b-dev/cloud/commit/42374dd32da4392327eebf1d24b22f488c41392b))
* **core:** align overview and owner page eligibility ([#5811](https://github.com/k2b-dev/cloud/issues/5811)) ([9e820c3](https://github.com/k2b-dev/cloud/commit/9e820c381199f14df56bf175da3dea9449280b44))
* **core:** bound managed overview work and classify result failures ([#5808](https://github.com/k2b-dev/cloud/issues/5808)) ([f5e2b32](https://github.com/k2b-dev/cloud/commit/f5e2b32878df61778a03f15560ba1b2d9c005c00))
* **core:** compare AI provider readiness on the same runner ([#5820](https://github.com/k2b-dev/cloud/issues/5820)) ([1e65655](https://github.com/k2b-dev/cloud/commit/1e65655bd17f95aec7792798bc24cf03ea5a4a8f))
* **core:** derive Code page discovery when versions are stored ([#5817](https://github.com/k2b-dev/cloud/issues/5817)) ([2245ed8](https://github.com/k2b-dev/cloud/commit/2245ed85a9f7e6ca9d6816c0aa9c3135e5d4a970))
* **core:** keep prompts and copied facts within their lifecycle ([#5832](https://github.com/k2b-dev/cloud/issues/5832)) ([b292d36](https://github.com/k2b-dev/cloud/commit/b292d36a50250d91fac43b87dd8d886ffc39091e))
* **core:** separate overview transport checks from runner speed ([#5769](https://github.com/k2b-dev/cloud/issues/5769)) ([0d40894](https://github.com/k2b-dev/cloud/commit/0d408941ac2205a14493620907d001d31a6d8638))
* **core:** show the README's lead paragraph as the Code description ([#5926](https://github.com/k2b-dev/cloud/issues/5926)) ([51d8af2](https://github.com/k2b-dev/cloud/commit/51d8af22b6548825549e0db2a981e8d5713b74bd))
* **core:** the Code page-frames test waits while the bridge replaces its frame ([#6172](https://github.com/k2b-dev/cloud/issues/6172)) ([e92afd6](https://github.com/k2b-dev/cloud/commit/e92afd64cba625ceee5ca853d7d90bf985162215))
* **editor:** a split Send in the composer's foot keeps Send's height and ink on its chevron ([#6087](https://github.com/k2b-dev/cloud/issues/6087)) ([e312f8e](https://github.com/k2b-dev/cloud/commit/e312f8e5c89e27d539b111cd08592854932bc4b1))
* **editor:** inline code in a Markdown field writes as wide as it reads ([#5982](https://github.com/k2b-dev/cloud/issues/5982)) ([7c84590](https://github.com/k2b-dev/cloud/commit/7c845905e351eed174558053f0b6d92f8b930ec9))
* **files:** keep inspector selection reads within their owner ([#5826](https://github.com/k2b-dev/cloud/issues/5826)) ([d0a3438](https://github.com/k2b-dev/cloud/commit/d0a34384b6336491e6d02a44c08272479855e0ef))
* **filesv2:** the versions dialog keeps its edge and wraps a long path on the phone ([#5827](https://github.com/k2b-dev/cloud/issues/5827)) ([ebbb5cb](https://github.com/k2b-dev/cloud/commit/ebbb5cb055eb22dc0709a3c7a89c5a25da837338))
* **gateway:** avoid recently refused replica addresses ([#5764](https://github.com/k2b-dev/cloud/issues/5764)) ([6fb9cab](https://github.com/k2b-dev/cloud/commit/6fb9cab7c0f3322e6745c1d223f898ff5fac83c0))
* **gateway:** refresh replica addresses between HTTP requests ([#5758](https://github.com/k2b-dev/cloud/issues/5758)) ([c6c3191](https://github.com/k2b-dev/cloud/commit/c6c31914ca2faef3eafdf941e5400735b64c60c5))
* **grids:** a board's dots take each option's own colour ([#5698](https://github.com/k2b-dev/cloud/issues/5698)) ([5d55ecc](https://github.com/k2b-dev/cloud/commit/5d55ecc98ec6c852d70f68a27100760d885eecaa))
* **grids:** a failed save of the display tab keeps what was typed and marks it as not saved ([#6197](https://github.com/k2b-dev/cloud/issues/6197)) ([3802513](https://github.com/k2b-dev/cloud/commit/38025136029844edb7bef0234d91cc3beda70a22))
* **grids:** a reference can be a v2 table's display title ([#5715](https://github.com/k2b-dev/cloud/issues/5715)) ([9baf2a3](https://github.com/k2b-dev/cloud/commit/9baf2a3616afab9a33e20918d321c8c730c57494))
* **grids:** a tile's choice chip takes its option's colour, and calendar dots follow the theme ([#5718](https://github.com/k2b-dev/cloud/issues/5718)) ([3ac1356](https://github.com/k2b-dev/cloud/commit/3ac13562061ee141bf31f1a0c20257fcd0517671))
* **grids:** a trashed v2 base can be deleted permanently once no hold or period keeps it ([#5727](https://github.com/k2b-dev/cloud/issues/5727)) ([85fff2b](https://github.com/k2b-dev/cloud/commit/85fff2b2a94009790651d6ed64f6ab68e17455a9))
* **grids:** a v2 table's "+ Regel" is the rules page's main action, as "+ Feld" is on the fields page ([#5749](https://github.com/k2b-dev/cloud/issues/5749)) ([55351d6](https://github.com/k2b-dev/cloud/commit/55351d6bb49f3a58ca7ee0243521b9653d1a2bc4))
* **grids:** audit preservation refusals that cancel record purges ([#5688](https://github.com/k2b-dev/cloud/issues/5688)) ([c12b157](https://github.com/k2b-dev/cloud/commit/c12b1570b6fd4877cacfc7b265b94f8aa774ac5e))
* **grids:** calendar entries take each option's own colour ([#5700](https://github.com/k2b-dev/cloud/issues/5700)) ([78225f1](https://github.com/k2b-dev/cloud/commit/78225f1a877ffa2f621f6ab7df9c070d3a2c0450))
* **grids:** close base delete confirmations with one Escape ([#5842](https://github.com/k2b-dev/cloud/issues/5842)) ([9084c2d](https://github.com/k2b-dev/cloud/commit/9084c2d608b96da0ba73687b616084e586d54df8))
* **grids:** close confirming menus without losing pending state ([#5849](https://github.com/k2b-dev/cloud/issues/5849)) ([2466ec2](https://github.com/k2b-dev/cloud/commit/2466ec2b78654b049546db9d098637e941dea5c2))
* **grids:** give each template retry viewport its own test ([#5907](https://github.com/k2b-dev/cloud/issues/5907)) ([2946a73](https://github.com/k2b-dev/cloud/commit/2946a73a6f0ee801500d2bf6ac1b246ed164c4bf))
* **grids:** keep project time grids readable at every scale ([#5934](https://github.com/k2b-dev/cloud/issues/5934)) ([ebf99e2](https://github.com/k2b-dev/cloud/commit/ebf99e24970b02eda3a53b9c1917bfdf9cb06a0b))
* **grids:** keep retention reads unlocked and show refused periods clearly ([#5798](https://github.com/k2b-dev/cloud/issues/5798)) ([b4432de](https://github.com/k2b-dev/cloud/commit/b4432de40ad29193e4bfc10d5ea9ce62c40ba08e))
* **grids:** keep wide-base file cleanup within SQL limits ([#5856](https://github.com/k2b-dev/cloud/issues/5856)) ([2bf7350](https://github.com/k2b-dev/cloud/commit/2bf7350d1cbb8676a383f347cf5cd8b060a07676))
* **grids:** let new imports reclaim space from retryable transfers ([#5724](https://github.com/k2b-dev/cloud/issues/5724)) ([3c802c4](https://github.com/k2b-dev/cloud/commit/3c802c419adf980895d9810afc96c05dd22739ee))
* **grids:** name invoice pages in their installation language ([#5912](https://github.com/k2b-dev/cloud/issues/5912)) ([00f0996](https://github.com/k2b-dev/cloud/commit/00f0996a9a68fcf35f6db0ddea8e3f80a6c7c53c))
* **grids:** preserve RSQL responses within request budget ([#5814](https://github.com/k2b-dev/cloud/issues/5814)) ([1855478](https://github.com/k2b-dev/cloud/commit/1855478cc7e2aa04225b164eb75b3cd817dd2065))
* **grids:** refresh retention rights and recover definite refusals ([#5806](https://github.com/k2b-dev/cloud/issues/5806)) ([a4a8846](https://github.com/k2b-dev/cloud/commit/a4a8846009e8394576d94a250e10caf54f5b3d78))
* **grids:** retain base creation causes and isolate template tests ([#5692](https://github.com/k2b-dev/cloud/issues/5692)) ([e6a7ea8](https://github.com/k2b-dev/cloud/commit/e6a7ea8c1fca6d613c562737f55f63710afc4058))
* **grids:** retarget reference constraints atomically ([#5728](https://github.com/k2b-dev/cloud/issues/5728)) ([368e566](https://github.com/k2b-dev/cloud/commit/368e5664a0ddc16abfb3a6588f16b6087724aa33))
* **grids:** serve the configured borrower page ([#5924](https://github.com/k2b-dev/cloud/issues/5924)) ([9b13b1d](https://github.com/k2b-dev/cloud/commit/9b13b1dadd4add70948bdfe6c18e37b24477c028))
* **grids:** the base home's assistant entry in "Neu" stands in violet, its words included ([#5691](https://github.com/k2b-dev/cloud/issues/5691)) ([cd932bf](https://github.com/k2b-dev/cloud/commit/cd932bf75018ba3ce0b4a008b0d352681ded31b8))
* **grids:** the SQL console's tables no longer end in a read-only note ([#5782](https://github.com/k2b-dev/cloud/issues/5782)) ([15e2db5](https://github.com/k2b-dev/cloud/commit/15e2db5e37085b65ea6fa8991f22248f3dc708ce))
* **grids:** the trash HTTP tests set their own connection identity and pass when run alone ([#5685](https://github.com/k2b-dev/cloud/issues/5685)) ([1e28acd](https://github.com/k2b-dev/cloud/commit/1e28acda35fabb2c2fc9b219ca6c3f7526d0d321))
* **grids:** the v2 screens meet mockup v3 in the switcher, record, rules, settings, and SQL console ([#5768](https://github.com/k2b-dev/cloud/issues/5768)) ([309520f](https://github.com/k2b-dev/cloud/commit/309520fa3467d11fef4e2f8414449adb8b0c3538))
* **grids:** wait for table restoration after navigation ([#5807](https://github.com/k2b-dev/cloud/issues/5807)) ([ecb8aaf](https://github.com/k2b-dev/cloud/commit/ecb8aaf73e649f3ac2a268044976ef99e1b9d7ef))
* **grids:** wait for the table window before counting rows ([#5870](https://github.com/k2b-dev/cloud/issues/5870)) ([6234d28](https://github.com/k2b-dev/cloud/commit/6234d28ed96760b0b4a5e8d66726fa1d13609216))
* **grids:** warm Code tests and verify hosted template requests ([#5931](https://github.com/k2b-dev/cloud/issues/5931)) ([2b6992b](https://github.com/k2b-dev/cloud/commit/2b6992ba5a6070cf81ea7d6dfb1dd4f1842c7c38))
* **ipa-hosts:** store an accepted host-group addition when the mirror lacks the host or group ([#5979](https://github.com/k2b-dev/cloud/issues/5979)) ([ff8e3f1](https://github.com/k2b-dev/cloud/commit/ff8e3f17be988b35b82871b2d043ae18e695ec13))
* Mail and Pulse recovery copy points to the next action ([#5741](https://github.com/k2b-dev/cloud/issues/5741)) ([5dc4f42](https://github.com/k2b-dev/cloud/commit/5dc4f4233af387a2ee1ca21b28812db11c5cea46))
* **mail:** a list row names its assignees with no conversation open ([#6171](https://github.com/k2b-dev/cloud/issues/6171)) ([3aa20f8](https://github.com/k2b-dev/cloud/commit/3aa20f8e3bf311d93fc7b63119869b0420c804d2))
* **mail:** a mailbox's Code page gives its Code account access to the mailbox ([#5974](https://github.com/k2b-dev/cloud/issues/5974)) ([3dc2003](https://github.com/k2b-dev/cloud/commit/3dc20034860fb80d79f575568a701b30d4195ed8))
* **mail:** accept valid indexed owner-batch plans ([#5904](https://github.com/k2b-dev/cloud/issues/5904)) ([50d747b](https://github.com/k2b-dev/cloud/commit/50d747b7e033944f6aeb06a799cd681cb0e0c90c))
* **mail:** fill direct hydration batches from bounded status windows ([#5699](https://github.com/k2b-dev/cloud/issues/5699)) ([1c992ae](https://github.com/k2b-dev/cloud/commit/1c992aea34feb87d31deff02d045e7b991382710))
* **mail:** German errors no longer end with Mail's English sentence, and a connection failure names the mail server's answer ([#6192](https://github.com/k2b-dev/cloud/issues/6192)) ([292ba53](https://github.com/k2b-dev/cloud/commit/292ba5349cc9905128f440162a2d4e6b5eed0d69))
* **mail:** Give access proposes View for changing or deleting a comment ([#6003](https://github.com/k2b-dev/cloud/issues/6003)) ([7411052](https://github.com/k2b-dev/cloud/commit/7411052a034eea3455dbe6325780cfcc71227274))
* **mail:** keep composer and mailbox interactions within Solid owners ([#5825](https://github.com/k2b-dev/cloud/issues/5825)) ([ca9ef1d](https://github.com/k2b-dev/cloud/commit/ca9ef1dfc0ed6bf7581cddb344a36302d33e7a1f))
* **mail:** limit rejections name their limit in every language ([#6221](https://github.com/k2b-dev/cloud/issues/6221)) ([561c3b8](https://github.com/k2b-dev/cloud/commit/561c3b8bd9e9bc3b22a3abf20e4bb34cae41c514))
* **mail:** the ingest-parity fixture test reads only its own mailbox ([#6137](https://github.com/k2b-dev/cloud/issues/6137)) ([875285e](https://github.com/k2b-dev/cloud/commit/875285e978f510554863f9f17499867e20762aea))
* **mail:** the offline draft test reloads only after the old page is gone ([#6027](https://github.com/k2b-dev/cloud/issues/6027)) ([fbef460](https://github.com/k2b-dev/cloud/commit/fbef460425ffd2f51e77656eee363075e7cd08ee))
* **mail:** the page-change recorder takes its window from the browser's clock, so a script just before the end keeps its bytes ([#6196](https://github.com/k2b-dev/cloud/issues/6196)) ([573c927](https://github.com/k2b-dev/cloud/commit/573c927f5381d98e6089de7e09f093313a42cfbb))
* **mail:** the perf recorder bounds an interaction's requests with the wall clock only ([#6219](https://github.com/k2b-dev/cloud/issues/6219)) ([c6d935a](https://github.com/k2b-dev/cloud/commit/c6d935ad0ba0273f8776290750f61aae9b344ab6))
* **notebooks:** editor tests fail when a mocked route answers with the wrong shape ([#6025](https://github.com/k2b-dev/cloud/issues/6025)) ([bc25282](https://github.com/k2b-dev/cloud/commit/bc2528213537825bd49aa3372f87c34700686fb4))
* **notebooks:** own reactive menu and template setup for their lifecycle ([#5829](https://github.com/k2b-dev/cloud/issues/5829)) ([d4f0a14](https://github.com/k2b-dev/cloud/commit/d4f0a140ca13b2545388d136bebe4d15f608a32c))
* **repo:** typecheck the root tests ([#5923](https://github.com/k2b-dev/cloud/issues/5923)) ([d156e9d](https://github.com/k2b-dev/cloud/commit/d156e9d966e8c6b0944a12f311f4a8f30c92b917))
* **spaces:** a calendar view that cannot load says so in a toast with Try again ([#6001](https://github.com/k2b-dev/cloud/issues/6001)) ([693747e](https://github.com/k2b-dev/cloud/commit/693747ebfc347f21c48c34fe28b29cdbeb65755c))
* **spaces:** a service account and a person with the same id stay two faces on cards and rows ([#6005](https://github.com/k2b-dev/cloud/issues/6005)) ([2de333e](https://github.com/k2b-dev/cloud/commit/2de333ea50d9124a3204df75276b337a60bb6a59))
* **spaces:** a Space opens in the view and calendar view it was left in ([#6078](https://github.com/k2b-dev/cloud/issues/6078)) ([f277386](https://github.com/k2b-dev/cloud/commit/f2773861e719115a04480190e4d1f0719c45ba48))
* **spaces:** an opened task in the Cloud app keeps the list's 16 px edge on a phone ([#6062](https://github.com/k2b-dev/cloud/issues/6062)) ([42e8ffd](https://github.com/k2b-dev/cloud/commit/42e8ffdbef27bd2c974a2b6dbe0f613907d5843f))
* **spaces:** make tray Undo tests follow the row lifecycle ([#5821](https://github.com/k2b-dev/cloud/issues/5821)) ([4fce656](https://github.com/k2b-dev/cloud/commit/4fce656a0c6126a1720792be5af560ecfa816f59))
* **spaces:** send each tag and person once in a Space page's first HTML ([#5986](https://github.com/k2b-dev/cloud/issues/5986)) ([e564cc6](https://github.com/k2b-dev/cloud/commit/e564cc64c6e624b3436dc3d8618d0c2300fea018))
* **spaces:** the app's Space switcher lists the first Spaces and finds the rest on the server ([#6040](https://github.com/k2b-dev/cloud/issues/6040)) ([c0f116f](https://github.com/k2b-dev/cloud/commit/c0f116f2fc10068ca47b04065c0569df16c4e9f7))
* **spaces:** the calendar URL keeps the day scrolled to while a filter loads ([#6013](https://github.com/k2b-dev/cloud/issues/6013)) ([f6db359](https://github.com/k2b-dev/cloud/commit/f6db359fb2b26159854164efa41b7ad444b16203))
* **spaces:** the calendar's task row fades out at its end instead of cutting a task or its hint ([#6072](https://github.com/k2b-dev/cloud/issues/6072)) ([4ef080a](https://github.com/k2b-dev/cloud/commit/4ef080a10c3cfb10aee7105241e0f5b75647115c))
* **spaces:** the calendar's task row offers no drag the server would refuse, and a refused plan says what to do ([#6065](https://github.com/k2b-dev/cloud/issues/6065)) ([0aa7fc7](https://github.com/k2b-dev/cloud/commit/0aa7fc70c64e4dcc6d31dac1cebe32a2c59602f9))
* **spaces:** the Cloud app part keeps its bottom bar and task fields in place while they load ([#6059](https://github.com/k2b-dev/cloud/issues/6059)) ([9066f51](https://github.com/k2b-dev/cloud/commit/9066f51cb9d722ce79b0d021af7baad0b6c6d924))
* **spaces:** the Kanban board shows later column reloads after a move ([#6018](https://github.com/k2b-dev/cloud/issues/6018)) ([698bd43](https://github.com/k2b-dev/cloud/commit/698bd43758d45edd44674154368d24b096ea8977))
* **spaces:** the phone month strip draws next month's days with readable contrast ([#5753](https://github.com/k2b-dev/cloud/issues/5753)) ([e2bcbe4](https://github.com/k2b-dev/cloud/commit/e2bcbe4a7ece590258bbda04d8613e1883ca046b))
* **spaces:** the PWA list moves its live cursor only after the read shows the change ([#5991](https://github.com/k2b-dev/cloud/issues/5991)) ([c80201f](https://github.com/k2b-dev/cloud/commit/c80201f46eb4df42cbdfe5d16f59de4d8dac24b2))
* **spaces:** the PWA shows a take-over removal only after the question ([#6038](https://github.com/k2b-dev/cloud/issues/6038)) ([08fe53f](https://github.com/k2b-dev/cloud/commit/08fe53f41152356584ffd83888e3debae4ba47c1))
* **spaces:** the scrolling calendar rolls on past a year of loaded days, so each month still lands on its first week ([#6050](https://github.com/k2b-dev/cloud/issues/6050)) ([b0c8e65](https://github.com/k2b-dev/cloud/commit/b0c8e65f144756f218c4d9b6001aa963faaf5cb4))
* **spaces:** the sidebar's counts follow a task created, completed or moved in place ([#6037](https://github.com/k2b-dev/cloud/issues/6037)) ([7761a99](https://github.com/k2b-dev/cloud/commit/7761a99bc8e9fa819fea6574352f80c322363b27))
* **spaces:** wormhole destinations load one page and the Space field finds the rest ([#6045](https://github.com/k2b-dev/cloud/issues/6045)) ([82dcd35](https://github.com/k2b-dev/cloud/commit/82dcd35ed7d456e5b57fb646aab0342823f254b6))
* **testing:** preserve cleanup diagnostics and database ownership ([#5869](https://github.com/k2b-dev/cloud/issues/5869)) ([8528309](https://github.com/k2b-dev/cloud/commit/85283099d5a6ac9c09b6c790e715f4ff553e4732))
* **testing:** wait for terminated test backends to release locks ([#5850](https://github.com/k2b-dev/cloud/issues/5850)) ([0e17fc4](https://github.com/k2b-dev/cloud/commit/0e17fc4292802f0c3b07d353a741f7af4867c0be))
* **test:** nightly Mail composer follows the current draft contract ([#5788](https://github.com/k2b-dev/cloud/issues/5788)) ([419f7cb](https://github.com/k2b-dev/cloud/commit/419f7cba34b12c51e51fa0ee6be929f0097a072d))
* **test:** restore Notebooks cross-replica acceptance ([#5785](https://github.com/k2b-dev/cloud/issues/5785)) ([80a89dc](https://github.com/k2b-dev/cloud/commit/80a89dc0d06c6839beb183cb30516c65cfaaa073))
* **tools:** keep markup gesture activation within its owner ([#5835](https://github.com/k2b-dev/cloud/issues/5835)) ([504ab82](https://github.com/k2b-dev/cloud/commit/504ab820bc89aafeb1814bc023702a9ac7a255bf))
* **tools:** the webhook tester draws only the requests in view ([#5751](https://github.com/k2b-dev/cloud/issues/5751)) ([55823e8](https://github.com/k2b-dev/cloud/commit/55823e8d7a209b99c9f6acb015502e36d7e9bd5d))
* **ui:** a calendar week's "+n" list opens in the top layer, so a narrow Main does not cut it ([#6161](https://github.com/k2b-dev/cloud/issues/6161)) ([dc0b4f9](https://github.com/k2b-dev/cloud/commit/dc0b4f99d1e272ad8a248fbefac2b176a648b9bc))
* **ui:** a chip shows its symbol without a dot and centred, and a section's last row fills to its line ([#6225](https://github.com/k2b-dev/cloud/issues/6225)) ([0e73037](https://github.com/k2b-dev/cloud/commit/0e730371c7901a43005d8a1bad751dc3914fafa4))
* **ui:** a context menu on the phone opens as a sheet, by long press and by the menu key ([#5738](https://github.com/k2b-dev/cloud/issues/5738)) ([ea3026f](https://github.com/k2b-dev/cloud/commit/ea3026f77174d34795c24f38bef1f93d55d2df2c))
* **ui:** a failed save keeps Discard away from the pointer that pressed Save ([#6204](https://github.com/k2b-dev/cloud/issues/6204)) ([c5fbadc](https://github.com/k2b-dev/cloud/commit/c5fbadc68b5dad93f63c37a01ff3c15e7d6680b9))
* **ui:** a filter at a head's search opens on the phone and keeps the field open ([#6142](https://github.com/k2b-dev/cloud/issues/6142)) ([53289b8](https://github.com/k2b-dev/cloud/commit/53289b8a44e0ff9bb8ce3675419fafe00cd85df8))
* **ui:** a folded deed acts after the app drew its deeds again with the same words ([#6101](https://github.com/k2b-dev/cloud/issues/6101)) ([69a7cdd](https://github.com/k2b-dev/cloud/commit/69a7cdd8bbd9c48f633ea56afa5f19df269f2eeb))
* **ui:** a ghost button that starts a value stands with its words on the text edge ([#5706](https://github.com/k2b-dev/cloud/issues/5706)) ([f08134f](https://github.com/k2b-dev/cloud/commit/f08134f20cfd13bbf00bd7d24654de03884117ff))
* **ui:** a grouped table that loads again keeps its group heads' place but not their old words ([#5745](https://github.com/k2b-dev/cloud/issues/5745)) ([a0279e8](https://github.com/k2b-dev/cloud/commit/a0279e8d47300cf76a72888051321b57fd4b21f5))
* **ui:** a head's own "…" stands before its closing × ([#6096](https://github.com/k2b-dev/cloud/issues/6096)) ([0a1cafb](https://github.com/k2b-dev/cloud/commit/0a1cafb74d5620cd71b8642b202d0ab66bf61a2b))
* **ui:** a hidden workspace that leaves the page lets go of the fold's font listener ([#5951](https://github.com/k2b-dev/cloud/issues/5951)) ([71927f8](https://github.com/k2b-dev/cloud/commit/71927f87f4c254d19cbb304a14d85fea00fc644c))
* **ui:** a keyboard shortcut is one quiet chip on its label's baseline ([#6019](https://github.com/k2b-dev/cloud/issues/6019)) ([d7f26c0](https://github.com/k2b-dev/cloud/commit/d7f26c0a36fd3c6378092cd3e293e818c9ae2067))
* **ui:** a Lightbox file that failed hides zoom and the page counter ([#6188](https://github.com/k2b-dev/cloud/issues/6188)) ([f219760](https://github.com/k2b-dev/cloud/commit/f2197609e6090eff081d1642890f5f5e7cf7c20e))
* **ui:** a list row's focus no longer pulls a scroll made right after it back in WebKit ([#6175](https://github.com/k2b-dev/cloud/issues/6175)) ([84f21d1](https://github.com/k2b-dev/cloud/commit/84f21d1bb6b84f588d651e2ddec6aa449e3c8f24))
* **ui:** a list's failed end shows its whole message in a narrow pane ([#6165](https://github.com/k2b-dev/cloud/issues/6165)) ([e54e07a](https://github.com/k2b-dev/cloud/commit/e54e07a57162d91ab3246c80c9937011bf07737f))
* **ui:** a long word in a step breaks inside it ([#6128](https://github.com/k2b-dev/cloud/issues/6128)) ([f2550db](https://github.com/k2b-dev/cloud/commit/f2550dbb0e792254d261b5e3f70cd3730721bc9c))
* **ui:** a Lookup keeps its height while the search narrows and names its limit only when a search reaches it ([#6022](https://github.com/k2b-dev/cloud/issues/6022)) ([abe1f23](https://github.com/k2b-dev/cloud/commit/abe1f234ca6707d14a1405685774c38f860f5e31))
* **ui:** a month calendar keeps entries that end at midnight or are due late in the day off the next day ([#6084](https://github.com/k2b-dev/cloud/issues/6084)) ([d50a171](https://github.com/k2b-dev/cloud/commit/d50a1715e1d0b062ab843196ae2b80099999d1ed))
* **ui:** a node value stays in Facts and Cells when loading turns on ([#5726](https://github.com/k2b-dev/cloud/issues/5726)) ([36d2de2](https://github.com/k2b-dev/cloud/commit/36d2de2de1d474fc7530bb35a091711f8b191bea))
* **ui:** a pane's only action sits in its title row instead of a row of its own ([#5791](https://github.com/k2b-dev/cloud/issues/5791)) ([239f2b2](https://github.com/k2b-dev/cloud/commit/239f2b2563a937b8f688ac714a5b6a6faa5662ce))
* **ui:** a phone detail shows one way back and a lone section action keeps its words ([#5816](https://github.com/k2b-dev/cloud/issues/5816)) ([704c03d](https://github.com/k2b-dev/cloud/commit/704c03d8e5037a9ae9663e6aee38c45a959935f9))
* **ui:** a phone split asks each pane's own place, so WebKit no longer re-asks it on every insert ([#6182](https://github.com/k2b-dev/cloud/issues/6182)) ([17be9cb](https://github.com/k2b-dev/cloud/commit/17be9cb28387b4529f249f2011bc590d5d20e91f))
* **ui:** a popover ends inside the window, and what does not fit scrolls inside it ([#6178](https://github.com/k2b-dev/cloud/issues/6178)) ([717ba5d](https://github.com/k2b-dev/cloud/commit/717ba5dbce211f8ba6e25b3f462fab4bccfed84b))
* **ui:** a record's line on the phone leads with its name, without its sign ([#6071](https://github.com/k2b-dev/cloud/issues/6071)) ([b888e74](https://github.com/k2b-dev/cloud/commit/b888e7489d387c943266d5f7e7569fa53bf322f9))
* **ui:** a record's own head shows its whole name with wrap at every width ([#6043](https://github.com/k2b-dev/cloud/issues/6043)) ([22acd32](https://github.com/k2b-dev/cloud/commit/22acd329f2aa246f47f9da5d49749d24ad953e62))
* **ui:** a reveal while the list is hidden focuses the row once the list shows ([#6009](https://github.com/k2b-dev/cloud/issues/6009)) ([d27d88c](https://github.com/k2b-dev/cloud/commit/d27d88c705d631f9e6d94907775433b5a92da893))
* **ui:** a row's time in the wide list form fits a date of another year, so Mail's dates are whole and aligned ([#6217](https://github.com/k2b-dev/cloud/issues/6217)) ([33d42e3](https://github.com/k2b-dev/cloud/commit/33d42e37947bc477fe253c16d0b3037d26fcfc8e))
* **ui:** a scroll as a retried page comes stays where the person scrolled ([#6039](https://github.com/k2b-dev/cloud/issues/6039)) ([34b8e59](https://github.com/k2b-dev/cloud/commit/34b8e59576f0ed5b5f1342f7edeba0c368d18967))
* **ui:** a small table's group heads have the air and line of a list's group heads ([#5783](https://github.com/k2b-dev/cloud/issues/5783)) ([1f3b743](https://github.com/k2b-dev/cloud/commit/1f3b7435694a4578431db4461db4c25c71be8ac7))
* **ui:** a split of ordinary columns stacks where it lacks their minimum width ([#6149](https://github.com/k2b-dev/cloud/issues/6149)) ([3e519a9](https://github.com/k2b-dev/cloud/commit/3e519a9b4a7f8a96dc63d904c5fd99d53ee4e341))
* **ui:** a table column that drops on the phone leaves with its width ([#5771](https://github.com/k2b-dev/cloud/issues/5771)) ([a9d3e41](https://github.com/k2b-dev/cloud/commit/a9d3e41424e2be2b950f288010cac892d3be4584))
* **ui:** a table column that wraps breaks between words and is never cut ([#5767](https://github.com/k2b-dev/cloud/issues/5767)) ([ab4861e](https://github.com/k2b-dev/cloud/commit/ab4861e8c9e144d8eb07eb54f88a5283553b3a1a))
* **ui:** a table whose columns do not fit its pane takes its rows ([#6126](https://github.com/k2b-dev/cloud/issues/6126)) ([47f72bf](https://github.com/k2b-dev/cloud/commit/47f72bf5382879c0d0808f86fbd570d2d4037932))
* **ui:** a tap on the UnsavedBar's cut reason shows it whole ([#6212](https://github.com/k2b-dev/cloud/issues/6212)) ([4fd8f27](https://github.com/k2b-dev/cloud/commit/4fd8f274bf83ee3c152385010ab40299e3881159))
* **ui:** a toast lands clear of the control just pressed and fans out only after the pointer moves ([#5813](https://github.com/k2b-dev/cloud/issues/5813)) ([64e41a6](https://github.com/k2b-dev/cloud/commit/64e41a653ec5a4944d2789199f947f43871362e9))
* **ui:** a toast stack lifts clear of the pressed control also when the window resizes mid-glide ([#5819](https://github.com/k2b-dev/cloud/issues/5819)) ([f71927a](https://github.com/k2b-dev/cloud/commit/f71927a0fe45496cb041e69ae6baa2edcb53a552))
* **ui:** a toolbar under a pane's head draws no second line ([#5787](https://github.com/k2b-dev/cloud/issues/5787)) ([96098ca](https://github.com/k2b-dev/cloud/commit/96098ca4cc06597dac4f3f3bb6a6b2a51ec82bc4))
* **ui:** a windowed table beside other content flows with its pane ([#6146](https://github.com/k2b-dev/cloud/issues/6146)) ([d186069](https://github.com/k2b-dev/cloud/commit/d186069389cffa7bcbee2f3d735887a880852bcd))
* **ui:** a windowed table places the rows it drew by their drawn height ([#5966](https://github.com/k2b-dev/cloud/issues/5966)) ([9cb8d7d](https://github.com/k2b-dev/cloud/commit/9cb8d7d3ec4d0d349c728a5f3974f5c1d8fad214))
* **ui:** an open record's main deed shows once on the phone where the floating button repeats it ([#6060](https://github.com/k2b-dev/cloud/issues/6060)) ([ae2d46c](https://github.com/k2b-dev/cloud/commit/ae2d46cf74998c3e6b573076a582f6d7f3c673e0))
* **ui:** code in v2 reading text uses the mono face ([#5976](https://github.com/k2b-dev/cloud/issues/5976)) ([8be93fb](https://github.com/k2b-dev/cloud/commit/8be93fbf2f17a409f7ef64518616c5ff734e06d3))
* **ui:** each head's fold before the first paint stops on its own ([#5937](https://github.com/k2b-dev/cloud/issues/5937)) ([e22f670](https://github.com/k2b-dev/cloud/commit/e22f670acfff64953ec9aacd462c61871d9d7537))
* **ui:** every keyboard shortcut is one flat chip without a raised edge ([#6041](https://github.com/k2b-dev/cloud/issues/6041)) ([55ed0d7](https://github.com/k2b-dev/cloud/commit/55ed0d73d739ed4d1608c8db4290ff400196941d))
* **ui:** keep deferred announcements in their document ([#5840](https://github.com/k2b-dev/cloud/issues/5840)) ([b8e6a50](https://github.com/k2b-dev/cloud/commit/b8e6a50ab42dfeceb8eb080cd5fd09ee49ca86db))
* **ui:** keep deferred controls and slots within their owners ([#5833](https://github.com/k2b-dev/cloud/issues/5833)) ([2eeed6e](https://github.com/k2b-dev/cloud/commit/2eeed6e701ba1c9ab29bf8567651f3d7018e0946))
* **ui:** keep the quick filter in reach when the head's row gives way ([#5921](https://github.com/k2b-dev/cloud/issues/5921)) ([dc2f3a7](https://github.com/k2b-dev/cloud/commit/dc2f3a7cfa5e5311c28c45cdbefd416c2a9853b9))
* **ui:** money in and out end their figures on one edge, and Digest entries keep two type styles ([#5863](https://github.com/k2b-dev/cloud/issues/5863)) ([f8846ad](https://github.com/k2b-dev/cloud/commit/f8846adc5a9dc211a1eac97aa1704ab2fc48941f))
* **ui:** on the phone the status row's lead comes first and its figures take only what it leaves ([#5818](https://github.com/k2b-dev/cloud/issues/5818)) ([df9ebdb](https://github.com/k2b-dev/cloud/commit/df9ebdbd86a0733eb0b719408cf2da29fe80c3c9))
* **ui:** Prose code blocks get their own surface and scroll sideways ([#5995](https://github.com/k2b-dev/cloud/issues/5995)) ([b3bffba](https://github.com/k2b-dev/cloud/commit/b3bffbabf6097f7a109286c0a5adb82c24748b07))
* **ui:** tab links keep even room around their line on a phone and show focus with forced colors ([#5803](https://github.com/k2b-dev/cloud/issues/5803)) ([e515c0e](https://github.com/k2b-dev/cloud/commit/e515c0ed182f40b3b179380f8f4f6fca5184fe5c))
* **ui:** the ghost of a short dragged calendar entry shows its time whole ([#6169](https://github.com/k2b-dev/cloud/issues/6169)) ([9d58bf9](https://github.com/k2b-dev/cloud/commit/9d58bf9ba306d9c53a87220f51558087799571e2))
* **ui:** the row-focus test measures a row in its list, so a Tab that scrolls the page cannot fail it ([#5703](https://github.com/k2b-dev/cloud/issues/5703)) ([0bcf894](https://github.com/k2b-dev/cloud/commit/0bcf8944e194e96f7ba5b2203055be480ca1e929))
* **ui:** the sheet glide test presses the handle for certain and waits for the landing ([#5780](https://github.com/k2b-dev/cloud/issues/5780)) ([ea70cb0](https://github.com/k2b-dev/cloud/commit/ea70cb04615e058a9c9a0e73007e3307edb63807))


### Performance Improvements

* **mail:** Done and Later take the row out of the list at once, and a refused one comes back ([#6190](https://github.com/k2b-dev/cloud/issues/6190)) ([59b0a36](https://github.com/k2b-dev/cloud/commit/59b0a365dd3290f5e56e439deef2fc06222275ba))
* **mail:** IMAP push runs no SQL per hint flush ([#6176](https://github.com/k2b-dev/cloud/issues/6176)) ([2312d73](https://github.com/k2b-dev/cloud/commit/2312d73f6b5bef892488981da4d03ced02dcc6d8))
* **notebooks:** the graph's lists draw only the rows in view ([#5221](https://github.com/k2b-dev/cloud/issues/5221)) ([49ecd73](https://github.com/k2b-dev/cloud/commit/49ecd73e31848bf0bad41ce4b4e963a30d19cf45))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @k2b/stdlib bumped to 0.40.0
    * @k2b/ui bumped to 0.70.0

## [0.89.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.88.0...cloud-v0.89.0) (2026-12-05)


### Features

* **cloud:** allow platform-pinned stdlib in Code ([#5606](https://github.com/k2b-dev/cloud/issues/5606)) ([76f7d57](https://github.com/k2b-dev/cloud/commit/76f7d5713007556d14296fe528fa200145db8503))
* **cloud:** fixtures press context shortcuts through browser/testing ([#5552](https://github.com/k2b-dev/cloud/issues/5552)) ([114d3f7](https://github.com/k2b-dev/cloud/commit/114d3f73380154ad112a329b5f63bd1d07f9e519))
* **cloud:** generate FileRefs from text through Core ([#5616](https://github.com/k2b-dev/cloud/issues/5616)) ([95d2f79](https://github.com/k2b-dev/cloud/commit/95d2f79556c52023bfef4b73f8c347edac5c3b06))
* **cloud:** let index builds share one lock across tables, so Mail starts without waiting for them ([#5541](https://github.com/k2b-dev/cloud/issues/5541)) ([b4c4616](https://github.com/k2b-dev/cloud/commit/b4c461668fd20b7e8ff0d7eebb9c7e7226d06e79))
* **cloud:** list Code pages for an owner resource ([#5594](https://github.com/k2b-dev/cloud/issues/5594)) ([533dc21](https://github.com/k2b-dev/cloud/commit/533dc21a0d58b998968b859871815b63e81617c5))
* **grids:** a table's saved views show its records as tiles or a week calendar ([#5576](https://github.com/k2b-dev/cloud/issues/5576)) ([2e6f82d](https://github.com/k2b-dev/cloud/commit/2e6f82d5ff90d761f1dc5aeca45b174727d69cb5))
* **grids:** a v2 base answers read-only SQL over read views of its tables ([#5663](https://github.com/k2b-dev/cloud/issues/5663)) ([f7c859f](https://github.com/k2b-dev/cloud/commit/f7c859fa1f833718cefc18e46e4cc6be4b81cca6))
* **grids:** a v2 base's home says what waits to be finalised and makes pages and automations with the assistant ([#5674](https://github.com/k2b-dev/cloud/issues/5674)) ([fd2e97a](https://github.com/k2b-dev/cloud/commit/fd2e97a653d9384d309c7de956300f11c31778ab))
* **grids:** choice options carry a colour from the platform palette ([#5526](https://github.com/k2b-dev/cloud/issues/5526)) ([57b3a4f](https://github.com/k2b-dev/cloud/commit/57b3a4f99b91914135b292c3e5b7c47d4963eb6c))
* **grids:** create invoice bases from a template with optional examples ([#5610](https://github.com/k2b-dev/cloud/issues/5610)) ([c4b0120](https://github.com/k2b-dev/cloud/commit/c4b01207745adf9a13c6f45f74646c5fe9ec6f5c))
* **grids:** enable FTS protection and finish committed erasures ([#5523](https://github.com/k2b-dev/cloud/issues/5523)) ([54c0ba9](https://github.com/k2b-dev/cloud/commit/54c0ba9d7586b44324a9f2c82e1cfedbfa9e1967))
* **grids:** enforce preservation holds on destructive schema changes ([#5531](https://github.com/k2b-dev/cloud/issues/5531)) ([921d707](https://github.com/k2b-dev/cloud/commit/921d7078d6ec58ddfe124f48fd18b55638bb8f55))
* **grids:** enforce retention when removing drafts from trash ([#5582](https://github.com/k2b-dev/cloud/issues/5582)) ([fe31383](https://github.com/k2b-dev/cloud/commit/fe313838f3e61967bf09197fae41dbe015853552))
* **grids:** let v2 bases own Code with explicit access ([#5581](https://github.com/k2b-dev/cloud/issues/5581)) ([3022dfb](https://github.com/k2b-dev/cloud/commit/3022dfbced3d95bd337c50692376d4bd3ca914f4))
* **grids:** restore and backup cleanup respect preservation holds ([#5642](https://github.com/k2b-dev/cloud/issues/5642)) ([ef8688c](https://github.com/k2b-dev/cloud/commit/ef8688c31645af8d7ef698e0e0f441794807bd11))
* **grids:** restore drafts and bases from the trash ([#5515](https://github.com/k2b-dev/cloud/issues/5515)) ([ee431d8](https://github.com/k2b-dev/cloud/commit/ee431d85852d364526e5bcf784602bb6c5ec81db))
* **grids:** tiles grouped by a choice stand as a board, and a card moves through the record's own change ([#5644](https://github.com/k2b-dev/cloud/issues/5644)) ([30bfa17](https://github.com/k2b-dev/cloud/commit/30bfa17b6e4db3c0a281ae9a3fd815a564839630))
* **grids:** upload FileRefs through a file capability ([#5602](https://github.com/k2b-dev/cloud/issues/5602)) ([2442b7e](https://github.com/k2b-dev/cloud/commit/2442b7e1d24f0d9a22b86d77e990b7f8986e9ef6))
* **grids:** work out formula examples from stored list rows ([#5584](https://github.com/k2b-dev/cloud/issues/5584)) ([39c0bcf](https://github.com/k2b-dev/cloud/commit/39c0bcfbb5a9843301da1fb505d89be850a1d384))
* **mail:** keep saved device input reachable after its draft ends ([#5539](https://github.com/k2b-dev/cloud/issues/5539)) ([c7957e2](https://github.com/k2b-dev/cloud/commit/c7957e2134d70279cad8255884822dd4a67c19eb))
* **mail:** the reader's head scrolls away, slim on the phone with Erledigt and … at its way back ([#5505](https://github.com/k2b-dev/cloud/issues/5505)) ([7607a18](https://github.com/k2b-dev/cloud/commit/7607a18b9d03de24ef4013169c7f605775b0a5f0))
* **stdlib:** isComposingKey keeps Enter from submitting during an input method's composition ([#5536](https://github.com/k2b-dev/cloud/issues/5536)) ([f5a9981](https://github.com/k2b-dev/cloud/commit/f5a99812bd6339b90f76f127bd76741bfcf30f40))
* **ui:** a bad notice that stands on load can stay unannounced ([#5554](https://github.com/k2b-dev/cloud/issues/5554)) ([64b5c95](https://github.com/k2b-dev/cloud/commit/64b5c95fccfaaed4bd3a417b4c35a3ac2824e686))
* **ui:** a dialog on the phone ends in the phone's foot, its main action taking the room ([#5609](https://github.com/k2b-dev/cloud/issues/5609)) ([8dcafc3](https://github.com/k2b-dev/cloud/commit/8dcafc36269f059d248e3d886e96396c59005f5c))
* **ui:** a disabled action can say why, and a disabled floating main action stays opaque ([#5565](https://github.com/k2b-dev/cloud/issues/5565)) ([ff9aee0](https://github.com/k2b-dev/cloud/commit/ff9aee0a5e40c56653be21808f1047575219bde0))
* **ui:** a list the keyboard walks, in levels and with a choice ([#5612](https://github.com/k2b-dev/cloud/issues/5612)) ([a39c328](https://github.com/k2b-dev/cloud/commit/a39c328b8878dae02c461792b7786a30ef4d02ec))
* **ui:** a named data palette, light and dark, that ColorInput names in the page's language ([#5527](https://github.com/k2b-dev/cloud/issues/5527)) ([26ccf8b](https://github.com/k2b-dev/cloud/commit/26ccf8bdab036465b8bb0d3c653b7fa3ea0405fc))
* **ui:** a neutral notice for words that are no warning ([#5553](https://github.com/k2b-dev/cloud/issues/5553)) ([f1f07e8](https://github.com/k2b-dev/cloud/commit/f1f07e814024f9bef73472b21d39853473e6de9a))
* **ui:** a Pane foot can stand on the phone only, for a main action in the head on a wide screen ([#5604](https://github.com/k2b-dev/cloud/issues/5604)) ([899677c](https://github.com/k2b-dev/cloud/commit/899677cfb3fc361d216c34e34ea657803c0c4152))
* **ui:** a Pane foot ends a form, and the app marks the one that stands fixed on the phone ([#5518](https://github.com/k2b-dev/cloud/issues/5518)) ([b9ca472](https://github.com/k2b-dev/cloud/commit/b9ca4729ef876775243cc3db9579ac8a9257e4b9))
* **ui:** a record's head pages through the list it was opened from ([#5579](https://github.com/k2b-dev/cloud/issues/5579)) ([9df4377](https://github.com/k2b-dev/cloud/commit/9df43779bb9117794ee2c75345f264f1680a644f))
* **ui:** a row of a calculation in Facts carries its sign ([#5569](https://github.com/k2b-dev/cloud/issues/5569)) ([fabd1a6](https://github.com/k2b-dev/cloud/commit/fabd1a6c23fe4490ae4a35de6a8667a296b8a41f))
* **ui:** a search's hits can be marked in a row's words ([#5556](https://github.com/k2b-dev/cloud/issues/5556)) ([0a5dd1d](https://github.com/k2b-dev/cloud/commit/0a5dd1d397513c3ecb6e0c65501c5bc5830f2d11))
* **ui:** a short form's labels stand in one column beside their controls ([#5624](https://github.com/k2b-dev/cloud/issues/5624)) ([d1d494c](https://github.com/k2b-dev/cloud/commit/d1d494ce4391a0e8325bbcc1f0e7936a2fdba866))
* **ui:** a status row names its column's keys at its end, and a touch screen does not show them ([#5654](https://github.com/k2b-dev/cloud/issues/5654)) ([04ee2ab](https://github.com/k2b-dev/cloud/commit/04ee2ab28c013299d7fb0981e74321e1ad886b4c))
* **ui:** a table row unfolds in place and keeps its place on the screen ([#5545](https://github.com/k2b-dev/cloud/issues/5545)) ([e26c0db](https://github.com/k2b-dev/cloud/commit/e26c0dba90d240cbf32607c742384b3157bacd7e))
* **ui:** a table row's deeds open from its "…", a right-click, a long press and their keys ([#5514](https://github.com/k2b-dev/cloud/issues/5514)) ([0ffdae7](https://github.com/k2b-dev/cloud/commit/0ffdae77962ced693983ad12b8132ba00253e020))
* **ui:** a v2 Combobox suggests while a person types free text ([#5614](https://github.com/k2b-dev/cloud/issues/5614)) ([f3e3f88](https://github.com/k2b-dev/cloud/commit/f3e3f889fc97c4838ebf2665e5d23638de76cd99))
* **ui:** a v2 menu entry can stand apart in a palette colour, its words included ([#5683](https://github.com/k2b-dev/cloud/issues/5683)) ([1152cc4](https://github.com/k2b-dev/cloud/commit/1152cc45861dd3483dff035b65fc701bf74f508b))
* **ui:** a way's steps can be done in part, end early with their reason, and link their document ([#5573](https://github.com/k2b-dev/cloud/issues/5573)) ([7109bae](https://github.com/k2b-dev/cloud/commit/7109bae88ebd51c98b488542847a962440785314))
* **ui:** an Inline can wrap, so the people picker keeps its add button inside a narrow field ([#5550](https://github.com/k2b-dev/cloud/issues/5550)) ([dcdaa14](https://github.com/k2b-dev/cloud/commit/dcdaa148ce5df968bac1f30a1ac628006d01ddf8))
* **ui:** figures show a bar while their values load ([#5578](https://github.com/k2b-dev/cloud/issues/5578)) ([0b14bae](https://github.com/k2b-dev/cloud/commit/0b14bae73ef1fe6a53569dbcc0829dbc4bb5109d))
* **ui:** on the phone, a page's one "…" stands in the shell's bar and opens the head's own menu ([#5638](https://github.com/k2b-dev/cloud/issues/5638)) ([dc0edc7](https://github.com/k2b-dev/cloud/commit/dc0edc7bc2b5b86086eb2da2e1c1529bfdb80a4f))
* **ui:** popups register their custom properties in the page head, so WebKit restyles a page once after its islands mount ([#5677](https://github.com/k2b-dev/cloud/issues/5677)) ([4a2f2c6](https://github.com/k2b-dev/cloud/commit/4a2f2c676d81668e9bf000f3b83aa1f78179d64c))
* **ui:** the one amount of a dialog stands large in its field ([#5555](https://github.com/k2b-dev/cloud/issues/5555)) ([705bd5e](https://github.com/k2b-dev/cloud/commit/705bd5e62f83dee5a1db368ba955b600523e280f))
* **ui:** toasts stand above a column's bottom bar on a wide screen ([#5622](https://github.com/k2b-dev/cloud/issues/5622)) ([9aa61a7](https://github.com/k2b-dev/cloud/commit/9aa61a7c7abd787395afaa037cfb950e1c14150a))
* **ui:** toasts take the app's colour like the floating bars, error toasts stay dark ([#5597](https://github.com/k2b-dev/cloud/issues/5597)) ([17bcf5e](https://github.com/k2b-dev/cloud/commit/17bcf5e53dc052a9e27701106ce85a277806cdf5))
* **ui:** toasts, floating bars and the search dialog sit on whole pixels, and the layout measurement reports boxes that do not ([#5611](https://github.com/k2b-dev/cloud/issues/5611)) ([ed973bf](https://github.com/k2b-dev/cloud/commit/ed973bff127d3613a82189680b5a35e7e8242be7))
* **ui:** v2 has a CodeField for code and queries that the app draws ([#5669](https://github.com/k2b-dev/cloud/issues/5669)) ([baeeb05](https://github.com/k2b-dev/cloud/commit/baeeb05d53e4641b22698c61d2f4e12c6a700abd))
* **ui:** v2 shortcuts show as keycaps, also at a menu entry's end ([#4220](https://github.com/k2b-dev/cloud/issues/4220)) ([058baf6](https://github.com/k2b-dev/cloud/commit/058baf689e3763fd05c692359b9c9231bd699d3c))
* **ui:** v2 steps show a run's failed and skipped steps with their times, going down ([#4673](https://github.com/k2b-dev/cloud/issues/4673)) ([acd1aa7](https://github.com/k2b-dev/cloud/commit/acd1aa7d76c73514df93f78f4db3b9da4a75bc80))
* **ui:** v2 VisuallyHidden holds words for assistive technology only ([#5535](https://github.com/k2b-dev/cloud/issues/5535)) ([35b18e5](https://github.com/k2b-dev/cloud/commit/35b18e54025e3c1a40325ece42654da7167d0ed2))


### Bug Fixes

* **chat:** a back link, a jump to new messages and a quote make no memo outside an owner ([#5596](https://github.com/k2b-dev/cloud/issues/5596)) ([921f4bb](https://github.com/k2b-dev/cloud/commit/921f4bbad9346be27b8f53a64cdbc6ebe2ae1a6d))
* **chat:** the app-host browser test checks each width in a test of its own, well within its limit in WebKit ([#5676](https://github.com/k2b-dev/cloud/issues/5676)) ([9dfc8f6](https://github.com/k2b-dev/cloud/commit/9dfc8f6720f08c4b456753d3d45bb1bc588afe4c))
* **ci:** account for unmeasured browser suites before balancing shards ([#5590](https://github.com/k2b-dev/cloud/issues/5590)) ([19be4e4](https://github.com/k2b-dev/cloud/commit/19be4e48c9a18ea8647a5a638bf07a17da31b1a7))
* **ci:** bound cleanup steps to preserve failed test logs ([#5627](https://github.com/k2b-dev/cloud/issues/5627)) ([4a55848](https://github.com/k2b-dev/cloud/commit/4a55848855e48f515248f134eb42bfbe6461ae4a))
* **ci:** keep Grids browser tests within the shard budget ([#5666](https://github.com/k2b-dev/cloud/issues/5666)) ([362f105](https://github.com/k2b-dev/cloud/commit/362f105f8614ad9f8af29726d71e3f8fae03505e))
* **cloud:** a link between a v1 and a v2 page loads the document instead of swapping ([#5585](https://github.com/k2b-dev/cloud/issues/5585)) ([a1f0870](https://github.com/k2b-dev/cloud/commit/a1f0870e559ee7aa361b53372a7e67201aa21844))
* **cloud:** a page without notification permission no longer asks the push service on load ([#5631](https://github.com/k2b-dev/cloud/issues/5631)) ([9aab511](https://github.com/k2b-dev/cloud/commit/9aab511e3acbf10db5fca7ec2a775accf3370c42))
* **cloud:** await fallback reports in page-swap tests ([#5630](https://github.com/k2b-dev/cloud/issues/5630)) ([c14f045](https://github.com/k2b-dev/cloud/commit/c14f045d2a760d205d1b8b24514321e6339632bd))
* **cloud:** report the phase of a timed-out Code check ([#5639](https://github.com/k2b-dev/cloud/issues/5639)) ([f36a570](https://github.com/k2b-dev/cloud/commit/f36a570a3345f46d3968654e649254f69b2d69bb))
* **cloud:** retry transient background index failures ([#5528](https://github.com/k2b-dev/cloud/issues/5528)) ([30116f1](https://github.com/k2b-dev/cloud/commit/30116f173095f3a8ca0cfdf65e6ee8f3b659bce3))
* **cloud:** SQL measurements wait for earlier log writes and count their own ([#5586](https://github.com/k2b-dev/cloud/issues/5586)) ([42dffae](https://github.com/k2b-dev/cloud/commit/42dffae064b076e4ddd01ab1f8434a07c23e184d))
* **cloud:** the approval card makes no memo outside an owner when a press answers or opens the proposal ([#5587](https://github.com/k2b-dev/cloud/issues/5587)) ([afc3d3a](https://github.com/k2b-dev/cloud/commit/afc3d3a9f3688521d2e481adae2dd091c266013e))
* **core:** give the AI review WebKit guard measured runner reserve ([#5619](https://github.com/k2b-dev/cloud/issues/5619)) ([7d6aed5](https://github.com/k2b-dev/cloud/commit/7d6aed5d361d5872bce8e87e87618e9cc86975d6))
* **grids:** a reference with a long name keeps its face and pencil on the first line ([#5546](https://github.com/k2b-dev/cloud/issues/5546)) ([b2ee479](https://github.com/k2b-dev/cloud/commit/b2ee479916956fd8c75b777bc3518d99c17f9289))
* **grids:** a search is the words a person typed, never FTS syntax ([#5601](https://github.com/k2b-dev/cloud/issues/5601)) ([3120a58](https://github.com/k2b-dev/cloud/commit/3120a5842038c933b52719aadd7cb6024b809473))
* **grids:** a table without a search field no longer filters by the address's search out of sight ([#5600](https://github.com/k2b-dev/cloud/issues/5600)) ([c8ece56](https://github.com/k2b-dev/cloud/commit/c8ece5667e6b6f9e0e873db5a264db726e348817))
* **grids:** bound v2 backups retained by table holds ([#5673](https://github.com/k2b-dev/cloud/issues/5673)) ([527dd7d](https://github.com/k2b-dev/cloud/commit/527dd7dc4c3d91b75e4461fff9af94446d1eed9b))
* **grids:** complete imported search indexes before publication ([#5559](https://github.com/k2b-dev/cloud/issues/5559)) ([5f2ab07](https://github.com/k2b-dev/cloud/commit/5f2ab07e3bdfeca51c63692b4b72ddabda780600))
* **grids:** give the trash WebKit guard measured runner reserve ([#5665](https://github.com/k2b-dev/cloud/issues/5665)) ([8ef72cd](https://github.com/k2b-dev/cloud/commit/8ef72cd6247e70d3418e89c854234c6e6606f7d3))
* **grids:** keep generated schemas within storage SQL budgets ([#5598](https://github.com/k2b-dev/cloud/issues/5598)) ([c99811d](https://github.com/k2b-dev/cloud/commit/c99811d2ddc458bdc8d2d8d87131a36b728a9d12))
* **grids:** opening a previous file preview replaces its triggers in a few transactions ([#5636](https://github.com/k2b-dev/cloud/issues/5636)) ([9549cdd](https://github.com/k2b-dev/cloud/commit/9549cddb6f9e283264fc4d659c365f7521b15baf))
* **grids:** reserve all schema transaction statements ([#5544](https://github.com/k2b-dev/cloud/issues/5544)) ([aa4cb0c](https://github.com/k2b-dev/cloud/commit/aa4cb0cb9eaf5e3d6857115b42e5365483648c91))
* **grids:** resume interrupted v2 base purges ([#5672](https://github.com/k2b-dev/cloud/issues/5672)) ([fc01b05](https://github.com/k2b-dev/cloud/commit/fc01b05c8e9cdc2598247f6158f9f015b43fe383))
* **mail:** a failed list and a search that is not valid each get their own test page in WebKit ([#5603](https://github.com/k2b-dev/cloud/issues/5603)) ([427743a](https://github.com/k2b-dev/cloud/commit/427743a2a83ed7274c5c34d623a465d979b7ee4a))
* **mail:** accept small shared draft edits on busy devices ([#5540](https://github.com/k2b-dev/cloud/issues/5540)) ([6d9aaea](https://github.com/k2b-dev/cloud/commit/6d9aaea6b9df11e95ca5ca45d5be832d8f3f98c8))
* **mail:** batch body hydration writes ([#5522](https://github.com/k2b-dev/cloud/issues/5522)) ([89cc200](https://github.com/k2b-dev/cloud/commit/89cc20080455618a3f9b637c7d7a142c2e29b7d1))
* **mail:** bound direct IMAP hydration source selection ([#5532](https://github.com/k2b-dev/cloud/issues/5532)) ([ce15638](https://github.com/k2b-dev/cloud/commit/ce156386d4589018d99f23ca2fced56ec97ce150))
* **mail:** bound JMAP hydration batch selection ([#5529](https://github.com/k2b-dev/cloud/issues/5529)) ([1fa205f](https://github.com/k2b-dev/cloud/commit/1fa205fea1c2f0614f8e406f25a93b56c5e97623))
* **mail:** importing a provider draft no longer deadlocks with reply creation ([#5572](https://github.com/k2b-dev/cloud/issues/5572)) ([ddc668c](https://github.com/k2b-dev/cloud/commit/ddc668c48815f383d7918a246e8563e9f9af01d4))
* **mail:** preserve idle draft modification times during log pruning ([#5542](https://github.com/k2b-dev/cloud/issues/5542)) ([0bcc20f](https://github.com/k2b-dev/cloud/commit/0bcc20f6e2f928262adc4426b4ea02aa9ad2eed6))
* **mail:** recover draft input without deadlocking reply creation ([#5533](https://github.com/k2b-dev/cloud/issues/5533)) ([acfa8cd](https://github.com/k2b-dev/cloud/commit/acfa8cd0f16b2e0b33da68b5a2196459d90067b5))
* **mail:** words typed while a v2 search is on its way stay in the field ([#5608](https://github.com/k2b-dev/cloud/issues/5608)) ([d935e0f](https://github.com/k2b-dev/cloud/commit/d935e0fddbd70f386748c2fd5c84e136526f0ee5))
* **pulse:** prepare query-log targets before read-access checks ([#5599](https://github.com/k2b-dev/cloud/issues/5599)) ([43cd1dd](https://github.com/k2b-dev/cloud/commit/43cd1dd185091ee1d8b7c6044d73bf3f71b9eeed))
* **spaces:** the Space menus show their shortcuts with the keycaps of the keyboard in use ([#5653](https://github.com/k2b-dev/cloud/issues/5653)) ([0ad323c](https://github.com/k2b-dev/cloud/commit/0ad323cad25342d4b9176251dddabca2536b9c6e))
* **ssr:** a page swap keeps the search field that started it ([#5635](https://github.com/k2b-dev/cloud/issues/5635)) ([4d21cf4](https://github.com/k2b-dev/cloud/commit/4d21cf4f1638852987b8e4fee1aab7cb52426114))
* **ssr:** a production island build takes each package's production code, whatever NODE_ENV the build runs with ([#5678](https://github.com/k2b-dev/cloud/issues/5678)) ([bb43d54](https://github.com/k2b-dev/cloud/commit/bb43d5439d90cc95d4a81969c81f77ca501a5281))
* **test:** settle index builds between integration migration phases ([#5524](https://github.com/k2b-dev/cloud/issues/5524)) ([63226a7](https://github.com/k2b-dev/cloud/commit/63226a77fbdf5c0c9edfeb37cf534c81631acea4))
* **ui:** a CodeField keeps its mono face where the host gives every element a face ([#5681](https://github.com/k2b-dev/cloud/issues/5681)) ([17e28fd](https://github.com/k2b-dev/cloud/commit/17e28fd191cae3e84bf30ed2b93aa9abf2d20951))
* **ui:** a dialog's long status takes a line of its own, and a changing status moves nothing ([#5591](https://github.com/k2b-dev/cloud/issues/5591)) ([5113df2](https://github.com/k2b-dev/cloud/commit/5113df21ea146a0440b103cebb60282d598bb4fb))
* **ui:** a group head without an icon starts its title on the text edge, and one without meta stands on one line ([#5634](https://github.com/k2b-dev/cloud/issues/5634)) ([5dfbb77](https://github.com/k2b-dev/cloud/commit/5dfbb77f8610713952b93460b967c94e21635352))
* **ui:** a hosted workspace hands its menu button and search to the host's bar exactly where that bar shows ([#5617](https://github.com/k2b-dev/cloud/issues/5617)) ([5ea8dc2](https://github.com/k2b-dev/cloud/commit/5ea8dc256b217919e8b45286df727fc600ad558d))
* **ui:** a notice's words are one size in every tone ([#5577](https://github.com/k2b-dev/cloud/issues/5577)) ([eb7d5c4](https://github.com/k2b-dev/cloud/commit/eb7d5c42ddc37afc66c1be7838b69c787540205d))
* **ui:** a phone menu panel's entry keeps the focus while the panel slides out ([#5671](https://github.com/k2b-dev/cloud/issues/5671)) ([ab2ce30](https://github.com/k2b-dev/cloud/commit/ab2ce305360a516dcbef45d3b01c0ca1518ec59e))
* **ui:** a record's head shows every fact it is given, more than four wrap ([#5517](https://github.com/k2b-dev/cloud/issues/5517)) ([44a7613](https://github.com/k2b-dev/cloud/commit/44a76138becbb17ff554176467fdc2813c8f3049))
* **ui:** a reserving notice row holds its height from its first render, not from its first frame ([#5568](https://github.com/k2b-dev/cloud/issues/5568)) ([09c69f4](https://github.com/k2b-dev/cloud/commit/09c69f40340c1350b3cfab55f14fba30def892d7))
* **ui:** a row's "…" gives a finger 44 px within the row, and a link in a cut row line keeps its focus ring ([#5623](https://github.com/k2b-dev/cloud/issues/5623)) ([1aed3b2](https://github.com/k2b-dev/cloud/commit/1aed3b24eb27381626b8183767c085606755d280))
* **ui:** a side figure's value breaks between its words in a phone column ([#5561](https://github.com/k2b-dev/cloud/issues/5561)) ([2e4fc2f](https://github.com/k2b-dev/cloud/commit/2e4fc2f2094b869cee984cf5b348b8182b4ec114))
* **ui:** a v2 list that walks with the keyboard takes the focus itself and hands it to its row ([#5657](https://github.com/k2b-dev/cloud/issues/5657)) ([2cbc03f](https://github.com/k2b-dev/cloud/commit/2cbc03f46f836184d5eda09073ab654338271635))
* **ui:** a v2 table tree takes the focus itself and hands it to its row ([#5658](https://github.com/k2b-dev/cloud/issues/5658)) ([5cc5234](https://github.com/k2b-dev/cloud/commit/5cc52348a50973f3cb5821f91653333917d99cbe))
* **ui:** a workspace's main action stands beside the drawer's button while its sidebar is a drawer ([#5645](https://github.com/k2b-dev/cloud/issues/5645)) ([dad3ce2](https://github.com/k2b-dev/cloud/commit/dad3ce2a4784dc6b86925120cbb07597368a0938))
* **ui:** every app's browser test fails on a memo made outside an owner ([#5480](https://github.com/k2b-dev/cloud/issues/5480)) ([8db0574](https://github.com/k2b-dev/cloud/commit/8db0574a8af85fb19fd56a170829d6c38a3d162b))
* **ui:** fields in an app's own grid keep their controls on one line ([#5558](https://github.com/k2b-dev/cloud/issues/5558)) ([6539317](https://github.com/k2b-dev/cloud/commit/6539317a5362440e01f990bd6ad04dddec6803ac))
* **ui:** on the phone a record's name takes two lines before it ends in "…" ([#5537](https://github.com/k2b-dev/cloud/issues/5537)) ([17bedf1](https://github.com/k2b-dev/cloud/commit/17bedf1fe54d8a34c3a670912f8ece95f6f7e91f))
* **ui:** section and group head actions with items open their menu ([#5567](https://github.com/k2b-dev/cloud/issues/5567)) ([2cfd269](https://github.com/k2b-dev/cloud/commit/2cfd269c0955e2bccbbb137650e1424606f9386c))
* **ui:** set filters keep a row of their own under a v2 head on every width ([#5593](https://github.com/k2b-dev/cloud/issues/5593)) ([1ea4526](https://github.com/k2b-dev/cloud/commit/1ea4526bd48d079e891afe7f280e13912271e9fe))
* **ui:** the focus of a row that goes away moves to the same deed of its neighbour ([#5538](https://github.com/k2b-dev/cloud/issues/5538)) ([4aca957](https://github.com/k2b-dev/cloud/commit/4aca957b08707182cf43ed34947124e6d65cbf96))
* **ui:** the unsaved bar keeps its count whole on the narrowest phones ([#5510](https://github.com/k2b-dev/cloud/issues/5510)) ([ec1c5c9](https://github.com/k2b-dev/cloud/commit/ec1c5c9b1d93748b86457f9ccef6aae3d317605e))
* **ui:** the WebKit style-cost limit of the shipped v2.css comes from CI's runners ([#5651](https://github.com/k2b-dev/cloud/issues/5651)) ([3dcd000](https://github.com/k2b-dev/cloud/commit/3dcd00089730db8cdeb36523420c9ba11f55f37f))
* **ui:** v1 menus, toolbars and filter chips make no memo outside an owner when pressed or resized ([#5566](https://github.com/k2b-dev/cloud/issues/5566)) ([7cd3882](https://github.com/k2b-dev/cloud/commit/7cd3882806e435f34e9fec8aaed302c4882bd242))
* words typed while a search is on its way stay in the field in Files and Contacts ([#5618](https://github.com/k2b-dev/cloud/issues/5618)) ([1c9b169](https://github.com/k2b-dev/cloud/commit/1c9b1693205fd7995745040a883454811bc20eac))


### Performance Improvements

* **cloud:** stylesheets ship without vendor copies of :is() rules that never apply ([#5648](https://github.com/k2b-dev/cloud/issues/5648)) ([71ca354](https://github.com/k2b-dev/cloud/commit/71ca354a8b1fc6829a71281f74b9283481b650ff))
* **mail:** the composer loads once the mailbox stands and is idle, or when the resting reply is pointed at or focused ([#5647](https://github.com/k2b-dev/cloud/issues/5647)) ([8d27e73](https://github.com/k2b-dev/cloud/commit/8d27e734eeed3c936270987b524e651ae85dc578))
* **ui:** a v2 list lays its page out once as it goes live, so Mail v2 boots faster ([#5629](https://github.com/k2b-dev/cloud/issues/5629)) ([d3e4f76](https://github.com/k2b-dev/cloud/commit/d3e4f76d6533dcc85dea1cd2e53588a6cb226de4))
* **ui:** floating bars name each scope root by its class ([#5646](https://github.com/k2b-dev/cloud/issues/5646)) ([f4d0682](https://github.com/k2b-dev/cloud/commit/f4d068210171e3238f6d4723843fc58245788861))
* **ui:** head rules name each filter bar part and each start in a :has() argument of its own, which WebKit can key ([#5656](https://github.com/k2b-dev/cloud/issues/5656)) ([04e0ec6](https://github.com/k2b-dev/cloud/commit/04e0ec61d7dd62a1393d1b60672d2000b99efe48))
* **ui:** rules that ask whether a row's own lead holds anything name each part it can hold, which WebKit can key ([#5659](https://github.com/k2b-dev/cloud/issues/5659)) ([4c1ab79](https://github.com/k2b-dev/cloud/commit/4c1ab79a5e58c301e228070a7f1add8e6ac0395a))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @k2b/stdlib bumped to 0.39.0

## [0.88.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.87.0...cloud-v0.88.0) (2026-12-04)


### Features

* **ai:** the learning activity pages by cursor, so new runs never shift its pages ([#5397](https://github.com/k2b-dev/cloud/issues/5397)) ([f9a7b95](https://github.com/k2b-dev/cloud/commit/f9a7b952bb0507b7a74c88236028427c27045cdc))
* **apps:** an open host, host group and alert show their record head and let it scroll away ([#5455](https://github.com/k2b-dev/cloud/issues/5455)) ([df619b2](https://github.com/k2b-dev/cloud/commit/df619b2fa6865432e7e39769b7742b3dc4afb384))
* **apps:** record pages let their tall head scroll away and keep its line ([#5430](https://github.com/k2b-dev/cloud/issues/5430)) ([88b9a76](https://github.com/k2b-dev/cloud/commit/88b9a7690f680dc97ef4cec1e99523e0a0a9c129))
* **assistant:** a chat's settings open as a v2 dialog ([#5326](https://github.com/k2b-dev/cloud/issues/5326)) ([f0e63a3](https://github.com/k2b-dev/cloud/commit/f0e63a3e62ef59f32030bb3433568e967fb84c9f))
* **assistant:** a Skill's editor is a view of Gustav's settings, as the approved mockup shows it ([#5391](https://github.com/k2b-dev/cloud/issues/5391)) ([3abb88a](https://github.com/k2b-dev/cloud/commit/3abb88aba6be6391f46119469749286f947fe04e))
* **assistant:** Gustav's settings show Chat, System prompt, Approvals and API access on v2 ([#5336](https://github.com/k2b-dev/cloud/issues/5336)) ([aaccd74](https://github.com/k2b-dev/cloud/commit/aaccd7487f5964e57103f2450dd4272604b5ce12))
* **assistant:** Gustav's side panel uses the v2 frame of the page ([#4322](https://github.com/k2b-dev/cloud/issues/4322)) ([44b6011](https://github.com/k2b-dev/cloud/commit/44b60114a39dafb6e59b7e204f4dda3658f3884e))
* **assistant:** Gustav's Skills tab and learning activity on v2 ([#5361](https://github.com/k2b-dev/cloud/issues/5361)) ([d577368](https://github.com/k2b-dev/cloud/commit/d5773684e3788f7a6d54cff05c5ad15723a3106e))
* **assistant:** recover local calls across client restarts ([#5226](https://github.com/k2b-dev/cloud/issues/5226)) ([dd4e968](https://github.com/k2b-dev/cloud/commit/dd4e96837db5af4890cc4980a813539efe21b1ff))
* **assistant:** the dialogs of a message's actions open as v2 dialogs on Gustav's v2 frames ([#5299](https://github.com/k2b-dev/cloud/issues/5299)) ([f3e33ee](https://github.com/k2b-dev/cloud/commit/f3e33eeea760a22c070e87c8d34f21e7888b5091))
* **chat:** the chat list is virtual and the side panel loads its own island ([#5440](https://github.com/k2b-dev/cloud/issues/5440)) ([9fe4833](https://github.com/k2b-dev/cloud/commit/9fe4833b349913876778f21657842665d6c0e588))
* **chat:** the panel's heads keep one deed, with a compact name and the thread picker beside it ([#5340](https://github.com/k2b-dev/cloud/issues/5340)) ([c10ceb9](https://github.com/k2b-dev/cloud/commit/c10ceb9f3d7395f71c78f3f85372a8476c8fdd3f))
* **chat:** the side panel runs on UI v2 with one head line and the list's tools in its head ([#5308](https://github.com/k2b-dev/cloud/issues/5308)) ([4de387b](https://github.com/k2b-dev/cloud/commit/4de387b90d114e849a7392aa4770388f53aa2bca))
* **cloud:** a dashboard widget is a capability query whose answer is a view ([#4857](https://github.com/k2b-dev/cloud/issues/4857)) ([3e1f74b](https://github.com/k2b-dev/cloud/commit/3e1f74b4c1b25b2b9fe393f04bae3fa683c991f1))
* **cloud:** a Query's answer can name its dashboard tile and add a note ([#5212](https://github.com/k2b-dev/cloud/issues/5212)) ([85ea3ac](https://github.com/k2b-dev/cloud/commit/85ea3ac117588f7f2087abd25034a6a214c17493))
* **cloud:** AI budgets, a model's access and directory access pick people with the v2 picker ([#5259](https://github.com/k2b-dev/cloud/issues/5259)) ([5d27ac8](https://github.com/k2b-dev/cloud/commit/5d27ac84b603c6a4d1ed23eb7e50cf662858a4c6))
* **cloud:** an app's search stands beside its main action at the top of the sidebar, and a signed-out phone keeps it in the menu ([#5460](https://github.com/k2b-dev/cloud/issues/5460)) ([485ca80](https://github.com/k2b-dev/cloud/commit/485ca8054bd62fdbedd09d19dc0eac8a13c559e1))
* **cloud:** capability views draw a day, rows of things, a figure, ticks, states and places ([#4786](https://github.com/k2b-dev/cloud/issues/4786)) ([b1f4cce](https://github.com/k2b-dev/cloud/commit/b1f4ccecde2ae7a3e99a60b1e8b3eeec1c979eac))
* **cloud:** distinguish credential failures in CLI modules ([#5216](https://github.com/k2b-dev/cloud/issues/5216)) ([65ccff4](https://github.com/k2b-dev/cloud/commit/65ccff4f122def4c32299224799cd5d000f0b5f2))
* **cloud:** expose verified request identity ([#5273](https://github.com/k2b-dev/cloud/issues/5273)) ([43f7c00](https://github.com/k2b-dev/cloud/commit/43f7c0061d3b0fc1fcf0746e2496573e996fbb5e))
* **cloud:** run on rsql 1.3.0, which overwrites deleted content ([#5450](https://github.com/k2b-dev/cloud/issues/5450)) ([acf88a5](https://github.com/k2b-dev/cloud/commit/acf88a5204407dc4964ac6cc4186d9dd4b5e8092))
* **cloud:** store Assistant chats under typed principals ([#5278](https://github.com/k2b-dev/cloud/issues/5278)) ([92f128b](https://github.com/k2b-dev/cloud/commit/92f128bbf37036009c4cc49903b4506968af0e24))
* **cloud:** stream imports into application-owned databases ([#5371](https://github.com/k2b-dev/cloud/issues/5371)) ([d824b1a](https://github.com/k2b-dev/cloud/commit/d824b1aaf504e7b2abfd1340253134b977f1128b))
* **core:** assign administrator authority to account sources ([#5306](https://github.com/k2b-dev/cloud/issues/5306)) ([4bd10a3](https://github.com/k2b-dev/cloud/commit/4bd10a330fc73cb95dc65c8b8fc4844e660de6fc))
* **core:** manage people and groups in Core administration ([#5331](https://github.com/k2b-dev/cloud/issues/5331)) ([e356df0](https://github.com/k2b-dev/cloud/commit/e356df04cf5758bf7f69a878f04d36787c006de1))
* **core:** prepare accounts for independent identity sources ([#5217](https://github.com/k2b-dev/cloud/issues/5217)) ([318ba76](https://github.com/k2b-dev/cloud/commit/318ba7619ce5db196b3af8f2c16a113811e62fbf))
* **editor:** a Markdown field reads formatted and loads its editor only to edit ([#5392](https://github.com/k2b-dev/cloud/issues/5392)) ([3a194bc](https://github.com/k2b-dev/cloud/commit/3a194bcb2a52f7fac19ae6249d0dd74cecededf2))
* **filesv2:** Files starts on "Zuletzt", a UI v2 page with favorites, opened files and what others changed ([#5298](https://github.com/k2b-dev/cloud/issues/5298)) ([abc22c5](https://github.com/k2b-dev/cloud/commit/abc22c50ea44ec3d865a00f1cbe7c3099531f902))
* **filesv2:** folder listings and searches can say who changed an entry and its own links ([#5349](https://github.com/k2b-dev/cloud/issues/5349)) ([a8c22af](https://github.com/k2b-dev/cloud/commit/a8c22af25cea71b16911a74105b21daeff582189))
* **filesv2:** the trash and the shares are pages of their own on UI v2, and "Zuletzt" says what was downloaded ([#5322](https://github.com/k2b-dev/cloud/issues/5322)) ([990c25e](https://github.com/k2b-dev/cloud/commit/990c25e717d2389dca0a4958b394fc0be16816a1))
* **gateway-ops:** the platform health tile is a capability query whose answer is a view ([#5344](https://github.com/k2b-dev/cloud/issues/5344)) ([0c1497b](https://github.com/k2b-dev/cloud/commit/0c1497bb89cb0774614e0a5e3cff322a20522bd6))
* **gateway:** prevent silent upstream request replay ([#5187](https://github.com/k2b-dev/cloud/issues/5187)) ([ee44b20](https://github.com/k2b-dev/cloud/commit/ee44b20d698b09739dbe2e8cb49a0a2d6febd8a4))
* **grids:** a v2 record is finalised at the number its dialog shows, then locked and corrected by a reversal ([#5433](https://github.com/k2b-dev/cloud/issues/5433)) ([5e78cd0](https://github.com/k2b-dev/cloud/commit/5e78cd07e9c7380bf9ad3038956fec0f33e832f0))
* **grids:** a v2 record's history reads back from the newest with a before cursor ([#5448](https://github.com/k2b-dev/cloud/issues/5448)) ([82e11c0](https://github.com/k2b-dev/cloud/commit/82e11c07a87be04b7280224fc8eaa001e8c0bae0))
* **grids:** a v2 record's whole history opens from "Alle N", newest first, loading as it scrolls ([#5463](https://github.com/k2b-dev/cloud/issues/5463)) ([ffac0c2](https://github.com/k2b-dev/cloud/commit/ffac0c25d68897ea60bb27b6047b98835753ebd3))
* **grids:** a v2 table's checks and finalising are set in its configuration tab "Regeln" ([#5449](https://github.com/k2b-dev/cloud/issues/5449)) ([9db18b1](https://github.com/k2b-dev/cloud/commit/9db18b10801fa21267fdd81a08810c198c42c0f2))
* **grids:** a v2 table's state names both sides of a reversal ([#5478](https://github.com/k2b-dev/cloud/issues/5478)) ([a8446f5](https://github.com/k2b-dev/cloud/commit/a8446f58ab5120bd62631f13d712823ac9bf26e9))
* **grids:** an unconfirmed form send survives a reload ([#5204](https://github.com/k2b-dev/cloud/issues/5204)) ([94196e7](https://github.com/k2b-dev/cloud/commit/94196e7f0136aa16d447f97319a3906fb1d84585))
* **grids:** configure v2 table rules against stored records ([#5416](https://github.com/k2b-dev/cloud/issues/5416)) ([b4f056e](https://github.com/k2b-dev/cloud/commit/b4f056ea9128df767cdd6fd898c6c1cff4cbf1cd))
* **grids:** finalize v2 records with revision and number checks ([#5369](https://github.com/k2b-dev/cloud/issues/5369)) ([7137694](https://github.com/k2b-dev/cloud/commit/7137694f42a56dc5e850d566c9d7b29de5a1d469))
* **grids:** keep attachments inside their base through finalisation and restore ([#5439](https://github.com/k2b-dev/cloud/issues/5439)) ([f1c22eb](https://github.com/k2b-dev/cloud/commit/f1c22eb1e0b418dfd2933c6f14d50577ee753a1f))
* **grids:** preserve table identity across recreation and restore ([#5483](https://github.com/k2b-dev/cloud/issues/5483)) ([1b6ab24](https://github.com/k2b-dev/cloud/commit/1b6ab24b38a8a8b9be272da5e7134d78f634521d))
* **grids:** public forms, thank-you and dead links stand on the visitor wash with a receipt of what was sent ([#5094](https://github.com/k2b-dev/cloud/issues/5094)) ([dc959b3](https://github.com/k2b-dev/cloud/commit/dc959b3305acf2e8f6cabe36d1df21c3650a7872))
* **grids:** reclaim abandoned uploads and unused base attachments ([#5459](https://github.com/k2b-dev/cloud/issues/5459)) ([13c84bd](https://github.com/k2b-dev/cloud/commit/13c84bd223ddb99eae430ab8bfc7f008c1fc86bd))
* **grids:** recover deleted drafts and bases from trash ([#5462](https://github.com/k2b-dev/cloud/issues/5462)) ([f8a0c0c](https://github.com/k2b-dev/cloud/commit/f8a0c0c5d5ae5f80d5e506cf4df2a9a06bf5fdb2))
* **grids:** store retention policies and preservation holds by table incarnation ([#5516](https://github.com/k2b-dev/cloud/issues/5516)) ([a9c998d](https://github.com/k2b-dev/cloud/commit/a9c998d1b00fa33b62c4307dc37d58472d22ac41))
* **grids:** stream and fairly schedule durable transfers ([#5442](https://github.com/k2b-dev/cloud/issues/5442)) ([fb25b4c](https://github.com/k2b-dev/cloud/commit/fb25b4cc1c5c7f4339cb098c9f1d2e0921644f0f))
* **grids:** v2 records can be read, written and finalised from the CLI and through capabilities ([#5474](https://github.com/k2b-dev/cloud/issues/5474)) ([0ba1a0a](https://github.com/k2b-dev/cloud/commit/0ba1a0afe650651eb3b825658b5a979a69fd7d1f))
* **grids:** v2 records keep files in their base, uploaded and downloaded through the record ([#5458](https://github.com/k2b-dev/cloud/issues/5458)) ([28bff21](https://github.com/k2b-dev/cloud/commit/28bff21511ad44a813a876db901fe8a7aa758f49))
* **grids:** v2 table and record pages read and write real records ([#5386](https://github.com/k2b-dev/cloud/issues/5386)) ([8140a09](https://github.com/k2b-dev/cloud/commit/8140a090a45a1404ac17ceaf8bad0d1d9804b052))
* **grids:** v2 tables are set up on a computer, records lose their arrows, and tables list by ID with the v2 boxes ([#5413](https://github.com/k2b-dev/cloud/issues/5413)) ([d41ac3c](https://github.com/k2b-dev/cloud/commit/d41ac3c1570389d09aad37dc5a7b181ac9e974be))
* Mail and Spaces show their spot illustration in empty, failed and first-start places ([#5394](https://github.com/k2b-dev/cloud/issues/5394)) ([837dcdd](https://github.com/k2b-dev/cloud/commit/837dcdd832fa167ceccf4afbb21eb3dee52e4a86))
* **mail:** a conversation's More lays its parts side by side under their headings ([#5446](https://github.com/k2b-dev/cloud/issues/5446)) ([b2cde6d](https://github.com/k2b-dev/cloud/commit/b2cde6d9f3168922aa81a33d6bc38c4a1d9e318c))
* **mail:** a mail whose text is only in its HTML alternative shows its text, and a failed text can be retried ([#5359](https://github.com/k2b-dev/cloud/issues/5359)) ([864bff0](https://github.com/k2b-dev/cloud/commit/864bff0dd7cf3702f28f9b74988225700a2bc5b2))
* **mail:** Events show the mailbox's feed by day, with its filters, on UI v2 ([#4597](https://github.com/k2b-dev/cloud/issues/4597)) ([8a4be53](https://github.com/k2b-dev/cloud/commit/8a4be535b653ea0ca04b90eaa51e23166e00c708))
* **mail:** hydrate JMAP messages without merging identities ([#3907](https://github.com/k2b-dev/cloud/issues/3907)) ([2e5a991](https://github.com/k2b-dev/cloud/commit/2e5a9910e69f5b9c89c8c4a3bf0d4bf95e898127))
* **mail:** Kurz gesagt is a flat band in Gustav's plum across the reader ([#5424](https://github.com/k2b-dev/cloud/issues/5424)) ([8c052a3](https://github.com/k2b-dev/cloud/commit/8c052a3946320ba7d050c1706ea59cc0f415a86f))
* **mail:** Mail administration runs on UI v2 ([#4324](https://github.com/k2b-dev/cloud/issues/4324)) ([4363c69](https://github.com/k2b-dev/cloud/commit/4363c6945ffc89c3ba9a2b69371404744b9946ac))
* **mail:** run JMAP sync as an account job ([#3927](https://github.com/k2b-dev/cloud/issues/3927)) ([431e404](https://github.com/k2b-dev/cloud/commit/431e4049afb37311eb2598a1a1a3c8b1f5d47da6))
* **mail:** the reply in a conversation opens large from its head ([#5350](https://github.com/k2b-dev/cloud/issues/5350)) ([a7c3e5c](https://github.com/k2b-dev/cloud/commit/a7c3e5c7c0149184a7811fc2d09e006a94e2ad69))
* **mail:** the reply is a band across the reader that grows with its text ([#5395](https://github.com/k2b-dev/cloud/issues/5395)) ([5f5b41a](https://github.com/k2b-dev/cloud/commit/5f5b41ab7b6c338725d2adb4c10e651db040d235))
* **mail:** the v2 reader asks in v2 dialogs, and a mailbox without a sender says so in the reply's place ([#4213](https://github.com/k2b-dev/cloud/issues/4213)) ([cbfe991](https://github.com/k2b-dev/cloud/commit/cbfe99199392abca50917f6217b3a9dd9d1a59e0))
* **notebooks:** a note's details follow its outline, with comments and an index below ([#4898](https://github.com/k2b-dev/cloud/issues/4898)) ([d29ccbf](https://github.com/k2b-dev/cloud/commit/d29ccbfd6776d3b64d63f7267fddc4d401f62197))
* **notebooks:** attaching, dropping, the text style and a device's save failure use v2 building blocks ([#5485](https://github.com/k2b-dev/cloud/issues/5485)) ([c229f39](https://github.com/k2b-dev/cloud/commit/c229f39540bd58f85aa8fdc331ef3917c7da82b7))
* **notebooks:** Book runs on UI v2 ([#4258](https://github.com/k2b-dev/cloud/issues/4258)) ([00b7979](https://github.com/k2b-dev/cloud/commit/00b79790b709aa9ec099c1f1c058d7c20d1d3f08))
* **notebooks:** save as template and the note PDF open as v2 dialogs ([#5272](https://github.com/k2b-dev/cloud/issues/5272)) ([00f6d5f](https://github.com/k2b-dev/cloud/commit/00f6d5f599dcec3738d34c664d8f8b36d5030394))
* **notebooks:** the margin comments and their sheet use v2 controls ([#5267](https://github.com/k2b-dev/cloud/issues/5267)) ([4ae1459](https://github.com/k2b-dev/cloud/commit/4ae1459a477780fcd60611848100f6f0434e999b))
* **notebooks:** the note editor's comments button, attach dialog, template offer and notices use v2 ([#5280](https://github.com/k2b-dev/cloud/issues/5280)) ([ff105a3](https://github.com/k2b-dev/cloud/commit/ff105a3e3fc8e432cdc3897406d25717e0c628fa))
* **notebooks:** the recent notes tile is a capability query whose answer is a view ([#5203](https://github.com/k2b-dev/cloud/issues/5203)) ([b4a17e3](https://github.com/k2b-dev/cloud/commit/b4a17e3970e03eab8bd01a68c4a54ddd7574b91e))
* **spaces:** a column's plus lays New and the templates side by side ([#5447](https://github.com/k2b-dev/cloud/issues/5447)) ([bf31aac](https://github.com/k2b-dev/cloud/commit/bf31aacf6ede9ce2c3b2df5d65c5b898f3cc3f40))
* **spaces:** the today tile is a capability query whose answer is a view ([#5304](https://github.com/k2b-dev/cloud/issues/5304)) ([4253a9f](https://github.com/k2b-dev/cloud/commit/4253a9f09551c430d47bd4e465f9b7a0a6792ca0))
* **speedtest:** the speed test is drawn as its approved mockup ([#5263](https://github.com/k2b-dev/cloud/issues/5263)) ([bd36a7d](https://github.com/k2b-dev/cloud/commit/bd36a7d0f24a47cbce0d5daa1064050b496409a7))
* **stdlib:** a failed call can be repeated exactly, and a bound button's Retry does ([#5201](https://github.com/k2b-dev/cloud/issues/5201)) ([a2bb44a](https://github.com/k2b-dev/cloud/commit/a2bb44a383f5deb3225b29021c14026a28a2c15a))
* **stdlib:** a mutation can end with its component, and mutation.keyed gives each row its own ([#5260](https://github.com/k2b-dev/cloud/issues/5260)) ([f8a18d0](https://github.com/k2b-dev/cloud/commit/f8a18d0c88d6c69e41bb8b427c4cee260c5523c0))
* **sync:** recover scheduler cleanup failures with Sync 7.2.0 ([#5179](https://github.com/k2b-dev/cloud/issues/5179)) ([338fd85](https://github.com/k2b-dev/cloud/commit/338fd85d2812a8b37f88f12a58aa93a838554d13))
* **sync:** renewed registrations stay visible on Sync 7.3, and invalid schedules show up instead of hiding ([#5377](https://github.com/k2b-dev/cloud/issues/5377)) ([4b01d68](https://github.com/k2b-dev/cloud/commit/4b01d681df3910ee7270f2e3d5baf59d83d38590))
* **tools:** the speed test and the webhook tester run on UI v2 ([#4235](https://github.com/k2b-dev/cloud/issues/4235)) ([af8c3fe](https://github.com/k2b-dev/cloud/commit/af8c3fe5c548bc2cc604d8e5a85a57944e64b1ac))
* **ui:** a cell can show that it is the current view and carry a count beside its link ([#5142](https://github.com/k2b-dev/cloud/issues/5142)) ([c1ad799](https://github.com/k2b-dev/cloud/commit/c1ad799e812fef7a270d8deb4e073ac8d69b1147))
* **ui:** a dialog hands the focus to its first field once content that loads after opening is there ([#5372](https://github.com/k2b-dev/cloud/issues/5372)) ([593c909](https://github.com/k2b-dev/cloud/commit/593c909f2b782e9543b0e02084cbb1b18d663ff5))
* **ui:** a FileDrop chooses through the app's own chooser ([#5435](https://github.com/k2b-dev/cloud/issues/5435)) ([12b9070](https://github.com/k2b-dev/cloud/commit/12b9070e31917e756887c5b54a85ad8357e23cbf))
* **ui:** a FilterBar with nothing to filter keeps its place in the head ([#5443](https://github.com/k2b-dev/cloud/issues/5443)) ([6d36336](https://github.com/k2b-dev/cloud/commit/6d36336cca10ba23882526ea642b4f16eed2efe0))
* **ui:** a late step shows its warning and its reason ([#5164](https://github.com/k2b-dev/cloud/issues/5164)) ([946b2cb](https://github.com/k2b-dev/cloud/commit/946b2cbbd001d9d85812527f0b29bd0919e78d5e))
* **ui:** a list row can be marked as not selectable, with a reason ([#5178](https://github.com/k2b-dev/cloud/issues/5178)) ([5410660](https://github.com/k2b-dev/cloud/commit/5410660b9fad69628a8a5e1b50495aab57f0844e))
* **ui:** a menu can lay its sections in columns, in the approved look ([#5406](https://github.com/k2b-dev/cloud/issues/5406)) ([8b8b8d8](https://github.com/k2b-dev/cloud/commit/8b8b8d8c201c750f46a9fda3f0447a75edeae732))
* **ui:** a menu that leaves the focus in the editor, also on a phone ([#5401](https://github.com/k2b-dev/cloud/issues/5401)) ([bd5f7ac](https://github.com/k2b-dev/cloud/commit/bd5f7acd9d38d13a2839b382da4a762906eb9b41))
* **ui:** a notice holds up to four deeds on a line under its words ([#5396](https://github.com/k2b-dev/cloud/issues/5396)) ([e66518b](https://github.com/k2b-dev/cloud/commit/e66518b9ff72cbca75ee1edca554f7cf3fe5bda0))
* **ui:** a pane or a deed can be for a wide screen only; Grids' settings use it ([#5469](https://github.com/k2b-dev/cloud/issues/5469)) ([58c9c2a](https://github.com/k2b-dev/cloud/commit/58c9c2a35bf38368d579db30dbee2525e0e09005))
* **ui:** a place to drop or pick files, and the whole page as one, in v2 ([#5383](https://github.com/k2b-dev/cloud/issues/5383)) ([ff38f3e](https://github.com/k2b-dev/cloud/commit/ff38f3e27322a4ff6e1f0e74a93acaefce08ee27))
* **ui:** a ProgressTray for work that runs on, and a page's drop target takes whole folders ([#5467](https://github.com/k2b-dev/cloud/issues/5467)) ([b80471e](https://github.com/k2b-dev/cloud/commit/b80471e230a24f4e70accd26f30fa6a9b46b0bb9))
* **ui:** a record head can stand compact with a switcher and an unread dot ([#5325](https://github.com/k2b-dev/cloud/issues/5325)) ([b2a34ed](https://github.com/k2b-dev/cloud/commit/b2a34edf3b5a24cc303edd6aa331ebd7bd665aa3))
* **ui:** a record's head scrolls away and leaves its line (Pane headScrolls) ([#5379](https://github.com/k2b-dev/cloud/issues/5379)) ([5a5cb46](https://github.com/k2b-dev/cloud/commit/5a5cb467a8f033c898d6e3ce979a23483528dc1b))
* **ui:** a row's action keeps its own column beside its time and in three-line rows ([#5148](https://github.com/k2b-dev/cloud/issues/5148)) ([7b30da6](https://github.com/k2b-dev/cloud/commit/7b30da6cd18de2bbd906af0f39e352d8c9ab2090))
* **ui:** a section's head searches its rows in place, without moving them ([#5367](https://github.com/k2b-dev/cloud/issues/5367)) ([fb43459](https://github.com/k2b-dev/cloud/commit/fb43459e76b75e4d02ee89f582950dc2337a585d))
* **ui:** a stage-size dialog with a status row and a draggable end seam ([#5270](https://github.com/k2b-dev/cloud/issues/5270)) ([7a9ef7b](https://github.com/k2b-dev/cloud/commit/7a9ef7b3b4df6eea608aa116819a821a830949aa))
* **ui:** a sticky drawing's part can take the room its pane's column shows ([#5457](https://github.com/k2b-dev/cloud/issues/5457)) ([cacacf8](https://github.com/k2b-dev/cloud/commit/cacacf851fa919203784487aff8f71836d5b34c2))
* **ui:** a v2 confirm question before a destroying deed has a red agreeing button ([#5285](https://github.com/k2b-dev/cloud/issues/5285)) ([b3b55c3](https://github.com/k2b-dev/cloud/commit/b3b55c35941c30cc19db933a345c61eeefe87f1c))
* **ui:** a v2 menu named by a value keeps the width of its longest value and can say what it names ([#5453](https://github.com/k2b-dev/cloud/issues/5453)) ([f5621d4](https://github.com/k2b-dev/cloud/commit/f5621d4b1096154552c225cc10026e52a1981208))
* **ui:** a v2 pane can stand narrower in a narrow split until its grip moves it ([#5251](https://github.com/k2b-dev/cloud/issues/5251)) ([b45af8e](https://github.com/k2b-dev/cloud/commit/b45af8e35a38d58b1bb4d55aad87c30c3facc91b))
* **ui:** a v2 selection bar for what is chosen in a list ([#5282](https://github.com/k2b-dev/cloud/issues/5282)) ([63ed67b](https://github.com/k2b-dev/cloud/commit/63ed67b6f0b307df53d97fd77a487944ce84c381))
* **ui:** a virtual list's rows can stay by their key, and its place lives under its restoreKey ([#5404](https://github.com/k2b-dev/cloud/issues/5404)) ([2049900](https://github.com/k2b-dev/cloud/commit/2049900a1f9d7f7ea797eddec5866faa69eee986))
* **ui:** a workspace outside a shell has its own phone navigation ([#5158](https://github.com/k2b-dev/cloud/issues/5158)) ([a0d7612](https://github.com/k2b-dev/cloud/commit/a0d76121ae2c05184275b55315b06d0e36182b68))
* **ui:** an action can show that it is running ([#5185](https://github.com/k2b-dev/cloud/issues/5185)) ([3512969](https://github.com/k2b-dev/cloud/commit/3512969fec6e7ca6e1aeaee52ea10164c3f7ed9d))
* **ui:** an app's floating toolbar wears the floating bars' look, and the Notebooks pill and its stopped-sync bar do ([#5337](https://github.com/k2b-dev/cloud/issues/5337)) ([452c000](https://github.com/k2b-dev/cloud/commit/452c000f433503b2b82ad432b10d7b57ee8a6d02))
* **ui:** an avatar can say how many lines it leads where no v2 place sizes it; Grids' phone table uses it ([#5470](https://github.com/k2b-dev/cloud/issues/5470)) ([423bc65](https://github.com/k2b-dev/cloud/commit/423bc65893c7ae0d8f03182067b96912f7535640))
* **ui:** an Onest and Geist Mono font preset beside Plex ([#5181](https://github.com/k2b-dev/cloud/issues/5181)) ([5785cde](https://github.com/k2b-dev/cloud/commit/5785cded6c6c20eb890f22479d807ccba7ba831e))
* **ui:** Code shows a command, a line of code or a terminal with its copy button; the speedtest uses it ([#5384](https://github.com/k2b-dev/cloud/issues/5384)) ([f7c94f0](https://github.com/k2b-dev/cloud/commit/f7c94f0e51d90af5c4efe96294cd26bbc9d96427))
* **ui:** on the phone a head that scrolls away goes whole, its way back carries its deeds, and what the phone does without drops away ([#5418](https://github.com/k2b-dev/cloud/issues/5418)) ([718293d](https://github.com/k2b-dev/cloud/commit/718293df3034fe4b3c79d4bb71fe8aef519c4d0a))
* **ui:** Onest and Geist Mono are the fonts of @k2b/ui and Cloud ([#5225](https://github.com/k2b-dev/cloud/issues/5225)) ([1aff6a5](https://github.com/k2b-dev/cloud/commit/1aff6a53561fcb34286d2573a47a29312453990d))
* **ui:** spot illustrations for empty, failed and first-start main pages ([#5368](https://github.com/k2b-dev/cloud/issues/5368)) ([2244a1e](https://github.com/k2b-dev/cloud/commit/2244a1e21901e330b047a48d7adb921e4ba7fe57))
* **ui:** the chat history reads quieter ([#5288](https://github.com/k2b-dev/cloud/issues/5288)) ([900ab87](https://github.com/k2b-dev/cloud/commit/900ab87ef3dccba7750132839bd795ad079220fb))
* **ui:** the conversation composer has one key ([#5292](https://github.com/k2b-dev/cloud/issues/5292)) ([fe9dddf](https://github.com/k2b-dev/cloud/commit/fe9dddfd5603c53b6ccfe3cd6405070ef2597f62))
* **ui:** the k2b-ui skill has a recipe for rows of several fields ([#5207](https://github.com/k2b-dev/cloud/issues/5207)) ([0a7946d](https://github.com/k2b-dev/cloud/commit/0a7946d15d83bef1c8b6bb4b07ce6f26d6db0286))
* **ui:** the number of a figure, a status row and a tile can lead to what it counts ([#5162](https://github.com/k2b-dev/cloud/issues/5162)) ([31b8e96](https://github.com/k2b-dev/cloud/commit/31b8e96412e2e3d2daae4b01826e3f86c44b9679))
* **ui:** the sum of a v2 calculation stands under one line, the only line the layout allows inside it ([#5268](https://github.com/k2b-dev/cloud/issues/5268)) ([48e3177](https://github.com/k2b-dev/cloud/commit/48e31770f1ed631f42bec34387b05ac8b744f99f))
* **ui:** the v2 sidebar is compact, and narrows to a rail of symbols where its app opts in ([#5104](https://github.com/k2b-dev/cloud/issues/5104)) ([f78ee01](https://github.com/k2b-dev/cloud/commit/f78ee01b8d86121be0c4e21740db66ad842504fd))
* **ui:** the viewer's floating controls wear the floating bars' look on a v2 page ([#5358](https://github.com/k2b-dev/cloud/issues/5358)) ([410acff](https://github.com/k2b-dev/cloud/commit/410acffd2541dc6320153d76891dcbedd6f12788))
* **ui:** v2 exports the phone signal, so apps stop copying the 768 px query ([#5484](https://github.com/k2b-dev/cloud/issues/5484)) ([88231ea](https://github.com/k2b-dev/cloud/commit/88231eabd877cb4b3c6bfa8ce737aa92c69268c9))
* **ui:** v2 lists and tables load endlessly and render only the rows in view ([#5075](https://github.com/k2b-dev/cloud/issues/5075)) ([c618ee7](https://github.com/k2b-dev/cloud/commit/c618ee7d892241fe77c385814f5bf58bd9782e5b))
* **ui:** v2 record heads carry a note, and v2 lists and record heads read correctly for assistive technology ([#5250](https://github.com/k2b-dev/cloud/issues/5250)) ([dc0fa9f](https://github.com/k2b-dev/cloud/commit/dc0fa9f25f67db3eac112f694d184dbe72e4a7b3))
* **venue:** the venue tile is a capability query whose answer is a view ([#5297](https://github.com/k2b-dev/cloud/issues/5297)) ([02ae3d0](https://github.com/k2b-dev/cloud/commit/02ae3d022ec598c938150d98284a63945685d994))
* **weather:** the weather tile is a capability query whose answer is a view ([#5296](https://github.com/k2b-dev/cloud/issues/5296)) ([3578ea6](https://github.com/k2b-dev/cloud/commit/3578ea643545d4fe49d796d2c3c3e7f04cece1a4))


### Bug Fixes

* **ai:** bound live membership updates by reachable groups ([#5231](https://github.com/k2b-dev/cloud/issues/5231)) ([83549e2](https://github.com/k2b-dev/cloud/commit/83549e2295b2309f132027bf65f4e634a94a63d2))
* **assistant:** preserve concurrent local appends ([#5218](https://github.com/k2b-dev/cloud/issues/5218)) ([cd250ae](https://github.com/k2b-dev/cloud/commit/cd250ae78b206e8a6bb99dca126e1f88c34eca2d))
* **assistant:** publish complete downloads without overwriting local edits ([#5213](https://github.com/k2b-dev/cloud/issues/5213)) ([6b83339](https://github.com/k2b-dev/cloud/commit/6b83339a8962ac108d23a5fb1fcbf27ad89ec3e5))
* **chat:** choosing a thread in the v2 picker opens it ([#5315](https://github.com/k2b-dev/cloud/issues/5315)) ([8f090a3](https://github.com/k2b-dev/cloud/commit/8f090a3f32c5585909a9ddf703fc0a052d0d094e))
* **chat:** the panel never takes the focus from the host page ([#5342](https://github.com/k2b-dev/cloud/issues/5342)) ([fb45d40](https://github.com/k2b-dev/cloud/commit/fb45d4084eb7709c0507b7d6217e179425f1766a))
* **checks:** integration discovery also catches partial test paths, and the NATS inventory test follows the real cluster ([#5422](https://github.com/k2b-dev/cloud/issues/5422)) ([b2656c7](https://github.com/k2b-dev/cloud/commit/b2656c7e008c62f4059447dba2c2060175347e23))
* **ci:** bound image and packed consumer installs ([#5195](https://github.com/k2b-dev/cloud/issues/5195)) ([5c87bb1](https://github.com/k2b-dev/cloud/commit/5c87bb151fdb25055abb4fd33be229eb8780617e))
* **ci:** integration shards plan by measured times, and an unmeasured suite at the slow end ([#5468](https://github.com/k2b-dev/cloud/issues/5468)) ([ed521d0](https://github.com/k2b-dev/cloud/commit/ed521d096193ef40461e185544308aba6bfaba31))
* **ci:** name unit suites above the planning cap without failing them ([#5186](https://github.com/k2b-dev/cloud/issues/5186)) ([8847c60](https://github.com/k2b-dev/cloud/commit/8847c605843fc6f4222071c9137489d98caaefa7))
* **ci:** shard Filesv2 integration tests by file ([#5242](https://github.com/k2b-dev/cloud/issues/5242)) ([c69ac22](https://github.com/k2b-dev/cloud/commit/c69ac22ed37f632e89c21faf220458fafb015463))
* **ci:** spaces runs in two parts, and accounts and spaces carry measured weights ([#5159](https://github.com/k2b-dev/cloud/issues/5159)) ([4c95dd8](https://github.com/k2b-dev/cloud/commit/4c95dd8e27cdc5574a1874ef05fdbbaba87ad8d8))
* **ci:** split Core unit tests below the suite cap ([#5511](https://github.com/k2b-dev/cloud/issues/5511)) ([a2e7f8e](https://github.com/k2b-dev/cloud/commit/a2e7f8e880e4481fc1baf2e18827a6ddbda51187))
* **ci:** split Notebooks rest using measured file times ([#5169](https://github.com/k2b-dev/cloud/issues/5169)) ([f715a66](https://github.com/k2b-dev/cloud/commit/f715a66196a916e50fe8bf0723b3d95b2a8d65c7))
* **ci:** split the grown UI v2 unit suite within its shard budget ([#5509](https://github.com/k2b-dev/cloud/issues/5509)) ([578cd76](https://github.com/k2b-dev/cloud/commit/578cd760d2ada52f5dfe79ac4b930a6423211170))
* **ci:** split the measured virtual-list workload from UI v2 ([#5188](https://github.com/k2b-dev/cloud/issues/5188)) ([f2ff690](https://github.com/k2b-dev/cloud/commit/f2ff6905d78b3033488f3bbecb65c4f2e1561fb2))
* **ci:** the ui v2 suite runs in two parts with measured weights ([#5152](https://github.com/k2b-dev/cloud/issues/5152)) ([13335f9](https://github.com/k2b-dev/cloud/commit/13335f9cef1a2c03840b7d4c001dc0e3e801da89))
* **cloud:** a GET request reads the AI configuration once, however many parts ask ([#4484](https://github.com/k2b-dev/cloud/issues/4484)) ([8d22ff4](https://github.com/k2b-dev/cloud/commit/8d22ff4a0f6b1af2c5940c0469463a0afc638951))
* **cloud:** close sockets promptly on terminal document errors ([#5327](https://github.com/k2b-dev/cloud/issues/5327)) ([7ce849d](https://github.com/k2b-dev/cloud/commit/7ce849dd47bd548cfaa654b63757cc267405effc))
* **cloud:** give launcher browser scenarios independent deadlines ([#5512](https://github.com/k2b-dev/cloud/issues/5512)) ([5c2af03](https://github.com/k2b-dev/cloud/commit/5c2af0311da89532e0938743a41a03f70e46d202))
* **cloud:** initialize unit fixtures without test infrastructure ([#5139](https://github.com/k2b-dev/cloud/issues/5139)) ([6963a73](https://github.com/k2b-dev/cloud/commit/6963a73f90ae3e3d9e3b32a2b725b806bae71126))
* **cloud:** limit the sign-in links an administrator sends ([#5318](https://github.com/k2b-dev/cloud/issues/5318)) ([ba8da07](https://github.com/k2b-dev/cloud/commit/ba8da07fc3b911533f3b7dbf1cfccd8f83393f10))
* **cloud:** prepare shared text mutexes during readiness ([#5441](https://github.com/k2b-dev/cloud/issues/5441)) ([347ccf6](https://github.com/k2b-dev/cloud/commit/347ccf6c29000f96d5bf73c71d0d30faafadf7fa))
* **cloud:** reuse checker compiler preparation before bundling ([#5284](https://github.com/k2b-dev/cloud/issues/5284)) ([5475d5d](https://github.com/k2b-dev/cloud/commit/5475d5d99ce089f8f8ba8e51fe7e4ce56a7a7cad))
* **cloud:** the access dialog shows how to add a person, group or agent ([#5271](https://github.com/k2b-dev/cloud/issues/5271)) ([bbda859](https://github.com/k2b-dev/cloud/commit/bbda859ff4fefb8cb02f4f72e229d7dc0b9cd861))
* **core:** a Code frame that answers before its first load keeps its document ([#5407](https://github.com/k2b-dev/cloud/issues/5407)) ([a71455b](https://github.com/k2b-dev/cloud/commit/a71455b7216599702bd3259b580e4c8e30dfdbe3))
* **core:** credential methods follow the reserved account policy ([#5341](https://github.com/k2b-dev/cloud/issues/5341)) ([de769e6](https://github.com/k2b-dev/cloud/commit/de769e65cd9fd66572659cefcae4b98e67bb345e))
* **core:** emergency admin sign-in and expiry follow its reserved policy ([#5335](https://github.com/k2b-dev/cloud/issues/5335)) ([0d11c04](https://github.com/k2b-dev/cloud/commit/0d11c048eade3df41b1d51a495eef09622713056))
* **core:** honor FreeIPA group mutation results ([#5224](https://github.com/k2b-dev/cloud/issues/5224)) ([c3b4a3f](https://github.com/k2b-dev/cloud/commit/c3b4a3f1ff22045d42d23cf3d131031da820772f))
* **core:** personal access follows the reserved account policy ([#5355](https://github.com/k2b-dev/cloud/issues/5355)) ([3486e90](https://github.com/k2b-dev/cloud/commit/3486e906621a82dee9351fa54f33eac937ef77e7))
* **core:** prevent concurrent group nesting cycles ([#5219](https://github.com/k2b-dev/cloud/issues/5219)) ([602fce9](https://github.com/k2b-dev/cloud/commit/602fce9b6006100c17378a5de269a062be2772d1))
* **core:** read FreeIPA account projections consistently ([#5220](https://github.com/k2b-dev/cloud/issues/5220)) ([2fed560](https://github.com/k2b-dev/cloud/commit/2fed56057521b5bc2a8300460ba38738aeffeb2b))
* **core:** status, documents and quiet signs stand out from the visitor wash ([#5177](https://github.com/k2b-dev/cloud/issues/5177)) ([e5c8883](https://github.com/k2b-dev/cloud/commit/e5c8883e663450dcafb431e4d1bbd8110576fffa))
* **core:** v2 screens load from the server's data and save through stdlib query and mutation ([#5105](https://github.com/k2b-dev/cloud/issues/5105)) ([edfc666](https://github.com/k2b-dev/cloud/commit/edfc66659387ab44105b49fb5a91a4c074f3e65f))
* **core:** wait for appended people before scrolling to the last account ([#5481](https://github.com/k2b-dev/cloud/issues/5481)) ([218698d](https://github.com/k2b-dev/cloud/commit/218698d2e4aab1a5cdc2d64676a375f20d25e5ef))
* **core:** wait for the AI filter reset document ([#5172](https://github.com/k2b-dev/cloud/issues/5172)) ([4cc4403](https://github.com/k2b-dev/cloud/commit/4cc440356a3390e201dca6b79faa462ce86de600))
* **filesv2:** an entry a person cannot read answers as a missing one, and listing cursors are sealed ([#5399](https://github.com/k2b-dev/cloud/issues/5399)) ([9cc852d](https://github.com/k2b-dev/cloud/commit/9cc852d149339dd84dd26cb1d5ac765e0d7462ea))
* **filesv2:** folder listings on FreeIPA storages leave out entries the person cannot read ([#5374](https://github.com/k2b-dev/cloud/issues/5374)) ([c711db3](https://github.com/k2b-dev/cloud/commit/c711db3aec958113501cbfe9e4180023f7b3a8bd))
* **filesv2:** provision operation locks before serving requests ([#5437](https://github.com/k2b-dev/cloud/issues/5437)) ([56bc90d](https://github.com/k2b-dev/cloud/commit/56bc90df6f7160b1b7d1074094e396fb7b4d04ba))
* **filesv2:** v2 screens load from the server's data and save through stdlib query and mutation ([#5111](https://github.com/k2b-dev/cloud/issues/5111)) ([526d366](https://github.com/k2b-dev/cloud/commit/526d3661c6639474ffa79d6461dd82722b42a63b))
* **gateway-ops:** every Gateway Ops integration file runs in CI, found by the shared runner ([#5402](https://github.com/k2b-dev/cloud/issues/5402)) ([5985e0f](https://github.com/k2b-dev/cloud/commit/5985e0f70f3d30de5baeb3cdd3740ff1fc2226e9))
* **gateway-ops:** v2 screens load from the server's data and save through stdlib query and mutation ([#5113](https://github.com/k2b-dev/cloud/issues/5113)) ([a7c9216](https://github.com/k2b-dev/cloud/commit/a7c9216f3cac8217628aeae7aa71593a236f40f2))
* **grids:** a base with long record titles reads its home and its pages ([#5471](https://github.com/k2b-dev/cloud/issues/5471)) ([5651bad](https://github.com/k2b-dev/cloud/commit/5651bad17877de95ef2624f1affa04d93dab5bfb))
* **grids:** a v2 record opens even when the records it points to have long titles ([#5495](https://github.com/k2b-dev/cloud/issues/5495)) ([21488a4](https://github.com/k2b-dev/cloud/commit/21488a47fefbe857fbb5f7a258c47907cfbaa05c))
* **grids:** clean existing attachments after lowering new-base quotas ([#5477](https://github.com/k2b-dev/cloud/issues/5477)) ([5ed6a21](https://github.com/k2b-dev/cloud/commit/5ed6a21e5f0ffbe8fb45a88aac74268561a878f4))
* **grids:** fill reference sums after creating their source tables ([#5499](https://github.com/k2b-dev/cloud/issues/5499)) ([64f5498](https://github.com/k2b-dev/cloud/commit/64f5498b06a12eb17d4b63e930621631f30ad191))
* **grids:** preserve import candidates and bound file rebuilding ([#5415](https://github.com/k2b-dev/cloud/issues/5415)) ([4ef6c05](https://github.com/k2b-dev/cloud/commit/4ef6c05398220448fd9e2aaec042a6adb6700a1a))
* **grids:** preserve the cause of failed backup restores ([#5482](https://github.com/k2b-dev/cloud/issues/5482)) ([25ba39b](https://github.com/k2b-dev/cloud/commit/25ba39b37f5a3c97ecbad1500c1c713a41520412))
* **grids:** preserve typed file maintenance failures ([#5454](https://github.com/k2b-dev/cloud/issues/5454)) ([ea6a890](https://github.com/k2b-dev/cloud/commit/ea6a890b780893a18fc04b0980a4b2c4542bec90))
* **grids:** read and finalise large values in wide records ([#5486](https://github.com/k2b-dev/cloud/issues/5486)) ([8be6844](https://github.com/k2b-dev/cloud/commit/8be6844d466fe41b6028d48cf2a242154b6006a4))
* **grids:** recheck only tables with changed constraints ([#5491](https://github.com/k2b-dev/cloud/issues/5491)) ([7898403](https://github.com/k2b-dev/cloud/commit/7898403f89fb65c5c29f85233afbdc0fbecbd595))
* **grids:** reject checks on reference sums and read-time fields ([#5493](https://github.com/k2b-dev/cloud/issues/5493)) ([5c67aa8](https://github.com/k2b-dev/cloud/commit/5c67aa8fb6637012ac71439b9db316d5a4aa4f40))
* **grids:** the list editor of a v2 record keeps the approved measures and colours of its grid ([#5244](https://github.com/k2b-dev/cloud/issues/5244)) ([7ca449e](https://github.com/k2b-dev/cloud/commit/7ca449ed6eaf14da9607df76855f02affa6db1b1))
* **grids:** the public form and base creation save through stdlib mutations and stay busy until the next page opens ([#5118](https://github.com/k2b-dev/cloud/issues/5118)) ([e75facb](https://github.com/k2b-dev/cloud/commit/e75facbe2b0348463e07199a8dc85bc0ce9a1748))
* **grids:** wait for filtered rows before counting them ([#5127](https://github.com/k2b-dev/cloud/issues/5127)) ([ecbfb40](https://github.com/k2b-dev/cloud/commit/ecbfb40fc88df940b4038d48027e37eab2179a41))
* **ipa-hosts:** honor host group mutation results ([#5230](https://github.com/k2b-dev/cloud/issues/5230)) ([28acc8b](https://github.com/k2b-dev/cloud/commit/28acc8b80526106f4a67656a73192600e9a49db3))
* **mail:** bound IMAP hydration candidate discovery per worker turn ([#5452](https://github.com/k2b-dev/cloud/issues/5452)) ([2716d78](https://github.com/k2b-dev/cloud/commit/2716d7831051f03eaa9a3725bb1da1d7ca07a38a))
* **mail:** Exchange and Teams invitations can be previewed, imported and answered ([#5353](https://github.com/k2b-dev/cloud/issues/5353)) ([bc3e4ee](https://github.com/k2b-dev/cloud/commit/bc3e4eed7f4792a5095099f281f2c192caa76957))
* **mail:** keep hydration progress across new arrivals ([#5500](https://github.com/k2b-dev/cloud/issues/5500)) ([cf5fcf4](https://github.com/k2b-dev/cloud/commit/cf5fcf427c7e1fc4c4eb81cd6dff3d28cc05869b))
* **mail:** prepare draft lease locks before serving requests ([#5444](https://github.com/k2b-dev/cloud/issues/5444)) ([13219a8](https://github.com/k2b-dev/cloud/commit/13219a8f65b064810d79f8e56bc227d40dbf3739))
* **notebooks:** keep each host-width browser comparison within its budget ([#5472](https://github.com/k2b-dev/cloud/issues/5472)) ([b9c439f](https://github.com/k2b-dev/cloud/commit/b9c439f4cbe887dfcdf81b04cfad9ac15eeeb29a))
* **notebooks:** prepare restore locks before serving requests ([#5445](https://github.com/k2b-dev/cloud/issues/5445)) ([363e244](https://github.com/k2b-dev/cloud/commit/363e2448fa65bf59fb2eae766f461de793f0db2a))
* **notebooks:** the busy-until-destination test clicks without waiting for the document it holds back ([#5206](https://github.com/k2b-dev/cloud/issues/5206)) ([c3f7615](https://github.com/k2b-dev/cloud/commit/c3f7615d209badfed0fba282005936dbf53ee8cf))
* **notebooks:** the list of backlinks opens and grows at once ([#5245](https://github.com/k2b-dev/cloud/issues/5245)) ([13f4c7f](https://github.com/k2b-dev/cloud/commit/13f4c7fc38ccc073823cc849af2a8606519c5ad6))
* **oauth:** preserve client creation when the list refresh fails ([#5123](https://github.com/k2b-dev/cloud/issues/5123)) ([8d53cf5](https://github.com/k2b-dev/cloud/commit/8d53cf5cf0048a9c713a0a4677068785ed690c60))
* **pulse:** a ClickHouse request that runs out of time says so ([#5309](https://github.com/k2b-dev/cloud/issues/5309)) ([3f4ca00](https://github.com/k2b-dev/cloud/commit/3f4ca00171fa610fc56f34eb12b4014ff52a7b8f))
* **pwa-auth:** keep push budget tests in one database window ([#5171](https://github.com/k2b-dev/cloud/issues/5171)) ([047f146](https://github.com/k2b-dev/cloud/commit/047f146f3e18e7d8d02cbfb6b72bc2c7025a040e))
* **spaces:** a setting's state and buttons start on its value's column at their own width ([#5200](https://github.com/k2b-dev/cloud/issues/5200)) ([24cfce5](https://github.com/k2b-dev/cloud/commit/24cfce52cd8eb1552ee673240c9b84c4e645b9e6))
* **spaces:** the Wormholes notice stands as a card on its column's inset ([#5189](https://github.com/k2b-dev/cloud/issues/5189)) ([d6917e1](https://github.com/k2b-dev/cloud/commit/d6917e18e53ebdfd38588eeded422816d2ae104a))
* **spaces:** v2 screens load from the server's data and save through stdlib query and mutation ([#5126](https://github.com/k2b-dev/cloud/issues/5126)) ([7f1e4dc](https://github.com/k2b-dev/cloud/commit/7f1e4dca84659655cb38b19ee9e91cbd60e6eea6))
* **stdlib:** a mutation running when the page comes back from the back/forward cache ends as aborted ([#5134](https://github.com/k2b-dev/cloud/issues/5134)) ([324cabf](https://github.com/k2b-dev/cloud/commit/324cabfae83aa8f339feef71437d64c8f04c35b6))
* **stdlib:** a query load running when the page comes back from the back/forward cache starts again ([#5144](https://github.com/k2b-dev/cloud/issues/5144)) ([aefcbb2](https://github.com/k2b-dev/cloud/commit/aefcbb2dee678b538730db1682727e9c9cf88668))
* **stdlib:** a refresh whose abort handler ends the query starts no further load ([#5153](https://github.com/k2b-dev/cloud/issues/5153)) ([d3b5761](https://github.com/k2b-dev/cloud/commit/d3b57619b7c867f3da574ad8b7c9e8c8ed7d3e9d))
* **test:** fail fast when the shared browser is unavailable ([#5246](https://github.com/k2b-dev/cloud/issues/5246)) ([bfb0e77](https://github.com/k2b-dev/cloud/commit/bfb0e77f63ab25074cb0653782ae23e06726788e))
* **tools:** keep conversion failures recoverable with stdlib mutations ([#5125](https://github.com/k2b-dev/cloud/issues/5125)) ([3b21148](https://github.com/k2b-dev/cloud/commit/3b211482a04811fbe657008cfd0a1d5ea61252c2))
* **ui:** a band that ends a pane in a phone split leaves its line to the seam ([#5520](https://github.com/k2b-dev/cloud/issues/5520)) ([e9a5a3b](https://github.com/k2b-dev/cloud/commit/e9a5a3b94074f01b71d32fa4316f7b92dbe4378d))
* **ui:** a column scrolls its last row above an app's floating toolbar ([#5356](https://github.com/k2b-dev/cloud/issues/5356)) ([06199d3](https://github.com/k2b-dev/cloud/commit/06199d3d54d9863483ecc78c2d3ddf2e2528ab9b))
* **ui:** a disabled v2 select looks like the disabled fields beside it ([#5248](https://github.com/k2b-dev/cloud/issues/5248)) ([036c0e2](https://github.com/k2b-dev/cloud/commit/036c0e2cd2520f0b6894f404ef6e6c429531b575))
* **ui:** a grip between two columns with widths moves exactly those two ([#5398](https://github.com/k2b-dev/cloud/issues/5398)) ([6082933](https://github.com/k2b-dev/cloud/commit/60829336b1662c15a27c467cd6f80326e5856567))
* **ui:** a head's line draws no sign beside the name, and its deeds keep their distance from a long name ([#5451](https://github.com/k2b-dev/cloud/issues/5451)) ([a4e4b5d](https://github.com/k2b-dev/cloud/commit/a4e4b5d45476f836c1c0d94022105f9ae1cd9761))
* **ui:** a loading table on the phone takes the shape of its rows ([#5184](https://github.com/k2b-dev/cloud/issues/5184)) ([ab786ac](https://github.com/k2b-dev/cloud/commit/ab786acde0338e65325deaa06a1cd63f27ab41da))
* **ui:** a lookup in a dialog stands on the dialog's edge and can show a placeholder ([#5261](https://github.com/k2b-dev/cloud/issues/5261)) ([de11e9b](https://github.com/k2b-dev/cloud/commit/de11e9b3165c99585a886ddb655f7322fbbd01e6))
* **ui:** a lookup without matches shows no empty list to assistive technology ([#5275](https://github.com/k2b-dev/cloud/issues/5275)) ([5efa233](https://github.com/k2b-dev/cloud/commit/5efa2330a3cf5bfd477066ea023dcea8a99c12c1))
* **ui:** a menu choice's options cannot carry a link or action the menu would drop ([#5334](https://github.com/k2b-dev/cloud/issues/5334)) ([9166abe](https://github.com/k2b-dev/cloud/commit/9166abe1e877f44727500f0f1df878372726344d))
* **ui:** a notice builds each of its slots once on the server ([#5196](https://github.com/k2b-dev/cloud/issues/5196)) ([a4cfca0](https://github.com/k2b-dev/cloud/commit/a4cfca0c64aeb84b9f319f38f68d3ee3acedd891))
* **ui:** a notice without a title centres its sign and deed on the first line ([#5157](https://github.com/k2b-dev/cloud/issues/5157)) ([1b0a07f](https://github.com/k2b-dev/cloud/commit/1b0a07fff03c484dfa790849688fce618d9a8bfc))
* **ui:** a notice's second deed stands beside the first on a phone ([#5488](https://github.com/k2b-dev/cloud/issues/5488)) ([0775138](https://github.com/k2b-dev/cloud/commit/0775138ea18fe401bb724df4b548f4ca06aeb979))
* **ui:** a phone head with only a quiet line and its search gives way ([#5262](https://github.com/k2b-dev/cloud/issues/5262)) ([2dd6612](https://github.com/k2b-dev/cloud/commit/2dd66125de062e2403acbbd8fc5e93d0dfc7e5c4))
* **ui:** a phone's filter line shows each way into the filters once, and a funnel when none is set ([#5408](https://github.com/k2b-dev/cloud/issues/5408)) ([33bdac1](https://github.com/k2b-dev/cloud/commit/33bdac115b5d2dfc03869358f99773b6c215b49d))
* **ui:** a phone's floating main action opens its entries when it has items ([#5496](https://github.com/k2b-dev/cloud/issues/5496)) ([f80a783](https://github.com/k2b-dev/cloud/commit/f80a783e88c3b169b1f151607517c3e62677c1ee))
* **ui:** a rail whose module failed to load gets it with its next use ([#5289](https://github.com/k2b-dev/cloud/issues/5289)) ([89f9175](https://github.com/k2b-dev/cloud/commit/89f91758d002d2f19edb68a67791125cf12fff21))
* **ui:** a record head shows its whole name on the desktop too ([#5146](https://github.com/k2b-dev/cloud/issues/5146)) ([0cbaebb](https://github.com/k2b-dev/cloud/commit/0cbaebbb960fa7505df3a7ad29c70f97c5f15919))
* **ui:** a record's head folds its deeds into its "…" before its name shortens ([#5508](https://github.com/k2b-dev/cloud/issues/5508)) ([c6c18bf](https://github.com/k2b-dev/cloud/commit/c6c18bfc83ccb25032cc64e3078b62caafb6846d))
* **ui:** a record's head hydrates with actions, tabs, a problem and a switcher ([#5380](https://github.com/k2b-dev/cloud/issues/5380)) ([924f939](https://github.com/k2b-dev/cloud/commit/924f939bbf0223cdb432f006edccae6c2999a3ad))
* **ui:** a sheet menu takes a mouse click right after it opens ([#5321](https://github.com/k2b-dev/cloud/issues/5321)) ([fa2564c](https://github.com/k2b-dev/cloud/commit/fa2564c5528cb9b3293c829d0d46768d449f091b))
* **ui:** a status row the server renders with a selection hydrates and keeps its page action clear ([#5329](https://github.com/k2b-dev/cloud/issues/5329)) ([c2d8823](https://github.com/k2b-dev/cloud/commit/c2d8823ebf6dbe672bfec865b4578ace4d9128fb))
* **ui:** a status row's linked lead shows all its words ([#5222](https://github.com/k2b-dev/cloud/issues/5222)) ([cc0293f](https://github.com/k2b-dev/cloud/commit/cc0293f4cecec9b3b5890a9fd7eab33fe4e5a816))
* **ui:** a table cell that leads with a person says who, also when its words say only when ([#5375](https://github.com/k2b-dev/cloud/issues/5375)) ([2cce564](https://github.com/k2b-dev/cloud/commit/2cce564f0d609bff01f8faa6a81e22cdaa2c3b6f))
* **ui:** a table keeps its rows, focus and open menus through a refresh with the same keys ([#5132](https://github.com/k2b-dev/cloud/issues/5132)) ([f3d859f](https://github.com/k2b-dev/cloud/commit/f3d859f98b234452ce1ba8219040e77584f96039))
* **ui:** a tile's head leaves out a source that only repeats its name ([#5345](https://github.com/k2b-dev/cloud/issues/5345)) ([20d182d](https://github.com/k2b-dev/cloud/commit/20d182d3e20be3e682a980284c8a7a3246ff98e3))
* **ui:** a titled notice keeps its deed on the title line ([#5167](https://github.com/k2b-dev/cloud/issues/5167)) ([20b285e](https://github.com/k2b-dev/cloud/commit/20b285e6e6113621eac575e21b9e480e79ce9601))
* **ui:** a tree level keeps its room while its next page loads or fails ([#5431](https://github.com/k2b-dev/cloud/issues/5431)) ([a827366](https://github.com/k2b-dev/cloud/commit/a827366d6107748ec5ebff05a592a2f3c46e96ef))
* **ui:** a v2 page drop target takes files dropped on an editor inside it ([#5487](https://github.com/k2b-dev/cloud/issues/5487)) ([9f0d867](https://github.com/k2b-dev/cloud/commit/9f0d867c7c8c32f9010f1ec7c7f457f40bed1f26))
* **ui:** a virtual list ends without a line, and the sign of a one-line row stands in its middle ([#5227](https://github.com/k2b-dev/cloud/issues/5227)) ([caf9601](https://github.com/k2b-dev/cloud/commit/caf9601cc0648769eb82f8963e2055fcdb0aacd5))
* **ui:** a virtual list keeps the row in view where it was when rows come, go or move above it ([#5489](https://github.com/k2b-dev/cloud/issues/5489)) ([ced67ac](https://github.com/k2b-dev/cloud/commit/ced67acd7b2fb789cfc4a32144290eda9d465521))
* **ui:** a virtual list places itself in the frame after a resize, never inside the observer's delivery ([#5490](https://github.com/k2b-dev/cloud/issues/5490)) ([09c1b67](https://github.com/k2b-dev/cloud/commit/09c1b67803b5373ef6e3637d3fc98c7f7f4a6612))
* **ui:** a virtual list replays its place only for a new restoreKey value ([#5436](https://github.com/k2b-dev/cloud/issues/5436)) ([3f79d59](https://github.com/k2b-dev/cloud/commit/3f79d595e9e25cf0461af04286b24f3da915780a))
* **ui:** an approval card is as high as its content, and its receipt is compact at once ([#5183](https://github.com/k2b-dev/cloud/issues/5183)) ([b4aa9b3](https://github.com/k2b-dev/cloud/commit/b4aa9b3c2876dda390e0fe94e041de6daafc6ad7))
* **ui:** an editor without the focus runs no blink of its hidden caret ([#5507](https://github.com/k2b-dev/cloud/issues/5507)) ([b412dd7](https://github.com/k2b-dev/cloud/commit/b412dd7b73ccd2836bd062c35682cf9c9075f6ff))
* **ui:** an OK chip and new marks keep their green dot ([#5170](https://github.com/k2b-dev/cloud/issues/5170)) ([5503cdb](https://github.com/k2b-dev/cloud/commit/5503cdbae7ac58d7758873cd0dee3226252b7512))
* **ui:** an OK status dot is neutral; only warnings and problems are coloured ([#5147](https://github.com/k2b-dev/cloud/issues/5147)) ([115a876](https://github.com/k2b-dev/cloud/commit/115a87673b62b53949adfc0556b9fb0c93dffaa0))
* **ui:** avoid repeated dot strip array evaluation ([#5266](https://github.com/k2b-dev/cloud/issues/5266)) ([87493bf](https://github.com/k2b-dev/cloud/commit/87493bf54cdb2611cf3af77f4f483b103c9be930))
* **ui:** board, color input, error screen and dialog slots are made once and hydrate ([#5389](https://github.com/k2b-dev/cloud/issues/5389)) ([9c39f86](https://github.com/k2b-dev/cloud/commit/9c39f862b2861cfcd9ac85d0b05dd1cd5cb0340a))
* **ui:** dense rows keep their slot and lead with 32 px faces ([#5348](https://github.com/k2b-dev/cloud/issues/5348)) ([9f29634](https://github.com/k2b-dev/cloud/commit/9f296342cddf33766102823d01a52b6144aaab4d))
* **ui:** Enter or a double click on a grip forgets a kept width ([#5365](https://github.com/k2b-dev/cloud/issues/5365)) ([f3b2de2](https://github.com/k2b-dev/cloud/commit/f3b2de232b9dfda253c75c5136ee82cd0b7247d8))
* **ui:** facts with one label column keep label and value on one line on the phone ([#5237](https://github.com/k2b-dev/cloud/issues/5237)) ([5bafb0e](https://github.com/k2b-dev/cloud/commit/5bafb0e11f8b89d486d87a6a493ea620b4468ef4))
* **ui:** facts, empty states, inset notices and sections start on the edge of a ported column ([#5247](https://github.com/k2b-dev/cloud/issues/5247)) ([ef18097](https://github.com/k2b-dev/cloud/commit/ef18097e1dce70b532b87682217c604dbee83e1f))
* **ui:** figures are tabular only where they line up in a column ([#5502](https://github.com/k2b-dev/cloud/issues/5502)) ([7550396](https://github.com/k2b-dev/cloud/commit/7550396a79de597f7383123681787fc873915472))
* **ui:** filters under the tabs of a list head keep clear of the open tab's mark ([#5235](https://github.com/k2b-dev/cloud/issues/5235)) ([569fabc](https://github.com/k2b-dev/cloud/commit/569fabc869d0a711a6c559bb9f6dce935dcf7e30))
* **ui:** initial data comes from the server, and every later load keeps the result's shape ([#5103](https://github.com/k2b-dev/cloud/issues/5103)) ([0dd099b](https://github.com/k2b-dev/cloud/commit/0dd099b06f06687814ff9a785eecc287dfe2851e))
* **ui:** keep a held Check's box with its holder's state ([#5314](https://github.com/k2b-dev/cloud/issues/5314)) ([ae26e4c](https://github.com/k2b-dev/cloud/commit/ae26e4c0289697aaca4dabb8f5c4c6231e2ebdbf))
* **ui:** loading rows take the shape of the rows they stand for ([#5116](https://github.com/k2b-dev/cloud/issues/5116)) ([253ee52](https://github.com/k2b-dev/cloud/commit/253ee52044e0f1519b178ee4f57682cc67e98479))
* **ui:** on the phone an open record beside a top scrolls in its own column, and its head scrolls away ([#5466](https://github.com/k2b-dev/cloud/issues/5466)) ([4ee8a98](https://github.com/k2b-dev/cloud/commit/4ee8a98bc9532ce85365ba3a7bc218a97586127b))
* **ui:** return phone panel focus to its menu entry ([#5305](https://github.com/k2b-dev/cloud/issues/5305)) ([6a74539](https://github.com/k2b-dev/cloud/commit/6a74539a5c24778ea6691fbb430ea8144968086b))
* **ui:** the current cells test waits for its own hash after Enter ([#5160](https://github.com/k2b-dev/cloud/issues/5160)) ([490cee6](https://github.com/k2b-dev/cloud/commit/490cee67822789f697380224843e45cdadbba9c1))
* **ui:** the floating bars write in white on the app's colour ([#5410](https://github.com/k2b-dev/cloud/issues/5410)) ([9334f06](https://github.com/k2b-dev/cloud/commit/9334f06b3dbaa4a1bbaad25573530921994658f1))
* **ui:** the floating main action stands above the UnsavedBar on the phone ([#5476](https://github.com/k2b-dev/cloud/issues/5476)) ([a97460a](https://github.com/k2b-dev/cloud/commit/a97460adab6b0922a4b14f9970bbc1ad33387c57))
* **ui:** the head's line keeps the whole name and never shows half a fact ([#5409](https://github.com/k2b-dev/cloud/issues/5409)) ([bf477fb](https://github.com/k2b-dev/cloud/commit/bf477fb00a0ef2eee5ee1e2a01a4d52af64572ec))
* **ui:** the k2b-ui skill draws loading only for later loads, by the request's purpose ([#5145](https://github.com/k2b-dev/cloud/issues/5145)) ([7eba0cf](https://github.com/k2b-dev/cloud/commit/7eba0cfca2bda435f80cd6efe010ace2d57cb866))
* **ui:** the k2b-ui skill drops closed gaps and names the published versions ([#5199](https://github.com/k2b-dev/cloud/issues/5199)) ([41c0aca](https://github.com/k2b-dev/cloud/commit/41c0acae96dec08b5a2f2ef04fc79b1ee09d4593))
* **ui:** the k2b-ui skill names the row, record name and navigation rules the v2 primitives cannot draw yet ([#5140](https://github.com/k2b-dev/cloud/issues/5140)) ([c3a3897](https://github.com/k2b-dev/cloud/commit/c3a3897fee2ac6fa4cca24c0b759528fa7e55087))
* **ui:** the k2b-ui skill teaches one link rule for references and overview numbers ([#5078](https://github.com/k2b-dev/cloud/issues/5078)) ([95a90ee](https://github.com/k2b-dev/cloud/commit/95a90eed830755b68337cc5d7402b61f9d64df5e))
* **ui:** the packed-consumer check stops a stalled command after two minutes and says which one ([#5381](https://github.com/k2b-dev/cloud/issues/5381)) ([34ae1b7](https://github.com/k2b-dev/cloud/commit/34ae1b7f3b57e640c40e21f5c13eb2db181de481))
* **ui:** the references name Section and Band as the places for fields ([#5165](https://github.com/k2b-dev/cloud/issues/5165)) ([d87b965](https://github.com/k2b-dev/cloud/commit/d87b965b1211b4e54e7ca0c285c774649f7dc2c7))
* **ui:** the room for the phone's floating button goes to the last pane it shows ([#5274](https://github.com/k2b-dev/cloud/issues/5274)) ([f655897](https://github.com/k2b-dev/cloud/commit/f655897642e00232f722ff9f4fefaa1a717a71ae))
* **ui:** the second line of a row never runs past the row's end ([#5357](https://github.com/k2b-dev/cloud/issues/5357)) ([5261fc4](https://github.com/k2b-dev/cloud/commit/5261fc44f945c91e33e2ec705fcd0c49317cced3))
* **ui:** the selection bar drops the line before its actions when none is in sight ([#5423](https://github.com/k2b-dev/cloud/issues/5423)) ([e81e96d](https://github.com/k2b-dev/cloud/commit/e81e96d3b0ecccef497106ce8aeb6a2a16bb9682))
* **ui:** the sign of a notice stands on the first line of its wrapped title ([#5264](https://github.com/k2b-dev/cloud/issues/5264)) ([91009db](https://github.com/k2b-dev/cloud/commit/91009dbb8032f2e2656488b9b9d92c61a3f67691))
* **ui:** v2 makes no memo outside an owner, and its browser tests fail when one does ([#5338](https://github.com/k2b-dev/cloud/issues/5338)) ([2075613](https://github.com/k2b-dev/cloud/commit/2075613b8dfd40d67ac32580d5c8c90c1b62b5bb))
* **ui:** wait for toast slots to become tabbable ([#5173](https://github.com/k2b-dev/cloud/issues/5173)) ([b0a990e](https://github.com/k2b-dev/cloud/commit/b0a990ebd926d768c14815b0f3fe258b546b35d0))
* **venue:** v2 screens load from the server's data and save through stdlib query and mutation ([#5112](https://github.com/k2b-dev/cloud/issues/5112)) ([f95fb9a](https://github.com/k2b-dev/cloud/commit/f95fb9af09a2d4d8fe332ce08e3233a3ea866747))


### Performance Improvements

* **cloud:** avoid repeated group paths in recipient lookups ([#5239](https://github.com/k2b-dev/cloud/issues/5239)) ([df3d66c](https://github.com/k2b-dev/cloud/commit/df3d66c913efbbfa037b1b9c34357dbccd1c8cf2))
* **mail:** avoid JIT compilation in assignment reviews ([#5229](https://github.com/k2b-dev/cloud/issues/5229)) ([07706fc](https://github.com/k2b-dev/cloud/commit/07706fca16eaa34284efcc9e4132e313efca07b5))
* **ui:** a page with a Workspace, a Nav or a Menu carries only the behaviour words it says ([#5351](https://github.com/k2b-dev/cloud/issues/5351)) ([aeecd06](https://github.com/k2b-dev/cloud/commit/aeecd06c54e1e24050fde3ce75c5a06f7e65b754))
* **ui:** the frame entry carries no Solid and no shared catalog, and a rail hands on a focus taken while it loads ([#5317](https://github.com/k2b-dev/cloud/issues/5317)) ([3180d24](https://github.com/k2b-dev/cloud/commit/3180d24d921d961c0f4eeb73db5871ac349fd60b))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @k2b/stdlib bumped to 0.38.0

## [0.87.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.86.0...cloud-v0.87.0) (2026-12-02)


### ⚠ BREAKING CHANGES

* **cloud:** Applications must remove `help` from `defineApp()` and `app.start()`, remove `defineHelp()` and Help reader imports, and remove `Layout.help` props before rebuilding. Help APIs and Assistant/MCP Help tools are removed.
* **code:** Code pages are HTML returned with the SDK's `html` tag and shown in a sandboxed frame. `c.page`, the TSX page blocks, `jsx` and the JSON page tree are removed. A Code version that still uses them fails `cld code check`, and its active pages answer 503 until the Code is rebuilt with `html` and resubmitted. Page scripts run only on routes with `{ scripts: true }` and the `page_scripts` policy row. Operations: see *Code pages are HTML* in upgrade-to-code.

### Features

* **access:** one v2 rights editor for every app, grouped by kind with levels that say what they allow ([#4820](https://github.com/k2b-dev/cloud/issues/4820)) ([1c78c66](https://github.com/k2b-dev/cloud/commit/1c78c662f79baebf780d949ea76f5da75492c81f))
* **accounts:** Accounts runs on UI v2 in fewer, clearer pages ([#4182](https://github.com/k2b-dev/cloud/issues/4182)) ([9307b28](https://github.com/k2b-dev/cloud/commit/9307b281ccba50e87a6ef1a43381619cab1d03f6))
* **accounts:** one account list for people and agents with kind, status and duplicate email filters ([#4188](https://github.com/k2b-dev/cloud/issues/4188)) ([eb80658](https://github.com/k2b-dev/cloud/commit/eb8065880999669810ae8c0b6f2f3366f2559f48))
* **admin:** the Spaces and Weather administrations run on UI v2 ([#4839](https://github.com/k2b-dev/cloud/issues/4839)) ([c3e3a91](https://github.com/k2b-dev/cloud/commit/c3e3a91ee5eb2c60d06018d723694b1f8ad3eb35))
* **assistant:** "Über dich": a person tells Gustav how to address them, what they do and how to answer ([#4783](https://github.com/k2b-dev/cloud/issues/4783)) ([395176d](https://github.com/k2b-dev/cloud/commit/395176db65e9f91e0876917444f208ec13fcd4f4))
* **assistant:** a result under Now unfolds in Gustav's side panel ([#4981](https://github.com/k2b-dev/cloud/issues/4981)) ([038a5bc](https://github.com/k2b-dev/cloud/commit/038a5bcbba483cf949fa8c94f806f38129b2be43))
* **assistant:** All chats is one scrolling list that loads its pages as you scroll ([#4780](https://github.com/k2b-dev/cloud/issues/4780)) ([1aa5c50](https://github.com/k2b-dev/cloud/commit/1aa5c5055c4caeeea51346d0b2b24d0d9393a7a7))
* **assistant:** Gustav shows his views and questions with the shared capability blocks ([#4791](https://github.com/k2b-dev/cloud/issues/4791)) ([f30897c](https://github.com/k2b-dev/cloud/commit/f30897cb222372d6f49559e53c332f740101cd69))
* **assistant:** Gustav's Code shows all Code projects and opens each as a project with overview, runs and files ([#4897](https://github.com/k2b-dev/cloud/issues/4897)) ([efaf3e8](https://github.com/k2b-dev/cloud/commit/efaf3e859a7d3e55a9c6e8196a69e3c32da8c761))
* **assistant:** Gustav's plan and queued messages stand above the field as in the v2 mockup ([#4987](https://github.com/k2b-dev/cloud/issues/4987)) ([6c98c8c](https://github.com/k2b-dev/cloud/commit/6c98c8c7b82451b03c300d8c20300464b250e34e))
* **assistant:** Gustav's settings, a Project's settings and All chats are ported from the approved mockup ([#4724](https://github.com/k2b-dev/cloud/issues/4724)) ([ec55cf6](https://github.com/k2b-dev/cloud/commit/ec55cf603e22f9dbb512ac0a82b53525919b89f4))
* **assistant:** on the phone a chat's way back and its "…" stand in the shell's bar ([#4831](https://github.com/k2b-dev/cloud/issues/4831)) ([d56d784](https://github.com/k2b-dev/cloud/commit/d56d7840cb743942b3042ce804f60a7cc9ac8aad))
* **assistant:** project and Skill access open the shared v2 rights editor ([#4828](https://github.com/k2b-dev/cloud/issues/4828)) ([0bb9bbe](https://github.com/k2b-dev/cloud/commit/0bb9bbed8ec44e874424b8dd25c4bdf260eefa77))
* **assistant:** the Assistant runs on UI v2 ([#4280](https://github.com/k2b-dev/cloud/issues/4280)) ([8e65cfc](https://github.com/k2b-dev/cloud/commit/8e65cfcacef4c6222cf14c2d611cdc7aec61605c))
* **assistant:** the chat's side panel with tabs, from the approved mockup ([#4812](https://github.com/k2b-dev/cloud/issues/4812)) ([bfe89a2](https://github.com/k2b-dev/cloud/commit/bfe89a26b370dcfaaf89353c01d9e5a9cf08318c))
* **chat:** Cloud's search finds a chat by its title and a direct message by the person's name ([#4736](https://github.com/k2b-dev/cloud/issues/4736)) ([26842b7](https://github.com/k2b-dev/cloud/commit/26842b73453a2316c10830c7f55a3231ce6af3f5))
* **chat:** the chat page runs on UI v2 ([#4362](https://github.com/k2b-dev/cloud/issues/4362)) ([a337b00](https://github.com/k2b-dev/cloud/commit/a337b000350e1bec883e9b841b0ded67b2f45ee0))
* **chat:** v2 chats stand in the nav, and a place's discussions are cards in its stream that open in its place ([#4531](https://github.com/k2b-dev/cloud/issues/4531)) ([4d68a6f](https://github.com/k2b-dev/cloud/commit/4d68a6f8907c4cf13ecc1f88fbb2168ef4d1e52d))
* **chat:** v2 opens its thread, message, details and leave dialogs as v2 dialogs ([#4596](https://github.com/k2b-dev/cloud/issues/4596)) ([c627ecb](https://github.com/k2b-dev/cloud/commit/c627ecb53a0cc678ae5def1bfd94328ef51bba2a))
* **chat:** v2 starts chats and channels and adds people in v2 dialogs, with the platform's principal picker ([#4625](https://github.com/k2b-dev/cloud/issues/4625)) ([d404c16](https://github.com/k2b-dev/cloud/commit/d404c164d22bf92d1be12410d13e6a6a090589c6))
* **checks:** v2 islands load from server data through queries and change through mutations, not hand-made busy signals ([#5088](https://github.com/k2b-dev/cloud/issues/5088)) ([97826fa](https://github.com/k2b-dev/cloud/commit/97826fa4ff31ddf6226e50629e6e00b14692a024))
* **cloud:** a capability view can carry one form with checked fields ([#4858](https://github.com/k2b-dev/cloud/issues/4858)) ([ecdcf74](https://github.com/k2b-dev/cloud/commit/ecdcf74bde0d9a0d95d4453fc231b5c9a4260049))
* **cloud:** a Code remembers small values with kv in its own database ([#4865](https://github.com/k2b-dev/cloud/issues/4865)) ([929a428](https://github.com/k2b-dev/cloud/commit/929a428d0bda926c6514b2e9a6a555e6194bb8da))
* **cloud:** a page's error outside the shell and the maintenance page carry the Empfang head ([#4893](https://github.com/k2b-dev/cloud/issues/4893)) ([2ac4432](https://github.com/k2b-dev/cloud/commit/2ac44321b3830aa7d8ad6bcad5d04bb7295112d4))
* **cloud:** a panel page can be built with @k2b/ui/v2 (PanelLayout ui="v2") ([#4311](https://github.com/k2b-dev/cloud/issues/4311)) ([63e2aec](https://github.com/k2b-dev/cloud/commit/63e2aec8e478f2c5a086f1cfdd13f0ed96bcd73c))
* **cloud:** a resource's API keys can carry an id for a jump target ([#4657](https://github.com/k2b-dev/cloud/issues/4657)) ([1307f7c](https://github.com/k2b-dev/cloud/commit/1307f7c6ce31acf769027ffa62eaae4f4d9c5159))
* **cloud:** a v2 principal picker, and the v2 permission editor adds with it ([#4415](https://github.com/k2b-dev/cloud/issues/4415)) ([98a7649](https://github.com/k2b-dev/cloud/commit/98a7649b24a742400370f79f40f30c2b1c9314f5))
* **cloud:** a v2 public page can stand in a centred page or task measure ([#4568](https://github.com/k2b-dev/cloud/issues/4568)) ([f3c8b6a](https://github.com/k2b-dev/cloud/commit/f3c8b6a3178d614a871cdc967115fc8a66c8f193))
* **cloud:** an app test can render a v2 public page as a current Core serves it ([#4572](https://github.com/k2b-dev/cloud/issues/4572)) ([6216634](https://github.com/k2b-dev/cloud/commit/6216634d8c9837631e8ad31517867cb5b5e393b1))
* **cloud:** apps share one platform rsql connection ([#4836](https://github.com/k2b-dev/cloud/issues/4836)) ([b2c24de](https://github.com/k2b-dev/cloud/commit/b2c24ded89534e2f6915c9b1f9740db2adc29f3c))
* **cloud:** capability views hold Gustav's charts, tables with references and a sum row, and explorers ([#4789](https://github.com/k2b-dev/cloud/issues/4789)) ([6a8c667](https://github.com/k2b-dev/cloud/commit/6a8c667a1b0e532f14dc9c4cd74108d66f5508fc))
* **cloud:** in-app help is gone; applications no longer declare help ([#4944](https://github.com/k2b-dev/cloud/issues/4944)) ([5a24369](https://github.com/k2b-dev/cloud/commit/5a24369ecd4c804e598a8a9bca40e7154dadec32))
* **cloud:** key figures and details stand in framed panels, as the approved search and Gustav mockups show ([#4799](https://github.com/k2b-dev/cloud/issues/4799)) ([2114154](https://github.com/k2b-dev/cloud/commit/211415457cb4d12e047d0bb742355bbd4dc6184b))
* **cloud:** server renders read dashboard widgets within a budget ([#4263](https://github.com/k2b-dev/cloud/issues/4263)) ([6fc8ca2](https://github.com/k2b-dev/cloud/commit/6fc8ca21bbf502221bad4ee7f3189ce5f0e82ee1))
* **cloud:** startup migrations add columns, indexes and triggers without a table lock when nothing changes ([#4511](https://github.com/k2b-dev/cloud/issues/4511)) ([cd99003](https://github.com/k2b-dev/cloud/commit/cd9900302877013d2048e6084d56d042d2efe618))
* **cloud:** the access dialog opens on UI v2 from v2 pages ([#4207](https://github.com/k2b-dev/cloud/issues/4207)) ([f7bcbd2](https://github.com/k2b-dev/cloud/commit/f7bcbd2208afe53eddc576e5a0d1c56ac52d26c9))
* **cloud:** the access summary and dialog show faces and marks on UI v2 ([#4222](https://github.com/k2b-dev/cloud/issues/4222)) ([67a729a](https://github.com/k2b-dev/cloud/commit/67a729a937f9b320fa91dda7eca4430b3491f3e5))
* **cloud:** the global search is the v2 port of its approved mockup, with result actions and recently opened ([#4794](https://github.com/k2b-dev/cloud/issues/4794)) ([d4c973b](https://github.com/k2b-dev/cloud/commit/d4c973be23d3af0a54077bb3dddc7f4b31fcd629))
* **cloud:** the phone bar holds the page's menu beside its search ([#4760](https://github.com/k2b-dev/cloud/issues/4760)) ([ce4e9eb](https://github.com/k2b-dev/cloud/commit/ce4e9eb5c430dce65e3109378c92f2a27fa7973c))
* **cloud:** the privacy screen is an opaque wash of the app's colour with a v2 card, and nothing of the page shows through ([#5032](https://github.com/k2b-dev/cloud/issues/5032)) ([d842413](https://github.com/k2b-dev/cloud/commit/d842413e7cbbeea18526a15fd68ea2c66138735b))
* **cloud:** v2 visitor pages load Core's v2.css alone ([#4231](https://github.com/k2b-dev/cloud/issues/4231)) ([1be3596](https://github.com/k2b-dev/cloud/commit/1be359605e203e56565233e97ca391502aa0f6fd))
* **cloud:** visitor pages render on UI v2 with MinimalLayout ui v2 ([#4227](https://github.com/k2b-dev/cloud/issues/4227)) ([29e506b](https://github.com/k2b-dev/cloud/commit/29e506b27a83177e0f30642485325920e6e4482c))
* **cloud:** visitor pages share the privacy screen's wash and can centre a short message ([#5090](https://github.com/k2b-dev/cloud/issues/5090)) ([0cff37a](https://github.com/k2b-dev/cloud/commit/0cff37a1253069e5b0d0c53266f9dea63b3b1a99))
* **cloud:** visitor pages stand in the Empfang frame: the plate of who runs the door, one calm column, a quiet footer ([#4868](https://github.com/k2b-dev/cloud/issues/4868)) ([e32e2cd](https://github.com/k2b-dev/cloud/commit/e32e2cd05f3f39030fbd03ae5fee4371573b6bf0))
* **code:** administrators can revoke an approved version ([#4847](https://github.com/k2b-dev/cloud/issues/4847)) ([9d071d0](https://github.com/k2b-dev/cloud/commit/9d071d08936460698bdaba4e60f5233c84c45a9e)), closes [#4788](https://github.com/k2b-dev/cloud/issues/4788)
* **code:** Code pages are plain HTML from the Code's own routes, in a sandboxed frame, with approved scripts and streamed downloads ([#4793](https://github.com/k2b-dev/cloud/issues/4793)) ([399a534](https://github.com/k2b-dev/cloud/commit/399a534e7434e4da3d145c09f9e856ab70678fb3))
* **code:** pausing a Code stops its automations, its pages stay reachable ([#4905](https://github.com/k2b-dev/cloud/issues/4905)) ([f0a0738](https://github.com/k2b-dev/cloud/commit/f0a0738a7d790e0ec13fdbcf46bc3cb2e7771df0))
* **code:** public Code pages stand in the visitor frame ([#4978](https://github.com/k2b-dev/cloud/issues/4978)) ([d2fc2f5](https://github.com/k2b-dev/cloud/commit/d2fc2f5ff81547cf993dd791ed390eb2982a8687))
* **core:** /admin opens the operations overview, or Apps without it, instead of a start page of its own ([#4541](https://github.com/k2b-dev/cloud/issues/4541)) ([7625f20](https://github.com/k2b-dev/cloud/commit/7625f200be51ef66c799d2da103adb0930479ad2))
* **core:** account pages and pairing run on UI v2 with one account and one activity ([#4173](https://github.com/k2b-dev/cloud/issues/4173)) ([2754b0f](https://github.com/k2b-dev/cloud/commit/2754b0fc702f6595639c6db3fedd1ed1fb0ffc0c))
* **core:** AI and Code administration run on UI v2 ([#4396](https://github.com/k2b-dev/cloud/issues/4396)) ([af8b9d9](https://github.com/k2b-dev/cloud/commit/af8b9d948932d89a0e31eda877326b1a688c0882))
* **core:** Code approvals open as a review page with the question, the reasons and the decisions at its foot ([#4899](https://github.com/k2b-dev/cloud/issues/4899)) ([832674b](https://github.com/k2b-dev/cloud/commit/832674b9965a4374a49504b99113249a786ea224))
* **core:** Core administration runs on UI v2 ([#4174](https://github.com/k2b-dev/cloud/issues/4174)) ([9e1f7b1](https://github.com/k2b-dev/cloud/commit/9e1f7b1d491105630d48873b98a5f8db2710a728))
* **core:** error pages show the code large and alone, centred, with two ways out ([#4321](https://github.com/k2b-dev/cloud/issues/4321)) ([f0553c6](https://github.com/k2b-dev/cloud/commit/f0553c6ab61d2974fbde55311628e98806ba1242))
* **core:** Skill and Project access open the shared v2 rights editor ([#4829](https://github.com/k2b-dev/cloud/issues/4829)) ([d98ddee](https://github.com/k2b-dev/cloud/commit/d98ddee0b47746197f91ee94f816308ef1c28193))
* **core:** the Code policy and its groups follow the approved mockup ([#4937](https://github.com/k2b-dev/cloud/issues/4937)) ([90ff4a4](https://github.com/k2b-dev/cloud/commit/90ff4a4076c3c038833ee91c45691dfd19ad182e))
* **core:** v2 admin screens drop heads that only name the place ([#4749](https://github.com/k2b-dev/cloud/issues/4749)) ([9814f8b](https://github.com/k2b-dev/cloud/commit/9814f8b09b2aa185aaab5e2d39904bd5aea284fa))
* **dashboard:** the start page runs on UI v2 with the Board and shows each widget's day, figure and history ([#4658](https://github.com/k2b-dev/cloud/issues/4658)) ([784d607](https://github.com/k2b-dev/cloud/commit/784d6073b542287aacc931e8a8dbd29811a41fdc))
* **files:** a shared file's preview lies on the visitor page like paper ([#5091](https://github.com/k2b-dev/cloud/issues/5091)) ([205b677](https://github.com/k2b-dev/cloud/commit/205b67772b948df1b373ad754aef6caea1ef29e5))
* **files:** template access opens the shared v2 rights editor ([#4827](https://github.com/k2b-dev/cloud/issues/4827)) ([3d8ca2e](https://github.com/k2b-dev/cloud/commit/3d8ca2e170855c8baf9360f258b316b97be44d88))
* **filesv2:** a share's visitor page shows one file with its preview, a folder with its photos, in the Empfang frame ([#4886](https://github.com/k2b-dev/cloud/issues/4886)) ([333bfcc](https://github.com/k2b-dev/cloud/commit/333bfcc342fb51d05268f9ccc7a6e3e2b825a09d))
* **filesv2:** share links, upload inboxes and their password page are v2 visitor pages ([#4854](https://github.com/k2b-dev/cloud/issues/4854)) ([6f6ccdf](https://github.com/k2b-dev/cloud/commit/6f6ccdf3b8e3103db728ea434514edf27d71ac2f))
* **filesv2:** the Files administration runs on UI v2, ported from its mockup ([#4866](https://github.com/k2b-dev/cloud/issues/4866)) ([87b0fe8](https://github.com/k2b-dev/cloud/commit/87b0fe8f57af4c5c43369040fee581ca9782ae2e))
* **filesv2:** the search preview shows a PDF's first page and offers the file for download ([#4800](https://github.com/k2b-dev/cloud/issues/4800)) ([611f4e7](https://github.com/k2b-dev/cloud/commit/611f4e7175b13d8ef6a2ac97692f582a562f4078))
* **gateway-ops:** gateway routes are ported from their mockup: the requests stand free with their errors, one exceptions line ([#4755](https://github.com/k2b-dev/cloud/issues/4755)) ([93a493b](https://github.com/k2b-dev/cloud/commit/93a493b15793c1da97d2425ff5ceb8b2136d526c))
* **gateway-ops:** gateway routes, notifications and capabilities run on UI v2 ([#4238](https://github.com/k2b-dev/cloud/issues/4238)) ([bf3634d](https://github.com/k2b-dev/cloud/commit/bf3634dfb866f75e101939c797df5a88d94ece0e))
* **gateway-ops:** infrastructure and settings records and the service pages run on UI v2 ([#4171](https://github.com/k2b-dev/cloud/issues/4171)) ([8cc6fc3](https://github.com/k2b-dev/cloud/commit/8cc6fc30f29c02a9f636370d6617dd35272b0aaa))
* **gateway-ops:** jobs, workflow runs, deliveries and dead letters are one runs list ([#4205](https://github.com/k2b-dev/cloud/issues/4205)) ([232ca02](https://github.com/k2b-dev/cloud/commit/232ca02455c1f4f12c97d9fb67b04790db914648))
* **gateway-ops:** Metrics drops the head that only named the place ([#4750](https://github.com/k2b-dev/cloud/issues/4750)) ([bca7b6e](https://github.com/k2b-dev/cloud/commit/bca7b6e0d518f67b93a642fbd1d6c5a8e19e817c))
* **gateway-ops:** runs and the open run are ported from their mockup: a hero with its exceptions, job lanes, one line per run ([#4753](https://github.com/k2b-dev/cloud/issues/4753)) ([a6c9c1f](https://github.com/k2b-dev/cloud/commit/a6c9c1fd18650d8351acd74ac6e7ffa9a6e7fe45))
* **gateway-ops:** the check and retention settings are ported from their mockup: each section named on the left, its settings as rows ([#4758](https://github.com/k2b-dev/cloud/issues/4758)) ([95814c9](https://github.com/k2b-dev/cloud/commit/95814c9457a10f42fd8f5823cc55b9ae4f43fa9c))
* **gateway-ops:** the operations overview is ported from its mockup: the hero stands free, the signals are one line ([#4751](https://github.com/k2b-dev/cloud/issues/4751)) ([9045df5](https://github.com/k2b-dev/cloud/commit/9045df53897f49ba1bb0ffea9541015d818a4ed1))
* **grids:** a base exports to a file and a new base comes from one, ported from the v2 mockup ([#4840](https://github.com/k2b-dev/cloud/issues/4840)) ([be22cb5](https://github.com/k2b-dev/cloud/commit/be22cb5b7ab4ae7b84f955805274ecd91e496f59))
* **grids:** a Grids v2 base brings back its backup, and the fields tab offers it ([#4957](https://github.com/k2b-dev/cloud/issues/4957)) ([bc0a6a8](https://github.com/k2b-dev/cloud/commit/bc0a6a83c38b07bbaafa16155c02c12d679d2c56))
* **grids:** a table counts its records and its new records per day ([#4379](https://github.com/k2b-dev/cloud/issues/4379)) ([2ee2651](https://github.com/k2b-dev/cloud/commit/2ee26510ac49e8b07d0c6ca6bb42ea10a0f6c66b))
* **grids:** a table's display settings, ported from the v2 mockup ([#4851](https://github.com/k2b-dev/cloud/issues/4851)) ([726c7b0](https://github.com/k2b-dev/cloud/commit/726c7b0dbbfb43a90f9c8b6ac64bd451ab0c281b))
* **grids:** a table's view shows its records as tiles or as a week calendar, ported from the v2 mockup ([#4848](https://github.com/k2b-dev/cloud/issues/4848)) ([cefec6d](https://github.com/k2b-dev/cloud/commit/cefec6d5a9f8c2d6551d8a2ab69f811c27d88afb))
* **grids:** base and app access open the shared v2 rights editor ([#4830](https://github.com/k2b-dev/cloud/issues/4830)) ([a0bc749](https://github.com/k2b-dev/cloud/commit/a0bc74946bb81f1c9ba637538675517d843f7c9e))
* **grids:** Grids v2 base pages: first start, base home and base settings ([#4933](https://github.com/k2b-dev/cloud/issues/4933)) ([2e1070f](https://github.com/k2b-dev/cloud/commit/2e1070f1b04a0fdeb263f9a4e82d9dbae4fb16c9))
* **grids:** Grids v2 bases live in their own rsql namespace with a directory and grants ([#4916](https://github.com/k2b-dev/cloud/issues/4916)) ([b87abc5](https://github.com/k2b-dev/cloud/commit/b87abc557569614f3d981e3760bf5abf803e09f3))
* **grids:** Grids v2 records are read as pages and written at the revision a screen saw ([#4970](https://github.com/k2b-dev/cloud/issues/4970)) ([0b0de2c](https://github.com/k2b-dev/cloud/commit/0b0de2cf7ace8bad34eaf8503844ec49efec1de6))
* **grids:** Grids v2 shows a table view and a record with the compact list editor ([#4853](https://github.com/k2b-dev/cloud/issues/4853)) ([103dd04](https://github.com/k2b-dev/cloud/commit/103dd04247e603f7a1b580f7dfa1012d2e4b1fda))
* **grids:** Grids v2 starts behind a preview switch with the field configuration and the schema change dialog ([#4849](https://github.com/k2b-dev/cloud/issues/4849)) ([4c0dc43](https://github.com/k2b-dev/cloud/commit/4c0dc4362ff44fefc65bbcb9770c6f23e5eff715))
* **grids:** Grids v2 tables, fields and the base home have an API that speaks the screens' model ([#4950](https://github.com/k2b-dev/cloud/issues/4950)) ([e18bd06](https://github.com/k2b-dev/cloud/commit/e18bd062491dfb40c6b946bb883f5667315974d9))
* **grids:** headless engine keeps base rules inside SQLite on rsql ([#4834](https://github.com/k2b-dev/cloud/issues/4834)) ([2c59a68](https://github.com/k2b-dev/cloud/commit/2c59a681c7ae05ff73602c6da4a9c9a6fbacb91b))
* **grids:** numbers and dates read in the reader's language ([#4374](https://github.com/k2b-dev/cloud/issues/4374)) ([620f91a](https://github.com/k2b-dev/cloud/commit/620f91a1bdd12664e3f6fc194efef72e7fda794d))
* **grids:** publish v2 record and restore events ([#4976](https://github.com/k2b-dev/cloud/issues/4976)) ([be23671](https://github.com/k2b-dev/cloud/commit/be23671fcc73a6624ee9c4e01d39872634e1c108))
* **grids:** schema changes keep stored records valid, with preview, backup and one transaction ([#4926](https://github.com/k2b-dev/cloud/issues/4926)) ([e1e996b](https://github.com/k2b-dev/cloud/commit/e1e996b1c2332624e417b9b439c167da2d21cf9d))
* **grids:** shared documents and public forms are v2 visitor pages ([#4345](https://github.com/k2b-dev/cloud/issues/4345)) ([12dd135](https://github.com/k2b-dev/cloud/commit/12dd13585c161bc3c56b5470acc49adb68c19a60))
* **grids:** the bases overview and base home run on UI v2 ([#4196](https://github.com/k2b-dev/cloud/issues/4196)) ([e5a225b](https://github.com/k2b-dev/cloud/commit/e5a225badd1700fa4eb94b9338ccfc3b4694a667))
* **grids:** the Grids v2 fields tab previews and changes a real base's fields ([#4955](https://github.com/k2b-dev/cloud/issues/4955)) ([9547d13](https://github.com/k2b-dev/cloud/commit/9547d130a1410ceb298aedd4e2473e5952b03aad))
* **grids:** workflow run stats carry a bounded time series ([#4347](https://github.com/k2b-dev/cloud/issues/4347)) ([3fc6db2](https://github.com/k2b-dev/cloud/commit/3fc6db25d8a02b9d147c18f3af91fd12b10e9b10))
* **ipa-hosts:** Hosts run on UI v2 ([#4247](https://github.com/k2b-dev/cloud/issues/4247)) ([243a4bc](https://github.com/k2b-dev/cloud/commit/243a4bc3eb6d524d139544a655a97671737e0a67))
* **mail:** a conversation row opens its menu on a right click, long press or Shift+F10 on UI v2 ([#4599](https://github.com/k2b-dev/cloud/issues/4599)) ([0bd2048](https://github.com/k2b-dev/cloud/commit/0bd20487ce6485a080db06ccf86193da82e94f53))
* **mail:** a draft is read in its mailbox, can be taken over as a new message, and composing is proven robust ([#4947](https://github.com/k2b-dev/cloud/issues/4947)) ([3aa8bd1](https://github.com/k2b-dev/cloud/commit/3aa8bd1a47901260ce71d8c5af96a42c55b8c914))
* **mail:** a draft opens in its editor for writers, and its review page stays for readers and changed reviews on UI v2 ([#4586](https://github.com/k2b-dev/cloud/issues/4586)) ([f7cd2bb](https://github.com/k2b-dev/cloud/commit/f7cd2bb0edc72ccfb6e578ddbf78afcaa0f6d6a9))
* **mail:** a draft that waits for an approval or is no longer one shows on UI v2 ([#4838](https://github.com/k2b-dev/cloud/issues/4838)) ([0189b74](https://github.com/k2b-dev/cloud/commit/0189b744a3d2dd7fc651b2d917bf5669e2a9ae46))
* **mail:** a mail or a whole conversation copies as plain text ([#4833](https://github.com/k2b-dev/cloud/issues/4833)) ([8f53e0b](https://github.com/k2b-dev/cloud/commit/8f53e0b711389de82c221efbddc793206c5331a1))
* **mail:** a mailbox's Code page is ported from its approved mockup ([#4935](https://github.com/k2b-dev/cloud/issues/4935)) ([5010ca4](https://github.com/k2b-dev/cloud/commit/5010ca418f3532abef4afe5942cd8a932a6771e3))
* **mail:** a selection offers v1's bulk actions on UI v2 ([#4600](https://github.com/k2b-dev/cloud/issues/4600)) ([6c6de13](https://github.com/k2b-dev/cloud/commit/6c6de13d14863b4ba2345f9a9fe8a0a4e6ba1eb0))
* **mail:** a sent message on the v2 pilot says what its delivery needs, at its place ([#4614](https://github.com/k2b-dev/cloud/issues/4614)) ([a3a8bc8](https://github.com/k2b-dev/cloud/commit/a3a8bc8e8f9302c9b7a3ea3707a22a2cc7006cb8))
* **mail:** an attachment link unlocks into its download page and says why it cannot be used ([#4841](https://github.com/k2b-dev/cloud/issues/4841)) ([40d4102](https://github.com/k2b-dev/cloud/commit/40d4102cf95401e6335f8af01757e608c819cc46))
* **mail:** an unsaved new message's own window on UI v2 opens it as a draft in its mailbox window ([#4846](https://github.com/k2b-dev/cloud/issues/4846)) ([1388cce](https://github.com/k2b-dev/cloud/commit/1388cce5330b9ef0ff375656bce665a58962054b))
* **mail:** attachments are a read-only source in the file chooser ([#4479](https://github.com/k2b-dev/cloud/issues/4479)) ([52af044](https://github.com/k2b-dev/cloud/commit/52af044cae0e2b42430524482a723d9510c0b243))
* **mail:** Drafts and the Outbox list their entries on UI v2 ([#4590](https://github.com/k2b-dev/cloud/issues/4590)) ([4e12057](https://github.com/k2b-dev/cloud/commit/4e12057e1b068a67ae35da5910a56f0ff347756c))
* **mail:** later and remind me offer times in a submenu and pick any date from a calendar ([#4157](https://github.com/k2b-dev/cloud/issues/4157)) ([84c3397](https://github.com/k2b-dev/cloud/commit/84c3397484c1ebaf3cefeb86a7fb6ff6f2134c91))
* **mail:** Mail runs on UI v2 for everyone ([#5021](https://github.com/k2b-dev/cloud/issues/5021)) ([3fbaa07](https://github.com/k2b-dev/cloud/commit/3fbaa07170a1fd88d5f0d0b817fe0e82112a3c57))
* **mail:** Mail without a mailbox shows its empty and error states on UI v2 ([#4583](https://github.com/k2b-dev/cloud/issues/4583)) ([43e2b7d](https://github.com/k2b-dev/cloud/commit/43e2b7d0464afc4f27ed5e2990d4f62ba7904093))
* **mail:** Mail's v2 landing and draft review keep only heads with real value ([#4740](https://github.com/k2b-dev/cloud/issues/4740)) ([5de1e36](https://github.com/k2b-dev/cloud/commit/5de1e3605dbba73c855127659fcde8e5adaf3e91))
* **mail:** mailbox access opens the shared v2 rights editor ([#4823](https://github.com/k2b-dev/cloud/issues/4823)) ([19b7db5](https://github.com/k2b-dev/cloud/commit/19b7db5cebdc58e8d9fa9ecd6d390bf68d644e2e))
* **mail:** New message chooses its mailbox and sender in a dialog over the mailbox on UI v2 ([#4587](https://github.com/k2b-dev/cloud/issues/4587)) ([330b71a](https://github.com/k2b-dev/cloud/commit/330b71a435ee7375d60be4d8c4b3bec2bb5904c3))
* **mail:** New message opens its draft at once, without choosing a mailbox first, on UI v2 ([#4610](https://github.com/k2b-dev/cloud/issues/4610)) ([06c893b](https://github.com/k2b-dev/cloud/commit/06c893b7e52dd8a25b77075b7a6f9f25cb44874b))
* **mail:** picking a sender of another mailbox moves a new-message draft there ([#4611](https://github.com/k2b-dev/cloud/issues/4611)) ([38faea9](https://github.com/k2b-dev/cloud/commit/38faea97f8d396f003148326dae5ae6bf693963b))
* **mail:** processing existing mail is a step of the mailbox's Code page ([#4490](https://github.com/k2b-dev/cloud/issues/4490)) ([790afb0](https://github.com/k2b-dev/cloud/commit/790afb0e9c055d48dcdc66fcd959741d10d5bdd4))
* **mail:** the empty v2 reader shows the mails received per day of the last year ([#4448](https://github.com/k2b-dev/cloud/issues/4448)) ([3e3259a](https://github.com/k2b-dev/cloud/commit/3e3259aef79c4b00ef5f44760fb4652c60d9d883))
* **mail:** the later calendar takes the place of the times and starts at an offered time ([#4249](https://github.com/k2b-dev/cloud/issues/4249)) ([ec5c3a5](https://github.com/k2b-dev/cloud/commit/ec5c3a5a0b16670ad6b8e1cb4f21969e22958618))
* **mail:** the reader's internal notes can be edited, deleted and loaded further back on UI v2 ([#4602](https://github.com/k2b-dev/cloud/issues/4602)) ([b0e2474](https://github.com/k2b-dev/cloud/commit/b0e247436bb49c0095358476531bf2514f2d45dd))
* **mail:** the reader's summary shows v1's states on UI v2 ([#4601](https://github.com/k2b-dev/cloud/issues/4601)) ([dc465e0](https://github.com/k2b-dev/cloud/commit/dc465e0fc86a11f19e5a8e93bf94125f78a9b9a3))
* **mail:** the retired rules' history is a readable step of the mailbox's Code page ([#4503](https://github.com/k2b-dev/cloud/issues/4503)) ([d41d472](https://github.com/k2b-dev/cloud/commit/d41d4724d2628b4a1d8d4e47b725abb2cf5b7f8b))
* **mail:** the v2 mailbox is ported from the approved mockup ([#4730](https://github.com/k2b-dev/cloud/issues/4730)) ([f1bb2bd](https://github.com/k2b-dev/cloud/commit/f1bb2bdcdf415ff8a1c25a121bbf44c7bd7c0082))
* **mail:** Use as new opens the draft as a window over the mailbox ([#4559](https://github.com/k2b-dev/cloud/issues/4559)) ([15aafc2](https://github.com/k2b-dev/cloud/commit/15aafc2cc0caf2ce0c99604283e08b41aa8ecc5d))
* **notebooks:** a note can carry an icon and a cover ([#4896](https://github.com/k2b-dev/cloud/issues/4896)) ([c7e467d](https://github.com/k2b-dev/cloud/commit/c7e467dcfc71e9a40dce3bf2a029c87e05b31b40))
* **notebooks:** a note's backlinks come one page at a time with their total ([#4422](https://github.com/k2b-dev/cloud/issues/4422)) ([0475e18](https://github.com/k2b-dev/cloud/commit/0475e1816dc7fe08c0f64180ce4a96e0941be576))
* **notebooks:** a note's search preview shows its notebook, tags, outline and opening ([#4801](https://github.com/k2b-dev/cloud/issues/4801)) ([ef5576b](https://github.com/k2b-dev/cloud/commit/ef5576b5faa3a24bd620539df03db441b4134b3c))
* **notebooks:** notebook access opens the shared v2 rights editor ([#4822](https://github.com/k2b-dev/cloud/issues/4822)) ([c329206](https://github.com/k2b-dev/cloud/commit/c3292067546489c70329dac9f62af4613fe90cef))
* **notebooks:** Notebooks opens the notebook used last instead of an overview ([#4289](https://github.com/k2b-dev/cloud/issues/4289)) ([f07f54f](https://github.com/k2b-dev/cloud/commit/f07f54f09d1e32262ed34d5b330ca6b7dce32d33))
* **notebooks:** the notebooks administration runs on UI v2, ported from its mockup ([#4729](https://github.com/k2b-dev/cloud/issues/4729)) ([0ee04af](https://github.com/k2b-dev/cloud/commit/0ee04af28926e589647e88092b1308496222c4a9))
* **notebooks:** the notes list, a note with its details, version history and the Links graph run on UI v2 ([#4204](https://github.com/k2b-dev/cloud/issues/4204)) ([e8cd9e3](https://github.com/k2b-dev/cloud/commit/e8cd9e3c1150f6cfa1f627a9ad449a7b74d86c4f))
* **oauth:** administrators disconnect one person or everyone from a client ([#4371](https://github.com/k2b-dev/cloud/issues/4371)) ([bd2380d](https://github.com/k2b-dev/cloud/commit/bd2380d3741d96d809a008828b66bfbe84f4be08))
* **oauth:** an authorization's consent and error stand in the Empfang frame, as the approved mockup draws them ([#4891](https://github.com/k2b-dev/cloud/issues/4891)) ([baf06ca](https://github.com/k2b-dev/cloud/commit/baf06ca148af28bced5a1a24db8b363ff8d02541))
* **oauth:** OAuth admin and visitor pages render on UI v2 with their forms unchanged ([#4260](https://github.com/k2b-dev/cloud/issues/4260)) ([2efea65](https://github.com/k2b-dev/cloud/commit/2efea65efebff88111a440a43c29b3230da69695))
* **proxy-auth:** Proxy Auth runs on UI v2 ([#4246](https://github.com/k2b-dev/cloud/issues/4246)) ([1048509](https://github.com/k2b-dev/cloud/commit/10485091dc54ab096d845d54f4311df717223ba5))
* **pulse:** Pulse opens the base used last, the switcher is the way in, and admins follow deletions from the sidebar ([#4542](https://github.com/k2b-dev/cloud/issues/4542)) ([3f3c25c](https://github.com/k2b-dev/cloud/commit/3f3c25cdb3a6c7b93c47454b7e332a0cbac68bff))
* **pulse:** pulse runs on UI v2 ([#4198](https://github.com/k2b-dev/cloud/issues/4198)) ([275b712](https://github.com/k2b-dev/cloud/commit/275b7125de0a39dcb2d608d5cb28b87eb0745c80))
* **spaces:** clarify the calendar head and keep phone views visible ([#5031](https://github.com/k2b-dev/cloud/issues/5031)) ([7420237](https://github.com/k2b-dev/cloud/commit/742023761292ead1e036c2a246292d5b88073a3c))
* **spaces:** create calendar items and complete tray tasks with v2 controls ([#5010](https://github.com/k2b-dev/cloud/issues/5010)) ([6bdd058](https://github.com/k2b-dev/cloud/commit/6bdd058dcabcda6bc11c463f3550dd5db778ef28))
* **spaces:** react to items with v2 controls ([#5051](https://github.com/k2b-dev/cloud/issues/5051)) ([fb5f2d0](https://github.com/k2b-dev/cloud/commit/fb5f2d0db84295ec7e12b4746b122a950f6e0a24))
* **spaces:** space access opens the shared v2 rights editor ([#4821](https://github.com/k2b-dev/cloud/issues/4821)) ([712caf5](https://github.com/k2b-dev/cloud/commit/712caf5a47becbca2dbf4ce2ca881610c799c7a7))
* **spaces:** spaces run on UI v2 ([#4197](https://github.com/k2b-dev/cloud/issues/4197)) ([3ad133d](https://github.com/k2b-dev/cloud/commit/3ad133d12950e8927cc123baec7d52c26d16ce2c))
* **spaces:** the board uses v2 controls, and its cards show the due day, full-colour people and the most urgent overdue first ([#4983](https://github.com/k2b-dev/cloud/issues/4983)) ([19966ed](https://github.com/k2b-dev/cloud/commit/19966ed2d299b1146458709ee72338bf2c54e1d2))
* **spaces:** use v2 controls for item creation ([#5011](https://github.com/k2b-dev/cloud/issues/5011)) ([f598a8d](https://github.com/k2b-dev/cloud/commit/f598a8d1fb183ae19913c179a8c257a6922904c2))
* **speedtest:** the public speed test runs on UI v2 ([#4170](https://github.com/k2b-dev/cloud/issues/4170)) ([70fbe4a](https://github.com/k2b-dev/cloud/commit/70fbe4a0cbe0a3e6974dc592bdcea9ac5514da17))
* **ssr:** a pressed link starts its page request before the click, without skipping the server's check ([#4806](https://github.com/k2b-dev/cloud/issues/4806)) ([1a28183](https://github.com/k2b-dev/cloud/commit/1a28183354bb844362675b59b5948ad600da4555))
* **ssr:** island props travel in a comment instead of an escaped attribute ([#4510](https://github.com/k2b-dev/cloud/issues/4510)) ([8b24085](https://github.com/k2b-dev/cloud/commit/8b240854cfb5ab2d21175f753cb23768111dcba0))
* **ssr:** refreshCurrentPath() updates a swappable page in place without losing work, and loaded islands swap a frame sooner ([#4813](https://github.com/k2b-dev/cloud/issues/4813)) ([a134771](https://github.com/k2b-dev/cloud/commit/a1347718d579b99b26b00cf7dc4bb50ba4747a80))
* **stdlib:** a short relative date and time for a quiet line ([#4717](https://github.com/k2b-dev/cloud/issues/4717)) ([df28793](https://github.com/k2b-dev/cloud/commit/df287938c3a22d25ee74352824f4f70ac9ddc48a))
* **stdlib:** DATEV master data for customers, suppliers and account labels ([#4832](https://github.com/k2b-dev/cloud/issues/4832)) ([04d262d](https://github.com/k2b-dev/cloud/commit/04d262d9d56fc396a63b05b0409429fe7128520f)), closes [#4824](https://github.com/k2b-dev/cloud/issues/4824)
* **stdlib:** exact decimal arithmetic for money and quantities ([#4835](https://github.com/k2b-dev/cloud/issues/4835)) ([3341b24](https://github.com/k2b-dev/cloud/commit/3341b24c7b969ae8d2d08cc9fe3d5b9142ad6149))
* **stdlib:** optimistic.create() shows a change at once, reconciles it with the server, and rolls back visibly; Spaces completes tasks with it ([#4817](https://github.com/k2b-dev/cloud/issues/4817)) ([62652c5](https://github.com/k2b-dev/cloud/commit/62652c58713f178469f4245df4900194440f333e))
* **tools:** document to Markdown and Markdown to PDF run on UI v2 ([#4236](https://github.com/k2b-dev/cloud/issues/4236)) ([b3b634c](https://github.com/k2b-dev/cloud/commit/b3b634cc9a6ad6013c77ff5f69d2276e58ae1ca0))
* **tools:** the image converter runs on UI v2 ([#4239](https://github.com/k2b-dev/cloud/issues/4239)) ([c010b2e](https://github.com/k2b-dev/cloud/commit/c010b2ef75929fc6f04f05369762e5d5ced7bb8d))
* **tools:** the photo editor runs on UI v2 ([#4250](https://github.com/k2b-dev/cloud/issues/4250)) ([2952a9d](https://github.com/k2b-dev/cloud/commit/2952a9d3fc5ba00115fe9aef12f47b1c0aae8066))
* **tools:** the Tools catalog and its text, code and security tools run on UI v2 ([#4186](https://github.com/k2b-dev/cloud/issues/4186)) ([f9b9d7a](https://github.com/k2b-dev/cloud/commit/f9b9d7ae8435318f492612a81e580cec1980de28))
* **ui:** a calendar day or week draws a new entry with a finger after a long press and with Shift and the arrows ([#4761](https://github.com/k2b-dev/cloud/issues/4761)) ([e4ada5e](https://github.com/k2b-dev/cloud/commit/e4ada5e6274c1e021f6e91323448d6786b59e5d5))
* **ui:** a calendar head reads "Today ‹ › title", so a longer title never moves Today or the arrows ([#4746](https://github.com/k2b-dev/cloud/issues/4746)) ([075ba11](https://github.com/k2b-dev/cloud/commit/075ba11944a2bc495ef271186548ca7f3883af20))
* **ui:** a calendar host sends only what the first picture draws and loads the rest of a day on +N ([#5007](https://github.com/k2b-dev/cloud/issues/5007)) ([71ec598](https://github.com/k2b-dev/cloud/commit/71ec598b87dba601871fd2947eb9adc83b90f1f3))
* **ui:** a calendar in a v2 Canvas lies flat instead of drawing a card ([#4365](https://github.com/k2b-dev/cloud/issues/4365)) ([32eb7c5](https://github.com/k2b-dev/cloud/commit/32eb7c52bdba40685e1724363f0b9932a03ac8cb))
* **ui:** a compact Prose shows short text a person wrote as text, without tables or large headings ([#4382](https://github.com/k2b-dev/cloud/issues/4382)) ([38b466c](https://github.com/k2b-dev/cloud/commit/38b466c8d0893e192688b24ca9e6a8867efc8415))
* **ui:** a context column stands beside its main column only where there is room, and a detail grows to two columns on a large screen ([#4340](https://github.com/k2b-dev/cloud/issues/4340)) ([ae50d4f](https://github.com/k2b-dev/cloud/commit/ae50d4f4396cdb6ae26357b296abb5c2ea3b1bdc))
* **ui:** a dialog about one thing carries its sign and one line of facts in its head ([#4837](https://github.com/k2b-dev/cloud/issues/4837)) ([09fefb7](https://github.com/k2b-dev/cloud/commit/09fefb7bd2b1b9c39b573c8172e89ead053b6f21))
* **ui:** a group head can carry an action for its group ([#5099](https://github.com/k2b-dev/cloud/issues/5099)) ([a12eee3](https://github.com/k2b-dev/cloud/commit/a12eee34348e294939efebebf67fdd656d13a98c))
* **ui:** a heat calendar shows a year of days in tones of one colour ([#4445](https://github.com/k2b-dev/cloud/issues/4445)) ([1fba4de](https://github.com/k2b-dev/cloud/commit/1fba4decd89772f1157c0c2c2b4526db0f14e3a6))
* **ui:** a line chart takes quiet bands, a colour scale for its line, and a track of bars under it ([#4461](https://github.com/k2b-dev/cloud/issues/4461)) ([0ffa797](https://github.com/k2b-dev/cloud/commit/0ffa797afdffc8080d10ab2e203761ba0fe12f4e))
* **ui:** a list's loading rows keep the place of their mark or avatar ([#5096](https://github.com/k2b-dev/cloud/issues/5096)) ([f8b909e](https://github.com/k2b-dev/cloud/commit/f8b909e6287efb4fd22f41e0ab42e488426c860a))
* **ui:** a long v2 list can be grouped by quiet labels with their counts ([#4696](https://github.com/k2b-dev/cloud/issues/4696)) ([72f7fed](https://github.com/k2b-dev/cloud/commit/72f7fed8e0952cb39b6a1022c385b2b5534ca17e))
* **ui:** a Markdown web link shows the host it leads to ([#4792](https://github.com/k2b-dev/cloud/issues/4792)) ([76176f2](https://github.com/k2b-dev/cloud/commit/76176f2f2d384b0e7d293fe8db262ac6d0917849))
* **ui:** a month calendar counts the entries its host left out in +N ([#4998](https://github.com/k2b-dev/cloud/issues/4998)) ([e03ac27](https://github.com/k2b-dev/cloud/commit/e03ac275279709c54f3fdab67eac9e72e86e5769))
* **ui:** a nav entry can explain itself in a quiet line under its name ([#5069](https://github.com/k2b-dev/cloud/issues/5069)) ([a0f0b61](https://github.com/k2b-dev/cloud/commit/a0f0b611f8ea6e9052a009fad8391a136a8c640b))
* **ui:** a pane's head and its toolbar are one block, a head's search is its symbol, and a row keeps its time beside its deed ([#4537](https://github.com/k2b-dev/cloud/issues/4537)) ([0525fcd](https://github.com/k2b-dev/cloud/commit/0525fcd4b2178fe041b780e77f16f42f74239655))
* **ui:** a person's place in the v2 sidebar leads with their face ([#4695](https://github.com/k2b-dev/cloud/issues/4695)) ([588617d](https://github.com/k2b-dev/cloud/commit/588617d97f116ee8cf5e6abca2c673d9187d08c6))
* **ui:** a plain v2 tile can carry a copy button and its further deeds ([#4682](https://github.com/k2b-dev/cloud/issues/4682)) ([fc24f08](https://github.com/k2b-dev/cloud/commit/fc24f08fec73708b81e2cbb854d7b0c03712a97a))
* **ui:** a quiet v2 warning or failure says it in its word, and the recipe pictures follow the look page ([#4968](https://github.com/k2b-dev/cloud/issues/4968)) ([7eec9b2](https://github.com/k2b-dev/cloud/commit/7eec9b2c2a7358977324474e88ebd1c135523cd6))
* **ui:** a record head carries a quiet line under its name ([#4588](https://github.com/k2b-dev/cloud/issues/4588)) ([452ff53](https://github.com/k2b-dev/cloud/commit/452ff531092f0cc1971d14e704d9ffac84cee48f))
* **ui:** a record's page gets its own tinted head with facts and tabs from RecordHead ([#4650](https://github.com/k2b-dev/cloud/issues/4650)) ([bafe439](https://github.com/k2b-dev/cloud/commit/bafe4394efcd6af81b0507725220635c3b760586))
* **ui:** a row can show it is chosen with a tint alone ([#5067](https://github.com/k2b-dev/cloud/issues/5067)) ([accf4d8](https://github.com/k2b-dev/cloud/commit/accf4d8e8829a5cc971e4dd9c3236555cd27260a))
* **ui:** a small button in a v2 bar gives a finger 44 px ([#4767](https://github.com/k2b-dev/cloud/issues/4767)) ([6d60a81](https://github.com/k2b-dev/cloud/commit/6d60a813881cb058ad4aac36a91cc95cd289ed21))
* **ui:** a space's colour picks from square swatches after its mark in the chosen colour ([#4687](https://github.com/k2b-dev/cloud/issues/4687)) ([fb61d82](https://github.com/k2b-dev/cloud/commit/fb61d82c80af4158151246394b613fec6e7efbec))
* **ui:** a state timeline marks now, keeps runs of seconds visible, and draws planned runs as outlines ([#4344](https://github.com/k2b-dev/cloud/issues/4344)) ([68bb47a](https://github.com/k2b-dev/cloud/commit/68bb47a5199c1cd9f9bb2a8525a31b47f9d0c986))
* **ui:** a status row lead gives way first and keeps its words as hint, its statement carries tinted chips, and measureV2Layout finds text under its neighbour ([#4259](https://github.com/k2b-dev/cloud/issues/4259)) ([dd5ac30](https://github.com/k2b-dev/cloud/commit/dd5ac30cdf70a71ec84106e6e04c9d59d26b1b02))
* **ui:** a v2 action can carry further choices, as a menu button and as a submenu of the bar's "…" ([#4603](https://github.com/k2b-dev/cloud/issues/4603)) ([7da3e46](https://github.com/k2b-dev/cloud/commit/7da3e46981253a85ae06df8586067da2f8b7eb5f))
* **ui:** a v2 activity reads time before place and can be a timeline ([#4716](https://github.com/k2b-dev/cloud/issues/4716)) ([3318692](https://github.com/k2b-dev/cloud/commit/3318692e28a0f584a4ada5aa2a30cbd823f6a8e1))
* **ui:** a v2 bar folds the end's buttons that do not fit into a menu, and its start gives way down to its least ([#4392](https://github.com/k2b-dev/cloud/issues/4392)) ([af69ef8](https://github.com/k2b-dev/cloud/commit/af69ef8f8f30bbfbc0ab8e3ac2bef11cf4615045))
* **ui:** a v2 button bound to a mutation shows it running and reports its failure with retry ([#5089](https://github.com/k2b-dev/cloud/issues/5089)) ([3b1f357](https://github.com/k2b-dev/cloud/commit/3b1f35771744789cd5673e742b27d4bedc4b942a))
* **ui:** a v2 Canvas can be the whole pane, its drawing scrolls inside and what stands under it stays in sight ([#4356](https://github.com/k2b-dev/cloud/issues/4356)) ([b42f1cb](https://github.com/k2b-dev/cloud/commit/b42f1cb52c1a11af14abd720fe8ead241bf617aa))
* **ui:** a v2 colour can be one of a row of swatches, without a code or a picker ([#4678](https://github.com/k2b-dev/cloud/issues/4678)) ([d24be33](https://github.com/k2b-dev/cloud/commit/d24be33b1071531d7fe34cff06ee7bc92c6adcd1))
* **ui:** a v2 danger zone frames the deeds of a page that cannot be taken back ([#4679](https://github.com/k2b-dev/cloud/issues/4679)) ([e7ea533](https://github.com/k2b-dev/cloud/commit/e7ea5333efddfeccb45ac6e1e682f00e30daec38))
* **ui:** a v2 detail can open as a sheet over what it belongs to on the phone ([#4915](https://github.com/k2b-dev/cloud/issues/4915)) ([ec07c06](https://github.com/k2b-dev/cloud/commit/ec07c06d48c9f524059c8290fd25b048d0575a87))
* **ui:** a v2 detail head shows the open object's name once its own head scrolled away ([#4663](https://github.com/k2b-dev/cloud/issues/4663)) ([1ae2389](https://github.com/k2b-dev/cloud/commit/1ae2389acee206ac96dde53c6f8ce6642d193ea3))
* **ui:** a v2 dialog that holds a list or a table can be 720 px wide ([#4779](https://github.com/k2b-dev/cloud/issues/4779)) ([a689bb5](https://github.com/k2b-dev/cloud/commit/a689bb52d38462d0692c7fc4026021b1bf7955a7))
* **ui:** a v2 empty state can show that something went wrong or waits ([#4323](https://github.com/k2b-dev/cloud/issues/4323)) ([4a22492](https://github.com/k2b-dev/cloud/commit/4a2249203ea6f1b8c91911827d3c1513ee9a592e))
* **ui:** a v2 field's link reads as a link, its error carries its sign, and an input can take the page's focus ([#4888](https://github.com/k2b-dev/cloud/issues/4888)) ([be7837d](https://github.com/k2b-dev/cloud/commit/be7837d78aab923316d1b1117089a8390a7b7443))
* **ui:** a v2 link button can download, and addressOf is public ([#4412](https://github.com/k2b-dev/cloud/issues/4412)) ([3e73e47](https://github.com/k2b-dev/cloud/commit/3e73e4770c76a45e81b8d2b34990607381f41a0c))
* **ui:** a v2 list marks now between two rows without moving them ([#4659](https://github.com/k2b-dev/cloud/issues/4659)) ([2cd35a4](https://github.com/k2b-dev/cloud/commit/2cd35a4384133b99a7146e1851a645a9508d3b8a))
* **ui:** a v2 list of rows at levels can draw its tree lines ([#4759](https://github.com/k2b-dev/cloud/issues/4759)) ([25e797e](https://github.com/k2b-dev/cloud/commit/25e797e144aa7c78a743e7b674caf83e731a5697))
* **ui:** a v2 menu entry can carry a data colour as a dot before its words ([#4457](https://github.com/k2b-dev/cloud/issues/4457)) ([9d05e36](https://github.com/k2b-dev/cloud/commit/9d05e3622b33c194af32a1c8ddc183d9d0d89cdb))
* **ui:** a v2 nav holds a search, a main action and an app's own list, which is the phone's page ([#4443](https://github.com/k2b-dev/cloud/issues/4443)) ([d9714e7](https://github.com/k2b-dev/cloud/commit/d9714e7dcd9cddaef0434766f3bb448a95d322b2))
* **ui:** a v2 notice can stand as a card in a reading column ([#4701](https://github.com/k2b-dev/cloud/issues/4701)) ([a41e0fc](https://github.com/k2b-dev/cloud/commit/a41e0fcbc5814e7d68ca81833659a40a1567c74f))
* **ui:** a v2 page can take its accent from data, with readable ink ([#4567](https://github.com/k2b-dev/cloud/issues/4567)) ([e7123d5](https://github.com/k2b-dev/cloud/commit/e7123d586a704025ea97149a2433ad3e0c98bf5f))
* **ui:** a v2 page whose question is a number leads with its figures ([#4694](https://github.com/k2b-dev/cloud/issues/4694)) ([638645c](https://github.com/k2b-dev/cloud/commit/638645c4195ec528b151b48a9ca9b50051d2cc0e))
* **ui:** a v2 pane prints alone, at its full length and without its controls ([#4617](https://github.com/k2b-dev/cloud/issues/4617)) ([68d3f87](https://github.com/k2b-dev/cloud/commit/68d3f87b9e0bd955ccefe5885b8b47a9a240cb1a))
* **ui:** a v2 pane whose content brings its own head keeps its way back alone ([#4768](https://github.com/k2b-dev/cloud/issues/4768)) ([28ac5f2](https://github.com/k2b-dev/cloud/commit/28ac5f27dc92e65591c92dd6becf0d581b89ffe8))
* **ui:** a v2 RangeBar shows a range on a shared scale, and a v2 icon takes a data colour ([#4442](https://github.com/k2b-dev/cloud/issues/4442)) ([f34ea3d](https://github.com/k2b-dev/cloud/commit/f34ea3dcfef792aea291ae35f7bbc644cfd58589))
* **ui:** a v2 record head can take a long name on two lines on the phone and a square mark for a place ([#4569](https://github.com/k2b-dev/cloud/issues/4569)) ([cfc8476](https://github.com/k2b-dev/cloud/commit/cfc8476ea9fb93fffffd04c91676314906f552d3))
* **ui:** a v2 record's facts share one label column, and a fact can quote a person's words ([#4675](https://github.com/k2b-dev/cloud/issues/4675)) ([cdfd934](https://github.com/k2b-dev/cloud/commit/cdfd934a60715aea6352cbb7662659fecb3c140d))
* **ui:** a v2 Row in ported markup starts at the port's column edge ([#4731](https://github.com/k2b-dev/cloud/issues/4731)) ([14ffd1f](https://github.com/k2b-dev/cloud/commit/14ffd1f91222706e8fc5bfd839d261779272caff))
* **ui:** a v2 row of a run or a job leads with the dot of its state ([#4674](https://github.com/k2b-dev/cloud/issues/4674)) ([7e4d211](https://github.com/k2b-dev/cloud/commit/7e4d211c6464b799d34fe0fff8b48d0d8d124727))
* **ui:** a v2 row stands at a level in a flat list ([#4427](https://github.com/k2b-dev/cloud/issues/4427)) ([d759624](https://github.com/k2b-dev/cloud/commit/d7596240e4e9281b2b4a7bc001e936509480e0b6))
* **ui:** a v2 row's symbol can carry the data colour of what it belongs to ([#4666](https://github.com/k2b-dev/cloud/issues/4666)) ([75eddeb](https://github.com/k2b-dev/cloud/commit/75eddebd5d5bd37195a0a328c09ba97c8e3b3b26))
* **ui:** a v2 section head can carry a quiet note after its count, such as the day ([#4698](https://github.com/k2b-dev/cloud/issues/4698)) ([f4d2309](https://github.com/k2b-dev/cloud/commit/f4d23091f96708292ed2507a67575272478191a1))
* **ui:** a v2 segmented control chooses one of a few values in one frame ([#4688](https://github.com/k2b-dev/cloud/issues/4688)) ([6e5e060](https://github.com/k2b-dev/cloud/commit/6e5e060b8a0b67fa834ea076dce56c8935d94a6e))
* **ui:** a v2 sidebar entry can say what it shows to a screen reader ([#4774](https://github.com/k2b-dev/cloud/issues/4774)) ([bb7a486](https://github.com/k2b-dev/cloud/commit/bb7a48630f7064c162fb7592a633c6ee72c89eac))
* **ui:** a v2 split button offers the main way and a menu of the other ways ([#4661](https://github.com/k2b-dev/cloud/issues/4661)) ([613cc41](https://github.com/k2b-dev/cloud/commit/613cc41d649e4047f87efe5360203168771ce661))
* **ui:** a v2 state can be neutral, open or running beside ok, warn and bad ([#4693](https://github.com/k2b-dev/cloud/issues/4693)) ([5fb7fc1](https://github.com/k2b-dev/cloud/commit/5fb7fc192bc536683e51de26bb2f17a584812bab))
* **ui:** a v2 state can be quiet, its dot and word without the tinted round ([#4326](https://github.com/k2b-dev/cloud/issues/4326)) ([2e06496](https://github.com/k2b-dev/cloud/commit/2e064964a44a4ba4c0a9bf2956bdfc7a17899232))
* **ui:** a v2 status row signs its state and keeps its figures on the phone ([#4843](https://github.com/k2b-dev/cloud/issues/4843)) ([010daa0](https://github.com/k2b-dev/cloud/commit/010daa07527060a0ade3a63fe577f164108d87c3))
* **ui:** a v2 tab can show a symbol of the app's choosing after its name, with words for screen readers ([#5023](https://github.com/k2b-dev/cloud/issues/5023)) ([a551d7d](https://github.com/k2b-dev/cloud/commit/a551d7d43f380c3b3627b90c68ef66990b9130ef))
* **ui:** a v2 table column can take the rest of the row so the columns after it keep their widths ([#4670](https://github.com/k2b-dev/cloud/issues/4670)) ([ebcfd6e](https://github.com/k2b-dev/cloud/commit/ebcfd6ee82400b3e51ae8e9920c5b9119448c01b))
* **ui:** a v2 task row ticks off with a round tick in its lead ([#4656](https://github.com/k2b-dev/cloud/issues/4656)) ([753137c](https://github.com/k2b-dev/cloud/commit/753137c2ec04619d38ffdc3beefaf4ca14583797))
* **ui:** a v2 toast offers a link or a deed in words of its own ([#4995](https://github.com/k2b-dev/cloud/issues/4995)) ([6015aa3](https://github.com/k2b-dev/cloud/commit/6015aa33472add48a7cdc06781613e2e0fd1fbb5))
* **ui:** a v2 workspace holds the page as a whole across its list and detail in its top ([#4864](https://github.com/k2b-dev/cloud/issues/4864)) ([7813983](https://github.com/k2b-dev/cloud/commit/7813983e08e4778e21623d82d0a56c3b9cc4118b))
* **ui:** a worded v2 menu in a narrow head keeps only its symbol, as its buttons do ([#4734](https://github.com/k2b-dev/cloud/issues/4734)) ([52893ac](https://github.com/k2b-dev/cloud/commit/52893ace2339939caf461b2ae572a315b2e2dfc3))
* **ui:** after a touch on a v2 table head its column grips take a 44 px target, and a focus in the head shows them ([#4435](https://github.com/k2b-dev/cloud/issues/4435)) ([1ed5465](https://github.com/k2b-dev/cloud/commit/1ed5465021cbd2ab9c6940852d6a402cfac66aac))
* **ui:** an amount chip shows its direction in neutral colours instead of the AI tint ([#5065](https://github.com/k2b-dev/cloud/issues/5065)) ([100d56d](https://github.com/k2b-dev/cloud/commit/100d56d7842da2e5dee06f9aabf3b27f4bd8fae2))
* **ui:** an identical toast replaces the one already shown ([#4745](https://github.com/k2b-dev/cloud/issues/4745)) ([8ef4e57](https://github.com/k2b-dev/cloud/commit/8ef4e579510f31155f826fa948364b015ad42ff2))
* **ui:** apps can colour money in and out, and an amount can stand as a quiet mark in a row ([#5087](https://github.com/k2b-dev/cloud/issues/5087)) ([6cbf5f3](https://github.com/k2b-dev/cloud/commit/6cbf5f3b5eda3c943e59477914b829a5179ce950))
* **ui:** browser tests count what a person sees, not the parts a component keeps undrawn ([#4974](https://github.com/k2b-dev/cloud/issues/4974)) ([2d6dffd](https://github.com/k2b-dev/cloud/commit/2d6dffd108b9e404878223c353f13be84087ce84))
* **ui:** calendar entries are tinted boxes without an accent stripe, and free time is a quiet pill ([#4770](https://github.com/k2b-dev/cloud/issues/4770)) ([ef3db4f](https://github.com/k2b-dev/cloud/commit/ef3db4f3aa3bf79aa799d7ae07efc21c3d727a9c))
* **ui:** every scrollbar is a thin quiet thumb without a track ([#4862](https://github.com/k2b-dev/cloud/issues/4862)) ([b102da9](https://github.com/k2b-dev/cloud/commit/b102da9189cf3bb8e671bf5f6aae2cf9ebf3edd8))
* **ui:** field rows line up their labels and controls, and fields take amounts and self-labelled consent ([#5092](https://github.com/k2b-dev/cloud/issues/5092)) ([f8385f7](https://github.com/k2b-dev/cloud/commit/f8385f72aca456e26041a1d57fbe4934f5952b54))
* **ui:** let calendar hosts compose compact toolbars ([#5042](https://github.com/k2b-dev/cloud/issues/5042)) ([5624d9d](https://github.com/k2b-dev/cloud/commit/5624d9d6fa302b0088316440d1a3219f7bdff4ae))
* **ui:** pane and column widths survive a reload, the same on the server and in the browser ([#5085](https://github.com/k2b-dev/cloud/issues/5085)) ([816414b](https://github.com/k2b-dev/cloud/commit/816414bdbd6d15e11ad3ba39953ba2d9cb59bdc7))
* **ui:** people's faces spread over eleven hues that stay readable and apart, also for colour-blind people ([#4530](https://github.com/k2b-dev/cloud/issues/4530)) ([6a644ae](https://github.com/k2b-dev/cloud/commit/6a644ae24f39c75110c11526d7e71cf34cde9532))
* **ui:** phone form fields are 44 px high with 16 px text, so iOS no longer zooms on focus ([#5012](https://github.com/k2b-dev/cloud/issues/5012)) ([9d18d5a](https://github.com/k2b-dev/cloud/commit/9d18d5a2077314c3ddc6636d6fe26f739dc67727))
* **ui:** selectable grid rows with two lines of data stand at 52 px ([#5097](https://github.com/k2b-dev/cloud/issues/5097)) ([78b93e5](https://github.com/k2b-dev/cloud/commit/78b93e5ae055db90c47793f782745c7e4b88db93))
* **ui:** Text mono sets words read sign by sign, such as routes and IDs, in monospace ([#4585](https://github.com/k2b-dev/cloud/issues/4585)) ([be95897](https://github.com/k2b-dev/cloud/commit/be9589775659d5015ffb16b3e9580bce35bcc7fa))
* **ui:** the button that hides a v2 sidebar ends the Nav's title row ([#4712](https://github.com/k2b-dev/cloud/issues/4712)) ([b0040b8](https://github.com/k2b-dev/cloud/commit/b0040b82d0d1c7582a4ee8795cef7137ad14a4fd))
* **ui:** the filter line's own deeds are quiet words without frame or chevron ([#4855](https://github.com/k2b-dev/cloud/issues/4855)) ([b8f2b43](https://github.com/k2b-dev/cloud/commit/b8f2b436457b6006f745fcafa545e85d03a5672d))
* **ui:** the Markdown editors' toolbars follow v2 inside a v2 screen ([#4243](https://github.com/k2b-dev/cloud/issues/4243)) ([1c7cdec](https://github.com/k2b-dev/cloud/commit/1c7cdec5fe997738fabc8a30c7abd32a5c96f187))
* **ui:** the open tab's line takes the app's colour ([#5040](https://github.com/k2b-dev/cloud/issues/5040)) ([28c84c1](https://github.com/k2b-dev/cloud/commit/28c84c1d918e3cdacac9bc1be84efcb866a2443f))
* **ui:** the v2 frame renders on the server and only its controls load script ([#4230](https://github.com/k2b-dev/cloud/issues/4230)) ([9d5282c](https://github.com/k2b-dev/cloud/commit/9d5282c909229d328af375bb75bffcbbe4336ba9))
* **ui:** the v2 Nav holds the app's search beside its main action at the top of the sidebar ([#4725](https://github.com/k2b-dev/cloud/issues/4725)) ([ca008be](https://github.com/k2b-dev/cloud/commit/ca008bed7816ccb3473578e045ca7616575a4e1f))
* **ui:** the week's day heads show the weekday and the number without a load line ([#4773](https://github.com/k2b-dev/cloud/issues/4773)) ([3140e57](https://github.com/k2b-dev/cloud/commit/3140e57d1928bfe13ec04e96b01b2b86d2a8fc69))
* **ui:** Ticks show one state per time slot, ok soft in the app colour and a failure red ([#4353](https://github.com/k2b-dev/cloud/issues/4353)) ([4f6229f](https://github.com/k2b-dev/cloud/commit/4f6229f00c0707f7e9e5c3a17fb91c4c1b01b8f3))
* **ui:** v2 a first start stands in the middle of the page, with tiles that share a row ([#4477](https://github.com/k2b-dev/cloud/issues/4477)) ([64b0c8a](https://github.com/k2b-dev/cloud/commit/64b0c8ac42f1ac5c31a807603a3aea9f43692d8c))
* **ui:** v2 a start card previews what it makes and opens it with one press ([#4505](https://github.com/k2b-dev/cloud/issues/4505)) ([18db15b](https://github.com/k2b-dev/cloud/commit/18db15b7e9269ac19a9894b78dead196a8a32656))
* **ui:** v2 Board arranges the tiles of an overview in a grid ([#4643](https://github.com/k2b-dev/cloud/issues/4643)) ([218655e](https://github.com/k2b-dev/cloud/commit/218655e651a5bba7e11bcf7ffa26f712db613303))
* **ui:** v2 choices show faces and take several, sliders read a unit, selects keep an address's domain ([#4267](https://github.com/k2b-dev/cloud/issues/4267)) ([829441b](https://github.com/k2b-dev/cloud/commit/829441b431d82dc3cdd38b88fb9cd61aaafa8baa))
* **ui:** v2 Cover shows a banner picture across a page or detail ([#4554](https://github.com/k2b-dev/cloud/issues/4554)) ([f259f2a](https://github.com/k2b-dev/cloud/commit/f259f2af8e9281083fc9604310238269411f9280))
* **ui:** v2 folders and settings read at a glance ([#4223](https://github.com/k2b-dev/cloud/issues/4223)) ([e444b79](https://github.com/k2b-dev/cloud/commit/e444b7977bed835a338fa14ccbbc23f641ff4925))
* **ui:** v2 has a time field, a moment of day and time, and a row of chips for several short choices such as weekdays ([#4958](https://github.com/k2b-dev/cloud/issues/4958)) ([701678e](https://github.com/k2b-dev/cloud/commit/701678e062f0847e7d3f2906d0c02869aabc3560))
* **ui:** v2 head controls stay on the phone, and only the floating button's twin and a detail's close leave the head ([#4373](https://github.com/k2b-dev/cloud/issues/4373)) ([edaab8e](https://github.com/k2b-dev/cloud/commit/edaab8e76c74ede8b5ff40ada00f6a16420a92b5))
* **ui:** v2 key figures stand as the approved statements draw them, and a ported screen takes them as Figures.List ([#4928](https://github.com/k2b-dev/cloud/issues/4928)) ([b42bc68](https://github.com/k2b-dev/cloud/commit/b42bc6858a533d3bd03dd8e7655430a49ae363a0))
* **ui:** v2 navigation and tables show trees ([#4187](https://github.com/k2b-dev/cloud/issues/4187)) ([4fca75e](https://github.com/k2b-dev/cloud/commit/4fca75ebda3681c9170b37b31edbddd00938512c))
* **ui:** v2 pages announce state changes to assistive technology through one live region ([#4341](https://github.com/k2b-dev/cloud/issues/4341)) ([8d5566d](https://github.com/k2b-dev/cloud/commit/8d5566d8ac48439c44f254a8422ca0144de96bd3))
* **ui:** v2 RangeBar shows several ranges in one row ([#4553](https://github.com/k2b-dev/cloud/issues/4553)) ([4d91e8e](https://github.com/k2b-dev/cloud/commit/4d91e8e6fd12110370c88f4481274e0c26d52fc1))
* **ui:** v2 Rating lets people rate with 1 to 5 stars ([#4555](https://github.com/k2b-dev/cloud/issues/4555)) ([e6422ea](https://github.com/k2b-dev/cloud/commit/e6422eaee7e5e5b2912f1c0a91b4240fc2ac8f75))
* **ui:** v2 reactions show a chip per emoji with its count and add one with + ([#4662](https://github.com/k2b-dev/cloud/issues/4662)) ([c7b9c46](https://github.com/k2b-dev/cloud/commit/c7b9c468bd7bbcae90ab872ad1dd02bec7df70cb))
* **ui:** v2 reading text inside a row or a drawing starts on the entry's edge ([#4680](https://github.com/k2b-dev/cloud/issues/4680)) ([04d8458](https://github.com/k2b-dev/cloud/commit/04d8458a02723dd33827a8f049b1659e5051aa4a))
* **ui:** v2 rows can be chosen from the row and dragged onto a sidebar place ([#4604](https://github.com/k2b-dev/cloud/issues/4604)) ([f31724f](https://github.com/k2b-dev/cloud/commit/f31724f080a5e8b56c4f9deb98a997c1d6ca4f6d))
* **ui:** v2 rows part with a quiet line, and the open row takes the tint of the app it belongs to ([#4355](https://github.com/k2b-dev/cloud/issues/4355)) ([0190356](https://github.com/k2b-dev/cloud/commit/01903569451c0088cba04fe66356fe20beb3c502))
* **ui:** v2 settings keep their changes in a draft, and a floating bar offers to discard or save them ([#4654](https://github.com/k2b-dev/cloud/issues/4654)) ([9de248e](https://github.com/k2b-dev/cloud/commit/9de248e5d055ddbcda03b0859d8f386f8d88b0ac))
* **ui:** v2 sparks side by side share one scale with max ([#4527](https://github.com/k2b-dev/cloud/issues/4527)) ([319a184](https://github.com/k2b-dev/cloud/commit/319a184982ecbd475ba145ba327785f72815e25f))
* **ui:** v2 table names give way to their marks, measureV2Layout sees controls that stick out, and a list section can fold ([#4366](https://github.com/k2b-dev/cloud/issues/4366)) ([87a9566](https://github.com/k2b-dev/cloud/commit/87a956610d34ed90cddd73cdd75b394cd7af1668))
* **ui:** v2 things and people show their face ([#4208](https://github.com/k2b-dev/cloud/issues/4208)) ([0180631](https://github.com/k2b-dev/cloud/commit/018063197b24d51dbc49c0af12cf760d9cf941bb))
* **ui:** v2 Tools sets a card's icon buttons at the small size ([#4989](https://github.com/k2b-dev/cloud/issues/4989)) ([cf36440](https://github.com/k2b-dev/cloud/commit/cf364409e0dacfb45f91c87054067901f50360a8))
* **venue:** menu images are stored as files and served by address ([#4577](https://github.com/k2b-dev/cloud/issues/4577)) ([cea26d1](https://github.com/k2b-dev/cloud/commit/cea26d17bd0b57d70c939900460b784c895530aa))
* **venue:** the guest page and its feedback page run on UI v2 ([#4565](https://github.com/k2b-dev/cloud/issues/4565)) ([897b840](https://github.com/k2b-dev/cloud/commit/897b84001f2233f7174e5817b2ad82e16ed2d5da))
* **venue:** the guest pages stand in the Empfang frame with the venue's own face ([#4873](https://github.com/k2b-dev/cloud/issues/4873)) ([640439d](https://github.com/k2b-dev/cloud/commit/640439d1184cf6776298e516752463fcb6ec4865))
* **venue:** the public page's section dialog and free time in the sign-up run on UI v2 ([#4966](https://github.com/k2b-dev/cloud/issues/4966)) ([3afff30](https://github.com/k2b-dev/cloud/commit/3afff3017fd5da689e1ea0bd3050ba7eb1ed82cd))
* **venue:** the schedule dialogs, colour and images of a venue's settings run on UI v2 ([#4949](https://github.com/k2b-dev/cloud/issues/4949)) ([030514e](https://github.com/k2b-dev/cloud/commit/030514e0912270b24e1316ff0eb34877d683fc77))
* **venue:** the venue list returns pages of 100, newest first, with a name search, and the CLI, switcher and overview page through it ([#4533](https://github.com/k2b-dev/cloud/issues/4533)) ([0094153](https://github.com/k2b-dev/cloud/commit/0094153a1dd988d1e2f4c2ce9b154bbff406fcc5))
* **venue:** venue access opens the shared v2 rights editor ([#4825](https://github.com/k2b-dev/cloud/issues/4825)) ([3ab0cb4](https://github.com/k2b-dev/cloud/commit/3ab0cb4221cde14a6fb66343cbf6204e9b119458))
* **venue:** venue runs on UI v2 ([#4199](https://github.com/k2b-dev/cloud/issues/4199)) ([1b2b82c](https://github.com/k2b-dev/cloud/commit/1b2b82cbb4333f0d63305a19a79dc6f1974caa78))
* **weather:** a place is ported from its approved mockup ([#4927](https://github.com/k2b-dev/cloud/issues/4927)) ([bac7281](https://github.com/k2b-dev/cloud/commit/bac728149229a3f24370ccd546f8308c4e38edbb))
* **weather:** weather runs on UI v2 ([#4179](https://github.com/k2b-dev/cloud/issues/4179)) ([4b89441](https://github.com/k2b-dev/cloud/commit/4b894410c73fe340308c8341ce65dc9f71a690f9))


### Bug Fixes

* **accounts:** remove values no page reads ([#4400](https://github.com/k2b-dev/cloud/issues/4400)) ([3668b49](https://github.com/k2b-dev/cloud/commit/3668b492cd8a50f6ed32e6f17112c63110970b25))
* **ai:** Gustav names what Code writes into a chat "Code" and the alarm budget "Wecker und Code" ([#4781](https://github.com/k2b-dev/cloud/issues/4781)) ([4ede2bc](https://github.com/k2b-dev/cloud/commit/4ede2bc37eda318c103cb8806d5ab73e81c91442))
* **assistant:** test approval deadlines with a controlled clock ([#4919](https://github.com/k2b-dev/cloud/issues/4919)) ([07d39be](https://github.com/k2b-dev/cloud/commit/07d39bef80687379fb9e15d0baecff20a2eb1820))
* **assistant:** wait for history search reset before archive selection ([#4921](https://github.com/k2b-dev/cloud/issues/4921)) ([73627e3](https://github.com/k2b-dev/cloud/commit/73627e3370f3416799b9b7cec80ce8db7f795b87)), closes [#4911](https://github.com/k2b-dev/cloud/issues/4911)
* **chat:** avoid pool starvation during permission checks ([#5128](https://github.com/k2b-dev/cloud/issues/5128)) ([c2cbdff](https://github.com/k2b-dev/cloud/commit/c2cbdffe53f28c5d78e231e1156d9c84607df3dd))
* **chat:** the 5,000-member cap test deletes its people outside the test's budget ([#4591](https://github.com/k2b-dev/cloud/issues/4591)) ([caaecce](https://github.com/k2b-dev/cloud/commit/caaecceadba1885cdb760f87f5fbb551ff98b621))
* **chat:** the dialog test fails only the dialogs' chunk, so the info's own load never covers its head ([#4638](https://github.com/k2b-dev/cloud/issues/4638)) ([6a117f5](https://github.com/k2b-dev/cloud/commit/6a117f5fbfc43c2b57d0973a2a5b1870998bf9c3))
* **chat:** the info stands beside the chat wherever the split holds both ([#4598](https://github.com/k2b-dev/cloud/issues/4598)) ([7d40372](https://github.com/k2b-dev/cloud/commit/7d40372481047575dfc69c2528f29bac7e658089))
* **ci:** a process a test leaves running is named and stopped, so it cannot hold a unit shard until the job timeout ([#4754](https://github.com/k2b-dev/cloud/issues/4754)) ([55f81e2](https://github.com/k2b-dev/cloud/commit/55f81e296e991d4d5e29a0dfdb48c5a857009a6f))
* **ci:** a suite the time budget cuts raises its weight, and ui v2's measured weight plans it into a shard it fits ([#4595](https://github.com/k2b-dev/cloud/issues/4595)) ([1d4249f](https://github.com/k2b-dev/cloud/commit/1d4249fe17741e8fa187665d7e8f6d08cc7c0595))
* **ci:** distinguish packed consumer release-age blocks ([#4924](https://github.com/k2b-dev/cloud/issues/4924)) ([13c61bc](https://github.com/k2b-dev/cloud/commit/13c61bc0c0fc2e9808c87662d8effaec294d9e06))
* **ci:** no single unit suite fills a shard: Mail rest and ui v2 split, weights from measured runs ([#4689](https://github.com/k2b-dev/cloud/issues/4689)) ([685c58d](https://github.com/k2b-dev/cloud/commit/685c58d2e2b7c3a4af0fda00240c1a60503344ef))
* **ci:** refresh WebKit shard weights for new browser flows ([#5016](https://github.com/k2b-dev/cloud/issues/5016)) ([1e96769](https://github.com/k2b-dev/cloud/commit/1e96769df671ba457baf9c8173a3b277e5d04265))
* **ci:** release checks pass an oversized release PR that release-please releases ([#5100](https://github.com/k2b-dev/cloud/issues/5100)) ([bc3ac00](https://github.com/k2b-dev/cloud/commit/bc3ac00b274238669b406ff88bafb35bfd3bafdd))
* **ci:** retry transient release PR reads within their deadline ([#5050](https://github.com/k2b-dev/cloud/issues/5050)) ([6675606](https://github.com/k2b-dev/cloud/commit/6675606d0ac660d0aedecf77176e190fb1951580))
* **ci:** thirty WebKit shards on fresh measured times keep room for the browser tests that arrive ([#4776](https://github.com/k2b-dev/cloud/issues/4776)) ([cb194d8](https://github.com/k2b-dev/cloud/commit/cb194d8811b58f0ebe5e900202cb21446917c3b2))
* **ci:** unit shards balance by fresh measured times, and the slowest suites split ([#4404](https://github.com/k2b-dev/cloud/issues/4404)) ([723464e](https://github.com/k2b-dev/cloud/commit/723464eb40fde2c9b94247f5296973995f181268))
* **ci:** WebKit shards plan by fresh measured times, in twenty-five shards ([#4474](https://github.com/k2b-dev/cloud/issues/4474)) ([efe7765](https://github.com/k2b-dev/cloud/commit/efe7765603cad74d0c88ba1ffb137f9a6d778c7f))
* **cli:** isolate client credential flows and control token time ([#5035](https://github.com/k2b-dev/cloud/issues/5035)) ([0aaa08a](https://github.com/k2b-dev/cloud/commit/0aaa08a8e962c4500a3b9878559dd535b522ba6f))
* **cli:** remove unused release filesystem imports ([#4959](https://github.com/k2b-dev/cloud/issues/4959)) ([d777416](https://github.com/k2b-dev/cloud/commit/d777416aa60627b223b5eaf1b674b67b760ec580))
* **cli:** the release test no longer imports readlink it never uses ([#4875](https://github.com/k2b-dev/cloud/issues/4875)) ([2184234](https://github.com/k2b-dev/cloud/commit/2184234310bfa0c00f0b92c130ad9c3db86292f5))
* **cloud:** a page whose Plex faces miss the first frame keeps the fallback in WebKit too ([#4634](https://github.com/k2b-dev/cloud/issues/4634)) ([b684067](https://github.com/k2b-dev/cloud/commit/b684067023bb8b09cce3eca37478b7d5fb79e2a5))
* **cloud:** a page without the shell reads none of the shell's data ([#4894](https://github.com/k2b-dev/cloud/issues/4894)) ([81014ef](https://github.com/k2b-dev/cloud/commit/81014efdd34ce600def2fe009632e715526dda0a))
* **cloud:** a test starts only after the index builds of earlier tests ended, and a second build request in one process joins the running build ([#4883](https://github.com/k2b-dev/cloud/issues/4883)) ([be05c43](https://github.com/k2b-dev/cloud/commit/be05c4351c9a94f616b64d3fe6e64650751c1504))
* **cloud:** calendar sources check each time zone once instead of once per item ([#4652](https://github.com/k2b-dev/cloud/issues/4652)) ([1eae756](https://github.com/k2b-dev/cloud/commit/1eae7569910e1a6adc7d466615e6eae3803e5605))
* **cloud:** concurrent index builds start in the background and never hold startup ([#4489](https://github.com/k2b-dev/cloud/issues/4489)) ([b6fa259](https://github.com/k2b-dev/cloud/commit/b6fa25903c0899acf3aab8cb0867b48d4de0e0a8))
* **cloud:** control collection refresh burst timing ([#5052](https://github.com/k2b-dev/cloud/issues/5052)) ([a32fd73](https://github.com/k2b-dev/cloud/commit/a32fd737405d8bbc650e7010746ec82f15c2152d))
* **cloud:** control presence-code rollover in registration tests ([#5056](https://github.com/k2b-dev/cloud/issues/5056)) ([92890ff](https://github.com/k2b-dev/cloud/commit/92890ffd6a143e75a6bc53f0a754c17f1b8470a9))
* **cloud:** keep approval fixture endpoints distinct ([#5073](https://github.com/k2b-dev/cloud/issues/5073)) ([7916d01](https://github.com/k2b-dev/cloud/commit/7916d014d1220fccb73f061a5abf866c4d4ebb29))
* **cloud:** no icon stands as an empty box for a filled Tabler name ([#4560](https://github.com/k2b-dev/cloud/issues/4560)) ([e79bd17](https://github.com/k2b-dev/cloud/commit/e79bd1790c386970d9973923a0047774c471822f))
* **cloud:** the maintenance notice says only when saving works again ([#5017](https://github.com/k2b-dev/cloud/issues/5017)) ([375ef72](https://github.com/k2b-dev/cloud/commit/375ef72671b9ad8f9caee12b2bf3d03e0b08925c))
* **cloud:** the shell passes axe around every v2 page: a named rail, notices in a landmark, a profile button named by what it shows ([#4737](https://github.com/k2b-dev/cloud/issues/4737)) ([aadfd22](https://github.com/k2b-dev/cloud/commit/aadfd225c626393ecbd9c0c24be7895cd42ef6e2))
* **cloud:** the view block test waits for the loading state to leave before it measures ([#4615](https://github.com/k2b-dev/cloud/issues/4615)) ([a32531e](https://github.com/k2b-dev/cloud/commit/a32531e87f77f6156fcfcfacbdee8b65b7c159b0))
* **core:** a Plex face that arrives late no longer changes the width of what a Cloud page already shows ([#4545](https://github.com/k2b-dev/cloud/issues/4545)) ([4539431](https://github.com/k2b-dev/cloud/commit/453943163b1aa62e406695073632a113c8eacd37))
* **core:** AI admin statement pins hold when another test file empties the shared settings cache ([#4630](https://github.com/k2b-dev/cloud/issues/4630)) ([61b7a1f](https://github.com/k2b-dev/cloud/commit/61b7a1f293e30546310792310697e9ddde1a3b7d))
* **core:** an app's keys name all their creators in one statement ([#4539](https://github.com/k2b-dev/cloud/issues/4539)) ([e0f4baf](https://github.com/k2b-dev/cloud/commit/e0f4baf97b19dafa74851c96af16deb087932df7))
* **core:** keep metadata repair sorting aligned with its cursor ([#5028](https://github.com/k2b-dev/cloud/issues/5028)) ([77b503a](https://github.com/k2b-dev/cloud/commit/77b503a4847b9a8e3ba3fbb0a0b02d2fb18ff9d7))
* **core:** the Code page test preloads Plex as a Cloud page does, so WebKit measures its server page and first render alike ([#4618](https://github.com/k2b-dev/cloud/issues/4618)) ([c6a0f66](https://github.com/k2b-dev/cloud/commit/c6a0f66444f735bede0fefca32d4e96addcf46bb))
* **core:** the Code statement test no longer depends on the order of two parallel reads ([#4582](https://github.com/k2b-dev/cloud/issues/4582)) ([44f2e94](https://github.com/k2b-dev/cloud/commit/44f2e94c5fec36f8d00061d487867451f118d451))
* **core:** the Core admin browser test waits for what it expects to see ([#4607](https://github.com/k2b-dev/cloud/issues/4607)) ([306d846](https://github.com/k2b-dev/cloud/commit/306d846a4df93050571a8273212e27650ff079dc))
* **core:** the package typecheck covers Core's test folder, and its tests match what they test ([#4425](https://github.com/k2b-dev/cloud/issues/4425)) ([4627da2](https://github.com/k2b-dev/cloud/commit/4627da2532d0079191ec323051fd817d53402c77))
* **dashboard:** a tile that still loads stays calm in its reserved frame, with no spinner or loading words on screen ([#4502](https://github.com/k2b-dev/cloud/issues/4502)) ([3ac5eb2](https://github.com/k2b-dev/cloud/commit/3ac5eb2f26863da29d14fd0c0874a5d206e7f0c2))
* **dashboard:** widget states keep their message inside a medium tile in the order a page loads its stylesheets ([#4421](https://github.com/k2b-dev/cloud/issues/4421)) ([33d43cc](https://github.com/k2b-dev/cloud/commit/33d43ccff7397909ef5c35aa430bfca6a7884b0d))
* **deps:** keep rsql namespace operations consistent with 1.2.1 ([#4972](https://github.com/k2b-dev/cloud/issues/4972)) ([833f772](https://github.com/k2b-dev/cloud/commit/833f7727d3fa262f742f8a3ca14be92bef85ca42))
* **editor:** the composer's head keeps the word before the recipient whole on a phone ([#4616](https://github.com/k2b-dev/cloud/issues/4616)) ([bf77f74](https://github.com/k2b-dev/cloud/commit/bf77f746b3fed6d3506d27ce49d7b1e4a49b4d00))
* **filesv2:** wait for the settings save reload ([#4965](https://github.com/k2b-dev/cloud/issues/4965)) ([27fa436](https://github.com/k2b-dev/cloud/commit/27fa436f36e99ee6f85a186f3fc39e7cdde8ef34))
* **files:** wait for rendered search rows before measuring layout ([#5006](https://github.com/k2b-dev/cloud/issues/5006)) ([b7bdb99](https://github.com/k2b-dev/cloud/commit/b7bdb99ce7fdfd6167a296a5aeb1eab5b549f3dd))
* **grids:** a base's home shows at most twelve places per group and scrolls, so a big base stays fast ([#4775](https://github.com/k2b-dev/cloud/issues/4775)) ([9ffb772](https://github.com/k2b-dev/cloud/commit/9ffb772b9fe675f638ccd6149473a5a3ada96d42))
* **grids:** a base's sidebar shows at most twelve places per group, so a big base stays fast ([#4772](https://github.com/k2b-dev/cloud/issues/4772)) ([3617042](https://github.com/k2b-dev/cloud/commit/3617042638a3c73293526222184e2eed6eed0afa))
* **grids:** select option colours accept only colours ([#4372](https://github.com/k2b-dev/cloud/issues/4372)) ([dfcb613](https://github.com/k2b-dev/cloud/commit/dfcb6135546a8a006e40daae9fac3ac36ef9b9c7))
* **mail:** a draft read back by id stays within its own mailbox ([#4977](https://github.com/k2b-dev/cloud/issues/4977)) ([3deffc1](https://github.com/k2b-dev/cloud/commit/3deffc1204e7a3c8b4b9016d41a5117d11aaf97d))
* **mail:** a draft stuck on refused device input opens editable again and keeps the text as a recovery copy ([#4447](https://github.com/k2b-dev/cloud/issues/4447)) ([5a588e0](https://github.com/k2b-dev/cloud/commit/5a588e0c643457d19f87f32d1967582c1d15f3c0))
* **mail:** a failed v2 mailbox list says what failed in words ([#4552](https://github.com/k2b-dev/cloud/issues/4552)) ([0b17b51](https://github.com/k2b-dev/cloud/commit/0b17b51994112f16a1c3f32bc47232669a9102a1))
* **mail:** a restricted message's attachments and source are not handed out ([#4551](https://github.com/k2b-dev/cloud/issues/4551)) ([cd67098](https://github.com/k2b-dev/cloud/commit/cd67098e0121add478b2e93455fd7bc8727e3771))
* **mail:** an idle shared draft takes an update at the revision it shows, and refused writes name the current revision ([#4522](https://github.com/k2b-dev/cloud/issues/4522)) ([3e372a0](https://github.com/k2b-dev/cloud/commit/3e372a04147c8f9a663d66fb03863a415738d5e9))
* **mail:** cold view counts hold the first render only for a fixed wait ([#4483](https://github.com/k2b-dev/cloud/issues/4483)) ([efb0d34](https://github.com/k2b-dev/cloud/commit/efb0d34f9d9fb3c693ebce3426a5abbdbf8eabac))
* **mail:** control time and replies in autosave browser tests ([#5038](https://github.com/k2b-dev/cloud/issues/5038)) ([d758905](https://github.com/k2b-dev/cloud/commit/d75890583059b82d34405f7c053fff665363069b))
* **mail:** draft session tests no longer depend on the diff clock under load ([#4399](https://github.com/k2b-dev/cloud/issues/4399)) ([2b2952d](https://github.com/k2b-dev/cloud/commit/2b2952d97d4f8c2d600d48fe9c10bbbc0fb40e8e))
* **mail:** New message and the From picker find every mailbox the person may write in ([#4979](https://github.com/k2b-dev/cloud/issues/4979)) ([8bd180f](https://github.com/k2b-dev/cloud/commit/8bd180f0d2c618aa01fe8d358a3c7a19db41240a))
* **mail:** retired rule runs follow the mailbox's export permission ([#4627](https://github.com/k2b-dev/cloud/issues/4627)) ([5967139](https://github.com/k2b-dev/cloud/commit/596713909e101008746122672d0819624b51874e))
* **mail:** the Cloud ID copy test waits for the toast, not for its announcement too ([#4742](https://github.com/k2b-dev/cloud/issues/4742)) ([c08179c](https://github.com/k2b-dev/cloud/commit/c08179cbd26c5c5aeb7d8bb7905c40128755ee5f))
* **mail:** the draft reader's measure test reads one laid-out layout ([#4984](https://github.com/k2b-dev/cloud/issues/4984)) ([4abbc36](https://github.com/k2b-dev/cloud/commit/4abbc367091a1b5a78ec94dbab4b9ed5dee592f7))
* **mail:** the v2 summary test looks for 'being written' while the request is open ([#4706](https://github.com/k2b-dev/cloud/issues/4706)) ([a957293](https://github.com/k2b-dev/cloud/commit/a9572935602ed4eba797a07dd06f991b3496dc30))
* **notebooks:** a blank notebook's welcome page speaks the language of the person who creates it ([#4460](https://github.com/k2b-dev/cloud/issues/4460)) ([3c61e30](https://github.com/k2b-dev/cloud/commit/3c61e30fb9b6fc20f001f13d61f30bc8995112b7))
* **notebooks:** bound independent WebKit table workflows ([#4945](https://github.com/k2b-dev/cloud/issues/4945)) ([43fbcc3](https://github.com/k2b-dev/cloud/commit/43fbcc3a7415770268d8ad9b2081bcbd8eab7ba6))
* **notebooks:** graph displays that show only their icon name themselves on hover ([#4319](https://github.com/k2b-dev/cloud/issues/4319)) ([94d76b1](https://github.com/k2b-dev/cloud/commit/94d76b1f528b373a645640c2d1f4e24d898019ae))
* **notebooks:** press the visible slash suggestion and poll before release ([#4997](https://github.com/k2b-dev/cloud/issues/4997)) ([a5bceb4](https://github.com/k2b-dev/cloud/commit/a5bceb4918dbc7e84af4e8f30c26678ec3f8efe6))
* **notebooks:** wait for cell focus after closing table sheets ([#4962](https://github.com/k2b-dev/cloud/issues/4962)) ([cbba32a](https://github.com/k2b-dev/cloud/commit/cbba32a3020a5718ff40c8ebdff11812accdb85d))
* **pulse:** a moment of another day names its day ([#4388](https://github.com/k2b-dev/cloud/issues/4388)) ([7ffc667](https://github.com/k2b-dev/cloud/commit/7ffc6672c506c69ee64d9d636a3964cf43e89e2b))
* **pulse:** the base list reads member counts and stores for all bases at once ([#4480](https://github.com/k2b-dev/cloud/issues/4480)) ([a0ca243](https://github.com/k2b-dev/cloud/commit/a0ca243c9ceafc6442fca2234d504597e887600d))
* **scripts:** any number of SQL meters open and close in one test process ([#4504](https://github.com/k2b-dev/cloud/issues/4504)) ([9ebb3c2](https://github.com/k2b-dev/cloud/commit/9ebb3c20613b40be43fdb158ceb07da4afaf80e1))
* **scripts:** check --help prints its usage at once without waiting for the shared lock ([#4732](https://github.com/k2b-dev/cloud/issues/4732)) ([545afbe](https://github.com/k2b-dev/cloud/commit/545afbe79c140af178dbf49babf7a50a2a26511b))
* **spaces/notebooks:** style strings take only stored colours ([#4367](https://github.com/k2b-dev/cloud/issues/4367)) ([4642704](https://github.com/k2b-dev/cloud/commit/464270478edfd1ba511e10086b0772284958b5bd))
* **spaces:** a start that changes nothing takes no table lock ([#4660](https://github.com/k2b-dev/cloud/issues/4660)) ([ef63e33](https://github.com/k2b-dev/cloud/commit/ef63e3333c9962eda9ad3d510751302d6f6b0cef))
* **spaces:** preserve incomplete warnings when opening calendar entries ([#4999](https://github.com/k2b-dev/cloud/issues/4999)) ([4b71392](https://github.com/k2b-dev/cloud/commit/4b71392b1cfe8677f3d36767093b3dbb799fb73a))
* **spaces:** show board completion Undo in the page toaster ([#5025](https://github.com/k2b-dev/cloud/issues/5025)) ([68b8166](https://github.com/k2b-dev/cloud/commit/68b8166deacbc3f2676ef40edb247eb8d3d88826))
* **spaces:** the all-Spaces calendar's server render shows every day of a busy week ([#4644](https://github.com/k2b-dev/cloud/issues/4644)) ([f98f9ba](https://github.com/k2b-dev/cloud/commit/f98f9bac487b2a2deddd5138d6e9d5b374e756e8))
* **spaces:** the overview reads only the Spaces a person reaches, on the space_id indexes ([#4509](https://github.com/k2b-dev/cloud/issues/4509)) ([6c100df](https://github.com/k2b-dev/cloud/commit/6c100dffd5ee50dba2eb5680c1e84927a2c2781f))
* **stdlib:** a query created inside a computation no longer rebuilds on every source change ([#5084](https://github.com/k2b-dev/cloud/issues/5084)) ([5e015c3](https://github.com/k2b-dev/cloud/commit/5e015c3fa11a5fd25ba2de1e3b2b88ca9c7c2bf3))
* **stdlib:** an infinite query page that repeats its cursor fails instead of loading forever ([#5081](https://github.com/k2b-dev/cloud/issues/5081)) ([bc45205](https://github.com/k2b-dev/cloud/commit/bc45205a22339d6410cbdad5042da43a1943fdd1))
* **stdlib:** an infinite query retry starts one request when a list reacts to the cleared error ([#5082](https://github.com/k2b-dev/cloud/issues/5082)) ([878c678](https://github.com/k2b-dev/cloud/commit/878c678171c408d8a42ef7f9a08e4bcc68515a85))
* **stdlib:** an infinite query with zero initial pages loads its first page ([#5083](https://github.com/k2b-dev/cloud/issues/5083)) ([ef459b8](https://github.com/k2b-dev/cloud/commit/ef459b82e9362f158ad31943b64fcd60e0f6e559))
* **stdlib:** unit runs never download the DATEV fixtures; the stdlib job runs them required ([#4686](https://github.com/k2b-dev/cloud/issues/4686)) ([d34e6ee](https://github.com/k2b-dev/cloud/commit/d34e6ee6426c0396c304fcafb85655546c0e6e05))
* **test:** a run without test targets skips Spaces' migration tests cleanly, and a rule keeps top-level hooks off an ungated sql ([#4766](https://github.com/k2b-dev/cloud/issues/4766)) ([0dd4db5](https://github.com/k2b-dev/cloud/commit/0dd4db53dd8501d6efca1b4ff8491e905776385a))
* **test:** a wait for a page's client names the scripts that did not load ([#4418](https://github.com/k2b-dev/cloud/issues/4418)) ([7952e9b](https://github.com/k2b-dev/cloud/commit/7952e9b685ce6595635c18686b4177ded8f06f7a))
* **test:** each test process uses a Valkey database of its own, so test files never share cache keys ([#4632](https://github.com/k2b-dev/cloud/issues/4632)) ([062bd7d](https://github.com/k2b-dev/cloud/commit/062bd7dc78c94dafd6b1065e4777de564a1ba34a))
* **test:** finish popup focus work before DOM teardown ([#4994](https://github.com/k2b-dev/cloud/issues/4994)) ([537f55c](https://github.com/k2b-dev/cloud/commit/537f55cfdf020686d10caa1b0895cb456cec78ba))
* **test:** gated tests next to the test gate are found by the integration runner, and a rule keeps it so ([#4639](https://github.com/k2b-dev/cloud/issues/4639)) ([d6314dc](https://github.com/k2b-dev/cloud/commit/d6314dc676395f68116167a3ac3eaff0249b7094))
* **testing:** identify leftover processes by their owned PID ([#4936](https://github.com/k2b-dev/cloud/issues/4936)) ([6f5cbb8](https://github.com/k2b-dev/cloud/commit/6f5cbb85e8fb54e3abe5f7a17003e3bc06cc3372))
* **test:** island payload pins read the props where @k2b/ssr writes them, and a zero on a page with islands fails ([#4653](https://github.com/k2b-dev/cloud/issues/4653)) ([6ea0a83](https://github.com/k2b-dev/cloud/commit/6ea0a83fe3168159f3ecb1485a6dd07dfe2cd1ec))
* **test:** session origin posts wait for the page they navigate to before the next read ([#4469](https://github.com/k2b-dev/cloud/issues/4469)) ([7a7a454](https://github.com/k2b-dev/cloud/commit/7a7a4548f6f238bd68cce3c91225ab6f75283dd4))
* **test:** the cold settings cache test sets the cache state it starts from ([#4735](https://github.com/k2b-dev/cloud/issues/4735)) ([344dd41](https://github.com/k2b-dev/cloud/commit/344dd41ca311ed3c9c6b014f5ad5150a96d4312b))
* **test:** the shared test DOM provides matchMedia, so a v2 menu renders in behavior tests ([#4471](https://github.com/k2b-dev/cloud/issues/4471)) ([b633c2c](https://github.com/k2b-dev/cloud/commit/b633c2c343d7b9fee1b1e0e9ee9ed65a55d99863))
* **tools:** a tool page is one block from the top, with no white half beside a short result ([#4450](https://github.com/k2b-dev/cloud/issues/4450)) ([787d499](https://github.com/k2b-dev/cloud/commit/787d4996575811131ba93b8fef2d0af69351cfb4))
* **tools:** Document to Markdown is ported from its approved mockup ([#4704](https://github.com/k2b-dev/cloud/issues/4704)) ([9d28a6f](https://github.com/k2b-dev/cloud/commit/9d28a6fb77cfbdfdbc1f458114cf74cbd8b95e76))
* **tools:** the photo editor asks before another tool's link discards the open photos ([#4764](https://github.com/k2b-dev/cloud/issues/4764)) ([0de3397](https://github.com/k2b-dev/cloud/commit/0de3397e19ee0b58d84a204375497ac407464d58))
* **ui:** a bar never shows two '…', whatever the app's '…' is named or what menu follows it ([#4472](https://github.com/k2b-dev/cloud/issues/4472)) ([0995fa3](https://github.com/k2b-dev/cloud/commit/0995fa3be143e9ed63c291a0d205dad3c460fbd4))
* **ui:** a bound button's retry runs its own action, also after a quick first press or a floating copy's call ([#5108](https://github.com/k2b-dev/cloud/issues/5108)) ([d7d871c](https://github.com/k2b-dev/cloud/commit/d7d871c6137cd7b4d2f751d5dd2f89dc4a916b67))
* **ui:** a calendar month shows today's week in its first picture and keeps its arrows clear on the phone ([#4728](https://github.com/k2b-dev/cloud/issues/4728)) ([6357484](https://github.com/k2b-dev/cloud/commit/635748497eeac287da4aadd8d5c8e2321f161c9d))
* **ui:** a chart's first time label never draws over the lowest value label ([#4316](https://github.com/k2b-dev/cloud/issues/4316)) ([7632dcd](https://github.com/k2b-dev/cloud/commit/7632dcda9de732970f69a49f87e08133700b46dc))
* **ui:** a choice in a v2 menu always arrives, also when core holds no props for its group ([#4431](https://github.com/k2b-dev/cloud/issues/4431)) ([03e7e24](https://github.com/k2b-dev/cloud/commit/03e7e2469fa77dde1b9a4d794832376da6cbd452))
* **ui:** a choice in a v2 table row's menu no longer opens the row ([#4282](https://github.com/k2b-dev/cloud/issues/4282)) ([d131f37](https://github.com/k2b-dev/cloud/commit/d131f3780bacd7f068198306379cc4df627c860e))
* **ui:** a deadline in the month names its one time, as in the day and the week ([#4964](https://github.com/k2b-dev/cloud/issues/4964)) ([ae3e893](https://github.com/k2b-dev/cloud/commit/ae3e8931fc5de02818bfadc58b2e13b2f6274633))
* **ui:** a focused v2 tab that hides for lack of room hands its focus to the menu tab ([#4508](https://github.com/k2b-dev/cloud/issues/4508)) ([5a68bc5](https://github.com/k2b-dev/cloud/commit/5a68bc59b38c065d3584fe0d54e728f28a1042d6))
* **ui:** a hidden week grid shows the week it was sent to when it reappears ([#5047](https://github.com/k2b-dev/cloud/issues/5047)) ([c451b2c](https://github.com/k2b-dev/cloud/commit/c451b2cc1ec16c2710c39d2007c33e5a4176c4c5))
* **ui:** a jump to a place far down scrolls only the v2 pane, never the frame around it ([#4496](https://github.com/k2b-dev/cloud/issues/4496)) ([63a056c](https://github.com/k2b-dev/cloud/commit/63a056c315a79c98ae67e448e60dba65692f0f59))
* **ui:** a Markdown table in v2 reading text stands on the text edge also beside v1's stylesheet ([#4705](https://github.com/k2b-dev/cloud/issues/4705)) ([6111083](https://github.com/k2b-dev/cloud/commit/611108372d37f8a9326c0a9523b738fb84b2a36c))
* **ui:** a nav fold stays open while one of its entries is the open page ([#5066](https://github.com/k2b-dev/cloud/issues/5066)) ([4c40a09](https://github.com/k2b-dev/cloud/commit/4c40a09051feb742f0a44442f7c1ce655299ff5d))
* **ui:** a phone menu sheet stays open after the press that opened it ([#5020](https://github.com/k2b-dev/cloud/issues/5020)) ([f34baa9](https://github.com/k2b-dev/cloud/commit/f34baa9b0614fd387c32a38f13fdab15a2e51be2))
* **ui:** a record's head on the phone keeps avatar, name and actions in one row ([#4465](https://github.com/k2b-dev/cloud/issues/4465)) ([c19e19a](https://github.com/k2b-dev/cloud/commit/c19e19a7d64b17052d703f37450fa6540efb969d))
* **ui:** a row's texts share one baseline and at most two type styles ([#5005](https://github.com/k2b-dev/cloud/issues/5005)) ([dff25a4](https://github.com/k2b-dev/cloud/commit/dff25a49ae25853a1ea3ab99cc5dcd3ad66b8e0f))
* **ui:** a section owns one line, and the layout measurement finds two lines close together ([#4642](https://github.com/k2b-dev/cloud/issues/4642)) ([7508445](https://github.com/k2b-dev/cloud/commit/7508445ad20c04d0ebc1b801ee9eac94d024205c))
* **ui:** a split inside a v2 column counts for the room of its workspace, and side belongs on the inner column ([#4434](https://github.com/k2b-dev/cloud/issues/4434)) ([6d2f5e3](https://github.com/k2b-dev/cloud/commit/6d2f5e30885e8aa5ec61ec7cd7087d4a8a88a181))
* **ui:** a status row or head block above a table meets its column head with one line ([#5098](https://github.com/k2b-dev/cloud/issues/5098)) ([00abf01](https://github.com/k2b-dev/cloud/commit/00abf01c587e27e1174bf27beec72129ba9155af))
* **ui:** a status row's selection bar folds the actions without room into a "…" menu and never cuts its count ([#4330](https://github.com/k2b-dev/cloud/issues/4330)) ([8129491](https://github.com/k2b-dev/cloud/commit/8129491ef5efcbe5f8d601baf14484863f50e3db))
* **ui:** a table in v2 reading text keeps its cells apart and reads like a small table ([#4381](https://github.com/k2b-dev/cloud/issues/4381)) ([878e2e4](https://github.com/k2b-dev/cloud/commit/878e2e4899739ed6426b8a22d403c23d5902467e))
* **ui:** a test's cleanup waits for the library's own loads ([#4499](https://github.com/k2b-dev/cloud/issues/4499)) ([06c1eb8](https://github.com/k2b-dev/cloud/commit/06c1eb85434aa32ed0f8f8f304b8ae61b1efd6e6))
* **ui:** a v2 bar's fold comes to rest when a part at its end has an auto margin ([#4575](https://github.com/k2b-dev/cloud/issues/4575)) ([70a462e](https://github.com/k2b-dev/cloud/commit/70a462e309fac62ee708358eb31f770536393595))
* **ui:** a v2 button with words and a label is named by its label ([#4384](https://github.com/k2b-dev/cloud/issues/4384)) ([bc4f048](https://github.com/k2b-dev/cloud/commit/bc4f048795a7a96d49aca67951ff237533ac1a29))
* **ui:** a v2 button's person is an Avatar the page passes in, so a page without one loads no face ([#4624](https://github.com/k2b-dev/cloud/issues/4624)) ([677c766](https://github.com/k2b-dev/cloud/commit/677c766eba60616945bdc8e1be0065df29ec45d8))
* **ui:** a v2 centred pane centres its buttons, keeps its start block at 920 px, and draws no line under its last section ([#4887](https://github.com/k2b-dev/cloud/issues/4887)) ([9c1874f](https://github.com/k2b-dev/cloud/commit/9c1874f1c3d041b195c20634e82cb13e8734d319))
* **ui:** a v2 detail named far longer than its bar keeps a few letters of its way back ([#4416](https://github.com/k2b-dev/cloud/issues/4416)) ([b8f2970](https://github.com/k2b-dev/cloud/commit/b8f29700a0acb5f8831360d14c9b323a73521c89))
* **ui:** a v2 dialog opened from a modal dialog takes input, so app settings can edit access ([#4890](https://github.com/k2b-dev/cloud/issues/4890)) ([d826777](https://github.com/k2b-dev/cloud/commit/d826777d9fc8f5538437b10ff289631f79ab2431))
* **ui:** a v2 head block with tabs keeps its toolbar's row on the phone ([#4581](https://github.com/k2b-dev/cloud/issues/4581)) ([2a10f5d](https://github.com/k2b-dev/cloud/commit/2a10f5d6c53e958cdee287e624fe2108a0cb1b7d))
* **ui:** a v2 list head stands in one row in a 1440 px window beside the sidebar ([#4665](https://github.com/k2b-dev/cloud/issues/4665)) ([f2aaaa4](https://github.com/k2b-dev/cloud/commit/f2aaaa4d416b0e0b76022bbded02928f48860876))
* **ui:** a v2 list without a workspace head keeps every place a head gave it ([#4752](https://github.com/k2b-dev/cloud/issues/4752)) ([ce8c2b3](https://github.com/k2b-dev/cloud/commit/ce8c2b33e1f725b6f49c8392af9df099d86e40c5))
* **ui:** a v2 nav list shows no scroll bar of its own, so its rows reach the sidebar's edge in WebKit ([#4507](https://github.com/k2b-dev/cloud/issues/4507)) ([6541e11](https://github.com/k2b-dev/cloud/commit/6541e11b8b7a626f6944e9cf317141f93e31a6a3))
* **ui:** a v2 nav without a tree and a menu without a panel load none of their code ([#4449](https://github.com/k2b-dev/cloud/issues/4449)) ([89e179c](https://github.com/k2b-dev/cloud/commit/89e179c886739502b065adbcdc954fee1faca9b9))
* **ui:** a v2 page's accent comes with pageAccent, so a workspace without one loads none of its contrast work ([#4593](https://github.com/k2b-dev/cloud/issues/4593)) ([162c08c](https://github.com/k2b-dev/cloud/commit/162c08ce110c607d8f2949de41783a796f4d930c))
* **ui:** a v2 path keeps the page it names whole and folds its middle places into a menu ([#4395](https://github.com/k2b-dev/cloud/issues/4395)) ([856c65c](https://github.com/k2b-dev/cloud/commit/856c65cbfc9ac992191cf3d5f44ac25819f00e59))
* **ui:** a v2 record's identifier without room ends with an ellipsis ([#4681](https://github.com/k2b-dev/cloud/issues/4681)) ([5e1aebc](https://github.com/k2b-dev/cloud/commit/5e1aebcbd6728ecad6a99d9a9de4236f64170c3b))
* **ui:** a v2 row of two or three lines keeps its height with an end ([#4605](https://github.com/k2b-dev/cloud/issues/4605)) ([cc1c9ad](https://github.com/k2b-dev/cloud/commit/cc1c9ad097e52f830206ed791af6e1865f5317cd))
* **ui:** a v2 Section heads itself one level below the page's h1, or below a dialog's title ([#4943](https://github.com/k2b-dev/cloud/issues/4943)) ([d9142e5](https://github.com/k2b-dev/cloud/commit/d9142e5d19e8703f25a32c9ab209230448d2b6fd))
* **ui:** a v2 section's way to all of it stands under its rows on their text edge ([#4337](https://github.com/k2b-dev/cloud/issues/4337)) ([b56a722](https://github.com/k2b-dev/cloud/commit/b56a722d96b0d8b576804acc67dfdc2acdcd568c))
* **ui:** a v2 sheet stands in place at once when the person asks for less motion ([#4459](https://github.com/k2b-dev/cloud/issues/4459)) ([bcdd2d1](https://github.com/k2b-dev/cloud/commit/bcdd2d194e643afcd84eeeda37f0cd9f38c9d3f0))
* **ui:** a v2 status row keeps its end on the phone, folding what has no room into +n ([#4426](https://github.com/k2b-dev/cloud/issues/4426)) ([ebd617e](https://github.com/k2b-dev/cloud/commit/ebd617eaf4e7c9b09268391516a7b4435a67edf9))
* **ui:** a v2 text of several lines no longer measures itself after it has left the page ([#4520](https://github.com/k2b-dev/cloud/issues/4520)) ([bf70bd3](https://github.com/k2b-dev/cloud/commit/bf70bd3204663465445c046b25559052c807b895))
* **ui:** a v2 workspace head without room folds its actions first, so its title keeps its words ([#4270](https://github.com/k2b-dev/cloud/issues/4270)) ([7ea2d1b](https://github.com/k2b-dev/cloud/commit/7ea2d1bb197556608682dfb736d01e09a8398c1c))
* **ui:** a week with day hours opens at the hour of its earliest entry ([#4986](https://github.com/k2b-dev/cloud/issues/4986)) ([c4b8da1](https://github.com/k2b-dev/cloud/commit/c4b8da1c6263cfa449e3e860acb6affb80283204))
* **ui:** an app can close its v2 toast, a Check can hide its label, and a confirm keeps the popover it came from ([#5013](https://github.com/k2b-dev/cloud/issues/5013)) ([d934979](https://github.com/k2b-dev/cloud/commit/d9349797fcfffb2f230b1afbd5cf7adcbf2cfdeb))
* **ui:** calendar all-day titles and hour labels are never cut at the view's sticky edges ([#4375](https://github.com/k2b-dev/cloud/issues/4375)) ([f54774e](https://github.com/k2b-dev/cloud/commit/f54774e9f7b3eb15f50837b940bcf0faeaf64b28))
* **ui:** defer filter head writes beyond resize delivery ([#5027](https://github.com/k2b-dev/cloud/issues/5027)) ([70f6c74](https://github.com/k2b-dev/cloud/commit/70f6c7445a79a7e904469d71f4d34eafd2b735ea))
* **ui:** fewer v2 tiles than a row stand in the middle of a centred pane, as a full row does ([#4946](https://github.com/k2b-dev/cloud/issues/4946)) ([29facdb](https://github.com/k2b-dev/cloud/commit/29facdb4540cd1d7e116fe484938b54f5f391545))
* **ui:** give slow sheet gestures a bounded velocity ([#4920](https://github.com/k2b-dev/cloud/issues/4920)) ([e47901b](https://github.com/k2b-dev/cloud/commit/e47901b72a471233ed5ac9402caddf68554c551f))
* **ui:** keep hidden week grids silent and preserve the reader's place ([#5037](https://github.com/k2b-dev/cloud/issues/5037)) ([e591527](https://github.com/k2b-dev/cloud/commit/e59152745711bf0e04bfee024abbfb1dbd8b3bbf))
* **ui:** label-left fields align on one edge and speak in one type size ([#4951](https://github.com/k2b-dev/cloud/issues/4951)) ([024438f](https://github.com/k2b-dev/cloud/commit/024438fdf0c47aac29d9aa93f80e17774230b467))
* **ui:** long field labels and form names stay in their place and end in an ellipsis ([#5060](https://github.com/k2b-dev/cloud/issues/5060)) ([a0154c3](https://github.com/k2b-dev/cloud/commit/a0154c324f742024c9c82758a476df4b41cf99d4))
* **ui:** many places in a v2 sidebar scroll between its head and its foot ([#4516](https://github.com/k2b-dev/cloud/issues/4516)) ([d6b42ef](https://github.com/k2b-dev/cloud/commit/d6b42ef6d71bb63da1716407e377323f5055af3c))
* **ui:** no accent stripe at the start of a box; every quote keeps a 2 px neutral rule ([#4771](https://github.com/k2b-dev/cloud/issues/4771)) ([7c70c32](https://github.com/k2b-dev/cloud/commit/7c70c32f02a60219a99feb243f673f87685fb0bf))
* **ui:** on the phone the floating main action leaves room under the last row ([#4454](https://github.com/k2b-dev/cloud/issues/4454)) ([3fc8335](https://github.com/k2b-dev/cloud/commit/3fc8335a5a21abd6265092e07376a14cf2994948))
* **ui:** panes side by side draw the line under their heads at one height ([#4633](https://github.com/k2b-dev/cloud/issues/4633)) ([02c92a6](https://github.com/k2b-dev/cloud/commit/02c92a6e5dd9b50f7a0ef045ea1e4b4b6202cbdd))
* **ui:** quiet status chips keep the row's weight ([#5086](https://github.com/k2b-dev/cloud/issues/5086)) ([4309091](https://github.com/k2b-dev/cloud/commit/43090912ce2cb774374355b0e1e4b3b3814acb19))
* **ui:** screens no longer open hints about where something moved ([#4500](https://github.com/k2b-dev/cloud/issues/4500)) ([f4a70ab](https://github.com/k2b-dev/cloud/commit/f4a70abb61a07d6aec7b192dd13deb504ca86199))
* **ui:** selected and current rows keep their divider ([#5095](https://github.com/k2b-dev/cloud/issues/5095)) ([9d18ef8](https://github.com/k2b-dev/cloud/commit/9d18ef8612f8f3b78f7acacc0ad635a4b3a6f3d1))
* **ui:** settled() waits for real frames under Playwright's clock ([#4429](https://github.com/k2b-dev/cloud/issues/4429)) ([951cfc5](https://github.com/k2b-dev/cloud/commit/951cfc5f93d4fe298b97bb9ada5d9afa8278c545))
* **ui:** the calendar passes axe for contrast, names and heading order ([#5054](https://github.com/k2b-dev/cloud/issues/5054)) ([27e21ee](https://github.com/k2b-dev/cloud/commit/27e21ee32c44e50f502ab8af7977b4045497906a))
* **ui:** the calendar's now line lies above its entries, the hour lines behind them ([#4845](https://github.com/k2b-dev/cloud/issues/4845)) ([b9d0d3e](https://github.com/k2b-dev/cloud/commit/b9d0d3ed7ef28cd7f115c5273b70b915d6d8a1fa))
* **ui:** the focus ring of a control in a v2 line of things stands whole ([#4609](https://github.com/k2b-dev/cloud/issues/4609)) ([633b499](https://github.com/k2b-dev/cloud/commit/633b499d95150a78cf5502a50656ebef3bc016ac))
* **ui:** the group action test waits for its own hash after Enter ([#5133](https://github.com/k2b-dev/cloud/issues/5133)) ([ab46da9](https://github.com/k2b-dev/cloud/commit/ab46da91b1302db03ddc5d9f37a5085fcf06a841))
* **ui:** the island error fallback loads only its own modules, not the button, marks and states of every app ([#4333](https://github.com/k2b-dev/cloud/issues/4333)) ([35ee1f6](https://github.com/k2b-dev/cloud/commit/35ee1f6e3ded87a8590a9348c77dbebd584527ce))
* **ui:** the k2b-ui mockup starter draws the look guide's numbers, from the v2 primitives ([#5018](https://github.com/k2b-dev/cloud/issues/5018)) ([633412e](https://github.com/k2b-dev/cloud/commit/633412e91e925ef04eeae1e01bb70f90c4ea3eea))
* **ui:** the k2b-ui skill guides large apps: long nav, create kinds, amounts, app hues, phone head and loading ([#5058](https://github.com/k2b-dev/cloud/issues/5058)) ([7ebe900](https://github.com/k2b-dev/cloud/commit/7ebe9009b911064442922a56fa90d62c3c4ff4c6))
* **ui:** the k2b-ui skill has a chat-thread recipe and one rule for alternatives in a dialog ([#5068](https://github.com/k2b-dev/cloud/issues/5068)) ([2a7c78d](https://github.com/k2b-dev/cloud/commit/2a7c78de7155549697a5b9fd5cb340eb714a37b8))
* **ui:** the k2b-ui skill measures rhythm from text edge to text edge and fixes head, sub-head and hero sizes ([#5062](https://github.com/k2b-dev/cloud/issues/5062)) ([a046dc4](https://github.com/k2b-dev/cloud/commit/a046dc49863d4aa4e08612bb13cbd9e063ca9e62))
* **ui:** the k2b-ui skill teaches rhythm with clear and quiet lines and more air before a group, and its kit checks it ([#4993](https://github.com/k2b-dev/cloud/issues/4993)) ([f7a3b68](https://github.com/k2b-dev/cloud/commit/f7a3b6863a299bda6d683903c1517022138b3cbd))
* **ui:** the month's cells draw as many rows as their height holds from the server's first picture on ([#4948](https://github.com/k2b-dev/cloud/issues/4948)) ([34d9128](https://github.com/k2b-dev/cloud/commit/34d91282e8c9a348fb3fc13a4fa241580ed0d2cd))
* **ui:** the shared behavior test DOM renders v2 form controls and phone sheets as a browser does ([#4691](https://github.com/k2b-dev/cloud/issues/4691)) ([4bbf066](https://github.com/k2b-dev/cloud/commit/4bbf0668b12cd8b39803bde0b2538d6c5c71ee85))
* **ui:** the swatch of a v2 colour field says which colour it holds ([#4318](https://github.com/k2b-dev/cloud/issues/4318)) ([c2a5ef7](https://github.com/k2b-dev/cloud/commit/c2a5ef7a3399a05775dbde9405dad6ce2fae826b))
* **ui:** the unsaved bar docks in a room of its own at its pane's bottom and covers no field ([#4859](https://github.com/k2b-dev/cloud/issues/4859)) ([4ebeec8](https://github.com/k2b-dev/cloud/commit/4ebeec807b6d595c187a23e53e1d24117febe8aa))
* **ui:** the v2 unsaved bar is the light card of the approved settings frames, with a warning dot and "1 Änderung nicht gespeichert" ([#4692](https://github.com/k2b-dev/cloud/issues/4692)) ([dec216f](https://github.com/k2b-dev/cloud/commit/dec216fe767b3e974595a2aae298f72a1e3fbeaa))
* **ui:** v1 colour props take only colours ([#4363](https://github.com/k2b-dev/cloud/issues/4363)) ([25762ef](https://github.com/k2b-dev/cloud/commit/25762efef15eeb4599561e0d2758b3cf6468be65))
* **ui:** v2 a stack's +n is as wide as its digits, and a stack can count a total ([#4702](https://github.com/k2b-dev/cloud/issues/4702)) ([6dd6cac](https://github.com/k2b-dev/cloud/commit/6dd6cace21810bf550a47a2c27c5118e4aff4d2c))
* **ui:** v2 colour props take only colours ([#4359](https://github.com/k2b-dev/cloud/issues/4359)) ([5e93d02](https://github.com/k2b-dev/cloud/commit/5e93d021d92d818afc58d47e1e2d9fcde499509f))
* **ui:** v2 grips show only on hover, focus and drag, and hold their line beside an overflowing table ([#4291](https://github.com/k2b-dev/cloud/issues/4291)) ([b575719](https://github.com/k2b-dev/cloud/commit/b575719ad37e0115561565d66fa8a693a73decf0))
* **ui:** v2 reading text that opens a pane keeps the edge's air under the head ([#4677](https://github.com/k2b-dev/cloud/issues/4677)) ([d203c12](https://github.com/k2b-dev/cloud/commit/d203c127ab889f57cf69fb6e11009cc07dd90f4b))
* **ui:** v2 section titles wrap, checks carry a description, and multi-line fields grow with their words ([#4216](https://github.com/k2b-dev/cloud/issues/4216)) ([8fc7645](https://github.com/k2b-dev/cloud/commit/8fc7645287cdc4298eea0da3a4904ac049a027f0))
* **ui:** v2 tabs beside a filled bar end cut no tab and keep the open one on the line ([#4621](https://github.com/k2b-dev/cloud/issues/4621)) ([dbd53b8](https://github.com/k2b-dev/cloud/commit/dbd53b8e8d97018339385c08921f48866e90f532))
* **ui:** v2 Ticks fit their cell and keep their newest slots in view ([#4428](https://github.com/k2b-dev/cloud/issues/4428)) ([3726dc6](https://github.com/k2b-dev/cloud/commit/3726dc695f946085abf15414990b6e61dbc45b56))
* **ui:** wait for final interaction states in browser tests ([#4918](https://github.com/k2b-dev/cloud/issues/4918)) ([cfa1c7d](https://github.com/k2b-dev/cloud/commit/cfa1c7d7103e44766dffbb651462bf617667cbc8))
* **ui:** wait for line chart host states ([#5046](https://github.com/k2b-dev/cloud/issues/5046)) ([cef3536](https://github.com/k2b-dev/cloud/commit/cef3536c09cf45b812ac7518e4cf1abe126a3d9d))
* **ui:** with reduced motion the edge of a sticky column shows only once the table is scrolled sideways ([#4592](https://github.com/k2b-dev/cloud/issues/4592)) ([b4a957f](https://github.com/k2b-dev/cloud/commit/b4a957faa1fe7834bfae83d2838c032790044d0e))
* **venue:** a venue page refuses more sections and menu items than its page budget holds ([#4557](https://github.com/k2b-dev/cloud/issues/4557)) ([45e988b](https://github.com/k2b-dev/cloud/commit/45e988b5abd61f7f2ec83b0ac4525e77eaa5fa28))
* **venue:** allocate unique IDs for page-load fixtures ([#4940](https://github.com/k2b-dev/cloud/issues/4940)) ([459519c](https://github.com/k2b-dev/cloud/commit/459519c4632bc8a18b8c80b124e0cdfe36d277e6))
* **weather:** one person saves at most 100 places, and a place page asks their forecasts a few at a time ([#4550](https://github.com/k2b-dev/cloud/issues/4550)) ([36f7abb](https://github.com/k2b-dev/cloud/commit/36f7abb84fe93c09bb1fcc36de7b6bd8a23c543c))
* **workflows:** verify ready indexes without planner assumptions ([#4917](https://github.com/k2b-dev/cloud/issues/4917)) ([01a4025](https://github.com/k2b-dev/cloud/commit/01a40253343da56707e449bc2d2c2ca93a6ce3f5))


### Performance Improvements

* **cloud:** a long v2 navigation weighs on a page by its first 40 entries, and on an island only once its menu opens ([#4387](https://github.com/k2b-dev/cloud/issues/4387)) ([31f50f1](https://github.com/k2b-dev/cloud/commit/31f50f167cf838047fc91d5badc0cdf2b50e9ee0))
* **cloud:** an island takes only what it uses from @k2b/cloud, also through the islands barrel ([#4441](https://github.com/k2b-dev/cloud/issues/4441)) ([1e3788d](https://github.com/k2b-dev/cloud/commit/1e3788d30480d94ab67be430f5ced72d3f61f643))
* **core:** logs by source and recent workflow runs read through indexes of their own ([#4481](https://github.com/k2b-dev/cloud/issues/4481)) ([f2eaf02](https://github.com/k2b-dev/cloud/commit/f2eaf02ecd65514752ad84622fbee2cecbdaed77))
* **grids:** a base's catalog reads its seven kinds in one statement ([#4525](https://github.com/k2b-dev/cloud/issues/4525)) ([ae21ed7](https://github.com/k2b-dev/cloud/commit/ae21ed737095f7cc5a0198c04b31777ed8b81699))
* **spaces:** shrink Cloud calendar first-picture props ([#5001](https://github.com/k2b-dev/cloud/issues/5001)) ([f2b84e1](https://github.com/k2b-dev/cloud/commit/f2b84e1b0cd7d6aefd923373bef2bdbfdd829b12))
* **ui:** a v2 Select loads its list's behaviour when someone first reaches for it ([#4980](https://github.com/k2b-dev/cloud/issues/4980)) ([6985021](https://github.com/k2b-dev/cloud/commit/6985021dd210196035974815d6e030ab3caa22a8))
* **ui:** a v2 Table builds its phone list in the browser only once it shows ([#4960](https://github.com/k2b-dev/cloud/issues/4960)) ([aadc2ba](https://github.com/k2b-dev/cloud/commit/aadc2ba86861efd7afad8e2435aa072d539e0c85))
* **ui:** reactions load their emoji picker on first open, and the picker draws every emoji in colour ([#5034](https://github.com/k2b-dev/cloud/issues/5034)) ([fe5c57c](https://github.com/k2b-dev/cloud/commit/fe5c57c7c43c468cc5d02f915c911a6fb9c6d7f1))
* **ui:** the shipped v2.css gives an inner part of a primitive no way through an island wrapper ([#4357](https://github.com/k2b-dev/cloud/issues/4357)) ([fbfc73b](https://github.com/k2b-dev/cloud/commit/fbfc73bc03c68734d848ea1c8f3a6eb3ef27bf43))
* **ui:** v2.css asks WebKit only :has() questions it can key, back to a clear margin under the style-cost limit ([#4902](https://github.com/k2b-dev/cloud/issues/4902)) ([00bca30](https://github.com/k2b-dev/cloud/commit/00bca3049d335473f0364cfbda38fa87d4619c03))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @k2b/stdlib bumped to 0.37.0

## [0.86.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.85.0...cloud-v0.86.0) (2026-11-24)


### Features

* **accounts:** administrators see which groups contain which ([#4063](https://github.com/k2b-dev/cloud/issues/4063)) ([dc30f9e](https://github.com/k2b-dev/cloud/commit/dc30f9eb2655839f6344e9bcc8d946e73c9d637a))
* **accounts:** agents, API keys, and service accounts keep their own names ([#4055](https://github.com/k2b-dev/cloud/issues/4055)) ([f9b3ba4](https://github.com/k2b-dev/cloud/commit/f9b3ba46302e5fb44f2824b089e475251ab0c6bb))
* **accounts:** group relations view for administrators ([#4066](https://github.com/k2b-dev/cloud/issues/4066)) ([75fd155](https://github.com/k2b-dev/cloud/commit/75fd1558900e8ab5bee13d4455f9d78f91988efe))
* **cloud:** on the phone an open v2 detail's way back stands in the phone bar ([#4087](https://github.com/k2b-dev/cloud/issues/4087)) ([e5d4320](https://github.com/k2b-dev/cloud/commit/e5d4320b67646a6c2289816f3755d979b34bdbd0))
* **cloud:** pages can opt into the v2 root and app accent ([#4078](https://github.com/k2b-dev/cloud/issues/4078)) ([c55b217](https://github.com/k2b-dev/cloud/commit/c55b217084513ac051309af2e226326470f7bbde))
* **docs:** Fibel shows the v2 demo screens built from @k2b/ui/v2 ([#4059](https://github.com/k2b-dev/cloud/issues/4059)) ([0089bce](https://github.com/k2b-dev/cloud/commit/0089bceb7b41d2a6efc6e792789b88c08f8fc7a8))
* **gateway:** Cloud pages can only be framed by Cloud itself ([#4070](https://github.com/k2b-dev/cloud/issues/4070)) ([795714a](https://github.com/k2b-dev/cloud/commit/795714a428aff8c73bb145bcd603eddf6b300315))
* **ui:** @k2b/ui ships the k2b-ui skill for building v2 screens ([#4079](https://github.com/k2b-dev/cloud/issues/4079)) ([842609e](https://github.com/k2b-dev/cloud/commit/842609e34f9e8ef7ecd340666b32eaa130db510d))
* **ui:** @k2b/ui/v2 brings its primitives ([#4058](https://github.com/k2b-dev/cloud/issues/4058)) ([5976e51](https://github.com/k2b-dev/cloud/commit/5976e513408c2de52dc551f261b083750225fe7f))
* **ui:** @k2b/ui/v2 brings the v2 tokens, styles and layout rules ([#4052](https://github.com/k2b-dev/cloud/issues/4052)) ([39c7f34](https://github.com/k2b-dev/cloud/commit/39c7f34f137535faccaa89a5cde3c7b7f545f781))
* **ui:** an open v2 detail has one way back on the phone, the part Back ([#4085](https://github.com/k2b-dev/cloud/issues/4085)) ([6256a3f](https://github.com/k2b-dev/cloud/commit/6256a3fcd118133c0af4b3e1f9a9eb129dde7ce8))
* **ui:** the k2b-ui skill teaches empty, loading and failed, links that open in place, and the way back ([#4086](https://github.com/k2b-dev/cloud/issues/4086)) ([8183f5d](https://github.com/k2b-dev/cloud/commit/8183f5db41b19511b89979407e47dc876cedc8eb))
* **ui:** v2 places show empty, loading and failed in place, the search field takes keys and focus, and links open in place ([#4081](https://github.com/k2b-dev/cloud/issues/4081)) ([e5c225f](https://github.com/k2b-dev/cloud/commit/e5c225f1a17217e4d9480fa1ca3c81302abff206))
* **ui:** v2 primitives carry the Mail pilot on the phone and in narrow panes ([#4077](https://github.com/k2b-dev/cloud/issues/4077)) ([6b1b531](https://github.com/k2b-dev/cloud/commit/6b1b531bb4a6f1f1be675862ddaabe1df50de45c))


### Bug Fixes

* **ci:** the nightly scale acceptance names the Cloud host and keeps two Core replicas ([#4096](https://github.com/k2b-dev/cloud/issues/4096)) ([f120d31](https://github.com/k2b-dev/cloud/commit/f120d31f4a30086c239eaf5522c62eea4385ee92))
* **cloud:** the BlockTree picture-state test stays within its time in WebKit ([#4089](https://github.com/k2b-dev/cloud/issues/4089)) ([ec42121](https://github.com/k2b-dev/cloud/commit/ec4212135da54fddd3c43972ac4fea8d7987757f))
* **deps:** raise seroval, the MCP SDK, body-parser and undici past their high advisories ([#4098](https://github.com/k2b-dev/cloud/issues/4098)) ([2fe5d7f](https://github.com/k2b-dev/cloud/commit/2fe5d7f07911ebd414c262c82a60485aa0320059))
* **mail:** a contact app that refuses the person means no matches, not an outage ([#4067](https://github.com/k2b-dev/cloud/issues/4067)) ([3c1de73](https://github.com/k2b-dev/cloud/commit/3c1de73e4e12e86c5feffba5fe1968aef8576e54))
* **notes:** the browser sync test keeps the page's timers running after its pinned date ([#4100](https://github.com/k2b-dev/cloud/issues/4100)) ([8442fe3](https://github.com/k2b-dev/cloud/commit/8442fe3d040fbf567c74d3384879a1be5ee9c9be))
* **ui:** the v2 layout measure clips each axis on its own ([#4060](https://github.com/k2b-dev/cloud/issues/4060)) ([8d932a6](https://github.com/k2b-dev/cloud/commit/8d932a6b4479b9a8658dab09a654b7b7b6682ac1))
* **ui:** the v2 layout measure reports lines inside one thing, cut labels and cut or hidden text ([#4080](https://github.com/k2b-dev/cloud/issues/4080)) ([f63dc31](https://github.com/k2b-dev/cloud/commit/f63dc312a0c9ab7090545af6a8e9021b672e6253))
* **ui:** the v2 way back cuts a long name and shows at every phone width ([#4088](https://github.com/k2b-dev/cloud/issues/4088)) ([8d0769d](https://github.com/k2b-dev/cloud/commit/8d0769d2a676949768d25a4adae970303927c639))
* **ui:** v2 screens on the phone cut nothing and break no part ([#4083](https://github.com/k2b-dev/cloud/issues/4083)) ([9665abf](https://github.com/k2b-dev/cloud/commit/9665abfba08c675494c7aef75644cbe5100ae1a2))

## [0.85.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.84.0...cloud-v0.85.0) (2026-11-23)


### ⚠ BREAKING CHANGES

* **ui:** @k2b/ui removes TaskRow, DropdownSubmenu, PanelDialogError, the @k2b/ui/layout-check entry and the submenu, PanelDialog error and progress path current options of the flat build; applications use the 0.63 building blocks again.
* **ui:** @k2b/ui removes the flat build's Area, FactGroup, FieldGrid, FileName, FloatingPill, RowGroup and StatusRow components, the PlaceholderTone type and the flat options of DataTable, Placeholder, Section, AppWorkspace, Breadcrumbs, NoticeCard and StatusBadge; applications use the 0.63 building blocks again.

### Bug Fixes

* **apps:** Files, Grids, Weather, Contacts, Notebooks, FAQ and Gustav return to their look from before the flat build ([#4013](https://github.com/k2b-dev/cloud/issues/4013)) ([a51c840](https://github.com/k2b-dev/cloud/commit/a51c840ff17b05f27777ef3f374077523e292291))
* **chat:** a message sent right after Quote shows at once and never goes out without a quote that could not load ([#4036](https://github.com/k2b-dev/cloud/issues/4036)) ([cadd95a](https://github.com/k2b-dev/cloud/commit/cadd95a2004eb115988135beb8417f929c310c27))
* **ci:** the release check rejects a squash body that release-please would drop ([#4033](https://github.com/k2b-dev/cloud/issues/4033)) ([7bc1b3a](https://github.com/k2b-dev/cloud/commit/7bc1b3ac4d8a34543ca104e571a2821dbe3bc70a))
* **cli:** served-plugin tests pack the echo plugin once, outside the test deadline ([#4017](https://github.com/k2b-dev/cloud/issues/4017)) ([e86dac4](https://github.com/k2b-dev/cloud/commit/e86dac4724157b78cb5f7cfb31b5ffc66c6020dd))
* **cloud:** an app page loads the shared stylesheet after the app's own again ([#4044](https://github.com/k2b-dev/cloud/issues/4044)) ([b4a433a](https://github.com/k2b-dev/cloud/commit/b4a433afc39c81686c3327d61226efef2277a867))
* **core:** profile, settings, admin and sign-in return to their look from before the flat build ([#4012](https://github.com/k2b-dev/cloud/issues/4012)) ([da47333](https://github.com/k2b-dev/cloud/commit/da473334dae31e98d6525cd66d864fe53dc11721))
* **filesv2:** a changed folder poll keeps the list's scroll position and the focus in a row ([#4035](https://github.com/k2b-dev/cloud/issues/4035)) ([31782be](https://github.com/k2b-dev/cloud/commit/31782bea66e6529aa039ad3b9d638b9e6327e6d1))
* **mail:** Mail returns to its list, reader and composer from before the flat build ([#4015](https://github.com/k2b-dev/cloud/issues/4015)) ([86b62c4](https://github.com/k2b-dev/cloud/commit/86b62c4f8efe6c2ef4a8b5251d3f87aca4c89062))
* **pulse:** concurrent ingests to one source no longer queue behind each other's ClickHouse write ([#4037](https://github.com/k2b-dev/cloud/issues/4037)) ([cf5afba](https://github.com/k2b-dev/cloud/commit/cf5afbadd25c98fa0a008bfb3730697844996742))
* **pulse:** Pulse returns to its look from before the flat build, without dashboards and the overview ([#4016](https://github.com/k2b-dev/cloud/issues/4016)) ([bdf5acf](https://github.com/k2b-dev/cloud/commit/bdf5acf9ad579b8482bfd6630bea5cebaa412602))
* **stdlib:** optional peers solid-js and lean-qr name the versions stdlib supports ([#4048](https://github.com/k2b-dev/cloud/issues/4048)) ([f7efa78](https://github.com/k2b-dev/cloud/commit/f7efa7817631ed6e3d74c1dbcb53546eecfeaab3))
* **ui:** a refreshed DataTable keeps the focus on a link or button inside a cell ([#4034](https://github.com/k2b-dev/cloud/issues/4034)) ([d215888](https://github.com/k2b-dev/cloud/commit/d215888e5ddc7a53ea3dc6ade09eec6718f07bf5))
* **ui:** dialogs, menus, sheets and tokens return to their look from before the flat build ([#4027](https://github.com/k2b-dev/cloud/issues/4027)) ([a97740d](https://github.com/k2b-dev/cloud/commit/a97740dcdf4dd851c71fa8f25f2166a0f5f708c4))
* **ui:** the app shell, tables and fields return to their look from before the flat build ([#4026](https://github.com/k2b-dev/cloud/issues/4026)) ([64d11cb](https://github.com/k2b-dev/cloud/commit/64d11cbd672de0713c4a03df4d60e86ac8942a93))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @k2b/stdlib bumped to 0.36.1

## [0.84.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.83.0...cloud-v0.84.0) (2026-11-22)


### ⚠ BREAKING CHANGES

* **pulse:** Pulse drops dashboards and the overview; Sources keeps fired alerts and the store state ([#3936](https://github.com/k2b-dev/cloud/issues/3936))

### Features

* **assistant:** Gustav asks for a secret as a card in the conversation, also for an automation ([#3871](https://github.com/k2b-dev/cloud/issues/3871)) ([f0efaae](https://github.com/k2b-dev/cloud/commit/f0efaae61ed93ef80bd92144692262fa3c88cb81))
* **assistant:** Gustav asks for a secret in the conversation, also for an automation ([#3791](https://github.com/k2b-dev/cloud/issues/3791)) ([96b1f45](https://github.com/k2b-dev/cloud/commit/96b1f45a171da1dc5cab215a84b58469c9f118ec))
* **assistant:** Gustav is flat – cards in the reading column and a docked "In this chat" column with a grip ([#3930](https://github.com/k2b-dev/cloud/issues/3930)) ([aa21c44](https://github.com/k2b-dev/cloud/commit/aa21c44bb3cbda93af30e9e8645fb37dace35449))
* **contacts:** contacts are flat – the record has facts beside its topics, list rows divided by hairlines ([#3964](https://github.com/k2b-dev/cloud/issues/3964)) ([9e5ac96](https://github.com/k2b-dev/cloud/commit/9e5ac96764df70c131d8d60ed6e06fd7a8be2ffb))
* **core:** profile, settings, admin and sign-in are flat ([#3926](https://github.com/k2b-dev/cloud/issues/3926)) ([f1f31f5](https://github.com/k2b-dev/cloud/commit/f1f31f5371a75f6927da5dd827c9dd93043b7e8b))
* **faq:** faq is flat – questions as reading rows divided by hairlines, an admin list without a frame ([#3925](https://github.com/k2b-dev/cloud/issues/3925)) ([aeecb6a](https://github.com/k2b-dev/cloud/commit/aeecb6a0d51a4e3b861c837bf6545a0f40e84f84))
* **filesv2:** Files is flat – path in the head, status row, flat table and detail ([#3965](https://github.com/k2b-dev/cloud/issues/3965)) ([5563249](https://github.com/k2b-dev/cloud/commit/5563249c6327b2f167b0dc4c83838210411c354c))
* **grids:** grids is flat – views as tabs, a status row, K7 table columns, and record fields in rows ([#3957](https://github.com/k2b-dev/cloud/issues/3957)) ([482f1c5](https://github.com/k2b-dev/cloud/commit/482f1c5c9d68287693198db26a46b825c4041755))
* **mail:** a drag knows its targets from the first load – people, folders and tags, without a request before the drop ([#3908](https://github.com/k2b-dev/cloud/issues/3908)) ([9679615](https://github.com/k2b-dev/cloud/commit/9679615efc86a50b2536da89add8f714b692521d))
* **mail:** load JMAP account runtime access ([#3869](https://github.com/k2b-dev/cloud/issues/3869)) ([6b3d940](https://github.com/k2b-dev/cloud/commit/6b3d9400a1e1f2730ac2a12ac9408dc25f74fb48))
* **mail:** scan JMAP accounts completely ([#3877](https://github.com/k2b-dev/cloud/issues/3877)) ([192b4dd](https://github.com/k2b-dev/cloud/commit/192b4dd0fedd7c440896ca6ace2a6dda8965b9ed))
* **mail:** the composer is one surface that scrolls, as high as its content ([#3876](https://github.com/k2b-dev/cloud/issues/3876)) ([910ca8b](https://github.com/k2b-dev/cloud/commit/910ca8b7ffebed8d893341cf114e523a2e7b33ae))
* **notebooks:** notebooks is flat – a note is a reading column with pills, the overview a flat list ([#3947](https://github.com/k2b-dev/cloud/issues/3947)) ([9db30ba](https://github.com/k2b-dev/cloud/commit/9db30baade6f52b2d64c51edeed1efd37a058af3))
* **pulse:** Pulse drops dashboards and the overview; Sources keeps fired alerts and the store state ([#3936](https://github.com/k2b-dev/cloud/issues/3936)) ([183937f](https://github.com/k2b-dev/cloud/commit/183937fe7fdb627905f2771f4aeaaa07257c37e0))
* **pulse:** Pulse is flat – sources, data, usage and SQL in one head ([#3968](https://github.com/k2b-dev/cloud/issues/3968)) ([0880cd7](https://github.com/k2b-dev/cloud/commit/0880cd783d9dca3c063b0181cb1e9caed5563229))
* **pulse:** Pulse serves data that Code pages show only to people who may read it ([#3910](https://github.com/k2b-dev/cloud/issues/3910)) ([e1b301d](https://github.com/k2b-dev/cloud/commit/e1b301df433551d15d3dc3c974c2d1b7ad66fa0d))
* **ui:** a table that scrolls sideways fades at the edge where it continues ([#3948](https://github.com/k2b-dev/cloud/issues/3948)) ([904857e](https://github.com/k2b-dev/cloud/commit/904857ed718f048a84a17e3a698dec6ea434eaee))
* **ui:** Cloud flach foundation – tokens, radius roles, and checks ([#3895](https://github.com/k2b-dev/cloud/issues/3895)) ([8053203](https://github.com/k2b-dev/cloud/commit/805320338d803eca667523bf5657afd256b6fb74))
* **ui:** decision cards can ask for one value ([#3796](https://github.com/k2b-dev/cloud/issues/3796)) ([f673047](https://github.com/k2b-dev/cloud/commit/f6730477738e595a827cdc0ea61a972a79d30b61))
* **ui:** drag and drop that never jumps – dimmed card in place, target line, drop overlay, keyboard and touch ([#3904](https://github.com/k2b-dev/cloud/issues/3904)) ([31f5b8b](https://github.com/k2b-dev/cloud/commit/31f5b8bcdf197ba0c0c7c7c300d8afb53818fa2f))
* **ui:** flat app shell with hairlines, grips, a status row, and tabs or a path in the head ([#3909](https://github.com/k2b-dev/cloud/issues/3909)) ([23ec84e](https://github.com/k2b-dev/cloud/commit/23ec84e6b26fedea9aade60f56b3155cb95501fb))
* **ui:** flat overlays – dialog B, sheet, menus with submenus, toast ([#3898](https://github.com/k2b-dev/cloud/issues/3898)) ([594ec25](https://github.com/k2b-dev/cloud/commit/594ec25b4a3ef7f95f456c571c13f2d4ceb350d7))
* **ui:** flat tables, fields, sections, areas and alert cells ([#3902](https://github.com/k2b-dev/cloud/issues/3902)) ([7dcd200](https://github.com/k2b-dev/cloud/commit/7dcd200ec7f9bca06024daa01a45eb2ba3f3cca9))
* **ui:** flat task row, a progress path with the current step, and the layout self-check for apps ([#3903](https://github.com/k2b-dev/cloud/issues/3903)) ([dd73fe5](https://github.com/k2b-dev/cloud/commit/dd73fe5c2f70554887c35020455f637cb730f888))
* **weather:** weather is flat – topics divided by hairlines, options in the head, a calm state without a forecast ([#3963](https://github.com/k2b-dev/cloud/issues/3963)) ([190d71c](https://github.com/k2b-dev/cloud/commit/190d71cba2768aba737a0bb5d7766e264f9c1c01))


### Bug Fixes

* **chat:** a message sent right after Quote carries its quote instead of leaving it in the field ([#3998](https://github.com/k2b-dev/cloud/issues/3998)) ([0c40d58](https://github.com/k2b-dev/cloud/commit/0c40d5809a3438340e4ead79aac492ba7ccc917a))
* **cloud:** a Cloud variant keeps its value when an app's own utility comes later ([#3970](https://github.com/k2b-dev/cloud/issues/3970)) ([8025e1e](https://github.com/k2b-dev/cloud/commit/8025e1ecea6e4001aad559294d294f598cabb513))
* **cloud:** an app's own stylesheet loads after the shared one, so its utilities win ([#3928](https://github.com/k2b-dev/cloud/issues/3928)) ([1cc7b4f](https://github.com/k2b-dev/cloud/commit/1cc7b4f6746119558a8fef18ed61f49be31d8bda))
* **cloud:** apps typecheck with @k2b/ssr again ([#3914](https://github.com/k2b-dev/cloud/issues/3914)) ([aceefa8](https://github.com/k2b-dev/cloud/commit/aceefa87710535ad22a6bb3eb6ffd6497f706e87)), closes [#3912](https://github.com/k2b-dev/cloud/issues/3912)
* **cloud:** capability manifests share repeated schemas, so Core keeps 41 KiB below its limit ([#3915](https://github.com/k2b-dev/cloud/issues/3915)) ([422fd59](https://github.com/k2b-dev/cloud/commit/422fd593c3e83c42cd6f8ebae13f0ae2bc2bbc43))
* **cloud:** older apps that return a presentation keep working ([#3919](https://github.com/k2b-dev/cloud/issues/3919)) ([35e4918](https://github.com/k2b-dev/cloud/commit/35e4918d94bd4bd0f27831216a70e3a6b4668822))
* **cloud:** public pages keep their language after loading ([#3913](https://github.com/k2b-dev/cloud/issues/3913)) ([cd55f7d](https://github.com/k2b-dev/cloud/commit/cd55f7db46c493399f1c200c4a7fdb67ee908f3d))
* **core:** admin apps keeps its counts and dates whole, and the profile notice is a flat cell ([#3938](https://github.com/k2b-dev/cloud/issues/3938)) ([c16add0](https://github.com/k2b-dev/cloud/commit/c16add03a88dcab6b6ff0cb594139ec5c004309b))
* **core:** the admin apps list no longer scrolls sideways on a phone ([#3944](https://github.com/k2b-dev/cloud/issues/3944)) ([25eee83](https://github.com/k2b-dev/cloud/commit/25eee83156c548e30e7a270e4ac421c88da67b4d))
* **core:** the profile's notice is a flat cell from edge to edge of the page ([#3952](https://github.com/k2b-dev/cloud/issues/3952)) ([1c3725a](https://github.com/k2b-dev/cloud/commit/1c3725a197b17d35237c4eac9b3d3f85309d0347))
* **pulse:** a 5-second refresh keeps the sources tab, its scroll position and the focused row ([#3997](https://github.com/k2b-dev/cloud/issues/3997)) ([d85bd55](https://github.com/k2b-dev/cloud/commit/d85bd55e29ceaf2bc4cdb5fd9cf0e9c6c41cc457))
* **ssr:** keep unused barrel modules out of island static closures ([#3901](https://github.com/k2b-dev/cloud/issues/3901)) ([1257c4b](https://github.com/k2b-dev/cloud/commit/1257c4bf3f6f975d4f31bd890f909c1a91b5f35e))
* **test:** a browser launch gets its own budget instead of failing inside a hook's 5 s default ([#3874](https://github.com/k2b-dev/cloud/issues/3874)) ([09aeea8](https://github.com/k2b-dev/cloud/commit/09aeea8facc180a2576808d94c61bf7560bf9f02))
* **tools:** the webhook tester's tables fit without a sideways scroll ([#3942](https://github.com/k2b-dev/cloud/issues/3942)) ([8b822a5](https://github.com/k2b-dev/cloud/commit/8b822a5613ff8774d5a3214cf8e391d100601265))
* **ui:** a date field loads its month panel on demand, so Button and DatePicker fit their bundle budget again ([#3934](https://github.com/k2b-dev/cloud/issues/3934)) ([17a7376](https://github.com/k2b-dev/cloud/commit/17a7376ecd0b4e4e176f65823abbe7d25deecfd5))
* **ui:** a dialog's footer stays put when an error appears, and panel dialogs open as a sheet on a phone ([#3929](https://github.com/k2b-dev/cloud/issues/3929)) ([f72677b](https://github.com/k2b-dev/cloud/commit/f72677b7055a4fb2f481d28a9f519f3ffa874251))
* **ui:** a file name reads as one word to screen readers ([#3979](https://github.com/k2b-dev/cloud/issues/3979)) ([191145c](https://github.com/k2b-dev/cloud/commit/191145c10a99e0baa3874fdf6615ac3a555e78c8))
* **ui:** a number input keeps grouped amounts instead of cutting them ([#3899](https://github.com/k2b-dev/cloud/issues/3899)) ([218c68d](https://github.com/k2b-dev/cloud/commit/218c68d748f001ba42e4e4bc40ec0eef9e5ba16a))
* **ui:** a status row drops a label it would cut to a letter, and the icon carries the state ([#3973](https://github.com/k2b-dev/cloud/issues/3973)) ([cc14b90](https://github.com/k2b-dev/cloud/commit/cc14b90a57994891bf4e8e623c975cf97217a1c4))
* **ui:** a workspace clips without being a scroll box, so Main's minimum never counts as hidden width on a tablet ([#3982](https://github.com/k2b-dev/cloud/issues/3982)) ([e579466](https://github.com/k2b-dev/cloud/commit/e57946662b760e14214ea9f87680c69cac798d2d))
* **ui:** Escape closes a dialog from the moment it opens; no hint opens on the browser's first focus ([#3922](https://github.com/k2b-dev/cloud/issues/3922)) ([3feb32e](https://github.com/k2b-dev/cloud/commit/3feb32ecba16f28045f39d5ca0ff27e44908c085))
* **ui:** over a drop overlay the drag preview is a small badge at the pointer and covers no tile's words ([#3931](https://github.com/k2b-dev/cloud/issues/3931)) ([d8f5564](https://github.com/k2b-dev/cloud/commit/d8f556499d584ed0952514800128447aa671aeb9))
* **ui:** the date picker's phone touch target is at least 44 px in every engine ([#3920](https://github.com/k2b-dev/cloud/issues/3920)) ([71b58ec](https://github.com/k2b-dev/cloud/commit/71b58ec33af4c174a4f2d35e1779509b6324dffa))
* **ui:** the layout check ignores visually hidden text when it allows touch hit areas ([#3988](https://github.com/k2b-dev/cloud/issues/3988)) ([a2c823d](https://github.com/k2b-dev/cloud/commit/a2c823d1b71ed7b598d434f87405d8f227a0d271))
* **ui:** the layout self-check knows touch hit areas and no longer reports them as spills ([#3923](https://github.com/k2b-dev/cloud/issues/3923)) ([8770056](https://github.com/k2b-dev/cloud/commit/8770056cc727489d24ae2430468698a902b6783b))

## [0.83.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.82.0...cloud-v0.83.0) (2026-11-21)


### ⚠ BREAKING CHANGES

* **code:** Studio apps, Mail rules and automatic replies, and routines in their old form are removed. Export Mail rules and routines before the upgrade; Gustav rebuilds them as Code. See "Upgrade to Code": https://github.com/k2b-dev/cloud/blob/main/docs-site/docs/en/operations/upgrade-to-code.md

### Features

* **cloud:** accept stdlib service error statuses ([#3806](https://github.com/k2b-dev/cloud/issues/3806)) ([09a9c2f](https://github.com/k2b-dev/cloud/commit/09a9c2f9a234516a353dea616d36c1613e04f98a))
* **cloud:** apps can color only their icon with appearance.iconColor ([#3811](https://github.com/k2b-dev/cloud/issues/3811)) ([3b9753c](https://github.com/k2b-dev/cloud/commit/3b9753cba2c1f502f0e1389e82c4c58c1f499ac0))
* **code:** Gustav writes and runs Code for people, mailboxes and other apps ([#3010](https://github.com/k2b-dev/cloud/issues/3010)) ([d3ec882](https://github.com/k2b-dev/cloud/commit/d3ec88209d488af76a4db6e19db21be7cf2c5b5e))
* **mail:** apply JMAP changes in one account commit ([#3816](https://github.com/k2b-dev/cloud/issues/3816)) ([ed4e53b](https://github.com/k2b-dev/cloud/commit/ed4e53b163b59b3728c9b36fd724cf5d11223235))
* **mail:** Gustav and the CLI reply with the original message, as Mail does ([#3790](https://github.com/k2b-dev/cloud/issues/3790)) ([b3edebc](https://github.com/k2b-dev/cloud/commit/b3edebc22b5a7d67d8c96c83f19f5f88574d6910))
* **mail:** read complete JMAP account scans ([#3856](https://github.com/k2b-dev/cloud/issues/3856)) ([859b294](https://github.com/k2b-dev/cloud/commit/859b294bc1ef58867c817cd253bcdfcc46e20a42))
* **mail:** stream JMAP message sources ([#3815](https://github.com/k2b-dev/cloud/issues/3815)) ([c3d1927](https://github.com/k2b-dev/cloud/commit/c3d1927da6eb72687dfffa785102d1d4c08eab77))
* **ssr:** load islands with only the page language's catalogs ([#3813](https://github.com/k2b-dev/cloud/issues/3813)) ([e39e932](https://github.com/k2b-dev/cloud/commit/e39e932c555d1db7e734cc932a52fe3a75ca7bc2))


### Bug Fixes

* **ai:** app sessions act only on turns they may start ([8f96896](https://github.com/k2b-dev/cloud/commit/8f968960ad363b02e475b4d738cdd999ad6aa5b4))
* **cloud:** a shared text reconnect refused after the sign-in expired asks to sign in ([#3857](https://github.com/k2b-dev/cloud/issues/3857)) ([f7eb8a6](https://github.com/k2b-dev/cloud/commit/f7eb8a6f41cbca7ef7ff2f504aeea1541c002062))
* **cloud:** an expired sign-in on a shared text socket asks to sign in again ([#3853](https://github.com/k2b-dev/cloud/issues/3853)) ([7da4132](https://github.com/k2b-dev/cloud/commit/7da4132354d1f7f22198830437ea25fe86b1c1ec))
* **cloud:** the privacy screen covers every pixel evenly ([#3858](https://github.com/k2b-dev/cloud/issues/3858)) ([8f96896](https://github.com/k2b-dev/cloud/commit/8f968960ad363b02e475b4d738cdd999ad6aa5b4))
* **mail:** accept JMAP change lists that repeat an id ([#3861](https://github.com/k2b-dev/cloud/issues/3861)) ([299f493](https://github.com/k2b-dev/cloud/commit/299f49316040d1f0cd5b16f0f58ae622a61c5e08))
* **mail:** chip labels and calendar bars show their descenders ([#3834](https://github.com/k2b-dev/cloud/issues/3834)) ([a624e0e](https://github.com/k2b-dev/cloud/commit/a624e0e75ebf61c42d638964fb56f2f3aeda9210))
* **mail:** explain draft capability rejections in the request language ([#3793](https://github.com/k2b-dev/cloud/issues/3793)) ([4c2f3aa](https://github.com/k2b-dev/cloud/commit/4c2f3aaa352e18bf789615df8ca03faac3e02df8))
* **mail:** keep typed search text when an earlier search answers ([#3838](https://github.com/k2b-dev/cloud/issues/3838)) ([5d3cdff](https://github.com/k2b-dev/cloud/commit/5d3cdffdb233899be2ebe0ac28bef2f355b83b59))
* **mail:** Mod+Enter waits whenever the Send button does ([#3830](https://github.com/k2b-dev/cloud/issues/3830)) ([80377c4](https://github.com/k2b-dev/cloud/commit/80377c4fc4a126e7602e722995f991baaf77ef87))
* **mail:** Send without recipients marks the To field instead of failing quietly ([#3826](https://github.com/k2b-dev/cloud/issues/3826)) ([8b3ace7](https://github.com/k2b-dev/cloud/commit/8b3ace7d2c1acc36c9e16d6278ad0d2a5dfaf9e8))
* **mail:** Try again says why Send waits instead of doing nothing ([#3835](https://github.com/k2b-dev/cloud/issues/3835)) ([e488548](https://github.com/k2b-dev/cloud/commit/e488548e414591382289375690b04365bba4932a))
* **ui:** accept @k2b/ssr 0.23 as a peer ([#3891](https://github.com/k2b-dev/cloud/issues/3891)) ([30b3c9e](https://github.com/k2b-dev/cloud/commit/30b3c9eb2b394b0f39b0ec6abacd2f82ae5964c8))
* **ui:** dialogs that load their code first open with the context of their call ([#3832](https://github.com/k2b-dev/cloud/issues/3832)) ([8b97195](https://github.com/k2b-dev/cloud/commit/8b971959657d98cb0f66d4f688314030a729591a))
* **ui:** the QR scanner restarts a camera picture that freezes on its first frame ([#3842](https://github.com/k2b-dev/cloud/issues/3842)) ([a99e8d1](https://github.com/k2b-dev/cloud/commit/a99e8d1a7feed93fbe4b86a02b6f65504772bfb2)), closes [#3421](https://github.com/k2b-dev/cloud/issues/3421) [#3364](https://github.com/k2b-dev/cloud/issues/3364) [#3713](https://github.com/k2b-dev/cloud/issues/3713) [#3452](https://github.com/k2b-dev/cloud/issues/3452)


### Performance Improvements

* **grids:** a table page sends its rows once and loads barcode drawing on demand ([#3863](https://github.com/k2b-dev/cloud/issues/3863)) ([7d53a3b](https://github.com/k2b-dev/cloud/commit/7d53a3b1e114801f21fc4d8597ade01bb94c1b9c))
* **ui:** load form prompt fields on demand ([#3783](https://github.com/k2b-dev/cloud/issues/3783)) ([336de46](https://github.com/k2b-dev/cloud/commit/336de46b094744ebcf96a14a81cfcf59d146fbf7))

## [0.82.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.81.0...cloud-v0.82.0) (2026-11-19)


### Features

* **mail:** a reply carries the original message as a card under the signature ([#3777](https://github.com/k2b-dev/cloud/issues/3777)) ([dda9e40](https://github.com/k2b-dev/cloud/commit/dda9e40432d08693c7a2ed81641e2f2683d2d4b3))
* **mail:** detect JMAP on mailbox servers ([#3747](https://github.com/k2b-dev/cloud/issues/3747)) ([a60b8d9](https://github.com/k2b-dev/cloud/commit/a60b8d92d6db27bf425e5de80fd193505f4742dc))
* **mail:** recover quarantined drafts with verified history ([#3768](https://github.com/k2b-dev/cloud/issues/3768)) ([26c1606](https://github.com/k2b-dev/cloud/commit/26c16061023267215ea7e2fa93db147346bc7a98)), closes [#3685](https://github.com/k2b-dev/cloud/issues/3685)
* **ui:** make dialog content following opt-in ([#3633](https://github.com/k2b-dev/cloud/issues/3633)) ([617e386](https://github.com/k2b-dev/cloud/commit/617e386c1cf4cd06d461062c444d19f6fdc1723c))


### Bug Fixes

* **cloud:** live connections keep their periodic access check ([831d686](https://github.com/k2b-dev/cloud/commit/831d686ff815cce5781132352e6afc2c8fe4cfb5))
* **cloud:** the privacy screen also covers windows and toasts ([#3733](https://github.com/k2b-dev/cloud/issues/3733)) ([831d686](https://github.com/k2b-dev/cloud/commit/831d686ff815cce5781132352e6afc2c8fe4cfb5))
* **mail:** a shared draft sent from its window closes once with the Undo toast ([#3736](https://github.com/k2b-dev/cloud/issues/3736)) ([2ec97b6](https://github.com/k2b-dev/cloud/commit/2ec97b6e1dfe9629ad4ae7122f9f388dc3c25813))
* **mail:** complete draft close across snapshot pruning ([#3759](https://github.com/k2b-dev/cloud/issues/3759)) ([628ee66](https://github.com/k2b-dev/cloud/commit/628ee666b12ae397faa671801196cdfb8e5492b5)), closes [#3757](https://github.com/k2b-dev/cloud/issues/3757)
* **mail:** folder syncs wait for a busy mailbox lease without polling it ([#3743](https://github.com/k2b-dev/cloud/issues/3743)) ([b6c4cfc](https://github.com/k2b-dev/cloud/commit/b6c4cfce2e51532e209e29f861561bb710a1d183))
* **mail:** isolate mailbox lease fairness wake counts ([#3776](https://github.com/k2b-dev/cloud/issues/3776)) ([41eeb79](https://github.com/k2b-dev/cloud/commit/41eeb794fcd54e68b5d9f26620e0f404d51051e3))
* **mail:** new mail that IMAP push reports syncs ahead of folder checks ([#3735](https://github.com/k2b-dev/cloud/issues/3735)) ([36f3020](https://github.com/k2b-dev/cloud/commit/36f3020e2cfb35b6ca4551e890ad774557a5a627))
* **mail:** parked folder syncs wake when the provider answers and never park while it may probe ([#3748](https://github.com/k2b-dev/cloud/issues/3748)) ([aec814b](https://github.com/k2b-dev/cloud/commit/aec814b536716d6fdddb5212929fabf4d2d5d30b))
* **mail:** save draft edits after covered retention ([#3762](https://github.com/k2b-dev/cloud/issues/3762)) ([56c3fcd](https://github.com/k2b-dev/cloud/commit/56c3fcd12aefc2b6093c3e6818fdee359af718d9))
* **mail:** stop knocking on unreachable mail servers and report them honestly ([#3740](https://github.com/k2b-dev/cloud/issues/3740)) ([2db2916](https://github.com/k2b-dev/cloud/commit/2db29162ff4b1f0edc2ad21549f9a77c61999fab))
* **mail:** the compose window keeps Send on its bottom edge and names the sender in its head ([#3737](https://github.com/k2b-dev/cloud/issues/3737)) ([44772e2](https://github.com/k2b-dev/cloud/commit/44772e2ad9bdc9b18d9b44c4f2dedf45532dee85))
* **mail:** the reply box's sender reads at the head's size ([#3773](https://github.com/k2b-dev/cloud/issues/3773)) ([4473387](https://github.com/k2b-dev/cloud/commit/447338786e9d0189e356c55d91c590c2d443db2f))
* **ui:** activity rows read calmly, also in Mail events ([#3650](https://github.com/k2b-dev/cloud/issues/3650)) ([309c61c](https://github.com/k2b-dev/cloud/commit/309c61ccd6efe7d1f1df9a6089f7342a77cb87b5))


### Performance Improvements

* **mail:** load the composer, viewer and dialogs on demand ([#3769](https://github.com/k2b-dev/cloud/issues/3769)) ([4b93d3e](https://github.com/k2b-dev/cloud/commit/4b93d3e4aaa8782651514d44e1faea8f4144d42d))

## [0.81.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.80.0...cloud-v0.81.0) (2026-11-19)


### Features

* **ai:** queued messages show who wrote them and can be sent now without starting new effects ([#3513](https://github.com/k2b-dev/cloud/issues/3513)) ([e871331](https://github.com/k2b-dev/cloud/commit/e87133108df6cb3ea8edd370b1068d273f57b13a))
* **ai:** stopped chats keep queued messages waiting ([#3658](https://github.com/k2b-dev/cloud/issues/3658)) ([97b5f89](https://github.com/k2b-dev/cloud/commit/97b5f89ed49377ddf57011b6a49efbeb9517e8a2))
* **assistant:** queued messages wait in one row above the field, with a list and Send now ([#3684](https://github.com/k2b-dev/cloud/issues/3684)) ([a5920d8](https://github.com/k2b-dev/cloud/commit/a5920d8f26829614a34426fc05a121b062553662))
* **cloud:** report live subscription connectivity independently ([#3699](https://github.com/k2b-dev/cloud/issues/3699)) ([2cdd998](https://github.com/k2b-dev/cloud/commit/2cdd99812f072e9979bb1ae43fd28afaaf5c28ea))
* **mail:** the composer closes after send, and toasts carry a short title ([#3678](https://github.com/k2b-dev/cloud/issues/3678)) ([92abba6](https://github.com/k2b-dev/cloud/commit/92abba648dc1d5c7cb61cacdf3f58b3486d173bb))
* **ui:** inputs use thin edges with a soft focus ring ([#3681](https://github.com/k2b-dev/cloud/issues/3681)) ([3c08671](https://github.com/k2b-dev/cloud/commit/3c0867140751e9aeb63e7c8c361a2c4cf78aeb53))
* **ui:** show run steps and output in RunLog ([#3649](https://github.com/k2b-dev/cloud/issues/3649)) ([c2fb92c](https://github.com/k2b-dev/cloud/commit/c2fb92c0497585109d203e3272ee0566bb00eb68))


### Bug Fixes

* **ci:** ui job drops its duplicate test run covered by unit shards ([#3655](https://github.com/k2b-dev/cloud/issues/3655)) ([d6580f9](https://github.com/k2b-dev/cloud/commit/d6580f98781a705e4d0b4137d04a8afd8ee58548))
* **cloud:** finish panel setup when its frame has no document root ([#3701](https://github.com/k2b-dev/cloud/issues/3701)) ([c8475d5](https://github.com/k2b-dev/cloud/commit/c8475d5123f8ea6678c1b6724689cce220751339))
* **cloud:** recover stalled shared draft connections ([#3670](https://github.com/k2b-dev/cloud/issues/3670)) ([55fa7da](https://github.com/k2b-dev/cloud/commit/55fa7da5a59c0cc040932dee78680bca58705525))
* **mail:** classify shared draft send preparation failures ([#3687](https://github.com/k2b-dev/cloud/issues/3687)) ([664fd49](https://github.com/k2b-dev/cloud/commit/664fd49739d7c04411f90f325e922c52ba4c6911))
* **mail:** isolate draft session cleanup between tests ([#3682](https://github.com/k2b-dev/cloud/issues/3682)) ([ceb3e3e](https://github.com/k2b-dev/cloud/commit/ceb3e3e7814c733023073e049b9716de0789c910)), closes [#3675](https://github.com/k2b-dev/cloud/issues/3675)
* **mail:** keep reply composer height on focus ([#3642](https://github.com/k2b-dev/cloud/issues/3642)) ([6508558](https://github.com/k2b-dev/cloud/commit/6508558569d7dba468aa62f2318107e82e2de16e))
* **mail:** keep self-addressed replies editable ([#3676](https://github.com/k2b-dev/cloud/issues/3676)) ([b7ee766](https://github.com/k2b-dev/cloud/commit/b7ee766cf1139fb1c5ed36cf3bb208f0046e6bfa))
* **mail:** maximizing a new message window keeps its draft without a page error ([#3691](https://github.com/k2b-dev/cloud/issues/3691)) ([8623157](https://github.com/k2b-dev/cloud/commit/8623157cab848f5a7cfbd1ae2eccdb396de17751))
* **mail:** preserve draft snapshot coverage across pruning ([#3696](https://github.com/k2b-dev/cloud/issues/3696)) ([23d02b7](https://github.com/k2b-dev/cloud/commit/23d02b77feef066131a9f3f06b10b1972c3a053c))
* **mail:** reduce date formatting work when changing folders ([#3672](https://github.com/k2b-dev/cloud/issues/3672)) ([c1a9b3e](https://github.com/k2b-dev/cloud/commit/c1a9b3e62d276c9aa2eeaa029627f2fb017fef87))
* **mail:** reduce folder switch style work ([#3668](https://github.com/k2b-dev/cloud/issues/3668)) ([c8bda24](https://github.com/k2b-dev/cloud/commit/c8bda245ae55282fbb2fd8bf377f12411f501263))
* **mail:** the composer shows the signature exactly as it is sent ([#3680](https://github.com/k2b-dev/cloud/issues/3680)) ([e640c71](https://github.com/k2b-dev/cloud/commit/e640c71f854079346345bdab560380c8eb0567cc))
* **ui:** previews fill the whole screen with floating controls ([#3708](https://github.com/k2b-dev/cloud/issues/3708)) ([c80ecbf](https://github.com/k2b-dev/cloud/commit/c80ecbffbe59acf8d8d9ce2f4a5c3d9e7e6a0beb))
* **ui:** pull to refresh starts once and stays calm while it loads ([#3695](https://github.com/k2b-dev/cloud/issues/3695)) ([c791648](https://github.com/k2b-dev/cloud/commit/c7916484262cbef1ff63b0d59981551d53732cfc))

## [0.80.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.79.0...cloud-v0.80.0) (2026-11-17)


### Features

* **ai:** return thinking steps without model content ([#3618](https://github.com/k2b-dev/cloud/issues/3618)) ([81233f1](https://github.com/k2b-dev/cloud/commit/81233f140076a3e72eb77be96666f9d2a579830a))
* **chat:** agents quote passages through the discussion capabilities ([#3578](https://github.com/k2b-dev/cloud/issues/3578)) ([11ddd8d](https://github.com/k2b-dev/cloud/commit/11ddd8d1d725ae08c5a276c4f1f07b18b1ac16e5))
* **chat:** quote parts of a message in a reply ([#3502](https://github.com/k2b-dev/cloud/issues/3502)) ([6efa3b7](https://github.com/k2b-dev/cloud/commit/6efa3b7aa1f2f9418d4425ca87a0e937e0b8ef8b))
* **chat:** the panel follows a place shared after it loaded, and Discover channels stays visible beside Channels ([#3529](https://github.com/k2b-dev/cloud/issues/3529)) ([4ce2d6f](https://github.com/k2b-dev/cloud/commit/4ce2d6f0d0cf114d96c31502a27637b482e6c6c3))
* **chat:** the panel opens the discussion about the page's resource ([#3475](https://github.com/k2b-dev/cloud/issues/3475)) ([71b6cfe](https://github.com/k2b-dev/cloud/commit/71b6cfe57e5c74cfc2f1b0409b76e1427cab2a01))
* **cloud:** a waiting game on the maintenance page and the generic 404 and error pages ([#3528](https://github.com/k2b-dev/cloud/issues/3528)) ([bca7ff7](https://github.com/k2b-dev/cloud/commit/bca7ff77e9a7d87df21dd71e69c93cb7d2a4aec2))
* **cloud:** apps can swap pages in named areas only ([#3457](https://github.com/k2b-dev/cloud/issues/3457)) ([d6769bd](https://github.com/k2b-dev/cloud/commit/d6769bde92c38f5a64ae4991ea294525cc994d69))
* **cloud:** conflicts read the sentence they were given, on @k2b/stdlib 0.33.0 ([#3576](https://github.com/k2b-dev/cloud/issues/3576)) ([84b3ed1](https://github.com/k2b-dev/cloud/commit/84b3ed115927be23e0bc703ec9d8d384ea48db20))
* **cloud:** discussion places return a page that agents can follow, and the platform rejects one that does not ([#3522](https://github.com/k2b-dev/cloud/issues/3522)) ([807d749](https://github.com/k2b-dev/cloud/commit/807d749cc60ac73294cd9c6e89e039c204769f7f))
* **cloud:** Gustav's steps are one-line rows on one grid, with their details behind an ⓘ ([#3559](https://github.com/k2b-dev/cloud/issues/3559)) ([d0b8e2c](https://github.com/k2b-dev/cloud/commit/d0b8e2c28bb8da78473bc8bff94a236791538fe8))
* **cloud:** Gustav's thinking line changes its word with time, one word at a time ([#3477](https://github.com/k2b-dev/cloud/issues/3477)) ([38f6371](https://github.com/k2b-dev/cloud/commit/38f637186d009f63561167cf6c77c396feddb3cb))
* **cloud:** maintenance stage Ruhe pauses every platform worker and resumes it, with per-app quiet status ([#3519](https://github.com/k2b-dev/cloud/issues/3519)) ([cb2a26c](https://github.com/k2b-dev/cloud/commit/cb2a26cd7df9a7e69420e2146e419ab65b98b92c))
* **cloud:** open pages keep their input and say why during maintenance or an app restart ([#3525](https://github.com/k2b-dev/cloud/issues/3525)) ([1f0df28](https://github.com/k2b-dev/cloud/commit/1f0df28202a0131a90501b40dfb608e60d90f604))
* **cloud:** the phone header's app menu shows a dot while any app has news ([#3557](https://github.com/k2b-dev/cloud/issues/3557)) ([1a732d0](https://github.com/k2b-dev/cloud/commit/1a732d0537a45e4b69c9fff5a8eb891f3f136638))
* **contacts:** address books and contacts offer discussions beside the page ([#3484](https://github.com/k2b-dev/cloud/issues/3484)) ([e6e1616](https://github.com/k2b-dev/cloud/commit/e6e16167ab31af86134ff9e78b3c819374e56116))
* **core:** administrators start, move and end maintenance mode in the admin settings ([#3508](https://github.com/k2b-dev/cloud/issues/3508)) ([88431af](https://github.com/k2b-dev/cloud/commit/88431afa3499f5b5250637cfaba1aa09c7ae2209))
* **files:** folders and files offer discussions beside the page ([#3487](https://github.com/k2b-dev/cloud/issues/3487)) ([ec9e324](https://github.com/k2b-dev/cloud/commit/ec9e324ec7caf72c5c10c50923900bbfeaf9d8d8))
* **gateway:** a calm maintenance page and stable 503 answers while the Cloud or one app is away, switched with cld ([#3501](https://github.com/k2b-dev/cloud/issues/3501)) ([2973442](https://github.com/k2b-dev/cloud/commit/297344273d2f5413c3f9199b93d5fd8df99113ef))
* **gateway:** administrators pass the maintenance page with a personal link from cld ([#3503](https://github.com/k2b-dev/cloud/issues/3503)) ([b4ee80c](https://github.com/k2b-dev/cloud/commit/b4ee80cecca94a6eb6d7b5ea8c014cb6d0bf6f97))
* **grids:** bases and records offer discussions beside the page ([#3486](https://github.com/k2b-dev/cloud/issues/3486)) ([7907067](https://github.com/k2b-dev/cloud/commit/7907067bd821fd102217013a24ef0d4b5e35197d))
* **grids:** record history reads as a timeline ([ab53b81](https://github.com/k2b-dev/cloud/commit/ab53b8132c32f09d53a14778029f8f30f191deaf))
* **mail:** conversation activity reads as a timeline ([#3507](https://github.com/k2b-dev/cloud/issues/3507)) ([5fa60bc](https://github.com/k2b-dev/cloud/commit/5fa60bcefeef1eb4656dce4fd47d387eafe5e480))
* **notebooks:** activity reads as a timeline ([#3511](https://github.com/k2b-dev/cloud/issues/3511)) ([107c686](https://github.com/k2b-dev/cloud/commit/107c6867cfb4577f0ea186e86d650546b4e20b36))
* **pulse:** recent changes read as a timeline ([#3516](https://github.com/k2b-dev/cloud/issues/3516)) ([f31871c](https://github.com/k2b-dev/cloud/commit/f31871cf032d3f7c2dbc82c6c0cc2955cea40ae1))
* **spaces:** overview activity reads as a timeline ([#3509](https://github.com/k2b-dev/cloud/issues/3509)) ([d94d6ea](https://github.com/k2b-dev/cloud/commit/d94d6ea1fb51f684a9e3db6af47361578e23fd66))
* **ssr:** page swaps fall back safely with a reported reason, give up after a deadline, and protect unsaved input ([#3460](https://github.com/k2b-dev/cloud/issues/3460)) ([268ca18](https://github.com/k2b-dev/cloud/commit/268ca184154d4a76a82673f44a6a7a3b9624d8f0))
* **tools:** moving between the catalog and a tool keeps the page and loads no document ([#3500](https://github.com/k2b-dev/cloud/issues/3500)) ([3747d1f](https://github.com/k2b-dev/cloud/commit/3747d1f041b41ecc295686367e8f4a164ae987bb))
* **ui:** a dialog replaces another with a morph ([#3614](https://github.com/k2b-dev/cloud/issues/3614)) ([edc6377](https://github.com/k2b-dev/cloud/commit/edc6377c2a3667d59b736cec7f992350bc34d435))
* **ui:** activity list ([#3505](https://github.com/k2b-dev/cloud/issues/3505)) ([dd963e0](https://github.com/k2b-dev/cloud/commit/dd963e085999f81ef698d7e754112a58be9b4557))
* **ui:** choice list as a framed list of single-line rows ([#3639](https://github.com/k2b-dev/cloud/issues/3639)) ([b4a5ed6](https://github.com/k2b-dev/cloud/commit/b4a5ed6fd4cad2e27836415386a127d2822eff1d))
* **ui:** dialogs rise in and fade out ([#3520](https://github.com/k2b-dev/cloud/issues/3520)) ([1b50cd1](https://github.com/k2b-dev/cloud/commit/1b50cd1058f44e8da4bd82d27f2f90c2303d07df))
* **ui:** longer conversation text takes the whole field, its tools a row of their own below it ([#3481](https://github.com/k2b-dev/cloud/issues/3481)) ([6c68d21](https://github.com/k2b-dev/cloud/commit/6c68d217ca347855bd05cd8194886af0241b699b))
* **ui:** option lists show a visual in place of the description ([#3552](https://github.com/k2b-dev/cloud/issues/3552)) ([6175095](https://github.com/k2b-dev/cloud/commit/6175095352d3832958617fd0cdcab879d6203f09))
* **ui:** period picker steps through periods ([#3611](https://github.com/k2b-dev/cloud/issues/3611)) ([a2f5a5e](https://github.com/k2b-dev/cloud/commit/a2f5a5e2bf33d378a18f368741265c92f536e443))
* **ui:** stat grid without tiles ([#3605](https://github.com/k2b-dev/cloud/issues/3605)) ([3edeb04](https://github.com/k2b-dev/cloud/commit/3edeb043c3bbfe1b7cfb22df9446978e5ef0c43f))
* **ui:** the suggestion's Tab pill follows the text inline and wraps only as a whole ([#3473](https://github.com/k2b-dev/cloud/issues/3473)) ([2f7224a](https://github.com/k2b-dev/cloud/commit/2f7224a562b7e264ea892bedd3c4cde03c2e3b38))
* **ui:** time input ([#3548](https://github.com/k2b-dev/cloud/issues/3548)) ([1c53acb](https://github.com/k2b-dev/cloud/commit/1c53acbb4b4fb435755a32ba8703807890b4f620))


### Bug Fixes

* **ai:** a suggested next message is never a word such as null and has at least six characters ([#3563](https://github.com/k2b-dev/cloud/issues/3563)) ([da3511a](https://github.com/k2b-dev/cloud/commit/da3511a5838206e4b1dbc6746859332a730b714a))
* **ai:** earlier Gustav turns name an app as the catalog does today ([#3562](https://github.com/k2b-dev/cloud/issues/3562)) ([b3bb66c](https://github.com/k2b-dev/cloud/commit/b3bb66cbda9cd6eabd6ff53b0441d454a675d4fe))
* **assistant:** accept ZIP file attachments ([#3456](https://github.com/k2b-dev/cloud/issues/3456)) ([fbe6915](https://github.com/k2b-dev/cloud/commit/fbe691515011db73117bc17f7b02e8dc60570015))
* **assistant:** the start page's composer shows the usage ring, empty, as v12 shows it ([#3546](https://github.com/k2b-dev/cloud/issues/3546)) ([639a947](https://github.com/k2b-dev/cloud/commit/639a947afb43ec865be57ffcced9c7b577954730))
* **assistant:** To the newest message stands clear of Waiting for you, and Gustav's thinking words change again ([#3543](https://github.com/k2b-dev/cloud/issues/3543)) ([3526194](https://github.com/k2b-dev/cloud/commit/352619436e7aa45039837fa30a0e396042cc3c3a))
* **assistant:** web reading checks addresses and refuses API redirects ([#3464](https://github.com/k2b-dev/cloud/issues/3464)) ([a5e9b4d](https://github.com/k2b-dev/cloud/commit/a5e9b4df1d4d1358f8d0aba2936674590824eb93))
* **chat:** a calmer chat list with a filter menu, aligned section chevrons and channel discovery beside its section ([#3482](https://github.com/k2b-dev/cloud/issues/3482)) ([06dcc32](https://github.com/k2b-dev/cloud/commit/06dcc3268658c6a414cb05c9265ebd810db2e5b6))
* **chat:** a send with sources from several threads is refused before any read check ([#3592](https://github.com/k2b-dev/cloud/issues/3592)) ([bc83356](https://github.com/k2b-dev/cloud/commit/bc8335657d435210a242a7512e0b9445278db93f))
* **chat:** the emoji picker test waits for each toggle event before it reads or reopens ([#3575](https://github.com/k2b-dev/cloud/issues/3575)) ([27dec9b](https://github.com/k2b-dev/cloud/commit/27dec9b9e5274e20c79cc66f7fbd0e0e8f08e551)), closes [#3574](https://github.com/k2b-dev/cloud/issues/3574)
* **chat:** the panel shows a shared place's discussion loading instead of the chat list it is about to leave ([#3558](https://github.com/k2b-dev/cloud/issues/3558)) ([f573866](https://github.com/k2b-dev/cloud/commit/f5738665cf097f17f47400abe65557be7e56b9f3))
* **chat:** the workspace test reads the threads page only after its deferred code arrived ([#3499](https://github.com/k2b-dev/cloud/issues/3499)) ([afd804b](https://github.com/k2b-dev/cloud/commit/afd804bcdeda093a2b3bb42294279dcafc5554f3))
* **checks:** rules parse each file in the grammar of its extension and report a file they cannot parse ([#3591](https://github.com/k2b-dev/cloud/issues/3591)) ([0050f6a](https://github.com/k2b-dev/cloud/commit/0050f6a7c62ff9c87e028521a6717b4075d67c7c))
* **ci:** every unit shard keeps headroom below its 20-minute budget ([#3540](https://github.com/k2b-dev/cloud/issues/3540)) ([1aa701b](https://github.com/k2b-dev/cloud/commit/1aa701b652a6e9daf40dee612100cb4170f88efa))
* **ci:** Mail integration files spread across shards so no shard sits near its budget ([#3580](https://github.com/k2b-dev/cloud/issues/3580)) ([ecf9994](https://github.com/k2b-dev/cloud/commit/ecf99946080659b6166adf5ec7cec4c25572e2a2))
* **cloud:** a Gustav turn that ends without any answer says so instead of ending in silence ([#3488](https://github.com/k2b-dev/cloud/issues/3488)) ([dcaf73d](https://github.com/k2b-dev/cloud/commit/dcaf73d2b1cf92ddd4b71a381044081739986e21))
* **cloud:** an expired question says why the turn ended once, with one way out ([#3572](https://github.com/k2b-dev/cloud/issues/3572)) ([c59e178](https://github.com/k2b-dev/cloud/commit/c59e178f2f34069d913aa8033d6a7d79ea7dc953))
* **cloud:** an outcome line ends its sentence before the detail, and an interrupted plan shows no running step ([#3534](https://github.com/k2b-dev/cloud/issues/3534)) ([3d7bb59](https://github.com/k2b-dev/cloud/commit/3d7bb5996a72bae38178edb47d65f5c921ed1e6a))
* **cloud:** assert live identity catch-up delivery guarantees ([#3616](https://github.com/k2b-dev/cloud/issues/3616)) ([239ed4f](https://github.com/k2b-dev/cloud/commit/239ed4f62ab772e4685c7fef2cfbac7d3dfbda26)), closes [#3594](https://github.com/k2b-dev/cloud/issues/3594)
* **cloud:** follow-up Code turns sum up their steps, a stopped turn ends once, and the start reads like v12 ([#3435](https://github.com/k2b-dev/cloud/issues/3435)) ([3747bf9](https://github.com/k2b-dev/cloud/commit/3747bf9aa4a06ffdc3430033de5de0403ee97707))
* **cloud:** keep panel consent controls current during saves ([#3631](https://github.com/k2b-dev/cloud/issues/3631)) ([b9af89f](https://github.com/k2b-dev/cloud/commit/b9af89f6b15d37f912309ffc79a30c43911d9eb5))
* **cloud:** keep the sign-out warning background blurred during countdown ([#3625](https://github.com/k2b-dev/cloud/issues/3625)) ([51adc93](https://github.com/k2b-dev/cloud/commit/51adc931c0ab8cd234d37b02b935c8bdd5c01f4f))
* **cloud:** retain panel menu clicks while the controller loads ([#3622](https://github.com/k2b-dev/cloud/issues/3622)) ([275b630](https://github.com/k2b-dev/cloud/commit/275b630aa4d1405708eab41fa10e9b2c5636ee1d)), closes [#3621](https://github.com/k2b-dev/cloud/issues/3621)
* **cloud:** stage identity hints before live reconnect checks ([#3595](https://github.com/k2b-dev/cloud/issues/3595)) ([68a05a0](https://github.com/k2b-dev/cloud/commit/68a05a093783756e2dd1dcbfbb5658dde0f8c5be)), closes [#3594](https://github.com/k2b-dev/cloud/issues/3594)
* **cloud:** wait for calculated route in map ambiguity test ([#3599](https://github.com/k2b-dev/cloud/issues/3599)) ([6cee68c](https://github.com/k2b-dev/cloud/commit/6cee68caf92f8218c29ad8c7685de781d72867bc)), closes [#3598](https://github.com/k2b-dev/cloud/issues/3598)
* **core:** the platform app shows itself to people as Cloud instead of Core ([#3547](https://github.com/k2b-dev/cloud/issues/3547)) ([1116efd](https://github.com/k2b-dev/cloud/commit/1116efd12647ea323b84dd9fc31e786cb43497d6))
* **deps:** mutations ignore a second call while one runs ([#3602](https://github.com/k2b-dev/cloud/issues/3602)) ([3745df6](https://github.com/k2b-dev/cloud/commit/3745df635929ba3d0a4a42cf80404b9032ac61b5))
* **editor:** a line over dates starts its axis at its first value ([#3454](https://github.com/k2b-dev/cloud/issues/3454)) ([d3742d2](https://github.com/k2b-dev/cloud/commit/d3742d233b86504b5eb86cc1cf158959dc86c81b))
* **filesv2:** enforce Filegate fixture cancellation ([#3480](https://github.com/k2b-dev/cloud/issues/3480)) ([e08c7c5](https://github.com/k2b-dev/cloud/commit/e08c7c51b908e71f5a779ee3f4a43641d98854e4))
* **grids:** align negative integer power rounding ([#3476](https://github.com/k2b-dev/cloud/issues/3476)) ([42e66d6](https://github.com/k2b-dev/cloud/commit/42e66d64c81e91323d1285ec390a5d384da7409f)), closes [#3474](https://github.com/k2b-dev/cloud/issues/3474)
* **grids:** base discovery follows the base reader ([ab53b81](https://github.com/k2b-dev/cloud/commit/ab53b8132c32f09d53a14778029f8f30f191deaf))
* **mail:** show recipient addresses as plain text ([#3638](https://github.com/k2b-dev/cloud/issues/3638)) ([fc2de71](https://github.com/k2b-dev/cloud/commit/fc2de71de4cbb04a535d5508f44d42e45a2c8506))
* **notebooks:** distinguish dialog layout shifts from WebKit rounding ([#3612](https://github.com/k2b-dev/cloud/issues/3612)) ([062319b](https://github.com/k2b-dev/cloud/commit/062319b7275058aa2fdf53027df88f82a5a802f5))
* **pulse:** fixture rows expire by the fixture clock, not the day ClickHouse runs ([#3555](https://github.com/k2b-dev/cloud/issues/3555)) ([62c779b](https://github.com/k2b-dev/cloud/commit/62c779bb2c72c9cf36c2fc240357a5d5ff7d56be))
* **ssr:** keep text typed before an island renders, so the first chat message is sent; name untitled chats in the caller's language ([#3544](https://github.com/k2b-dev/cloud/issues/3544)) ([38ec07f](https://github.com/k2b-dev/cloud/commit/38ec07f502642dbc42d973a2deb434789bb4cb02))
* **test:** a browser runner too slow for 5 s tests stops at the warm-up instead of failing tests as hangs ([#3541](https://github.com/k2b-dev/cloud/issues/3541)) ([aef9936](https://github.com/k2b-dev/cloud/commit/aef9936ff5babc4825c5e093d2dfe70a55344860))
* **test:** the shared-workstation test waits for the warning's focus instead of reading it once ([#3579](https://github.com/k2b-dev/cloud/issues/3579)) ([f86d593](https://github.com/k2b-dev/cloud/commit/f86d5938b85f63a3cdd974b45422cd0402d9c75b)), closes [#3577](https://github.com/k2b-dev/cloud/issues/3577)
* **ui:** a paused plan's progress ring turns grey, so it never reads as running work ([#3573](https://github.com/k2b-dev/cloud/issues/3573)) ([7328a18](https://github.com/k2b-dev/cloud/commit/7328a18cb5e64088effdaa13f510a5169f52bab4))
* **ui:** a swapped page's workspace sidebar keeps its current item in view and remembers its offset ([#3471](https://github.com/k2b-dev/cloud/issues/3471)) ([b948ddb](https://github.com/k2b-dev/cloud/commit/b948ddb4d7b84b5c2a014efbf0b2d18d9e25bc3c))
* **ui:** a table search can point at the heading that describes it (cherry-pick of [#3569](https://github.com/k2b-dev/cloud/issues/3569)) ([#3590](https://github.com/k2b-dev/cloud/issues/3590)) ([7238d78](https://github.com/k2b-dev/cloud/commit/7238d78573eb4a8c544275ebc5d75e718da940c7))
* **ui:** accept @k2b/ssr 0.22 as a peer ([#3643](https://github.com/k2b-dev/cloud/issues/3643)) ([6a88fb5](https://github.com/k2b-dev/cloud/commit/6a88fb5f14fe6bb76dd3b039130fc492f2decd28))
* **ui:** stacked link cards wrap their title and description instead of cutting them (cherry-pick of [#3565](https://github.com/k2b-dev/cloud/issues/3565)) ([#3570](https://github.com/k2b-dev/cloud/issues/3570)) ([1a77c5e](https://github.com/k2b-dev/cloud/commit/1a77c5ee0544cec5c7c8a5e26a2284a0103b15d5))
* **ui:** the phone app menu follows the page swap instead of loading the whole document ([#3506](https://github.com/k2b-dev/cloud/issues/3506)) ([f532070](https://github.com/k2b-dev/cloud/commit/f5320702be5224d73c129e76f9bd552deb4a3509))
* **ui:** thinking words keep changing when their row appears under a resting pointer ([#3567](https://github.com/k2b-dev/cloud/issues/3567)) ([74ecc12](https://github.com/k2b-dev/cloud/commit/74ecc125543a73cfbd6f4846bcecf51cbb997be7))
* **ui:** wait for map history traversal after reload ([#3366](https://github.com/k2b-dev/cloud/issues/3366)) ([f341015](https://github.com/k2b-dev/cloud/commit/f3410155bc625555188c951c73acfab9630df254)), closes [#3363](https://github.com/k2b-dev/cloud/issues/3363)


### Performance Improvements

* **ui:** phone sheet code loads only on phones, with the in-page menu as fallback ([#3461](https://github.com/k2b-dev/cloud/issues/3461)) ([d403b55](https://github.com/k2b-dev/cloud/commit/d403b55a028a81dfd2b02f513af1eea7558ab13b))
* **ui:** the people list, rich select and phone help load their sheet only on phones ([#3551](https://github.com/k2b-dev/cloud/issues/3551)) ([d95523e](https://github.com/k2b-dev/cloud/commit/d95523e1783085b4e0762b5d504a51a685e2b595))

## [0.79.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.78.0...cloud-v0.79.0) (2026-11-15)


### Features

* **assistant:** Gustav shows how full its context is and keeps fixed blue out ([#3374](https://github.com/k2b-dev/cloud/issues/3374)) ([cd62e14](https://github.com/k2b-dev/cloud/commit/cd62e144f9cc1f5e8cc4f7726d3033c874bc9c07))
* **assistant:** Gustav's composer offers the suggested next message ([#3379](https://github.com/k2b-dev/cloud/issues/3379)) ([9b1de7c](https://github.com/k2b-dev/cloud/commit/9b1de7ca81f0d07a3b97c8939f15022a19a9c59c))
* **assistant:** things of a chat open as tabs beside it, remembered per chat, and web pages open as a reading view ([#3389](https://github.com/k2b-dev/cloud/issues/3389)) ([402edce](https://github.com/k2b-dev/cloud/commit/402edce8b928509ed4d7a57a450bd6415e780c0a))
* **assistant:** Waiting for you is one calm row with kinds and a full list, and the task plan follows Gustav's work ([#3378](https://github.com/k2b-dev/cloud/issues/3378)) ([9652e30](https://github.com/k2b-dev/cloud/commit/9652e30416ba28f1e7cd4e7a6147796a9cdac96d))
* **assistant:** what a chat holds shows in a compact box beside it, and as a button when tabs are open ([#3385](https://github.com/k2b-dev/cloud/issues/3385)) ([f919d59](https://github.com/k2b-dev/cloud/commit/f919d593a6aa6c5c7127480bb9d80128d370f43a))
* **cloud:** a finished app Query says in Gustav's step list what it did ([#3420](https://github.com/k2b-dev/cloud/issues/3420)) ([45f389b](https://github.com/k2b-dev/cloud/commit/45f389b728e0b153153d994fc4148722fb5a32f2))
* **cloud:** a stopped answer says so calmly with Answer again, errors say what stays, and Gustav reads in one 764 px column ([#3383](https://github.com/k2b-dev/cloud/issues/3383)) ([0d5ce02](https://github.com/k2b-dev/cloud/commit/0d5ce0217891bda463155a6287ef3b94c808a35e))
* **cloud:** apps can take the AI colour as primary ([#2818](https://github.com/k2b-dev/cloud/issues/2818)) ([3eba73b](https://github.com/k2b-dev/cloud/commit/3eba73b87cda508860890b7beec4b70aea994064))
* **cloud:** Gustav cites its sources with numbered chips and lists them under the answer ([#3359](https://github.com/k2b-dev/cloud/issues/3359)) ([fe8a475](https://github.com/k2b-dev/cloud/commit/fe8a475ad6e212ce322f7d9e9057dcb346d31678))
* **cloud:** Gustav's work line says what it did with app tiles and opens its steps in words ([#3371](https://github.com/k2b-dev/cloud/issues/3371)) ([b79088e](https://github.com/k2b-dev/cloud/commit/b79088ee8cf8a9c5207a71d3bb3bce27b5b5b69f))
* **cloud:** text between steps stays at its step as a note that opens in place ([#3384](https://github.com/k2b-dev/cloud/issues/3384)) ([ac8ee21](https://github.com/k2b-dev/cloud/commit/ac8ee21add1645edbc1974d5e8eb0eec2252be47))
* **ui:** a chat message shows its images as previews and its files as tiles with name and size ([#3388](https://github.com/k2b-dev/cloud/issues/3388)) ([f354d81](https://github.com/k2b-dev/cloud/commit/f354d81ce40fc9743fc73a17c8fee978b42d83f9))
* **ui:** a compact discussion thread with flush entries, a reply field, and writing in place ([#3377](https://github.com/k2b-dev/cloud/issues/3377)) ([08da57d](https://github.com/k2b-dev/cloud/commit/08da57df02760c925922c13023e2d1f88abd5458))
* **ui:** a hover card shows rich details beside its control ([#3317](https://github.com/k2b-dev/cloud/issues/3317)) ([241866e](https://github.com/k2b-dev/cloud/commit/241866e07599ac98068840c72c05b2a0d2677fdd))
* **ui:** a hover card with actions opens on a press as a small dialog and fits the room beside its control ([#3372](https://github.com/k2b-dev/cloud/issues/3372)) ([e325d09](https://github.com/k2b-dev/cloud/commit/e325d09aba0ebabda602782137a17834639a34a6))
* **ui:** a link card can show a thing with its state: a strip top right, a body line, and a footer ([#3415](https://github.com/k2b-dev/cloud/issues/3415)) ([987a63b](https://github.com/k2b-dev/cloud/commit/987a63bdac0e9ee3f98b71f96870c9733cecf334))
* **ui:** an AI primary scope that every component follows ([#2800](https://github.com/k2b-dev/cloud/issues/2800)) ([5476e23](https://github.com/k2b-dev/cloud/commit/5476e235bc389b73e2f2368086faef6dcfea280b))
* **ui:** one thin scrollbar without a track everywhere, without layout shift ([#3335](https://github.com/k2b-dev/cloud/issues/3335)) ([978d464](https://github.com/k2b-dev/cloud/commit/978d4647375fd575e714a2f0c1633decabc95cf4))
* **ui:** one usage control for context and budget ([#2846](https://github.com/k2b-dev/cloud/issues/2846)) ([628254e](https://github.com/k2b-dev/cloud/commit/628254e5bf5b886f87aa20725f0de95c7d5a3300))
* **ui:** prompts rise from the bottom edge as sheets on phones ([#3395](https://github.com/k2b-dev/cloud/issues/3395)) ([5471c20](https://github.com/k2b-dev/cloud/commit/5471c2093df9561579b8edf10a313a910d51848d))
* **ui:** run strips show a shape per state and link each run, change lists show signs and marks, tab counts keep their width ([#3396](https://github.com/k2b-dev/cloud/issues/3396)) ([0766353](https://github.com/k2b-dev/cloud/commit/0766353aca2d3e5e273d645c0b5831c2d857a4c7))
* **ui:** sheets with a handle move by transform, and apps use the approved toast and sheet variants ([#3360](https://github.com/k2b-dev/cloud/issues/3360)) ([70a7f4c](https://github.com/k2b-dev/cloud/commit/70a7f4ce7cdf793cd4307b7db9dd6b7b75572dee))
* **ui:** the assistant composer edge follows the AI colour ([#2810](https://github.com/k2b-dev/cloud/issues/2810)) ([453dae3](https://github.com/k2b-dev/cloud/commit/453dae344399d0992c7303759150b4a59091a534))
* **ui:** the assistant composer stops in the AI colour ([#3387](https://github.com/k2b-dev/cloud/issues/3387)) ([86534f6](https://github.com/k2b-dev/cloud/commit/86534f60655a917bb0df3886bb4c370e405dd073))
* **ui:** the composer offers a suggested next message ([#2853](https://github.com/k2b-dev/cloud/issues/2853)) ([5ddb183](https://github.com/k2b-dev/cloud/commit/5ddb18333201d61431f58abe67963aeb172891c3))
* **ui:** the working plan glides to the current step, folds upwards, and has a still list ([#3367](https://github.com/k2b-dev/cloud/issues/3367)) ([ddd73e8](https://github.com/k2b-dev/cloud/commit/ddd73e87afc10466e1c1ab30e775a16d8064fd49))


### Bug Fixes

* **assistant:** Gustav's composer rests on load, shows the suggestion mark small below and names a missing model legibly ([#3430](https://github.com/k2b-dev/cloud/issues/3430)) ([eb8fc06](https://github.com/k2b-dev/cloud/commit/eb8fc0624acd30e694e3f45088b1be67c77d99c7))
* **assistant:** the box button stands in a head row instead of over the chat, with the chat's title on phones ([#3427](https://github.com/k2b-dev/cloud/issues/3427)) ([13c422e](https://github.com/k2b-dev/cloud/commit/13c422ecc909bea4125629629ba9a6cc1d32d55b))
* **assistant:** web tabs open only HTTP and HTTPS addresses ([#3437](https://github.com/k2b-dev/cloud/issues/3437)) ([127f3df](https://github.com/k2b-dev/cloud/commit/127f3df762aefae164031f4baf3cbe9d778dfd2a))
* **chat:** preserve thread links across live updates ([#3330](https://github.com/k2b-dev/cloud/issues/3330)) ([b155bc7](https://github.com/k2b-dev/cloud/commit/b155bc7424a89f4c4d3efa72b931316398bbcb07)), closes [#2411](https://github.com/k2b-dev/cloud/issues/2411)
* **cloud:** Gustav's citations, work line, Waiting for you row and image hint match the v12 tour ([#3431](https://github.com/k2b-dev/cloud/issues/3431)) ([ce93db8](https://github.com/k2b-dev/cloud/commit/ce93db88abcbc7f08c87a1a3c2fd9790d92ceeb9))
* **cloud:** keep link retention checks stable across hourly ticks ([#3376](https://github.com/k2b-dev/cloud/issues/3376)) ([ed661db](https://github.com/k2b-dev/cloud/commit/ed661dba192d3f6074f4f1c0781fc955af4f670e)), closes [#3375](https://github.com/k2b-dev/cloud/issues/3375)
* **cloud:** keep live reconnects open while access checks catch up ([#3354](https://github.com/k2b-dev/cloud/issues/3354)) ([1adbe28](https://github.com/k2b-dev/cloud/commit/1adbe2807e1445dc8873bdde7c133a1fc6841f47)), closes [#3300](https://github.com/k2b-dev/cloud/issues/3300) [#3353](https://github.com/k2b-dev/cloud/issues/3353)
* **cloud:** preserve Unicode patterns in schema roundtrips ([#3445](https://github.com/k2b-dev/cloud/issues/3445)) ([f552627](https://github.com/k2b-dev/cloud/commit/f55262773cd183628c816318b29fd3796bbea819)), closes [#3426](https://github.com/k2b-dev/cloud/issues/3426)
* **cloud:** the AI chat shows text between steps in three lines and leaves no empty space when a status is replaced ([#3344](https://github.com/k2b-dev/cloud/issues/3344)) ([0350973](https://github.com/k2b-dev/cloud/commit/0350973d7fc4fb4feb9fa9871e5a0b3821ebccdc))
* **core:** access changes for signed-in-everyone and public grants reach open live channels ([ee24074](https://github.com/k2b-dev/cloud/commit/ee2407496e6b57131408ee561bd7b4ec60672679))
* **core:** enumerate identity recipients without per-user membership scans ([#3356](https://github.com/k2b-dev/cloud/issues/3356)) ([23b994e](https://github.com/k2b-dev/cloud/commit/23b994ea8e455d418b17e3c4d12406406f9af64c))
* **files:** the selection pill always sits at the bottom of the column ([#3345](https://github.com/k2b-dev/cloud/issues/3345)) ([007d594](https://github.com/k2b-dev/cloud/commit/007d59433cc6e5d6f98e38e28b2e03f572c76495))
* **mail:** recognising links in a composed message takes linear time ([ee24074](https://github.com/k2b-dev/cloud/commit/ee2407496e6b57131408ee561bd7b4ec60672679))
* **mail:** the draft dialog's phone test reads its choices after the sheet has slid in ([#3449](https://github.com/k2b-dev/cloud/issues/3449)) ([ee24074](https://github.com/k2b-dev/cloud/commit/ee2407496e6b57131408ee561bd7b4ec60672679))
* **mail:** wait for the rule sheet without background hover ([#3352](https://github.com/k2b-dev/cloud/issues/3352)) ([bde2be7](https://github.com/k2b-dev/cloud/commit/bde2be7cfce12d996faa1f38073749768b63b440)), closes [#3351](https://github.com/k2b-dev/cloud/issues/3351)
* **ssr:** dispose dev reload listeners between browser tests ([#3350](https://github.com/k2b-dev/cloud/issues/3350)) ([de0b57c](https://github.com/k2b-dev/cloud/commit/de0b57cc105c7e6861fd57eabf5f4ec7beeed7f0)), closes [#3287](https://github.com/k2b-dev/cloud/issues/3287)
* **ui:** a ScrollArea keeps its width in Safari when it starts to scroll ([#3398](https://github.com/k2b-dev/cloud/issues/3398)) ([a5b2281](https://github.com/k2b-dev/cloud/commit/a5b22813199160fc04aceb8a0f06ebefaf917a2a))
* **ui:** a sheet with a handle glides to a detent its owner sets mid-move ([#3400](https://github.com/k2b-dev/cloud/issues/3400)) ([2e53f22](https://github.com/k2b-dev/cloud/commit/2e53f22cb4362311f2de12544acc658ce229cccb))
* **ui:** a table that overflows sideways keeps its height when its code arrives ([#3440](https://github.com/k2b-dev/cloud/issues/3440)) ([148898a](https://github.com/k2b-dev/cloud/commit/148898a0237fc359edf711d9009e788647a44f2a))
* **ui:** a toast's single message reads calmly instead of bold ([#3347](https://github.com/k2b-dev/cloud/issues/3347)) ([fc48720](https://github.com/k2b-dev/cloud/commit/fc48720f8ef026d0555894ce2eebf1102d3ddfaa))
* **ui:** an image attachment without its preview shows its sign in quiet ink ([#3416](https://github.com/k2b-dev/cloud/issues/3416)) ([49b2672](https://github.com/k2b-dev/cloud/commit/49b2672ca75d3fb342821730a318a43538bf4c8a))
* **ui:** collapsible section headings and text actions hover in a darker blue without a fill ([#3334](https://github.com/k2b-dev/cloud/issues/3334)) ([85d65c9](https://github.com/k2b-dev/cloud/commit/85d65c93f1f1ab6141a2c3018e413470bea880ff))
* **ui:** dates on a stretched line chart give way instead of drawing over each other ([#3444](https://github.com/k2b-dev/cloud/issues/3444)) ([ba4d4c0](https://github.com/k2b-dev/cloud/commit/ba4d4c0c2c2653dd1787373ba5a8ad8a9435b14b))
* **ui:** floating tool pills share one compact size with even inner spacing ([#3337](https://github.com/k2b-dev/cloud/issues/3337)) ([7ed54d6](https://github.com/k2b-dev/cloud/commit/7ed54d6c8c4ce3b26b05970dc5b1baf02ed096a5))
* **ui:** the map dialog phone test reads the sheet grip once the sheet stands ([#3392](https://github.com/k2b-dev/cloud/issues/3392)) ([a9b973b](https://github.com/k2b-dev/cloud/commit/a9b973b0f18e094e24387bb33213431989c676dd)), closes [#3391](https://github.com/k2b-dev/cloud/issues/3391)
* **ui:** the primary scope audit treats syntax token text as content colour ([#3397](https://github.com/k2b-dev/cloud/issues/3397)) ([f6d618d](https://github.com/k2b-dev/cloud/commit/f6d618d436e806ddd371f3e2a200c1adfb9c5189))
* **ui:** the primary scope test audits a bounded slice of the emoji picker ([#3390](https://github.com/k2b-dev/cloud/issues/3390)) ([2ed29ad](https://github.com/k2b-dev/cloud/commit/2ed29ad05b4bc26287663a0f8657fd2ca79c8bab)), closes [#3373](https://github.com/k2b-dev/cloud/issues/3373)
* **ui:** the QR scanner retry test presses "Try again" where the product shows it ([#3451](https://github.com/k2b-dev/cloud/issues/3451)) ([a6c238c](https://github.com/k2b-dev/cloud/commit/a6c238ccd8ff888fd2d905b88a64ed7c880b3421))

## [0.78.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.77.0...cloud-v0.78.0) (2026-11-14)


### Features

* **mail:** warn before sending a message without a subject ([#3296](https://github.com/k2b-dev/cloud/issues/3296)) ([9d04e85](https://github.com/k2b-dev/cloud/commit/9d04e8536652f4984de538a46f6482d5751d9987))
* **mail:** write a reply large with draft, conversation and preview side by side ([#3312](https://github.com/k2b-dev/cloud/issues/3312)) ([1866d63](https://github.com/k2b-dev/cloud/commit/1866d632a080a5c593d7b68199ac2bc4ebcb3796))
* **ui:** panes show their arrangement and separate with the shadow edge ([#3311](https://github.com/k2b-dev/cloud/issues/3311)) ([ab181a8](https://github.com/k2b-dev/cloud/commit/ab181a874e9776280df05909044a9a5d41bb8e15))
* **ui:** the PDF viewer keeps the current pages while a new document loads ([#3308](https://github.com/k2b-dev/cloud/issues/3308)) ([68a8b28](https://github.com/k2b-dev/cloud/commit/68a8b28576f428dc850a9a9094b9782b1a589154))


### Bug Fixes

* **cloud:** late shared-text publishes no longer change another document's room state ([#3298](https://github.com/k2b-dev/cloud/issues/3298)) ([a68d610](https://github.com/k2b-dev/cloud/commit/a68d6103cac3deae64e094cda97fee9f0cc2190c))
* **mail:** expand shared draft lifecycle capacity and warn before exhaustion ([#3295](https://github.com/k2b-dev/cloud/issues/3295)) ([e36d304](https://github.com/k2b-dev/cloud/commit/e36d3042f0848a3f1a1dec5e356dac94d5132e65))
* **mail:** the large composer's preview follows typing in plain-text messages ([#3313](https://github.com/k2b-dev/cloud/issues/3313)) ([56b9625](https://github.com/k2b-dev/cloud/commit/56b962534b032e8d4c58ba04d2b73f0d56ca8b21))
* **mail:** the reply box on top keeps one height while it loads, so the messages below never move ([#3299](https://github.com/k2b-dev/cloud/issues/3299)) ([78ea5f7](https://github.com/k2b-dev/cloud/commit/78ea5f705f1d570f90340b8152626a5f951ad46c))
* **ui:** text selection in the PDF viewer selects text again ([#3305](https://github.com/k2b-dev/cloud/issues/3305)) ([2827b68](https://github.com/k2b-dev/cloud/commit/2827b68a535e0f375c56c8746be9fb3fb4f8f9cc)), closes [#3302](https://github.com/k2b-dev/cloud/issues/3302)
* **ui:** the PDF viewer builds its text layer without blocking the page ([#3309](https://github.com/k2b-dev/cloud/issues/3309)) ([5082e37](https://github.com/k2b-dev/cloud/commit/5082e3780001a16f4420724144daae574b76fdea)), closes [#3307](https://github.com/k2b-dev/cloud/issues/3307)

## [0.77.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.76.0...cloud-v0.77.0) (2026-11-13)


### Features

* **cloud:** opt AI conversation streams into event-driven access checks ([#3280](https://github.com/k2b-dev/cloud/issues/3280)) ([77235a8](https://github.com/k2b-dev/cloud/commit/77235a8f14db8bd70c7e9d909daa40574e05abd2))
* **cloud:** opt covered live channels into event-driven access checks ([#3279](https://github.com/k2b-dev/cloud/issues/3279)) ([4d52065](https://github.com/k2b-dev/cloud/commit/4d52065eb81151fe27127fd5963edc951c608f1f))
* **mail:** shared drafts are the default for every mailbox ([#3276](https://github.com/k2b-dev/cloud/issues/3276)) ([15d5533](https://github.com/k2b-dev/cloud/commit/15d553321d79a6aae6683516a361d5976837027d))
* **mail:** the reply box sits above the conversation again, with a per-browser choice ([#3288](https://github.com/k2b-dev/cloud/issues/3288)) ([d04d038](https://github.com/k2b-dev/cloud/commit/d04d038c559d2599ca3d55beb7fbed17cd981273))


### Bug Fixes

* **cloud:** locked accounts no longer receive notifications or queued mail and no longer count as readers ([4d52065](https://github.com/k2b-dev/cloud/commit/4d52065eb81151fe27127fd5963edc951c608f1f))
* **cloud:** the FreeIPA sync matches accounts by their directory identity instead of their e-mail address ([4d52065](https://github.com/k2b-dev/cloud/commit/4d52065eb81151fe27127fd5963edc951c608f1f))
* **mail:** index shared-draft access checks during bulk deletion ([#3274](https://github.com/k2b-dev/cloud/issues/3274)) ([5ef5426](https://github.com/k2b-dev/cloud/commit/5ef5426f377f45edfbedd3edc6b1d52f67485d44))
* **ui:** keep popup anchors stable while pressing ([#3292](https://github.com/k2b-dev/cloud/issues/3292)) ([a7fe35b](https://github.com/k2b-dev/cloud/commit/a7fe35bc113274fb5556e60b8ba62659652ef655))

## [0.76.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.75.0...cloud-v0.76.0) (2026-11-13)


### Features

* **cloud:** shared text rooms for collaborative documents ([#3235](https://github.com/k2b-dev/cloud/issues/3235)) ([f2fea74](https://github.com/k2b-dev/cloud/commit/f2fea7422198e6f622304df6dd239214ca2147ed))
* **mail:** collaborative drafts on the shared text room with zero SQL per edit ([#3258](https://github.com/k2b-dev/cloud/issues/3258)) ([ca45d88](https://github.com/k2b-dev/cloud/commit/ca45d883ef89790a79da1a0d63b36bca98ddfcf7))


### Bug Fixes

* **cloud:** session end reaches open live connections on every path ([#3273](https://github.com/k2b-dev/cloud/issues/3273)) ([7f2afa9](https://github.com/k2b-dev/cloud/commit/7f2afa940c989b19f881c36aaec5dae2ae8306ed))
* **mail:** cancelling every shared-draft transaction at once no longer blocks the database pool ([#3256](https://github.com/k2b-dev/cloud/issues/3256)) ([619fd7b](https://github.com/k2b-dev/cloud/commit/619fd7b139de3557cc3dad9ac4b6b63391e8714c))
* **mail:** the reader Back test counts messages only after the Back has loaded ([#3270](https://github.com/k2b-dev/cloud/issues/3270)) ([605cfc1](https://github.com/k2b-dev/cloud/commit/605cfc1ad9522bac2e6389f7012e1f034970a102))

## [0.75.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.74.0...cloud-v0.75.0) (2026-11-13)


### Features

* **cloud:** the app bar matches the sidebar and shows each app in its colour ([#3211](https://github.com/k2b-dev/cloud/issues/3211)) ([254f50f](https://github.com/k2b-dev/cloud/commit/254f50f966f582b6eb053775c63fbf042c87883c))
* **mail:** Mail v5 with full width, one reply draft per conversation and notes in the timeline ([#3239](https://github.com/k2b-dev/cloud/issues/3239)) ([b61018d](https://github.com/k2b-dev/cloud/commit/b61018d7903905ca6d3c1abc8498d64245a62650))


### Bug Fixes

* **cloud:** opening or loading a Cloud page lifts the privacy screen ([#3222](https://github.com/k2b-dev/cloud/issues/3222)) ([7429ccd](https://github.com/k2b-dev/cloud/commit/7429ccda995510012be44910fa3c62accba5f2d7))
* **filesv2:** the Lightbox video test checks range support the same way in every engine ([#3250](https://github.com/k2b-dev/cloud/issues/3250)) ([a117ac7](https://github.com/k2b-dev/cloud/commit/a117ac7238521576dbaf30afe68f7ebe27697861))
* **mail:** a cancelled shared-draft query no longer leaves an idle transaction ([#3253](https://github.com/k2b-dev/cloud/issues/3253)) ([e091fc3](https://github.com/k2b-dev/cloud/commit/e091fc3f9611b717a390ae6a85da34b3a655031d))
* **mail:** F6 refuses before its marker when a reply draft has an active submission ([#3252](https://github.com/k2b-dev/cloud/issues/3252)) ([7142fa3](https://github.com/k2b-dev/cloud/commit/7142fa3e1edb627a0fc093dbb9e637e2b262854a))
* **ui:** a split button shows one colour under a host tone ([#3220](https://github.com/k2b-dev/cloud/issues/3220)) ([0c91e12](https://github.com/k2b-dev/cloud/commit/0c91e1218f89ce36d536714059d2b76757bb3d99))

## [0.74.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.73.0...cloud-v0.74.0) (2026-11-12)


### Features

* **cloud:** the platform SQL pool size is configurable and URL pool options no longer reach Postgres ([#3148](https://github.com/k2b-dev/cloud/issues/3148)) ([b4ae997](https://github.com/k2b-dev/cloud/commit/b4ae997ff0e9fa6ea078fb95fcbccc32ed5a06c2))
* **files:** a selection pill offers what fits, and PDFs merge in place ([#3158](https://github.com/k2b-dev/cloud/issues/3158)) ([f8a16ad](https://github.com/k2b-dev/cloud/commit/f8a16adc0a4658b54af8ceea355ecd61ebbfe54b))
* **files:** every file shows its preview in the list, grid and details ([#3155](https://github.com/k2b-dev/cloud/issues/3155)) ([b215752](https://github.com/k2b-dev/cloud/commit/b215752455b8b40ae43d547e92ba824a05e1ac0e))
* **mail:** sync history keeps only what it needs and its cleanup keeps pace ([#3152](https://github.com/k2b-dev/cloud/issues/3152)) ([1234cf9](https://github.com/k2b-dev/cloud/commit/1234cf91a67d787817f18f4d3034d7e510d1d6b3))
* **ui:** one Lightbox shows every file, in every app ([#3195](https://github.com/k2b-dev/cloud/issues/3195)) ([46b7290](https://github.com/k2b-dev/cloud/commit/46b7290da45cf467fe7965003fb2042f49db375c))


### Bug Fixes

* **assistant:** a new chat keeps its open command list while its draft is saved ([#3163](https://github.com/k2b-dev/cloud/issues/3163)) ([6edb27b](https://github.com/k2b-dev/cloud/commit/6edb27bd4498954dd01d9ff29bb73b18df53157b)), closes [#2233](https://github.com/k2b-dev/cloud/issues/2233)
* **build:** budget installable icon rendering by CPU work ([#3190](https://github.com/k2b-dev/cloud/issues/3190)) ([622c9ca](https://github.com/k2b-dev/cloud/commit/622c9ca9f6e5b8031e13c68ae8fd40feb8965134)), closes [#3184](https://github.com/k2b-dev/cloud/issues/3184)
* **ci:** keep Pulse browser work within the shard budget ([#3191](https://github.com/k2b-dev/cloud/issues/3191)) ([cc72b46](https://github.com/k2b-dev/cloud/commit/cc72b4668c74e36249765cb1d202f0d1cb7a920b)), closes [#3189](https://github.com/k2b-dev/cloud/issues/3189)
* **cloud:** an account that FreeIPA locks can no longer sign in or use its sessions, API keys or tokens until FreeIPA unlocks it ([b6291dd](https://github.com/k2b-dev/cloud/commit/b6291dd95091a65b5b22d2075ec13721d59cfdca))
* **cloud:** restore FreeIPA sign-in after unlocking ([#3219](https://github.com/k2b-dev/cloud/issues/3219)) ([ede688d](https://github.com/k2b-dev/cloud/commit/ede688d77eff1dbf4a477120c6a8912f28111e5e))
* **cloud:** SSH key changes need a confirmed browser sign-in, and API keys can no longer extend the account ([b6291dd](https://github.com/k2b-dev/cloud/commit/b6291dd95091a65b5b22d2075ec13721d59cfdca))
* **cloud:** the privacy screen covers the whole screen, app bar included ([#3188](https://github.com/k2b-dev/cloud/issues/3188)) ([dff2cc9](https://github.com/k2b-dev/cloud/commit/dff2cc9fc0d17cbe01afcf9d36e00f059b92ef57))
* **core:** GeoIP upload status reads the stored size and description again ([#3169](https://github.com/k2b-dev/cloud/issues/3169)) ([b95a6db](https://github.com/k2b-dev/cloud/commit/b95a6dbb7733e50ffcd507d3ab6a4ad732765240))
* **mail:** a new message stays open after compose starts ([#3209](https://github.com/k2b-dev/cloud/issues/3209)) ([cbb95b8](https://github.com/k2b-dev/cloud/commit/cbb95b81bd3395274d9c63ddf35d29bfad5836ae))
* **oauth:** the OpenID discovery lists every supported scope, including groups ([#3161](https://github.com/k2b-dev/cloud/issues/3161)) ([1125a79](https://github.com/k2b-dev/cloud/commit/1125a7915d9a6db380450803b4c178030599a6ab))
* **spaces:** await every Kanban column refresh in the browser test ([#3192](https://github.com/k2b-dev/cloud/issues/3192)) ([1c9012e](https://github.com/k2b-dev/cloud/commit/1c9012e163b7fc63d8510609f63c848242d90182)), closes [#1909](https://github.com/k2b-dev/cloud/issues/1909)
* **ssr:** release the updated JSX transform dependency ([#3214](https://github.com/k2b-dev/cloud/issues/3214)) ([773347a](https://github.com/k2b-dev/cloud/commit/773347a0f2d240db16b351d85bd709a1a63d45bb))
* **ui:** code highlighting stays fast on long repetitive input ([#3205](https://github.com/k2b-dev/cloud/issues/3205)) ([4be193d](https://github.com/k2b-dev/cloud/commit/4be193d6c7ba661e7dbc5b6fabbb41f9dcd3ef7f))
* **ui:** inputs draw one edge, and steppers fill up to it ([#3153](https://github.com/k2b-dev/cloud/issues/3153)) ([4434947](https://github.com/k2b-dev/cloud/commit/4434947a0316184a2dc649ec94efc0763fa4965f))
* **ui:** the WebKit Tab test of the day view no longer scrolls by its own focus call ([#3216](https://github.com/k2b-dev/cloud/issues/3216)) ([22f59a6](https://github.com/k2b-dev/cloud/commit/22f59a6bbfe04a449abb47d4fccd989f24cb776b)), closes [#3215](https://github.com/k2b-dev/cloud/issues/3215)

## [0.73.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.72.0...cloud-v0.73.0) (2026-11-11)


### Features

* **cloud:** a privacy screen blurs content after two idle minutes ([#3138](https://github.com/k2b-dev/cloud/issues/3138)) ([cedd5d5](https://github.com/k2b-dev/cloud/commit/cedd5d5c1f944e8f0dbeba56751b840f3fbaeb97))
* **cloud:** assistant maps carry a note, source and links per place ([#3142](https://github.com/k2b-dev/cloud/issues/3142)) ([84e3c48](https://github.com/k2b-dev/cloud/commit/84e3c481533b5c8a7a5f6147749c26f502b6ef60))
* **cloud:** chat maps open in the map dialog with their route tools ([#3145](https://github.com/k2b-dev/cloud/issues/3145)) ([6c8348e](https://github.com/k2b-dev/cloud/commit/6c8348e36dda3bf32a777100ab57a0b6c5e1ca00))
* **cloud:** the file chooser remembers where you were, previews files, and searches subfolders ([#3131](https://github.com/k2b-dev/cloud/issues/3131)) ([217df5b](https://github.com/k2b-dev/cloud/commit/217df5bfacf0f6005396e9635d0ad2e652d267cb))
* **core:** a shared workstation signs people out after they stop working ([#3133](https://github.com/k2b-dev/cloud/issues/3133)) ([84c4994](https://github.com/k2b-dev/cloud/commit/84c49943bbb74efce2a0be072f1ee930903afd49))
* **ui:** a map opens as a small map app in a dialog ([#3139](https://github.com/k2b-dev/cloud/issues/3139)) ([86c351e](https://github.com/k2b-dev/cloud/commit/86c351ee337a0b7706d5d24f81e963ec046fa749))


### Bug Fixes

* **mail:** new mail arrives without dimming the conversation list ([#3137](https://github.com/k2b-dev/cloud/issues/3137)) ([85dcc1c](https://github.com/k2b-dev/cloud/commit/85dcc1cac87f302ce05c8974a127163654ddd86e))
* **ui:** floating toolbars keep the same space around their buttons on every side ([#3136](https://github.com/k2b-dev/cloud/issues/3136)) ([4a71184](https://github.com/k2b-dev/cloud/commit/4a71184d3e8d5950e6dac8caaeb31f6fac202f6b))

## [0.72.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.71.0...cloud-v0.72.0) (2026-11-10)


### ⚠ BREAKING CHANGES

* **ui:** `PdfPreview`, `PdfPreviewProps`, and `PdfPreviewRequest` are removed from `@k2b/ui`. Migrate to `PdfViewer`: keep `request`, `autoLoad`, and `emptyText`; pass `title`; rename `buttonLabel` to `loadLabel`; pass `disabled` as a boolean; replace `openHref` with `open` (`true` or the address); drop `children`, `renderError`, `openButtonLabel`, and `onDownload` and place the viewer in your own container.

### Features

* **cloud:** apps store files in additional buckets the admin connects ([#3126](https://github.com/k2b-dev/cloud/issues/3126)) ([cec2624](https://github.com/k2b-dev/cloud/commit/cec2624f4185823e59648ce1dcf7dbc56b285bea))
* **cloud:** the app bar editor saves each change in one ordered list ([#3073](https://github.com/k2b-dev/cloud/issues/3073)) ([487da82](https://github.com/k2b-dev/cloud/commit/487da823121c68c27e6bf1bf94d0b00f45938d85))
* **cloud:** the app bar shows names beside icons on wide screens ([#3061](https://github.com/k2b-dev/cloud/issues/3061)) ([24f518d](https://github.com/k2b-dev/cloud/commit/24f518d1c21183416bd572f167f9ef8d7b9ea9e9))
* **filesv2:** Activity becomes the place for your recent files, with a calmer start page ([#2939](https://github.com/k2b-dev/cloud/issues/2939)) ([8bb2389](https://github.com/k2b-dev/cloud/commit/8bb2389b3707bdf800eae7c2aa3579000c3750bf))
* **filesv2:** uploads sit as a socket at the toast rail's edge ([#2982](https://github.com/k2b-dev/cloud/issues/2982)) ([7a6e871](https://github.com/k2b-dev/cloud/commit/7a6e8719ff26599663f1491c20faba94c00e2fad))
* **mail:** drafts keep working offline and lock only when someone else is writing ([#3101](https://github.com/k2b-dev/cloud/issues/3101)) ([7859e28](https://github.com/k2b-dev/cloud/commit/7859e283e2596d3643a5a24a117e272db9a5202b))
* **mail:** drafts stay visible in conversations and the list, Gustav suggestions open in plum, and new messages start in the flow ([#3004](https://github.com/k2b-dev/cloud/issues/3004)) ([f3d4c0d](https://github.com/k2b-dev/cloud/commit/f3d4c0d1058894898366a1d55a0a10285189ec24))
* **mail:** Gustav suggestions are real drafts that Gustav never replaces once a person took them over ([#3003](https://github.com/k2b-dev/cloud/issues/3003)) ([5d24bec](https://github.com/k2b-dev/cloud/commit/5d24bec43926bb13521eb47f9018ca0d4796018e))
* **mail:** replies grow from the pill into a draft inside the conversation ([#2998](https://github.com/k2b-dev/cloud/issues/2998)) ([c98c2b5](https://github.com/k2b-dev/cloud/commit/c98c2b54c8b9d999136e82fc3b8e3f7be170d618))
* **mail:** shared drafts keep every edit until a snapshot covers it ([#3008](https://github.com/k2b-dev/cloud/issues/3008)) ([a26d37a](https://github.com/k2b-dev/cloud/commit/a26d37aa3afd1eb893fabc1f1204c47dae10a8d3))
* **mail:** the composer never sends to fewer people than typed and stays calm while it works ([#3084](https://github.com/k2b-dev/cloud/issues/3084)) ([3f90cda](https://github.com/k2b-dev/cloud/commit/3f90cdaf11b479024944acff2e8844eb239d09b5))
* **pulse:** dashboards draw every chart kind from SQL results ([#3019](https://github.com/k2b-dev/cloud/issues/3019)) ([1dc07c0](https://github.com/k2b-dev/cloud/commit/1dc07c06dcb443a349bb49a1219a302ab821613c))
* **ui:** a finished success can draw its check ([#3134](https://github.com/k2b-dev/cloud/issues/3134)) ([4d363f3](https://github.com/k2b-dev/cloud/commit/4d363f395cf20eec8ebd17f2945a5bb3995b71f5))
* **ui:** a stopped editor shows one red toolbar pill with its way out ([#3046](https://github.com/k2b-dev/cloud/issues/3046)) ([e16c670](https://github.com/k2b-dev/cloud/commit/e16c67081e7b887a779a9470a00275623eac353a))
* **ui:** balance flows carry each month's closing into the next ([#2824](https://github.com/k2b-dev/cloud/issues/2824)) ([3b4452e](https://github.com/k2b-dev/cloud/commit/3b4452e2551f40a8ea1705e76838cbde446c5b14))
* **ui:** bottom sheets follow the finger and move by transform only ([#2981](https://github.com/k2b-dev/cloud/issues/2981)) ([6265239](https://github.com/k2b-dev/cloud/commit/626523920d32bad6877e644429ef175ec3b976cb))
* **ui:** detail panels start with the name and separate topics with a hairline ([#3116](https://github.com/k2b-dev/cloud/issues/3116)) ([a9ad7d0](https://github.com/k2b-dev/cloud/commit/a9ad7d099dc2a16527b2f9b330805e3dd1f72740))
* **ui:** notice cards carry an icon and a call to action ([#3115](https://github.com/k2b-dev/cloud/issues/3115)) ([d3c60bd](https://github.com/k2b-dev/cloud/commit/d3c60bde3dfeafa249785019b733ab95f39652b3))
* **ui:** one PdfViewer shows every PDF on a rounded grey ground, and the file detail shows its whole first page ([#3117](https://github.com/k2b-dev/cloud/issues/3117)) ([b15842b](https://github.com/k2b-dev/cloud/commit/b15842b2bd39f1104ebe1e74f7db8520f27e2284))
* **ui:** settings and admin pages stay flat; only charts, dashboard frames, and key figures lift ([#3034](https://github.com/k2b-dev/cloud/issues/3034)) ([dfa954d](https://github.com/k2b-dev/cloud/commit/dfa954d8ae2d7c81f1537a7d132a6d133e09b6f0))
* **ui:** the workspace head shows no separate title row while the sidebar is an overlay ([#3119](https://github.com/k2b-dev/cloud/issues/3119)) ([b1600b7](https://github.com/k2b-dev/cloud/commit/b1600b7be9e5109f951e511bd4b64cea1615faa8))
* **ui:** toasts stack with icon tiles, a round close button, and more variants ([#2979](https://github.com/k2b-dev/cloud/issues/2979)) ([621c21b](https://github.com/k2b-dev/cloud/commit/621c21b4a8684324ff156203e194e45a9015a263))
* **ui:** virtual lists can start at the top with sticky group heads ([#3120](https://github.com/k2b-dev/cloud/issues/3120)) ([dc1a72f](https://github.com/k2b-dev/cloud/commit/dc1a72fe47746b8b7011b81936c82e8a04eca981))


### Bug Fixes

* **ai:** reasoning models use their reported output limit when no context window is known ([#3107](https://github.com/k2b-dev/cloud/issues/3107)) ([ede53d5](https://github.com/k2b-dev/cloud/commit/ede53d55821f66904e8a228aacceb457fc9dc228))
* **cloud:** pinned items open the app launcher as ordinary first tiles ([#3059](https://github.com/k2b-dev/cloud/issues/3059)) ([ef23139](https://github.com/k2b-dev/cloud/commit/ef231399dc8aced6e0d13c70c514dbc47ad726aa))
* **cloud:** shared editing reconnects when the server is busy instead of stopping with "Connection closed" ([#3044](https://github.com/k2b-dev/cloud/issues/3044)) ([ea9192d](https://github.com/k2b-dev/cloud/commit/ea9192d14ee33d2f2b36c30aa9e774bd4ded521e))
* **docs:** chart overview geometry tests stay inside the WebKit budget ([#3129](https://github.com/k2b-dev/cloud/issues/3129)) ([146ac71](https://github.com/k2b-dev/cloud/commit/146ac714094ed67f0bd82cbeedb15648e7950da3)), closes [#3021](https://github.com/k2b-dev/cloud/issues/3021)
* **docs:** the charts overview tests find their chart with native :has ([#3022](https://github.com/k2b-dev/cloud/issues/3022)) ([57f8f2e](https://github.com/k2b-dev/cloud/commit/57f8f2ee9b6056bcea613078c9cbbcc14158c9bc))
* **editor:** Markdown source, the bubble menu and the shared caret follow focus ([#3086](https://github.com/k2b-dev/cloud/issues/3086)) ([a9b3b65](https://github.com/k2b-dev/cloud/commit/a9b3b656c5754b19da2828de33b1b0fac592414d))
* **editor:** preserve pasted content and speed up long notes ([#3088](https://github.com/k2b-dev/cloud/issues/3088)) ([4a5b296](https://github.com/k2b-dev/cloud/commit/4a5b2968808ae8aaf94aa6d3b2602b840616e418)), closes [#3077](https://github.com/k2b-dev/cloud/issues/3077) [#3078](https://github.com/k2b-dev/cloud/issues/3078) [#3079](https://github.com/k2b-dev/cloud/issues/3079)
* **mail:** drafts retain every edit through closing and reconnects ([#3081](https://github.com/k2b-dev/cloud/issues/3081)) ([70d4c4f](https://github.com/k2b-dev/cloud/commit/70d4c4f05ddc8215e784ab9245743d5352704cf5))
* **mail:** each automated author keeps its own draft suggestion ([#3056](https://github.com/k2b-dev/cloud/issues/3056)) ([3050e62](https://github.com/k2b-dev/cloud/commit/3050e62366d15abe4bee3eae5f328e4ec3209a14))
* **mail:** stopping a document socket always rolls back its database transaction ([#3040](https://github.com/k2b-dev/cloud/issues/3040)) ([634bf9a](https://github.com/k2b-dev/cloud/commit/634bf9a62ef992cc17c3ede4a0f4c1bdcdf8977d))
* **mail:** the rejected-proposal test keeps working after its pinned date ([#3125](https://github.com/k2b-dev/cloud/issues/3125)) ([7806e69](https://github.com/k2b-dev/cloud/commit/7806e69868203cac64cfaed09a12603aa304fa75))
* **notebooks:** an empty note's template offer leaves with its second line ([#3082](https://github.com/k2b-dev/cloud/issues/3082)) ([31526c3](https://github.com/k2b-dev/cloud/commit/31526c3055cfe0844fd7251c55ff483c17b0c427)), closes [#3080](https://github.com/k2b-dev/cloud/issues/3080)
* **notebooks:** cursor bursts never fill a connection's queue ([#3048](https://github.com/k2b-dev/cloud/issues/3048)) ([8375fce](https://github.com/k2b-dev/cloud/commit/8375fce7b6b7079437a6b5b1747e805b09f17d63)), closes [#3047](https://github.com/k2b-dev/cloud/issues/3047)
* **spaces:** the Kanban browser suite runs in five parts with their own budgets ([#3027](https://github.com/k2b-dev/cloud/issues/3027)) ([d488fab](https://github.com/k2b-dev/cloud/commit/d488fab142d8fabd1405acdf41fd55b052afb0b8))
* **tools:** the catalog test waits for the search to reach the URL ([#3068](https://github.com/k2b-dev/cloud/issues/3068)) ([475bd68](https://github.com/k2b-dev/cloud/commit/475bd682a1a6a9eab4d369823997331c56b18dc5)), closes [#3066](https://github.com/k2b-dev/cloud/issues/3066)
* **ui:** a section heading's action moves under the title before the title truncates ([#3024](https://github.com/k2b-dev/cloud/issues/3024)) ([9a86f1c](https://github.com/k2b-dev/cloud/commit/9a86f1c4de617414adb2a25d91d89d310267cfb7))
* **ui:** browser test cleanup counts only living processes ([#3132](https://github.com/k2b-dev/cloud/issues/3132)) ([6761e98](https://github.com/k2b-dev/cloud/commit/6761e98d37142ef81b950656d15b0eb81dc66f6e)), closes [#2871](https://github.com/k2b-dev/cloud/issues/2871)
* **ui:** the detail float test times its slide by the animation, not the wall clock ([#3135](https://github.com/k2b-dev/cloud/issues/3135)) ([4ab807a](https://github.com/k2b-dev/cloud/commit/4ab807a0342a5eb7cec6510b06e46fe364e6fae2)), closes [#1622](https://github.com/k2b-dev/cloud/issues/1622)

## [0.71.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.70.0...cloud-v0.71.0) (2026-11-09)


### Features

* **assistant:** an app card in the chat is an island ([#2990](https://github.com/k2b-dev/cloud/issues/2990)) ([c4e784c](https://github.com/k2b-dev/cloud/commit/c4e784c8fcc71f9e52828246489e944a68b45474))
* **cloud:** moving the search shows a dashed drop place and a release chip ([#2977](https://github.com/k2b-dev/cloud/issues/2977)) ([63754a8](https://github.com/k2b-dev/cloud/commit/63754a8ca35e9d28a82e5ec1db40af4092890699))
* **cloud:** support topic backpressure with Sync 7.1 ([#2996](https://github.com/k2b-dev/cloud/issues/2996)) ([9e7d26c](https://github.com/k2b-dev/cloud/commit/9e7d26cc26d21a6db311bde36a32d62b3d5c0a28))
* **cloud:** tables in chat answers take the framed view-table look ([#2984](https://github.com/k2b-dev/cloud/issues/2984)) ([42d52b8](https://github.com/k2b-dev/cloud/commit/42d52b841c5495f456813828036be44d9dca8a79))
* **cloud:** the search preview is a flat column, not a grey box ([#2992](https://github.com/k2b-dev/cloud/issues/2992)) ([6f6ab4c](https://github.com/k2b-dev/cloud/commit/6f6ab4c6a7ff8388775d639f8a29685d6f1292c2))
* **cloud:** the signed-out header shows help, language, appearance, and sign-in at every width ([#2929](https://github.com/k2b-dev/cloud/issues/2929)) ([df06c4a](https://github.com/k2b-dev/cloud/commit/df06c4a299f91ea332dcc4f75d2b1167da3019e8))
* **contacts:** a contact opens as a page with section islands beside the list ([#2980](https://github.com/k2b-dev/cloud/issues/2980)) ([86157a3](https://github.com/k2b-dev/cloud/commit/86157a310837a1dc10918a1a0b1dd064dc4f7e10))
* **gateway-ops:** log metadata in an open entry is flat text ([#2993](https://github.com/k2b-dev/cloud/issues/2993)) ([7835924](https://github.com/k2b-dev/cloud/commit/78359246b3c59bbabeb12e331cb55522d7cbbe77))
* **grids:** the form is an island and its context column is flat ([#2991](https://github.com/k2b-dev/cloud/issues/2991)) ([aa2f7f7](https://github.com/k2b-dev/cloud/commit/aa2f7f7d7a23f55029efb054b69c71f95446150c))
* **mail:** a floating reply pill above the newest message replaces the reply box ([#2976](https://github.com/k2b-dev/cloud/issues/2976)) ([bbac324](https://github.com/k2b-dev/cloud/commit/bbac3244e98b2031972471299ed0179f54cca3f7))
* **mail:** external images notice as one steady row with load, always-allow, and revoke in place ([#2936](https://github.com/k2b-dev/cloud/issues/2936)) ([e238623](https://github.com/k2b-dev/cloud/commit/e238623052f8b1a01e430beaee62fe61b00b98f2))
* **mail:** shared drafts behind a per-mailbox switch with a rollback to lock ([#2997](https://github.com/k2b-dev/cloud/issues/2997)) ([fbbe964](https://github.com/k2b-dev/cloud/commit/fbbe964a50837bd447d7cf84dd84b6b12549c627))
* **mail:** signature block, quote line, and draft summaries for drafts written in the conversation ([#2999](https://github.com/k2b-dev/cloud/issues/2999)) ([527af53](https://github.com/k2b-dev/cloud/commit/527af53de348095149e6265e7fb5013428a58ef5))
* **mail:** the conversation summary is a Section with the AI tone ([#3025](https://github.com/k2b-dev/cloud/issues/3025)) ([a0e2a11](https://github.com/k2b-dev/cloud/commit/a0e2a1123cbdfa6143a55206c5e710cbd6040c9f))
* **notebooks:** formatting and page actions float as two pills over the note ([#2975](https://github.com/k2b-dev/cloud/issues/2975)) ([17a7897](https://github.com/k2b-dev/cloud/commit/17a7897e07f5c304936447ce3a5e3df105458b80))
* **notes:** note cards are islands ([#2994](https://github.com/k2b-dev/cloud/issues/2994)) ([9c5c8e0](https://github.com/k2b-dev/cloud/commit/9c5c8e0ce254f89f109149ebef2f834ec05698fd))
* **spaces:** Kanban cards stand out as islands with a soft shadow ([#2974](https://github.com/k2b-dev/cloud/issues/2974)) ([03e8635](https://github.com/k2b-dev/cloud/commit/03e863548bb910428284b854db7e229cae696e04))
* **ui:** a morph motion token for large surfaces that grow or move ([#2985](https://github.com/k2b-dev/cloud/issues/2985)) ([a2b2193](https://github.com/k2b-dev/cloud/commit/a2b21931c7f8341b3110e2b4a0e3fa4e1d18ebc7))
* **ui:** a plain LinkCard for quiet overviews ([#2926](https://github.com/k2b-dev/cloud/issues/2926)) ([fdb4f52](https://github.com/k2b-dev/cloud/commit/fdb4f52625de5aebaf841385fa8b0aa297a98fb7))
* **ui:** busy scrollers show their scrollbar only on hover or focus ([#2963](https://github.com/k2b-dev/cloud/issues/2963)) ([7157c41](https://github.com/k2b-dev/cloud/commit/7157c41a9345d638e87cac57f4837f83103f9990))
* **ui:** Cloud exports standalone and PDF charts with the UI palette ([#3018](https://github.com/k2b-dev/cloud/issues/3018)) ([95ad9d1](https://github.com/k2b-dev/cloud/commit/95ad9d1ac43b2dce1b2bfbc9997a32f66a052894))
* **ui:** dot matrix bars for nested counts ([#2743](https://github.com/k2b-dev/cloud/issues/2743)) ([4afc36a](https://github.com/k2b-dev/cloud/commit/4afc36aed51747b16f6f472057dd83282255bd70))
* **ui:** fields show an assistant's suggested value that only becomes the value when someone accepts it ([#2950](https://github.com/k2b-dev/cloud/issues/2950)) ([03b3ba2](https://github.com/k2b-dev/cloud/commit/03b3ba23ee851114ea452cd922bee7dbec68b16f))
* **ui:** key-figure tiles and dashboard panels are islands ([#2987](https://github.com/k2b-dev/cloud/issues/2987)) ([79f637a](https://github.com/k2b-dev/cloud/commit/79f637afc7dbf014d46006228a14d3de19facd93))
* **ui:** lines show forecasts, thresholds and today ([#2776](https://github.com/k2b-dev/cloud/issues/2776)) ([0a1b8c1](https://github.com/k2b-dev/cloud/commit/0a1b8c16df200c220abc88f6dda35a65b3b7e3b3))
* **ui:** NoticeRow for one-line notices with a tile and an end action; split buttons open phone sheets ([#2925](https://github.com/k2b-dev/cloud/issues/2925)) ([7126f02](https://github.com/k2b-dev/cloud/commit/7126f027371dd5f04e87779456c9a9825d43a1c7))
* **ui:** one Section for every topic, with Field rows, named tones, and a restricted marker ([#2962](https://github.com/k2b-dev/cloud/issues/2962)) ([1444360](https://github.com/k2b-dev/cloud/commit/1444360ab4f46cbc933f32943db566f581ccaf87))
* **ui:** sankey charts ([#2772](https://github.com/k2b-dev/cloud/issues/2772)) ([088d8d7](https://github.com/k2b-dev/cloud/commit/088d8d72bfb61c0fe8c29142055964d51c1820fe))
* **ui:** shadows follow one layer model in every app ([#2973](https://github.com/k2b-dev/cloud/issues/2973)) ([c32ab68](https://github.com/k2b-dev/cloud/commit/c32ab6810b6414a02be40fb651ad968ee0d78997))
* **ui:** the feat/code sign joins the icon set as ti-feat-code ([#2943](https://github.com/k2b-dev/cloud/issues/2943)) ([3d3aacc](https://github.com/k2b-dev/cloud/commit/3d3aaccce857091e3f18d0677230aa96b629acde))


### Bug Fixes

* **ai:** budget reasoning output and explain truncated answers ([#2970](https://github.com/k2b-dev/cloud/issues/2970)) ([56ccaff](https://github.com/k2b-dev/cloud/commit/56ccaff6d28a930310ee86d816222c10138c745f)), closes [#2968](https://github.com/k2b-dev/cloud/issues/2968)
* **ai:** older services keep reading the AI catalog after 0.71 ([#3032](https://github.com/k2b-dev/cloud/issues/3032)) ([6a481f1](https://github.com/k2b-dev/cloud/commit/6a481f16da9c3ffdda0fa0d882cd5b5f23309063))
* **assistant:** the draft's first save keeps the field usable and the command list open ([#3015](https://github.com/k2b-dev/cloud/issues/3015)) ([d83535a](https://github.com/k2b-dev/cloud/commit/d83535a03fdc58f6c89737aa73dca13dce93f7dd))
* **chat:** previews show plain text and the notification hint's icon sits on its line ([#3000](https://github.com/k2b-dev/cloud/issues/3000)) ([8deb273](https://github.com/k2b-dev/cloud/commit/8deb273889de3c7d0f89d6835ce3ffab0760f637))
* **chat:** the 300-chat sidebar test sets up in one transaction, reads with current statistics and never outlives its cleanup ([#3005](https://github.com/k2b-dev/cloud/issues/3005)) ([9d5ea6a](https://github.com/k2b-dev/cloud/commit/9d5ea6af109215b344d76694b42199dfe1a870a1))
* **chat:** the storage-recovery panel test waits for the composer lock ([#2954](https://github.com/k2b-dev/cloud/issues/2954)) ([5d08d97](https://github.com/k2b-dev/cloud/commit/5d08d97958803abbe15121c0c4c191f53ddd9a32)), closes [#2953](https://github.com/k2b-dev/cloud/issues/2953)
* **ci:** keep cache export failures from failing image builds ([#2960](https://github.com/k2b-dev/cloud/issues/2960)) ([570ab83](https://github.com/k2b-dev/cloud/commit/570ab8305c11105de97bb72e1ed4a2859e7502e2))
* **contacts:** address map browser tests get a budget for their page and flow ([#3012](https://github.com/k2b-dev/cloud/issues/3012)) ([72f9c86](https://github.com/k2b-dev/cloud/commit/72f9c86ed3760df9ccd04ac47d97102f961ad5d2)), closes [#2892](https://github.com/k2b-dev/cloud/issues/2892)
* **core:** account and settings lists are rows with hairlines, not grey tubs ([#2989](https://github.com/k2b-dev/cloud/issues/2989)) ([ce3e2ae](https://github.com/k2b-dev/cloud/commit/ce3e2aef2f822d10bfa9ea3c625247f745ade6a1))
* **core:** wait for profile picture reloads before teardown ([#2949](https://github.com/k2b-dev/cloud/issues/2949)) ([9f7040a](https://github.com/k2b-dev/cloud/commit/9f7040a65c4b3ccaeb12c391c529b8dddf58d10d)), closes [#2935](https://github.com/k2b-dev/cloud/issues/2935)
* **filesv2:** measure phone reel themes in one loaded dialog ([#2957](https://github.com/k2b-dev/cloud/issues/2957)) ([01051e2](https://github.com/k2b-dev/cloud/commit/01051e2726d0d7fb9c57efa7f0e1dec9c2a1eb82))
* **notebooks:** the Notes slash test waits for the image, not CodeMirror's widget buffer ([#2978](https://github.com/k2b-dev/cloud/issues/2978)) ([a1535b6](https://github.com/k2b-dev/cloud/commit/a1535b68ce714576816f1e7a4ffb95fa78c771b5)), closes [#2438](https://github.com/k2b-dev/cloud/issues/2438)
* **ui:** a dismissed date range sheet never shows its unsaved day in the field ([#2988](https://github.com/k2b-dev/cloud/issues/2988)) ([de62e99](https://github.com/k2b-dev/cloud/commit/de62e990fd604a730bcb9a4b0a0b3340fae90784)), closes [#2986](https://github.com/k2b-dev/cloud/issues/2986)
* **ui:** a landing point that code focuses draws no browser ring ([#3001](https://github.com/k2b-dev/cloud/issues/3001)) ([1369084](https://github.com/k2b-dev/cloud/commit/13690849faefb482b8d150d586fc733aa702cb9a))
* **ui:** bar rows draw negative values again ([#2964](https://github.com/k2b-dev/cloud/issues/2964)) ([db822b5](https://github.com/k2b-dev/cloud/commit/db822b54bcc7ed94a5cbad4e859ebdbdf5c694c3))
* **ui:** browser tests that measure around a hover use hoverInPlace ([#3020](https://github.com/k2b-dev/cloud/issues/3020)) ([7b5cf3c](https://github.com/k2b-dev/cloud/commit/7b5cf3ce897e2ffbedbfc5320475bb7fb2af2308))
* **ui:** calendar heatmaps fill their panel ([#2794](https://github.com/k2b-dev/cloud/issues/2794)) ([757cf86](https://github.com/k2b-dev/cloud/commit/757cf86ea07a1cd4022f5a9b7be32ee4cfbab3ae))
* **ui:** fit distribution labels and make remainders explicit ([#2784](https://github.com/k2b-dev/cloud/issues/2784)) ([7f2b4b2](https://github.com/k2b-dev/cloud/commit/7f2b4b2f033533df57d871c53d36ff1200ee04ee))
* **ui:** the bars family test hovers without Playwright's retry scroll ([#3014](https://github.com/k2b-dev/cloud/issues/3014)) ([b5db37a](https://github.com/k2b-dev/cloud/commit/b5db37a8f17830e9c42454c4a5bab31ea3466741))
* **ui:** the composer growth test samples every typed line in its own frame ([#2966](https://github.com/k2b-dev/cloud/issues/2966)) ([32259f6](https://github.com/k2b-dev/cloud/commit/32259f607976ceb07c54b4d0586ff820539953e6))
* **ui:** the field markup guard pins the clock to the day its expectation was recorded ([#3006](https://github.com/k2b-dev/cloud/issues/3006)) ([238b3c7](https://github.com/k2b-dev/cloud/commit/238b3c7b3693c853111f31a37e1da37b4a8b2f7b))
* **ui:** the icon preset builds and serves Tabler's split fonts ([#2965](https://github.com/k2b-dev/cloud/issues/2965)) ([2b89de7](https://github.com/k2b-dev/cloud/commit/2b89de7543ec1f0b4309f0aa32ebfafaed83baec))

## [0.70.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.69.0...cloud-v0.70.0) (2026-11-08)


### Features

* **assistant:** app frames receive only the chart kinds they draw ([#2915](https://github.com/k2b-dev/cloud/issues/2915)) ([bba4b9f](https://github.com/k2b-dev/cloud/commit/bba4b9fb2add20a9ce2b7e3585515fbec95d3d80))
* **assistant:** the chart tool describes every chart kind with an example ([#2916](https://github.com/k2b-dev/cloud/issues/2916)) ([c6953b8](https://github.com/k2b-dev/cloud/commit/c6953b83ca082a47a768a2fd0e938f910452bbf9))
* **files:** automations hear new and replaced files ([#2807](https://github.com/k2b-dev/cloud/issues/2807)) ([a22c036](https://github.com/k2b-dev/cloud/commit/a22c036b22488a22bc6ff6ea5bbe2980b1271dd7)), closes [#2812](https://github.com/k2b-dev/cloud/issues/2812)
* **filesv2:** compact activity rows that lead to the file ([#2924](https://github.com/k2b-dev/cloud/issues/2924)) ([e65d037](https://github.com/k2b-dev/cloud/commit/e65d037e45d28eaf1ab71821f71024118fd0872d))
* **ui:** a selection toolbar for MarkdownEditor that floats above selected text ([#2798](https://github.com/k2b-dev/cloud/issues/2798)) ([86aee61](https://github.com/k2b-dev/cloud/commit/86aee61997bcde50f732e3fa0ae05ed7bba2874c))
* **ui:** a shared thumbnail strip, in the gallery from four images ([#2898](https://github.com/k2b-dev/cloud/issues/2898)) ([d1002be](https://github.com/k2b-dev/cloud/commit/d1002beba448a6564e28d8ae739d4acead5424a7))
* **ui:** funnels and ranked bar lists ([#2736](https://github.com/k2b-dev/cloud/issues/2736)) ([b2875ae](https://github.com/k2b-dev/cloud/commit/b2875ae2d34782a6bd013d598133570ef1457600))
* **ui:** named bubbles with averages and radar charts ([#2779](https://github.com/k2b-dev/cloud/issues/2779)) ([334f441](https://github.com/k2b-dev/cloud/commit/334f4417ca4be015c9650b26a723f2c43ce15e90))
* **ui:** pictures and videos fill the preview dialog under floating chips ([#2899](https://github.com/k2b-dev/cloud/issues/2899)) ([9a1c2b8](https://github.com/k2b-dev/cloud/commit/9a1c2b87f44b3ceb549d74533bb5521410385570))
* **ui:** place slider value and reset beside the label ([#2910](https://github.com/k2b-dev/cloud/issues/2910)) ([ce81cde](https://github.com/k2b-dev/cloud/commit/ce81cdead2ce1b5bd30aeea7bb01bfd6c11693e3))
* **ui:** treemaps and pareto charts ([#2777](https://github.com/k2b-dev/cloud/issues/2777)) ([6fefdbf](https://github.com/k2b-dev/cloud/commit/6fefdbf3f5f428d2f6aebc1464ff7190b127e1f4))


### Bug Fixes

* **cloud:** description panels sort and search tables by what they show, keep table heights, money tones and a named empty figure ([#2896](https://github.com/k2b-dev/cloud/issues/2896)) ([7b81f1c](https://github.com/k2b-dev/cloud/commit/7b81f1c347459a6335ac7aae9bfd5f5c16fecf43))
* **docs:** check overview geometry without hydrating every chart ([#2914](https://github.com/k2b-dev/cloud/issues/2914)) ([3fc3d5d](https://github.com/k2b-dev/cloud/commit/3fc3d5d8709feb28c4ac6447f9508f80bcd7c016)), closes [#2913](https://github.com/k2b-dev/cloud/issues/2913)
* **docs:** count the UI catalog components from the package instead of by hand ([#2890](https://github.com/k2b-dev/cloud/issues/2890)) ([f69f60a](https://github.com/k2b-dev/cloud/commit/f69f60a465a4a6f4149f26855316dec5cf257267))
* **docs:** the chart showcase registry cannot drift from its example files ([#2902](https://github.com/k2b-dev/cloud/issues/2902)) ([14ba2cf](https://github.com/k2b-dev/cloud/commit/14ba2cf05c9bc3c061249384a5d2a42dd9e9562b))
* **filesv2:** an uncertain inbox upload keeps its key so a retry cannot publish twice ([#2894](https://github.com/k2b-dev/cloud/issues/2894)) ([8779aee](https://github.com/k2b-dev/cloud/commit/8779aeec247368e16b6977a1ac14237caddb48e9))
* **mail:** only earlier participants join an existing conversation automatically, and list replies from new people no longer reopen it ([8779aee](https://github.com/k2b-dev/cloud/commit/8779aeec247368e16b6977a1ac14237caddb48e9))
* **notebooks:** the slash suggestion test waits for the filtered list ([#2905](https://github.com/k2b-dev/cloud/issues/2905)) ([3fa02a1](https://github.com/k2b-dev/cloud/commit/3fa02a1c49e6570f1265a4269e2060bf9bdef1cd)), closes [#2666](https://github.com/k2b-dev/cloud/issues/2666)
* **ssr:** focus survives an island's first render, and focused charts keep their tooltip ([#2851](https://github.com/k2b-dev/cloud/issues/2851)) ([115b3f3](https://github.com/k2b-dev/cloud/commit/115b3f31770747b84852fa50f7b05c7e509d4e9b))
* **test:** keep late icon font checks within the default budget ([#2906](https://github.com/k2b-dev/cloud/issues/2906)) ([48937da](https://github.com/k2b-dev/cloud/commit/48937da6a93c6def66104376ebeef1db230b4660)), closes [#2668](https://github.com/k2b-dev/cloud/issues/2668)
* **test:** observe benchmark startup before loading domain modules ([#2907](https://github.com/k2b-dev/cloud/issues/2907)) ([b6da5b2](https://github.com/k2b-dev/cloud/commit/b6da5b2043838550e336fb65c2f547dcfc25c7f8)), closes [#2903](https://github.com/k2b-dev/cloud/issues/2903)
* **ui:** dashboard frames keep their subtitle's text across the first client render ([#2900](https://github.com/k2b-dev/cloud/issues/2900)) ([545e1d2](https://github.com/k2b-dev/cloud/commit/545e1d2865f6cbf72a3c371eac8fe191d98f6203))
* **ui:** keep a saved workspace sidebar width on every frame ([#2922](https://github.com/k2b-dev/cloud/issues/2922)) ([eded6aa](https://github.com/k2b-dev/cloud/commit/eded6aa05260bdee00beed5590bde22fc94e995a))
* **ui:** make disabled sliders visibly unavailable ([#2911](https://github.com/k2b-dev/cloud/issues/2911)) ([25b2942](https://github.com/k2b-dev/cloud/commit/25b2942e29080d8e28024bee4e282faf6a786200))
* **ui:** tables keep their text across the first client render ([#2814](https://github.com/k2b-dev/cloud/issues/2814)) ([b251339](https://github.com/k2b-dev/cloud/commit/b2513396fb8be7678ae553dd0671cb7a6858209f))


### Performance Improvements

* **assistant:** prepare chart assets before apps start ([#2919](https://github.com/k2b-dev/cloud/issues/2919)) ([bbfc026](https://github.com/k2b-dev/cloud/commit/bbfc0268e30ab05aa79bfea0d207babd9c4f022f))

## [0.69.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.68.0...cloud-v0.69.0) (2026-11-08)


### ⚠ BREAKING CHANGES

* **tools:** Cloud no longer serves speedtest transfer data, JavaScript or Python measurement scripts. Download the shared Node/Bun CLI from the standalone speedtest server; see its operator guide.

### Features

* **automation:** export Mail rules and routine definitions ([#2816](https://github.com/k2b-dev/cloud/issues/2816)) ([d64f84d](https://github.com/k2b-dev/cloud/commit/d64f84d67ba7efb6fd220af5e83dbe6dac64ceeb))
* **chat:** automations hear posted messages and mentions ([#2808](https://github.com/k2b-dev/cloud/issues/2808)) ([4f1e3d9](https://github.com/k2b-dev/cloud/commit/4f1e3d96423123a1d57b0906bae5bd2bde83b309))
* **cloud:** Assistant suggests the next message when it helps ([#2796](https://github.com/k2b-dev/cloud/issues/2796)) ([8c09060](https://github.com/k2b-dev/cloud/commit/8c0906044b7a3f55aa4a1fde4bb6aa101084101f))
* **cloud:** Chat and Notebooks share one chart description owned by @k2b/ui ([#2778](https://github.com/k2b-dev/cloud/issues/2778)) ([05299cb](https://github.com/k2b-dev/cloud/commit/05299cb9d7451df2c91e712407614a267435b589))
* **cloud:** the model trigger shows its level ([#2837](https://github.com/k2b-dev/cloud/issues/2837)) ([b11c3f6](https://github.com/k2b-dev/cloud/commit/b11c3f6c41167bb788bfb6b93a3a7ad86db100a4))
* **contacts:** automations hear new and changed contacts ([#2809](https://github.com/k2b-dev/cloud/issues/2809)) ([afcc1e4](https://github.com/k2b-dev/cloud/commit/afcc1e4d09ac7179537e4ddc9afe56fad6568d78))
* **grids:** expose integrity and document capabilities without workflows ([#2749](https://github.com/k2b-dev/cloud/issues/2749)) ([c0bf3e4](https://github.com/k2b-dev/cloud/commit/c0bf3e4c2f2b1ad51af6e76bb0110a74fe5a0316))
* **grids:** publish transactional record events ([#2762](https://github.com/k2b-dev/cloud/issues/2762)) ([ffdfa99](https://github.com/k2b-dev/cloud/commit/ffdfa99669af20633e92a0abdac464a0c59f89f8))
* **notebooks:** automations hear comments and may comment and create notes ([#2806](https://github.com/k2b-dev/cloud/issues/2806)) ([578f549](https://github.com/k2b-dev/cloud/commit/578f549217cd9af02f5b75d1f2dfdfdf52d71083))
* **pulse:** SQL dashboards share portable chart descriptions ([#2781](https://github.com/k2b-dev/cloud/issues/2781)) ([0733391](https://github.com/k2b-dev/cloud/commit/07333918ae621a81bc7f0be787cf6bc07e6291cd))
* **spaces:** automations hear comments, changes and due tasks ([#2801](https://github.com/k2b-dev/cloud/issues/2801)) ([366c110](https://github.com/k2b-dev/cloud/commit/366c110a70cdf9b81debca6c8a99bdd46ab7b6a1))
* **speedtest:** add bounded standalone measurements ([#2827](https://github.com/k2b-dev/cloud/issues/2827)) ([67387e1](https://github.com/k2b-dev/cloud/commit/67387e1ee54e2f619aa20fe2d49f7f35e3dc1107))
* **tools:** add bounded PDF page operations ([#2881](https://github.com/k2b-dev/cloud/issues/2881)) ([17879ae](https://github.com/k2b-dev/cloud/commit/17879aebbf8ea817974b3aeda39021d0ef834791))
* **tools:** move speedtests to the shared standalone engine ([#2834](https://github.com/k2b-dev/cloud/issues/2834)) ([fc5b1e2](https://github.com/k2b-dev/cloud/commit/fc5b1e2836f75da65477e6a4ca3f400288271274))
* **ui:** a leading checkbox on DetailPanel actions ([#2799](https://github.com/k2b-dev/cloud/issues/2799)) ([50e866e](https://github.com/k2b-dev/cloud/commit/50e866e2381db2bd36ed538f4f98afcb0bb6b8bf))
* **ui:** a slider's reset names the value it returns to ([#2888](https://github.com/k2b-dev/cloud/issues/2888)) ([13a3d9a](https://github.com/k2b-dev/cloud/commit/13a3d9ad8f8a3ebf465bc33aee33250f104f470b))
* **ui:** a wide split button gives its room to the main action ([#2889](https://github.com/k2b-dev/cloud/issues/2889)) ([5a4167a](https://github.com/k2b-dev/cloud/commit/5a4167a243fd747776a54aa7b36b84887a4b3ae4))
* **ui:** commands confirm success and errors where their list was ([#2867](https://github.com/k2b-dev/cloud/issues/2867)) ([57b6f9b](https://github.com/k2b-dev/cloud/commit/57b6f9be4fefa55f169eb200829669785b19a169))
* **ui:** dashboard panels as one shared component family ([#2813](https://github.com/k2b-dev/cloud/issues/2813)) ([1f0f47a](https://github.com/k2b-dev/cloud/commit/1f0f47a07a4639470a107873f2a93c99a09ea00b))
* **ui:** MarkdownEditor can write in the sans font ([#2887](https://github.com/k2b-dev/cloud/issues/2887)) ([bab5b04](https://github.com/k2b-dev/cloud/commit/bab5b0409b985583618b8280328152159026d59c))
* **ui:** one glass surface for layers over pictures and maps ([#2870](https://github.com/k2b-dev/cloud/issues/2870)) ([d31c85d](https://github.com/k2b-dev/cloud/commit/d31c85d542b4aa25f48545ece445f802af672a13))
* **ui:** one period picker with presets and a custom range ([#2845](https://github.com/k2b-dev/cloud/issues/2845)) ([234c799](https://github.com/k2b-dev/cloud/commit/234c799b6486c1bedcbeeb91d0d94b2ca564fb15))
* **ui:** PDFs draw with pdf.js in every browser ([#2880](https://github.com/k2b-dev/cloud/issues/2880)) ([a74d849](https://github.com/k2b-dev/cloud/commit/a74d849ddd68444eed2c8d2199331180dc8c38d5))
* **ui:** slash commands dock above the composer and run with its text ([#2848](https://github.com/k2b-dev/cloud/issues/2848)) ([fd7d090](https://github.com/k2b-dev/cloud/commit/fd7d0904c580a5e40f95b52887151ea080cfe7a8))
* **ui:** slash commands in MarkdownEditor and a shared CommandMenu ([#2797](https://github.com/k2b-dev/cloud/issues/2797)) ([a0a5047](https://github.com/k2b-dev/cloud/commit/a0a50472a6d42e374b7a84a885dbba8cb64145bd))
* **ui:** sliders show a changed value and reset in place ([#2873](https://github.com/k2b-dev/cloud/issues/2873)) ([fb6f152](https://github.com/k2b-dev/cloud/commit/fb6f152bbf681106658fe23461b5ddf2d65cb724))
* **ui:** split buttons read as one body with a light divider ([#2860](https://github.com/k2b-dev/cloud/issues/2860)) ([69c9faa](https://github.com/k2b-dev/cloud/commit/69c9faa8d5c5e87d98a1772000d374311de91eb9))
* **ui:** stacked, grouped, compared and horizontal bars ([#2729](https://github.com/k2b-dev/cloud/issues/2729)) ([cbfea20](https://github.com/k2b-dev/cloud/commit/cbfea2061617aa5f24bef50aefd01f41d7d316e3))
* **ui:** the choice slider reads as a slider ([#2811](https://github.com/k2b-dev/cloud/issues/2811)) ([8ea2260](https://github.com/k2b-dev/cloud/commit/8ea226095b4076fab7c90ca48977316788302bca))
* **ui:** waterfall charts ([#2758](https://github.com/k2b-dev/cloud/issues/2758)) ([3b05ef2](https://github.com/k2b-dev/cloud/commit/3b05ef22952c7cb3b883f1d688ada671344db2c2))
* **ui:** wide label–value rows stay readable ([#2819](https://github.com/k2b-dev/cloud/issues/2819)) ([3e751ef](https://github.com/k2b-dev/cloud/commit/3e751efb428682cad31f3b12e891d3f3001eecc8))


### Bug Fixes

* **assistant:** batch offline chart checks within browser deadlines ([#2842](https://github.com/k2b-dev/cloud/issues/2842)) ([9b795dd](https://github.com/k2b-dev/cloud/commit/9b795dd5b4ff765271d0de0520b4544aef6c9093))
* **ci:** reserve measured slowdown headroom in WebKit shards ([#2804](https://github.com/k2b-dev/cloud/issues/2804)) ([2ab3846](https://github.com/k2b-dev/cloud/commit/2ab3846a534ec7afddfa1501615a5efd4775c172)), closes [#1998](https://github.com/k2b-dev/cloud/issues/1998)
* **ci:** WebKit shards keep headroom for new browser files ([#2839](https://github.com/k2b-dev/cloud/issues/2839)) ([b6ef5b8](https://github.com/k2b-dev/cloud/commit/b6ef5b841d2781c55fb97cab2349c389b392ff67))
* **cloud:** background runs never use remembered approvals ([#2858](https://github.com/k2b-dev/cloud/issues/2858)) ([d588867](https://github.com/k2b-dev/cloud/commit/d588867971ef011028470878734236644143f43e))
* **cloud:** Chat loads chart drawing on first use ([#2791](https://github.com/k2b-dev/cloud/issues/2791)) ([da1b8f5](https://github.com/k2b-dev/cloud/commit/da1b8f5b7e1c1cc6b408e0650a37dc6c82d979ee))
* **cloud:** localize chart points and keep schema assertions internal ([#2783](https://github.com/k2b-dev/cloud/issues/2783)) ([b2e4a1a](https://github.com/k2b-dev/cloud/commit/b2e4a1a6a396b733dbb5778abecf210febf54228))
* **docs:** chart showcase draws its Sankeys, sizes cards by kind and lists each option once ([#2793](https://github.com/k2b-dev/cloud/issues/2793)) ([24cf0ba](https://github.com/k2b-dev/cloud/commit/24cf0baec56fdc9015176c74c723527f8231c909))
* **files:** pace upload segments after measuring throughput ([#2835](https://github.com/k2b-dev/cloud/issues/2835)) ([b11fe90](https://github.com/k2b-dev/cloud/commit/b11fe90e5f36e69965265f4062db345aab5872dc))
* **filesv2:** append entries with quiet load-more actions ([#2829](https://github.com/k2b-dev/cloud/issues/2829)) ([851797f](https://github.com/k2b-dev/cloud/commit/851797f888b8492813d4c84493c6df8dd903740c))
* **filesv2:** estimate remaining upload time from byte throughput ([#2828](https://github.com/k2b-dev/cloud/issues/2828)) ([4bf8b4c](https://github.com/k2b-dev/cloud/commit/4bf8b4cdbdc7a2e2061d76f5e012c623a8431caf))
* **mail:** unreadable mailboxes answer like unknown IDs ([afcc1e4](https://github.com/k2b-dev/cloud/commit/afcc1e4d09ac7179537e4ddc9afe56fad6568d78))
* **notebooks:** await delivered print media transitions ([#2836](https://github.com/k2b-dev/cloud/issues/2836)) ([aa1a736](https://github.com/k2b-dev/cloud/commit/aa1a736866d95cb01815c036000f4cfc2df772da))
* **test:** island size budgets measure live code, not naming noise from dead modules ([#2879](https://github.com/k2b-dev/cloud/issues/2879)) ([8b641c4](https://github.com/k2b-dev/cloud/commit/8b641c49f4e9bc46e6db35fc2074312394bcec9c))
* **tools:** keep navigation consistent across utilities ([#2831](https://github.com/k2b-dev/cloud/issues/2831)) ([567162c](https://github.com/k2b-dev/cloud/commit/567162ce6cbab39e93e8ae94cfbea99484d453d8))
* **ui:** status-line retry links are underlined and the chart showcase uses the dashboard grid ([#2883](https://github.com/k2b-dev/cloud/issues/2883)) ([c270f4d](https://github.com/k2b-dev/cloud/commit/c270f4d1ed5e42df293726a7f4b6e2ca6eb92fdb))

## [0.68.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.67.0...cloud-v0.68.0) (2026-11-07)


### Features

* **access:** resolve batch permissions in the caller transaction ([#2742](https://github.com/k2b-dev/cloud/issues/2742)) ([7da2090](https://github.com/k2b-dev/cloud/commit/7da20908c0394daad5222afc0a352c1b26332c56))
* **assistant:** app frames load rare chart kinds when first drawn ([#2787](https://github.com/k2b-dev/cloud/issues/2787)) ([8787d00](https://github.com/k2b-dev/cloud/commit/8787d005b2c0822278973a47c7bc0fb999a1d7c5))
* **chat:** post results into writable chats ([#2740](https://github.com/k2b-dev/cloud/issues/2740)) ([a909d27](https://github.com/k2b-dev/cloud/commit/a909d272597a041bc60e41afa46fed2df2ef32b4))
* **cloud:** publish help and skills only when content changes ([#2475](https://github.com/k2b-dev/cloud/issues/2475)) ([ba07d4a](https://github.com/k2b-dev/cloud/commit/ba07d4a80c5815ef7e61a2ebe6d0e0d85d124fed))
* **docs:** a chart showcase that starts from what you want to show ([#2747](https://github.com/k2b-dev/cloud/issues/2747)) ([312e849](https://github.com/k2b-dev/cloud/commit/312e849e7bebd84eac42188a784e5f68d54b7cf6))
* **events:** deliver resource events to mandate-bound workloads ([#2728](https://github.com/k2b-dev/cloud/issues/2728)) ([f9afc45](https://github.com/k2b-dev/cloud/commit/f9afc454b17761fd609e8534d50f74cd324bd2ab)), closes [#2725](https://github.com/k2b-dev/cloud/issues/2725)
* **events:** install the platform outbox in app test databases ([#2741](https://github.com/k2b-dev/cloud/issues/2741)) ([40f9f26](https://github.com/k2b-dev/cloud/commit/40f9f26102a67890a7db4d8d20d304802944b9e2))
* **mail:** enable protected collaboration actions ([#2732](https://github.com/k2b-dev/cloud/issues/2732)) ([9807796](https://github.com/k2b-dev/cloud/commit/9807796c27a6a952884329c511131167fdd16f8b))
* **mail:** publish incoming message receipt events ([#2761](https://github.com/k2b-dev/cloud/issues/2761)) ([00b3a85](https://github.com/k2b-dev/cloud/commit/00b3a85d99d1ec371c70dfe80122ce2a7500842e))
* **mail:** quieter sidebar with a Mailboxes menu for new and deleted mailboxes ([#2752](https://github.com/k2b-dev/cloud/issues/2752)) ([9c24e57](https://github.com/k2b-dev/cloud/commit/9c24e578caf666bedc1867ae1b2e6bd9893be32b))
* **mail:** show image attachment thumbnails in list rows ([#2229](https://github.com/k2b-dev/cloud/issues/2229)) ([64c3fc2](https://github.com/k2b-dev/cloud/commit/64c3fc268cf67b9b251aa33d43c0aa988cc7fc11))
* **pulse:** dashboards read in the base's time zone with round time ticks ([#2723](https://github.com/k2b-dev/cloud/issues/2723)) ([ec40dbd](https://github.com/k2b-dev/cloud/commit/ec40dbd740debb312abaf09d40fd07b7670774c0))
* **pulse:** dashboards show plain icons, framed tables and explorable line charts ([#2721](https://github.com/k2b-dev/cloud/issues/2721)) ([23a7763](https://github.com/k2b-dev/cloud/commit/23a7763e74eef0072616079aea82714bf154f84f))
* **spaces:** allow scoped background creations and links ([#2738](https://github.com/k2b-dev/cloud/issues/2738)) ([149fc18](https://github.com/k2b-dev/cloud/commit/149fc18ed732f7e7959c28c65af8cad375e4d91b))
* **ui:** AI surfaces use plum instead of cyan ([#2727](https://github.com/k2b-dev/cloud/issues/2727)) ([d623e33](https://github.com/k2b-dev/cloud/commit/d623e3326f0768a50048a34acb3e2fb6a299b61d))
* **ui:** budgets and balance rows ([#2757](https://github.com/k2b-dev/cloud/issues/2757)) ([0d6fcef](https://github.com/k2b-dev/cloud/commit/0d6fcefd8ec44697155af1994006b986fbe0178e))
* **ui:** calendar heatmaps ([#2774](https://github.com/k2b-dev/cloud/issues/2774)) ([1687e8e](https://github.com/k2b-dev/cloud/commit/1687e8e343693ae14fc4735f41f5b8b1a4ce2e05))
* **ui:** chart frames keep their place while loading, empty, failing or stale ([#2731](https://github.com/k2b-dev/cloud/issues/2731)) ([f0f1446](https://github.com/k2b-dev/cloud/commit/f0f1446061f2fa227baa2b3746c609d216eeb670))
* **ui:** charts draw with the @k2b/ui core instead of stdlib ([#2734](https://github.com/k2b-dev/cloud/issues/2734)) ([f40d118](https://github.com/k2b-dev/cloud/commit/f40d1181d95b98e368c93b367f4d5d137c03242e))
* **ui:** dashboards share one grid with two-thirds panels and key figures in their sections ([#2770](https://github.com/k2b-dev/cloud/issues/2770)) ([21be97b](https://github.com/k2b-dev/cloud/commit/21be97bd0bc732e18d87b6873d974097a344c828))
* **ui:** key figures show as single tiles with change and comparison ([#2748](https://github.com/k2b-dev/cloud/issues/2748)) ([4aa167c](https://github.com/k2b-dev/cloud/commit/4aa167cedadd1a677184d7bee8a1059aafc06eca))
* **ui:** money shows its direction with turquoise in and violet out ([#2754](https://github.com/k2b-dev/cloud/issues/2754)) ([635db06](https://github.com/k2b-dev/cloud/commit/635db0653681babe1c20dfb945cc5fb104b3f6ef))
* **ui:** stacked and 100 % area charts ([#2763](https://github.com/k2b-dev/cloud/issues/2763)) ([2a1cb51](https://github.com/k2b-dev/cloud/commit/2a1cb5152262132dcb542ad475cb5239144097f2))
* **ui:** tables format numbers in the reader's language ([#2733](https://github.com/k2b-dev/cloud/issues/2733)) ([e0eb4bc](https://github.com/k2b-dev/cloud/commit/e0eb4bceba486ade4857c5d6b4c696e01b2d086f))
* **ui:** tables search, group and type their columns ([#2765](https://github.com/k2b-dev/cloud/issues/2765)) ([9028f93](https://github.com/k2b-dev/cloud/commit/9028f9304abf12e40601cf552ea5edeb72cba79a))
* **ui:** typed chart components and a Solid-free chart core entry ([#2726](https://github.com/k2b-dev/cloud/issues/2726)) ([70526ad](https://github.com/k2b-dev/cloud/commit/70526ad8bbf23b7982d0efee4743309d416b7d96))


### Bug Fixes

* **assistant:** keep Studio scroll canvas in the selected theme ([#1657](https://github.com/k2b-dev/cloud/issues/1657)) ([4b4d3e9](https://github.com/k2b-dev/cloud/commit/4b4d3e9f8d8e6a8d59da24fa52a76bfc98e9f83b))
* **assistant:** preserve chat search when results appear ([#2722](https://github.com/k2b-dev/cloud/issues/2722)) ([34d3aac](https://github.com/k2b-dev/cloud/commit/34d3aac03bc460fca26116927e1a452c74fe1b0c))
* **chat:** For You and the channel directory keep one back control ([#2249](https://github.com/k2b-dev/cloud/issues/2249)) ([9eb243a](https://github.com/k2b-dev/cloud/commit/9eb243af93ac8d41c02ad748583acfa20b3a3d52))
* **cloud:** Chat loads its table tools on first use ([#2789](https://github.com/k2b-dev/cloud/issues/2789)) ([a986780](https://github.com/k2b-dev/cloud/commit/a9867802da6df41b53c35a3f3c1abe36a7ea9f45))
* **cloud:** Core opens its bundled location databases on a read-only root filesystem ([#2720](https://github.com/k2b-dev/cloud/issues/2720)) ([2806f45](https://github.com/k2b-dev/cloud/commit/2806f4545f2e923c920baa657b0cf70aa506894f))
* **cloud:** keep mixed color-mix() colors in standalone apps' compiled CSS ([#772](https://github.com/k2b-dev/cloud/issues/772)) ([5dffdf9](https://github.com/k2b-dev/cloud/commit/5dffdf91c598dd0fd24faadcc0155997f575ce93))
* **docs:** the docs image builds again with browser tests in the site ([#2792](https://github.com/k2b-dev/cloud/issues/2792)) ([f169979](https://github.com/k2b-dev/cloud/commit/f1699798ea4197328b151811b769aaae327119ff))
* **files:** the execution record leads back up to Activity ([#2254](https://github.com/k2b-dev/cloud/issues/2254)) ([c7216f1](https://github.com/k2b-dev/cloud/commit/c7216f1f2cde67be7a45072ece86c71b779caa1a))
* **mail:** reject stale mailbox logo settings ([#1774](https://github.com/k2b-dev/cloud/issues/1774)) ([119791a](https://github.com/k2b-dev/cloud/commit/119791a888cc88c51146a02474b691138d55a83a))
* **mail:** settle compose navigation without incidental transitions ([#2782](https://github.com/k2b-dev/cloud/issues/2782)) ([73c8c2b](https://github.com/k2b-dev/cloud/commit/73c8c2b83edcf47ba7d3cdcc3d81b73a1d31d6d0)), closes [#2780](https://github.com/k2b-dev/cloud/issues/2780)
* **mail:** the row menu test waits for the row state after the menu opens or closes ([#2771](https://github.com/k2b-dev/cloud/issues/2771)) ([26816ab](https://github.com/k2b-dev/cloud/commit/26816ab985cadd747d67a49418ee727d8f92fed2)), closes [#2769](https://github.com/k2b-dev/cloud/issues/2769)
* **notebooks:** version history and the graph keep one back control ([#2248](https://github.com/k2b-dev/cloud/issues/2248)) ([d1bec7e](https://github.com/k2b-dev/cloud/commit/d1bec7e5435cacf7b15df4a8331132ce8731b173))
* **observability:** bound history reads and cancel abandoned queries ([#2428](https://github.com/k2b-dev/cloud/issues/2428)) ([e131766](https://github.com/k2b-dev/cloud/commit/e1317661865d689cc57ec297d28e1bcab9621cc0))
* **observability:** drain log and telemetry retention in bounded batches ([#2427](https://github.com/k2b-dev/cloud/issues/2427)) ([4af9b44](https://github.com/k2b-dev/cloud/commit/4af9b44c83743e25dfe5279947a33c41441e7f47))
* **pulse:** a panel that cannot render fails alone, and day buckets before the range render ([#2714](https://github.com/k2b-dev/cloud/issues/2714)) ([21aba89](https://github.com/k2b-dev/cloud/commit/21aba89f872095d5a2b72a2d1720499e6a383b17)), closes [#2713](https://github.com/k2b-dev/cloud/issues/2713)
* **pulse:** the SQL console test waits for the edited SQL in the address ([#2767](https://github.com/k2b-dev/cloud/issues/2767)) ([ddf0044](https://github.com/k2b-dev/cloud/commit/ddf004464c41e805824a8fd9134ab4cc1e0a427d))
* **test:** closing a dead browser no longer waits up to 2 s for its profile cleanup ([#2136](https://github.com/k2b-dev/cloud/issues/2136)) ([50c1956](https://github.com/k2b-dev/cloud/commit/50c19560d37a27a360b2562c73c0bfe2189b4748))
* **ui:** a chosen context-menu entry returns focus, and an open Mail row menu hides the row's tooltip ([#2228](https://github.com/k2b-dev/cloud/issues/2228)) ([f5d903e](https://github.com/k2b-dev/cloud/commit/f5d903e437cfd64d30414b3bd4c89cfde0317f64))
* **ui:** chart axes finish drawing for every finite value ([#2785](https://github.com/k2b-dev/cloud/issues/2785)) ([391bf9e](https://github.com/k2b-dev/cloud/commit/391bf9e6814cc691cde95279675d285f9cc35570))
* **ui:** fade workspace head filters at the edge that hides chips ([#1804](https://github.com/k2b-dev/cloud/issues/1804)) ([43393b0](https://github.com/k2b-dev/cloud/commit/43393b0008b5680e61b82782cbc25fcd2947d5c5))
* **ui:** key figure tiles never cut their value ([#2773](https://github.com/k2b-dev/cloud/issues/2773)) ([cafacd8](https://github.com/k2b-dev/cloud/commit/cafacd815b170c807d96762270ac3f169c7ab835))
* **ui:** key figures in a row share one line and never cut their comparison ([#2785](https://github.com/k2b-dev/cloud/issues/2785)) ([391bf9e](https://github.com/k2b-dev/cloud/commit/391bf9e6814cc691cde95279675d285f9cc35570))

## [0.67.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.66.0...cloud-v0.67.0) (2026-11-06)


### Features

* **cloud:** allow anonymous internal geo autocomplete with global limits ([#2693](https://github.com/k2b-dev/cloud/issues/2693)) ([1b79561](https://github.com/k2b-dev/cloud/commit/1b79561a0d0055dcc3944813e0e0f59b439a0bb8))
* **cloud:** the phone web shell opens the panel full height with a draggable handle and drops the bottom dock ([#2678](https://github.com/k2b-dev/cloud/issues/2678)) ([aa0aecc](https://github.com/k2b-dev/cloud/commit/aa0aecc68f4c1eb9ba5aca35fe5e689064c77906))
* **mail:** a compose link opens the composer directly when one mailbox and one sender leave nothing to choose ([#2705](https://github.com/k2b-dev/cloud/issues/2705)) ([0e24a35](https://github.com/k2b-dev/cloud/commit/0e24a357919db0d311d602a62c6a110cf79a7519))
* **spaces:** add a task in the Cloud app from the field above the keyboard ([#2687](https://github.com/k2b-dev/cloud/issues/2687)) ([aae9f03](https://github.com/k2b-dev/cloud/commit/aae9f03b47f8e394daa81dca4c01f07ab2ec36ac))
* **spaces:** change a task's status, due date, people and title in the Cloud app ([#2690](https://github.com/k2b-dev/cloud/issues/2690)) ([3073041](https://github.com/k2b-dev/cloud/commit/3073041bf32c497039ecf24207e3e00415161964))
* **spaces:** the Cloud app switches Spaces from the title and lists a Space by status ([#2684](https://github.com/k2b-dev/cloud/issues/2684)) ([0c249ce](https://github.com/k2b-dev/cloud/commit/0c249ce4862e6e41bed7c97bf46317ca12962c66))
* **ui:** confirm prompts can warn without being destructive ([#2691](https://github.com/k2b-dev/cloud/issues/2691)) ([336d901](https://github.com/k2b-dev/cloud/commit/336d90105d9794265caddeb09c30553419d69cdd))


### Bug Fixes

* **accounts:** reactivate returning FreeIPA guests without changing file ownership ([#2689](https://github.com/k2b-dev/cloud/issues/2689)) ([09c19c5](https://github.com/k2b-dev/cloud/commit/09c19c5ea1c389f2bb03c78aee9decd4787ace5d))
* **chat:** a sent message shows once when its live event beats the send's answer ([#2700](https://github.com/k2b-dev/cloud/issues/2700)) ([62cdd35](https://github.com/k2b-dev/cloud/commit/62cdd354afb738738a0f24dc4aa32bc7148e64c1))
* **cloud:** the access dialog marks you in every app and the public link warns and copies as in the mockup ([#2696](https://github.com/k2b-dev/cloud/issues/2696)) ([07b86b1](https://github.com/k2b-dev/cloud/commit/07b86b147996216b59a1edf676409e6025585f5e))
* **cloud:** the access dialog shows every state of the approved mockup and Remove is red ([#2681](https://github.com/k2b-dev/cloud/issues/2681)) ([9b92493](https://github.com/k2b-dev/cloud/commit/9b92493a958e8ca727d25a4e314b0b1a4b667f58))
* **pulse:** panels with DB-IP country data show the DB-IP link ([#2708](https://github.com/k2b-dev/cloud/issues/2708)) ([df09ed1](https://github.com/k2b-dev/cloud/commit/df09ed1b940fb3cab07e6b5ce98b2c8d3b52d349))
* **ui:** detail pages drop the back row beside a sidebar that marks their ancestor ([#2710](https://github.com/k2b-dev/cloud/issues/2710)) ([3e34b52](https://github.com/k2b-dev/cloud/commit/3e34b524c7480df735a207f95cc1789797a7d641))
* **ui:** pad committed NumberInput values to their decimal precision ([#2679](https://github.com/k2b-dev/cloud/issues/2679)) ([1c03ca4](https://github.com/k2b-dev/cloud/commit/1c03ca4fb483378a54b3287b2371330f303d73d5))

## [0.66.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.65.0...cloud-v0.66.0) (2026-11-05)


### ⚠ BREAKING CHANGES

* **ui:** `CalendarEvent.dataSpaceItemId` is removed; pass `data: { spaceItemId }` instead, which still renders `data-space-item-id`. Without `onEventActivate`, a click on an entry opens the calendar's own detail instead of following `href` at once. An entry with `checked: false` whose time has passed turns red in every view.

### Features

* **ai:** AI providers run on Nessi 1.1, and read-only Queries run in parallel ([#2600](https://github.com/k2b-dev/cloud/issues/2600)) ([4e178b4](https://github.com/k2b-dev/cloud/commit/4e178b46fd30735825e5e7ccc413462a04bf7fe0))
* **assistant:** a recording in the Cloud app lands in the field on the device ([#2650](https://github.com/k2b-dev/cloud/issues/2650)) ([c9c4f32](https://github.com/k2b-dev/cloud/commit/c9c4f327aac18584df040d27c6f77c0bcfebae52))
* **assistant:** every chat, search, archive and a chat's menu in the Cloud app ([#2648](https://github.com/k2b-dev/cloud/issues/2648)) ([d4f87e7](https://github.com/k2b-dev/cloud/commit/d4f87e7ebb4426497549c7de969b98d33bede1c6))
* **assistant:** the Assistant is the first part of the Cloud app ([#2647](https://github.com/k2b-dev/cloud/issues/2647)) ([63f84b7](https://github.com/k2b-dev/cloud/commit/63f84b73152e6db1df0be2d9ac3bd14a28e58b22))
* **cloud:** apps decide with typed answers from a decision model ([#2611](https://github.com/k2b-dev/cloud/issues/2611)) ([b294bcb](https://github.com/k2b-dev/cloud/commit/b294bcbafbc12e01c5f25acd0eec8de48ed11980))
* **cloud:** Cloud app parts can keep a fixed place in the tab bar ([#2642](https://github.com/k2b-dev/cloud/issues/2642)) ([d056cfd](https://github.com/k2b-dev/cloud/commit/d056cfd02d4d4a42342f71c0a74a3076eba0788c))
* **cloud:** Cloud app parts get offline-safe questions, their own name when refused, and full-screen pages ([#2644](https://github.com/k2b-dev/cloud/issues/2644)) ([09d7971](https://github.com/k2b-dev/cloud/commit/09d7971bb6489fe854f110c7ca77bad43a03932e))
* **cloud:** each Cloud app part shows its app colour ([#2646](https://github.com/k2b-dev/cloud/issues/2646)) ([b4759d2](https://github.com/k2b-dev/cloud/commit/b4759d2eb3eece4a90043c74251766df81102d74))
* **cloud:** let staff send visits to registered app devices ([#2667](https://github.com/k2b-dev/cloud/issues/2667)) ([04fc702](https://github.com/k2b-dev/cloud/commit/04fc70271bf6370f451ccf2dee8ffadf6700c300))
* **spaces:** preserve concurrent edits and deduplicate task creation ([#2649](https://github.com/k2b-dev/cloud/issues/2649)) ([8aa51b7](https://github.com/k2b-dev/cloud/commit/8aa51b72bbeba48b125463d507c8126286a91bb2))
* **ui:** calendar entries are light with an edge in their color ([#2670](https://github.com/k2b-dev/cloud/issues/2670)) ([dbeac7c](https://github.com/k2b-dev/cloud/commit/dbeac7c865469c23039739088e77c289ad953db9))
* **ui:** calendar entries draw icons, people, links, and their own detail ([#2672](https://github.com/k2b-dev/cloud/issues/2672)) ([3329ac4](https://github.com/k2b-dev/cloud/commit/3329ac41b2f21699f6b22768c13db538e87f42f2))
* **ui:** composer attachments show upload progress, and a blocked microphone in an installed app names no browser path ([#2645](https://github.com/k2b-dev/cloud/issues/2645)) ([950166c](https://github.com/k2b-dev/cloud/commit/950166c7c3218021afa9c82a3d6f06688430522d))


### Bug Fixes

* **chat:** stabilize system chat picker browser tests ([#2661](https://github.com/k2b-dev/cloud/issues/2661)) ([223dfec](https://github.com/k2b-dev/cloud/commit/223dfeca33b8e17fef9eb6abff2e0bbefd479069))
* **ci:** detect sibling type drift in packed consumers ([#2464](https://github.com/k2b-dev/cloud/issues/2464)) ([2822649](https://github.com/k2b-dev/cloud/commit/2822649e0af47ccf977cfa5dcfcf6c9f76ee5f6d))
* **cloud:** allow app keys for resource principal reads ([#2676](https://github.com/k2b-dev/cloud/issues/2676)) ([dbf7a07](https://github.com/k2b-dev/cloud/commit/dbf7a079e516d1c287c92b19ca598c7d9e4a5e92)), closes [#2377](https://github.com/k2b-dev/cloud/issues/2377)
* **cloud:** shared UI shows one responsive variant next to any app stylesheet ([#2664](https://github.com/k2b-dev/cloud/issues/2664)) ([c11fd5b](https://github.com/k2b-dev/cloud/commit/c11fd5bcb4c4e0cf50f7f4aad8a8c89594f667d4))
* **cloud:** the access dialog keeps full level words and marks on a phone ([#2669](https://github.com/k2b-dev/cloud/issues/2669)) ([27e121a](https://github.com/k2b-dev/cloud/commit/27e121a7d24997f7748b8a62c5cd0709dac1d78f))
* **ui:** overlapping faces show the row behind them and file glyphs stay centred ([#2671](https://github.com/k2b-dev/cloud/issues/2671)) ([c04f100](https://github.com/k2b-dev/cloud/commit/c04f1006c5fb2dac29b8cc1f418c2e45c2340eb3))
* **ui:** sending from a chat composer creates no stray computations ([#2652](https://github.com/k2b-dev/cloud/issues/2652)) ([63faa5b](https://github.com/k2b-dev/cloud/commit/63faa5b13ee016da6cc6c8424a1f31dbefe8cf2e))
* **ui:** the chat composer keeps the 2 px field edge and no shadow ([#2655](https://github.com/k2b-dev/cloud/issues/2655)) ([fb16528](https://github.com/k2b-dev/cloud/commit/fb165288fae01af7a70a04f06f2de76d7ccc6275))


### Performance Improvements

* **cloud:** a browser loads KaTeX only for content with math ([#2651](https://github.com/k2b-dev/cloud/issues/2651)) ([6e906bb](https://github.com/k2b-dev/cloud/commit/6e906bb954872c58086655350f3084561cab634b))
* **cloud:** file providers load when a person chooses files ([#2640](https://github.com/k2b-dev/cloud/issues/2640)) ([61480b8](https://github.com/k2b-dev/cloud/commit/61480b86c7032fba33a1ac1a30fd0cd5b645edde))
* **cloud:** the icon font is versioned and kept on the device ([#2641](https://github.com/k2b-dev/cloud/issues/2641)) ([779de0a](https://github.com/k2b-dev/cloud/commit/779de0a9ceec05f2536c9ecf3382ab0eaef3dde4))

## [0.65.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.64.0...cloud-v0.65.0) (2026-11-05)


### ⚠ BREAKING CHANGES

* **cloud:** all signed-in people means people, not agents ([#2542](https://github.com/k2b-dev/cloud/issues/2542))

### Features

* **assistant:** editors open a Cloud chat with its recent history ([#2587](https://github.com/k2b-dev/cloud/issues/2587)) ([13bbe76](https://github.com/k2b-dev/cloud/commit/13bbe766157915e57d76488dde2ece0c1bc9d078))
* **assistant:** Project and Skill access are edited in the shared access dialog ([#2567](https://github.com/k2b-dev/cloud/issues/2567)) ([d5cfc31](https://github.com/k2b-dev/cloud/commit/d5cfc3101562eb478b32aba21d7e8e2a12292c8e))
* **cloud:** access settings sum up who has access, as in the approved mockup ([#2634](https://github.com/k2b-dev/cloud/issues/2634)) ([937460e](https://github.com/k2b-dev/cloud/commit/937460efabfb76ab4c06101b11e26dbd400b6305))
* **cloud:** AI providers can be marked as without data-protection commitment and stay out of every person-facing use ([#2571](https://github.com/k2b-dev/cloud/issues/2571)) ([5012943](https://github.com/k2b-dev/cloud/commit/50129433211ac88319c8ff5c12503c71cde0414b))
* **cloud:** all signed-in people means people, not agents ([#2542](https://github.com/k2b-dev/cloud/issues/2542)) ([d00e869](https://github.com/k2b-dev/cloud/commit/d00e86915b76e3e795e146b8a0e806e94929ddfe))
* **cloud:** the access dialog closes with its owner's signal ([#2556](https://github.com/k2b-dev/cloud/issues/2556)) ([3ed73d0](https://github.com/k2b-dev/cloud/commit/3ed73d089d1945d59b9f52d226cad59a0a38ec7d))
* **cloud:** the resource picker finds mails by sender and date and lists every match ([#2598](https://github.com/k2b-dev/cloud/issues/2598)) ([a507e08](https://github.com/k2b-dev/cloud/commit/a507e086bb484166390caf7dc30520ac970131d0))
* **contacts:** access is edited in the shared access dialog ([#2553](https://github.com/k2b-dev/cloud/issues/2553)) ([11a2def](https://github.com/k2b-dev/cloud/commit/11a2defe336d43268eaaa359fdbc4df18636ab0a))
* **contacts:** the contact details follow the shared convention ([#2615](https://github.com/k2b-dev/cloud/issues/2615)) ([36025c5](https://github.com/k2b-dev/cloud/commit/36025c54dfd6d94697fc3718a8662575eecd80e3))
* **core:** AI Skill and Project access is edited in the shared access dialog ([#2565](https://github.com/k2b-dev/cloud/issues/2565)) ([0e8252a](https://github.com/k2b-dev/cloud/commit/0e8252a5825a1991f31b357edb2e9b0c6fdecfa3))
* **files:** the item details follow the shared convention ([#2613](https://github.com/k2b-dev/cloud/issues/2613)) ([a711159](https://github.com/k2b-dev/cloud/commit/a71115947f2f848b1ad557a2a887382dfbc4ae16))
* **filesv2:** template access is edited in the shared access dialog ([#2564](https://github.com/k2b-dev/cloud/issues/2564)) ([3ede5b1](https://github.com/k2b-dev/cloud/commit/3ede5b13a500c692c3c1d03e89789e2f852af22e))
* **grids:** base, app and admin access are edited in the shared access dialog ([#2569](https://github.com/k2b-dev/cloud/issues/2569)) ([c104fbf](https://github.com/k2b-dev/cloud/commit/c104fbf97340cc9dd44e5bfb5c280b19876b4fdb))
* **grids:** the record details follow the shared convention ([#2617](https://github.com/k2b-dev/cloud/issues/2617)) ([a9dacbb](https://github.com/k2b-dev/cloud/commit/a9dacbbe0c6858c1d679fb916ce556f869681ec8))
* **mail:** assignees and participants show as faces in every list layout ([#2554](https://github.com/k2b-dev/cloud/issues/2554)) ([b910fa6](https://github.com/k2b-dev/cloud/commit/b910fa68a98feda32a60f734aa53cca7a5040b40))
* **mail:** drafts look like conversations and can be deleted from the list ([#2578](https://github.com/k2b-dev/cloud/issues/2578)) ([87c3bfe](https://github.com/k2b-dev/cloud/commit/87c3bfe851ba09081a08fb33189c8ad2ee57dc83))
* **mail:** the conversation details follow the shared convention ([#2614](https://github.com/k2b-dev/cloud/issues/2614)) ([76ec6d3](https://github.com/k2b-dev/cloud/commit/76ec6d333e0b2e25141a71f8a1c226550a38bfb9))
* **notebooks:** access is edited in the shared access dialog ([#2552](https://github.com/k2b-dev/cloud/issues/2552)) ([e02436b](https://github.com/k2b-dev/cloud/commit/e02436b9dc48e95bdb341f6719535f5ea63063a0))
* **notebooks:** start new notes from page templates and save notes as templates ([#2610](https://github.com/k2b-dev/cloud/issues/2610)) ([d9bc50a](https://github.com/k2b-dev/cloud/commit/d9bc50a75d9284fb8e1d962a5927dcf99c12266a))
* **pulse:** access is edited in the shared access dialog ([#2562](https://github.com/k2b-dev/cloud/issues/2562)) ([33a8fca](https://github.com/k2b-dev/cloud/commit/33a8fca0124ce676416cfcdf9d9c177939eadf91))
* **pwa:** keep verified release assets on the device ([#2629](https://github.com/k2b-dev/cloud/issues/2629)) ([0dba927](https://github.com/k2b-dev/cloud/commit/0dba927d90111f7ec15e51c5158ebb788b37a75e))
* **spaces:** access is edited in the shared access dialog ([#2549](https://github.com/k2b-dev/cloud/issues/2549)) ([52e9c39](https://github.com/k2b-dev/cloud/commit/52e9c39236662fbd1363850735f9a00c699cd7e3))
* **spaces:** show Cloud app changes without reopening ([#2633](https://github.com/k2b-dev/cloud/issues/2633)) ([f14b029](https://github.com/k2b-dev/cloud/commit/f14b029772c7494ec49436b55cca870a19df10b2))
* **spaces:** the item detail panel follows the shared convention ([#2612](https://github.com/k2b-dev/cloud/issues/2612)) ([be1baba](https://github.com/k2b-dev/cloud/commit/be1babad0a651141d57d3dfbff836e94792b36d9))
* **ui:** a decision can wait for the network, and a phone screen can take the footer's place ([#2643](https://github.com/k2b-dev/cloud/issues/2643)) ([6ded792](https://github.com/k2b-dev/cloud/commit/6ded792a1aa27389e3aea9e2153b36315c492d60))
* **ui:** detail sections carry link commands, loading states, and access rows ([#2603](https://github.com/k2b-dev/cloud/issues/2603)) ([f8e3586](https://github.com/k2b-dev/cloud/commit/f8e3586ddf48eb76a4bb664f51974fb3ab2f3fae))
* **ui:** the mobile shell's header, tab bar, and sidebar stand still in view transitions ([#2620](https://github.com/k2b-dev/cloud/issues/2620)) ([5d601eb](https://github.com/k2b-dev/cloud/commit/5d601eb1786003f72aebdbb8598f19925d5b15dc))
* **venue:** access is edited in the shared access dialog ([#2563](https://github.com/k2b-dev/cloud/issues/2563)) ([7026cc0](https://github.com/k2b-dev/cloud/commit/7026cc0ae4cbe5356f1d5d6970ab25cee8490010))


### Bug Fixes

* **accounts:** automatic app keys no longer flood the key list and audit ([#2534](https://github.com/k2b-dev/cloud/issues/2534)) ([5633d69](https://github.com/k2b-dev/cloud/commit/5633d69cedee25eed3784682d11e20224fc5772c))
* **assistant:** a local call whose result did not reach Cloud is sent again, never run twice ([#2557](https://github.com/k2b-dev/cloud/issues/2557)) ([7ea1388](https://github.com/k2b-dev/cloud/commit/7ea13885dd5cfbf6146fe9dc1ac8b7420dee5bff))
* **assistant:** an editor turn ends as it ended, also after a Stop, offline, or an expired sign-in ([#2550](https://github.com/k2b-dev/cloud/issues/2550)) ([ce1e995](https://github.com/k2b-dev/cloud/commit/ce1e995b106f735a1142295482b4e65d784c466e))
* **assistant:** editor threads show tool results, take folders, and list sessions by folder ([#2559](https://github.com/k2b-dev/cloud/issues/2559)) ([66f2a58](https://github.com/k2b-dev/cloud/commit/66f2a5828549400cb382ad7a4adf160ba34e3e05))
* **assistant:** editors save folder trust only through a form ([fae98f1](https://github.com/k2b-dev/cloud/commit/fae98f1da006390961a6971f6354e8ef8461354e))
* **assistant:** editors without forms no longer offer local Bash, and editor yes/no forms list their choices ([fae98f1](https://github.com/k2b-dev/cloud/commit/fae98f1da006390961a6971f6354e8ef8461354e))
* **assistant:** local reads and attachments send the checked file, not a later one ([6bf790b](https://github.com/k2b-dev/cloud/commit/6bf790b7ba89ec97e6307865a40993fa43918e24))
* **chat:** a reaction right after a message no longer fails with a deadlock ([#2619](https://github.com/k2b-dev/cloud/issues/2619)) ([c697601](https://github.com/k2b-dev/cloud/commit/c69760133e2e77c8b15c7a41d5c9d742cfa64fd6))
* **chat:** Back in a threaded chat returns where the Cloud app came from ([#2639](https://github.com/k2b-dev/cloud/issues/2639)) ([fae98f1](https://github.com/k2b-dev/cloud/commit/fae98f1da006390961a6971f6354e8ef8461354e))
* **cloud:** a no-referrer page's own form posts pass the origin check ([#2588](https://github.com/k2b-dev/cloud/issues/2588)) ([4dc97b6](https://github.com/k2b-dev/cloud/commit/4dc97b66c34f662818e19a4882f97b39421ac007))
* **cloud:** an empty access dialog no longer claims that only you have access ([#2561](https://github.com/k2b-dev/cloud/issues/2561)) ([759815a](https://github.com/k2b-dev/cloud/commit/759815a9f47071fde8d7c8bbe5ff950faeb1e191))
* **cloud:** an object's API key account reads as an API key, not a service account ([#2635](https://github.com/k2b-dev/cloud/issues/2635)) ([bea046a](https://github.com/k2b-dev/cloud/commit/bea046a2b6357a57c32c5aa49192a97a6863b7cd))
* **cloud:** approvals from a chat whose tab closed reach Cloud Login as a push ([#2546](https://github.com/k2b-dev/cloud/issues/2546)) ([ceaa3db](https://github.com/k2b-dev/cloud/commit/ceaa3dbf7035b1b81877900c26143b99a10c17f8))
* **cloud:** defer app update reloads while actions run ([#2605](https://github.com/k2b-dev/cloud/issues/2605)) ([6bf790b](https://github.com/k2b-dev/cloud/commit/6bf790b7ba89ec97e6307865a40993fa43918e24))
* **cloud:** requests signed in with a session cookie that change data are accepted only from the public Cloud origin ([4dc97b6](https://github.com/k2b-dev/cloud/commit/4dc97b66c34f662818e19a4882f97b39421ac007))
* **cloud:** the access dialog keeps a principal's grant and denial apart ([#2566](https://github.com/k2b-dev/cloud/issues/2566)) ([5abc66c](https://github.com/k2b-dev/cloud/commit/5abc66ce64bcc0a65f8c81359b8445712e263528))
* **cloud:** the access dialog's service accounts read as the approved mockup ([#2595](https://github.com/k2b-dev/cloud/issues/2595)) ([5441b7e](https://github.com/k2b-dev/cloud/commit/5441b7ef9811bce028515c086873ed13a5caf3af))
* **cloud:** the access dialog's states and level menu match the approved mockup ([#2631](https://github.com/k2b-dev/cloud/issues/2631)) ([290f221](https://github.com/k2b-dev/cloud/commit/290f221f1218fe888b9bb2d2a8558cb63562ba76))
* **cloud:** the F8 inventory lists grants of every app, also third-party ones ([#2591](https://github.com/k2b-dev/cloud/issues/2591)) ([df5fb77](https://github.com/k2b-dev/cloud/commit/df5fb774ffd3499f585d23cd0bf32634d8c2d496))
* **core:** the AI boundary browser test waits for the reload after saving a provider ([#2592](https://github.com/k2b-dev/cloud/issues/2592)) ([22bf6d4](https://github.com/k2b-dev/cloud/commit/22bf6d4b5e72c4f7cd950bf3b6d84e0d2dceb315))
* **deps:** AI tools keep provider credentials on their origin and enforce tool schemas ([#2586](https://github.com/k2b-dev/cloud/issues/2586)) ([187eb45](https://github.com/k2b-dev/cloud/commit/187eb457267abe66cfc6e80cd7cd8437b3af54b2))
* **mail:** a flag walk on an empty folder ends instead of repeating every few seconds ([#2575](https://github.com/k2b-dev/cloud/issues/2575)) ([b018f69](https://github.com/k2b-dev/cloud/commit/b018f699164b2fd32df9f9a8d15026309c0de224))
* **mail:** a folder sync that fails during an outage is still logged and marked ([#2572](https://github.com/k2b-dev/cloud/issues/2572)) ([35ee59b](https://github.com/k2b-dev/cloud/commit/35ee59ba8147581de58f85f0f1205539a117737f))
* **mail:** a hydration repair takes the next turn on a busy account ([#2574](https://github.com/k2b-dev/cloud/issues/2574)) ([c8f3529](https://github.com/k2b-dev/cloud/commit/c8f352976edc941b964215696d2b5b72d6632761))
* **mail:** a message with NUL bytes in its text loads instead of failing on every attempt ([#2576](https://github.com/k2b-dev/cloud/issues/2576)) ([4c18ffd](https://github.com/k2b-dev/cloud/commit/4c18ffdc7d18732d73cbb8b60c1c529e0a0851a2))
* **mail:** a send reports each outcome once in the events feed, and its flaky test waits for the mailbox ([#2551](https://github.com/k2b-dev/cloud/issues/2551)) ([2c319bd](https://github.com/k2b-dev/cloud/commit/2c319bdd9b5f3a2aa8cd4fb24f363a5dc167564e))
* **mail:** an opened message loads its content first and says when it waits ([#2570](https://github.com/k2b-dev/cloud/issues/2570)) ([4fe918e](https://github.com/k2b-dev/cloud/commit/4fe918e4ca9867850ca3d59c154e2e5dbea2569c))
* **mail:** message content waits at most a bounded number of turns on large accounts ([#2577](https://github.com/k2b-dev/cloud/issues/2577)) ([f8c2536](https://github.com/k2b-dev/cloud/commit/f8c253612b689e8dfb90e4fdcd7a4eaef956ff33))
* **mail:** messages with null bytes or broken text still load ([#2579](https://github.com/k2b-dev/cloud/issues/2579)) ([85a847f](https://github.com/k2b-dev/cloud/commit/85a847fa41edfb107bc0014f767421d70b2a4fcd))
* **mail:** one message that fails to load no longer marks the whole mailbox as degraded ([#2573](https://github.com/k2b-dev/cloud/issues/2573)) ([045ae02](https://github.com/k2b-dev/cloud/commit/045ae02ea4c9a1912320a949d63d494b62e754c0))
* **mail:** only the quoted history at the end of a message is collapsed ([#2589](https://github.com/k2b-dev/cloud/issues/2589)) ([24507ea](https://github.com/k2b-dev/cloud/commit/24507ea282e26571a37fd0086d5b8509545af1c8))
* **mail:** text copied from a plain-text mail pastes as paragraphs, not a code block ([#2590](https://github.com/k2b-dev/cloud/issues/2590)) ([d4c59ec](https://github.com/k2b-dev/cloud/commit/d4c59ec36ec72f65d849ab43e1e8a75d8424c4e3))
* **scripts:** measure every Cloud app performance profile ([#2621](https://github.com/k2b-dev/cloud/issues/2621)) ([ea1f86e](https://github.com/k2b-dev/cloud/commit/ea1f86e9c939b2ed79d32c2ceda0d0d1ec429e30))
* **spaces:** return to the existing list entry in the Cloud app ([#2608](https://github.com/k2b-dev/cloud/issues/2608)) ([9937fc5](https://github.com/k2b-dev/cloud/commit/9937fc59acba61c2bba965058bc8d136e3b777ce))


### Performance Improvements

* **assistant:** an editor message waits for four requests, and sessions and updates stay bounded ([#2558](https://github.com/k2b-dev/cloud/issues/2558)) ([a4497c6](https://github.com/k2b-dev/cloud/commit/a4497c6be402b7801478d9ae8e4a0824ea627428))
* **chat:** Chat loads its dialogs and subpages when they open ([#2623](https://github.com/k2b-dev/cloud/issues/2623)) ([d2524bb](https://github.com/k2b-dev/cloud/commit/d2524bbae632c4e652c62636be8955301ae98aab))
* **chat:** opening a conversation formats each time once ([#2638](https://github.com/k2b-dev/cloud/issues/2638)) ([c4e1d85](https://github.com/k2b-dev/cloud/commit/c4e1d8547fd2fa719d61a0325695d3918639889c))
* **cloud:** unblock first paint with smaller CSS and deferred icons ([#2626](https://github.com/k2b-dev/cloud/issues/2626)) ([ec35e33](https://github.com/k2b-dev/cloud/commit/ec35e3312b08be904a07f5410c57481139df602f))
* **mail:** a busy lease wait costs no database read and the lease passes on within a quarter second ([#2581](https://github.com/k2b-dev/cloud/issues/2581)) ([2afd068](https://github.com/k2b-dev/cloud/commit/2afd068d5844e0a112c63877b402b5aa079e2cb6))
* **mail:** the scheduler queues no more folders of a mailbox than its lease serves ([#2585](https://github.com/k2b-dev/cloud/issues/2585)) ([d6ae46d](https://github.com/k2b-dev/cloud/commit/d6ae46d2cc68179e142b1ef3c9a86d6b1a871850))
* **ui:** keep Cloud app counter islands small ([#2622](https://github.com/k2b-dev/cloud/issues/2622)) ([9709b1a](https://github.com/k2b-dev/cloud/commit/9709b1ac0fb657c712907364383acd3c191539df))
* **ui:** the virtual feed measures before it writes ([#2637](https://github.com/k2b-dev/cloud/issues/2637)) ([ff70a91](https://github.com/k2b-dev/cloud/commit/ff70a9151f159e008dc445943505de029975baae))

## [0.64.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.63.0...cloud-v0.64.0) (2026-11-03)


### ⚠ BREAKING CHANGES

* **cloud:** six apps stay closed to guests in their API and CLI too ([#2538](https://github.com/k2b-dev/cloud/issues/2538))

### Features

* **accounts:** a legacy, limited agent key can be replaced by one that acts as the agent ([#2545](https://github.com/k2b-dev/cloud/issues/2545)) ([1899455](https://github.com/k2b-dev/cloud/commit/1899455112fd14e6161a185e011f11514a5e7483))
* **accounts:** pages, filters and actions change without a document load ([#2535](https://github.com/k2b-dev/cloud/issues/2535)) ([7753c4b](https://github.com/k2b-dev/cloud/commit/7753c4b15804139486bfd58a01bb6d28e8186283))
* **cloud:** app PWAs can register a shared device and hand it over without QR codes ([#2496](https://github.com/k2b-dev/cloud/issues/2496)) ([7f87e13](https://github.com/k2b-dev/cloud/commit/7f87e1362e3d3069fa7b1cfa6c5e32ed5d8713b1))
* **cloud:** new agent API keys act exactly as their agent ([#2533](https://github.com/k2b-dev/cloud/issues/2533)) ([b1d113b](https://github.com/k2b-dev/cloud/commit/b1d113b6c38ca3183117d4a519083e31769f09d5))
* **cloud:** one access dialog collects changes and shows what changes before saving ([#2543](https://github.com/k2b-dev/cloud/issues/2543)) ([f88a68d](https://github.com/k2b-dev/cloud/commit/f88a68dcab732a6cb640b2d4a4c568330cb87dce))
* **cloud:** six apps stay closed to guests in their API and CLI too ([#2538](https://github.com/k2b-dev/cloud/issues/2538)) ([a891f38](https://github.com/k2b-dev/cloud/commit/a891f3854b77f343cb732133bc2e7ce151e1b042))
* **cloud:** the file chooser is a compact file dialog ([#2481](https://github.com/k2b-dev/cloud/issues/2481)) ([f771fd0](https://github.com/k2b-dev/cloud/commit/f771fd01eecfe54ac0e67931237e3274f4891fb7))
* **cloud:** the profile menu hides the sidebar and the panel button matches search and help ([#2486](https://github.com/k2b-dev/cloud/issues/2486)) ([ed36267](https://github.com/k2b-dev/cloud/commit/ed36267bc4862090cfb5321b67efecfd40bd47e8))
* **mail:** assigned to me groups whose turn it is ([#2518](https://github.com/k2b-dev/cloud/issues/2518)) ([20be83b](https://github.com/k2b-dev/cloud/commit/20be83b2dc1084690271fafac5ba9c8e3573908c))
* **mail:** Mail opens your last mailbox directly ([#2504](https://github.com/k2b-dev/cloud/issues/2504)) ([5e567c4](https://github.com/k2b-dev/cloud/commit/5e567c47481d80d8ef0a40708be4a675ef86f8e4))
* **mail:** shared mailboxes show what happened in an events tab ([#2506](https://github.com/k2b-dev/cloud/issues/2506)) ([419acae](https://github.com/k2b-dev/cloud/commit/419acae5c1f22ede57cb331eacf08aeb5f6c070a))
* **mail:** standard folders show localized names ([#2501](https://github.com/k2b-dev/cloud/issues/2501)) ([3b2b52f](https://github.com/k2b-dev/cloud/commit/3b2b52f34e6d574410462860ffa254c88264a66d))
* **mail:** the layout menu hides the conversation list ([#2514](https://github.com/k2b-dev/cloud/issues/2514)) ([2fe0508](https://github.com/k2b-dev/cloud/commit/2fe05089a5fd90f010fca3d149d827d8eabe55f5))
* **mail:** the wide list shows who took part in a conversation ([#2515](https://github.com/k2b-dev/cloud/issues/2515)) ([78a1b4c](https://github.com/k2b-dev/cloud/commit/78a1b4ce485230cd0cfb797e59f851d29249f8ea))
* **mail:** wide screens show more of the head and a labelled search filter ([#2521](https://github.com/k2b-dev/cloud/issues/2521)) ([c7043a7](https://github.com/k2b-dev/cloud/commit/c7043a7312ba735556ea16eaf0aef40904a82720))
* **notebooks:** the detail panel shows who is here and who has access ([#2499](https://github.com/k2b-dev/cloud/issues/2499)) ([5c4b65e](https://github.com/k2b-dev/cloud/commit/5c4b65e1d40fc02fcf1e5fe9382a6963c9988522))
* **pwa-auth:** requests show on the cloud card and open the sign-in sheet ([#2537](https://github.com/k2b-dev/cloud/issues/2537)) ([40a9497](https://github.com/k2b-dev/cloud/commit/40a949783a69933b658cd644b552a54a371a3269))
* **ui:** details toggles use the info icon ([#2497](https://github.com/k2b-dev/cloud/issues/2497)) ([05aaf5e](https://github.com/k2b-dev/cloud/commit/05aaf5e7dbd5995fced3ebae3137717a177fbba7))


### Bug Fixes

* **accounts:** the requests badge counts instead of reading request rows ([#2532](https://github.com/k2b-dev/cloud/issues/2532)) ([afbc7a6](https://github.com/k2b-dev/cloud/commit/afbc7a6dd97e5e9b69f8be88dd50210c7c73dcdd))
* **chat:** info reopening and send preparation settle reliably in browser tests ([#2505](https://github.com/k2b-dev/cloud/issues/2505)) ([b0e3671](https://github.com/k2b-dev/cloud/commit/b0e3671f1f9dbf260007b496abca5a1b7428df95))
* **cloud:** secret settings stay encrypted in the shared cache and short-lived sign-in links are stored by hash ([9ca76e8](https://github.com/k2b-dev/cloud/commit/9ca76e8145b4323f77d07041a1fc189299f816df))
* **grids:** avoid idle workflow polling and queue growth ([#2476](https://github.com/k2b-dev/cloud/issues/2476)) ([ee0ead8](https://github.com/k2b-dev/cloud/commit/ee0ead814e61a93de553552533cc8ed196956456))
* **mail:** a refused SMTP login waits for a new login instead of returning the draft ([#2513](https://github.com/k2b-dev/cloud/issues/2513)) ([112165f](https://github.com/k2b-dev/cloud/commit/112165fa20313f8de9940de3afad77146badeee2))
* **mail:** conversation rows open their menu on right-click ([#2502](https://github.com/k2b-dev/cloud/issues/2502)) ([8853032](https://github.com/k2b-dev/cloud/commit/885303294ff38f8a748f46b46e6d711f5f183082))
* **mail:** reconciling an unclear send actually checks it ([#2512](https://github.com/k2b-dev/cloud/issues/2512)) ([a52b7a5](https://github.com/k2b-dev/cloud/commit/a52b7a57a50c03de6da95d7aed03c09528ca58bf))
* **mail:** temporary SMTP rejections are retried for about an hour ([#2516](https://github.com/k2b-dev/cloud/issues/2516)) ([15a730d](https://github.com/k2b-dev/cloud/commit/15a730d10fc8abb361403236ef6e2110e6f21c72))
* **mail:** the phone list shows its head with the automatic layout ([#2508](https://github.com/k2b-dev/cloud/issues/2508)) ([238d6ca](https://github.com/k2b-dev/cloud/commit/238d6ca4dd111707dd38fce2edd1709adb73d38a))
* **mail:** the reading pane shows a message's attachments ([#2489](https://github.com/k2b-dev/cloud/issues/2489)) ([edf1b4f](https://github.com/k2b-dev/cloud/commit/edf1b4f025cb74d3e99d8e15a5ae63fb970245ed))
* **notebooks:** typing in notebooks no longer lags ([#2492](https://github.com/k2b-dev/cloud/issues/2492)) ([5861ced](https://github.com/k2b-dev/cloud/commit/5861cedeca224228618bb4200e536f1cbe6a9c68))
* **ui:** keyboard hints use normal weight ([#2488](https://github.com/k2b-dev/cloud/issues/2488)) ([1638384](https://github.com/k2b-dev/cloud/commit/163838488167e687e451d1090ccbbd966a95d427))
* **ui:** pickers are wide enough for names ([#2490](https://github.com/k2b-dev/cloud/issues/2490)) ([8b8d732](https://github.com/k2b-dev/cloud/commit/8b8d73233d2da7e9cfa373c5127ee56336c77c22))
* **ui:** search results never flash 'nobody found' or trip a ResizeObserver loop ([#2528](https://github.com/k2b-dev/cloud/issues/2528)) ([eed463d](https://github.com/k2b-dev/cloud/commit/eed463d13c46db1b4a7f610de88770a3be7c0c9c))
* **ui:** table grips show again after a menu closes before it announced itself ([#2523](https://github.com/k2b-dev/cloud/issues/2523)) ([c41ce83](https://github.com/k2b-dev/cloud/commit/c41ce8390ce203ab4d16b3462303d9d83922680c)), closes [#2520](https://github.com/k2b-dev/cloud/issues/2520)
* **ui:** the shell no longer restyles the whole page when a node changes ([#2495](https://github.com/k2b-dev/cloud/issues/2495)) ([6bb2c9c](https://github.com/k2b-dev/cloud/commit/6bb2c9c40a572ccdb3e567f2b3d4c654e38b70b6))


### Performance Improvements

* **cloud:** guard startup-only Postgres application names ([#2484](https://github.com/k2b-dev/cloud/issues/2484)) ([9ca76e8](https://github.com/k2b-dev/cloud/commit/9ca76e8145b4323f77d07041a1fc189299f816df))
* **cloud:** recover idle workflow workers every thirty seconds ([#2485](https://github.com/k2b-dev/cloud/issues/2485)) ([c327a3b](https://github.com/k2b-dev/cloud/commit/c327a3b2d88d514b0cb0fd2022942e60fb776409))
* **cloud:** search and widgets resolve the person once per request ([#2530](https://github.com/k2b-dev/cloud/issues/2530)) ([48f1e59](https://github.com/k2b-dev/cloud/commit/48f1e5952d92946c5dc5c286017b7f5616d122a8))
* **gateway:** persist app metadata only when it changes ([#2483](https://github.com/k2b-dev/cloud/issues/2483)) ([c0a6e4f](https://github.com/k2b-dev/cloud/commit/c0a6e4fe38f1d503b714a20249ac074a029a0c5a))
* **mail:** a listened folder is checked once a minute instead of three times ([#2510](https://github.com/k2b-dev/cloud/issues/2510)) ([3074b36](https://github.com/k2b-dev/cloud/commit/3074b3654f981f7407f2bfa17a55b4f1ae2281d1))
* **mail:** a quiet IMAP listener writes its health at most once a minute ([#2517](https://github.com/k2b-dev/cloud/issues/2517)) ([fe96145](https://github.com/k2b-dev/cloud/commit/fe9614596dd020bd953b2928260c0bc0d5c4895c))
* **mail:** folder checks of one account reuse its IMAP connection within a minute ([#2519](https://github.com/k2b-dev/cloud/issues/2519)) ([e0b74b0](https://github.com/k2b-dev/cloud/commit/e0b74b032c1be13b1788e07d7b3b45c23256d2e4))
* **mail:** unchanged folder checks end before a fence, run or commit ([#2509](https://github.com/k2b-dev/cloud/issues/2509)) ([f78ceb7](https://github.com/k2b-dev/cloud/commit/f78ceb743b60b14419db01c057d0be015cb4b873))

## [0.63.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.62.0...cloud-v0.63.0) (2026-11-02)


### Features

* **apps:** app overrides follow the edge rule ([#2470](https://github.com/k2b-dev/cloud/issues/2470)) ([eff9571](https://github.com/k2b-dev/cloud/commit/eff95712b7b242d6570e6904ba5b687dc970df66))
* **cloud:** admin bar groups setup and operations and leads to People ([#2453](https://github.com/k2b-dev/cloud/issues/2453)) ([a1f2ea3](https://github.com/k2b-dev/cloud/commit/a1f2ea3e99b2b8c9ef39368c0900dabfd55952d8))
* **cloud:** retain background traces only for problems ([#2468](https://github.com/k2b-dev/cloud/issues/2468)) ([653500b](https://github.com/k2b-dev/cloud/commit/653500bba31a366058ec34ac5ec1620856796cce))
* **core:** admin settings put name, field and source in one row ([#2452](https://github.com/k2b-dev/cloud/issues/2452)) ([4dc2462](https://github.com/k2b-dev/cloud/commit/4dc246227e42f0e7ea97bb9db23715545afbd58a))
* **core:** apps open beside a searchable list ([#2461](https://github.com/k2b-dev/cloud/issues/2461)) ([bae395e](https://github.com/k2b-dev/cloud/commit/bae395ea2c0c91e56f3b0248989cf3e46bd0d1cd))
* **mail:** lists show open conversations only ([#2456](https://github.com/k2b-dev/cloud/issues/2456)) ([30c2349](https://github.com/k2b-dev/cloud/commit/30c2349eaa5c45ca7eadc123409c27e0eb8a1e7e))
* **ui:** a list's status dot keeps one place ([#2457](https://github.com/k2b-dev/cloud/issues/2457)) ([e52ac10](https://github.com/k2b-dev/cloud/commit/e52ac105c9d063b359ce6a0e6f8f17f2830b863b))
* **ui:** buttons, filters and clickable cards follow the edge rule ([#2459](https://github.com/k2b-dev/cloud/issues/2459)) ([ebf8e93](https://github.com/k2b-dev/cloud/commit/ebf8e935b1bb2069256e5e4d4d4a6333026ba1d6))
* **ui:** choice cards share the 2 px edge in every state ([#2473](https://github.com/k2b-dev/cloud/issues/2473)) ([1979ed0](https://github.com/k2b-dev/cloud/commit/1979ed081f1f6462170ebb598440a91bc4bb3403))
* **ui:** choice list options can show an icon and be disabled one by one ([#2478](https://github.com/k2b-dev/cloud/issues/2478)) ([8810d1b](https://github.com/k2b-dev/cloud/commit/8810d1b1aa2e3c735834017473802cbcd3ed0966))
* **ui:** dialogs can carry a success, warning or danger tone ([#2480](https://github.com/k2b-dev/cloud/issues/2480)) ([97d7903](https://github.com/k2b-dev/cloud/commit/97d790320923af01e18f470e36a4fb6d4de2b329))
* **ui:** fields share one 2 px edge in every state ([#2458](https://github.com/k2b-dev/cloud/issues/2458)) ([534685c](https://github.com/k2b-dev/cloud/commit/534685cd33d221bc1dbae36890655283c8d1f78f))
* **ui:** segments, tabs and view tabs follow the edge rule ([#2462](https://github.com/k2b-dev/cloud/issues/2462)) ([4feac8b](https://github.com/k2b-dev/cloud/commit/4feac8b834c208a0ec08a94483443567ef1c5240))
* **ui:** settings rows give every value a fixed place ([#2451](https://github.com/k2b-dev/cloud/issues/2451)) ([18c65b8](https://github.com/k2b-dev/cloud/commit/18c65b87f1973c7450556f2159c88c644d1dbcc0))
* **ui:** tables show a grey head, row and column lines, and a selected row as a fill ([#2469](https://github.com/k2b-dev/cloud/issues/2469)) ([1f93886](https://github.com/k2b-dev/cloud/commit/1f93886348abb971c33ebcc3790f929face038a1))
* **ui:** type a date into the date picker and see which day it means ([#2463](https://github.com/k2b-dev/cloud/issues/2463)) ([60cd5cf](https://github.com/k2b-dev/cloud/commit/60cd5cfdfc7b3db41f4d6feb82ce34400895fd80))


### Bug Fixes

* **assistant:** a new chat no longer reports a draft conflict, and real conflicts show one localized notice ([#2450](https://github.com/k2b-dev/cloud/issues/2450)) ([f4a968f](https://github.com/k2b-dev/cloud/commit/f4a968f7ff8ae7b81ded36b9cab3f27421f908e4))
* **mail:** reusing a message as new opens the composer instead of an invalid-uuid error ([#2454](https://github.com/k2b-dev/cloud/issues/2454)) ([b2aa6ef](https://github.com/k2b-dev/cloud/commit/b2aa6efc6f82750ced7a3c998e6f4cf003ffb89e))
* **mail:** the composer scrolls long messages again ([#2455](https://github.com/k2b-dev/cloud/issues/2455)) ([85aa816](https://github.com/k2b-dev/cloud/commit/85aa8167860d22dabbcb14b45a1233844cbdd1cb))
* **ui:** a tab strip keeps its selected tab in view without scrolling the page ([#2465](https://github.com/k2b-dev/cloud/issues/2465)) ([32d93b8](https://github.com/k2b-dev/cloud/commit/32d93b8edd28bcc5f63486d2807b3228f94c385e))
* **ui:** file grid items that select or open show the pointer ([#2447](https://github.com/k2b-dev/cloud/issues/2447)) ([ac645e6](https://github.com/k2b-dev/cloud/commit/ac645e68e563d4adce615e62550058eacfe4409e))


### Performance Improvements

* **cloud:** read registry and capabilities from observed views ([#2467](https://github.com/k2b-dev/cloud/issues/2467)) ([0515f6e](https://github.com/k2b-dev/cloud/commit/0515f6ea6b5d1363692c605a6097d69c704cae45))
* **cloud:** wake background delivery across instances ([#2466](https://github.com/k2b-dev/cloud/issues/2466)) ([f9798f3](https://github.com/k2b-dev/cloud/commit/f9798f3e8b502e24fe75286f5e2d93ab5a97294c))

## [0.62.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.61.0...cloud-v0.62.0) (2026-11-02)


### Features

* **platform:** run on Bun 1.4.4 and Alpine 3.24 so isolated test runs stop segfaulting ([f551aa6](https://github.com/k2b-dev/cloud/commit/f551aa683f43dbf51c709973292649c18e729292))


### Bug Fixes

* **cloud:** keep registry reads local and preserve app discovery ([#2446](https://github.com/k2b-dev/cloud/issues/2446)) ([2f61f5a](https://github.com/k2b-dev/cloud/commit/2f61f5a75efc1b4577ff6281f55e0d087e5a3dfa))
* **mail:** reuse reader-specific workspace view counts ([#2437](https://github.com/k2b-dev/cloud/issues/2437)) ([219a0b0](https://github.com/k2b-dev/cloud/commit/219a0b0e1d9fdef7dffe16eae790455fd644c616))
* **mail:** seek running and recent sync runs for operator counts ([#2435](https://github.com/k2b-dev/cloud/issues/2435)) ([d7c02ad](https://github.com/k2b-dev/cloud/commit/d7c02adb8cf0c199536db2f94ff999f023cb04e1))
* **ui:** the phone menu no longer rebuilds its navigation for every row ([#2440](https://github.com/k2b-dev/cloud/issues/2440)) ([ce18b0a](https://github.com/k2b-dev/cloud/commit/ce18b0abeee73208bf6da4cbb64d8eeb55ae0224))

## [0.61.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.60.0...cloud-v0.61.0) (2026-11-02)


### Features

* **cloud:** omit successful idle background lifecycle spans ([#2436](https://github.com/k2b-dev/cloud/issues/2436)) ([edd815a](https://github.com/k2b-dev/cloud/commit/edd815a2315f86f24d29d085430bfbb7bf146c78))
* **geoip:** let applications look up a country from an IP address ([#2376](https://github.com/k2b-dev/cloud/issues/2376)) ([9030858](https://github.com/k2b-dev/cloud/commit/9030858f884cadd7bfa970dfc462523c9b5bd3c2))
* **mail:** show how many sends are waiting, in the sidebar and in cld ([#2416](https://github.com/k2b-dev/cloud/issues/2416)) ([55388f6](https://github.com/k2b-dev/cloud/commit/55388f6fae56e6c53a6b9532ac68d2b09fda6a56))
* **pulse:** build dashboards from reviewed SQL panels ([#1718](https://github.com/k2b-dev/cloud/issues/1718)) ([60368f0](https://github.com/k2b-dev/cloud/commit/60368f01cd3d441eb4b1e60decbc98179c7a308b))
* **pulse:** keep collection retries consistent across recovery ([#1715](https://github.com/k2b-dev/cloud/issues/1715)) ([49c4343](https://github.com/k2b-dev/cloud/commit/49c43434402121c6e95b0c410fe6d4c606c5d8f3))
* **pulse:** list dashboard panels in the CLI and document a website usage dashboard ([#2406](https://github.com/k2b-dev/cloud/issues/2406)) ([4ab3039](https://github.com/k2b-dev/cloud/commit/4ab303971d30752b81fe940bf91a62d8bb659a3a))
* **pulse:** read dashboard panels in parallel within the SQL budget ([#2405](https://github.com/k2b-dev/cloud/issues/2405)) ([bd8daf3](https://github.com/k2b-dev/cloud/commit/bd8daf3df7ce49436f263572bbe25367359d92a7))
* **pulse:** show dashboard results per country on a world map ([#2404](https://github.com/k2b-dev/cloud/issues/2404)) ([7f8ee95](https://github.com/k2b-dev/cloud/commit/7f8ee95d6f17a48793a17b1734ee2f418d54e093))
* **ui:** add a country map that shades the world by one value per country ([#2373](https://github.com/k2b-dev/cloud/issues/2373)) ([bbcea1d](https://github.com/k2b-dev/cloud/commit/bbcea1d2dd46cbb460420be85e64e14adfa31b14))


### Bug Fixes

* **ci:** wait for the final Postgres server before image smoke ([#2400](https://github.com/k2b-dev/cloud/issues/2400)) ([dee0789](https://github.com/k2b-dev/cloud/commit/dee0789106b599681cbc22de0049239702b0f105))
* **cli:** admin settings tests print their result instead of saved ([#2397](https://github.com/k2b-dev/cloud/issues/2397)) ([2f9ea4a](https://github.com/k2b-dev/cloud/commit/2f9ea4ac3bc83cc9ce70ab6d7883168d989df3ee))
* **cloud:** one slow application no longer delays or breaks a page ([#2434](https://github.com/k2b-dev/cloud/issues/2434)) ([1fc908e](https://github.com/k2b-dev/cloud/commit/1fc908e0e3944c23545aa9e1f1bbc0c9098bdcc2))
* **core:** a fresh boot no longer deadlocks on browser-notification setup ([#2393](https://github.com/k2b-dev/cloud/issues/2393)) ([fc47d68](https://github.com/k2b-dev/cloud/commit/fc47d686cdd0715af2fc388577a683d4d32dd700))
* **identity:** full-access machine keys name their scopes and work ([#2396](https://github.com/k2b-dev/cloud/issues/2396)) ([07f13e5](https://github.com/k2b-dev/cloud/commit/07f13e5cef415002cd363715f5ee22db77b3447b))
* **mail:** a send opens one IMAP connection instead of four ([#2409](https://github.com/k2b-dev/cloud/issues/2409)) ([7b0505f](https://github.com/k2b-dev/cloud/commit/7b0505fffe5444a9bdf1a1ed73c878df42379633))
* **mail:** keep provider identity lookups off full reference scans ([#2425](https://github.com/k2b-dev/cloud/issues/2425)) ([eb7ef9b](https://github.com/k2b-dev/cloud/commit/eb7ef9ba7423f36a724c5560274c9c390b0a6878))
* **mail:** load new message content without scheduler delays ([#2401](https://github.com/k2b-dev/cloud/issues/2401)) ([39874da](https://github.com/k2b-dev/cloud/commit/39874dad8a2f0e346bb9117d53edac0669f30327))
* **mail:** opening a large mailbox reads one page instead of every conversation ([#2407](https://github.com/k2b-dev/cloud/issues/2407)) ([eeb4e3a](https://github.com/k2b-dev/cloud/commit/eeb4e3a483071b7c16015b42780e14ab903fb8a5))
* **mail:** skip unchanged metadata writes during idle sync ([#2433](https://github.com/k2b-dev/cloud/issues/2433)) ([d1eb99c](https://github.com/k2b-dev/cloud/commit/d1eb99c6254612433b07d10679c088879895f110))
* **notebooks:** keep the page graph fast when row estimates are stale ([#2439](https://github.com/k2b-dev/cloud/issues/2439)) ([06514e1](https://github.com/k2b-dev/cloud/commit/06514e1fd461b7d1555f23608ba39f0b76ff7776)), closes [#2388](https://github.com/k2b-dev/cloud/issues/2388)
* **settings:** include platform keys in the default admin catalog ([#2426](https://github.com/k2b-dev/cloud/issues/2426)) ([ef96b11](https://github.com/k2b-dev/cloud/commit/ef96b11b3c924546a544a6cf5d333d1cbfe88097))
* **test:** integration shards fit their budget, and a slow shard warns while it is green ([#2383](https://github.com/k2b-dev/cloud/issues/2383)) ([9e9f790](https://github.com/k2b-dev/cloud/commit/9e9f7907dd7f624d12e5225ead0b815a959ce4ed))


### Performance Improvements

* **mail:** a conversation click keeps the folder rows and row menus it does not change ([#2421](https://github.com/k2b-dev/cloud/issues/2421)) ([06e3244](https://github.com/k2b-dev/cloud/commit/06e3244217e89daf95c0d0b6ed33dd871224f7cc))
* **mail:** opening a conversation checks access once instead of seventeen times ([#2408](https://github.com/k2b-dev/cloud/issues/2408)) ([7e506a0](https://github.com/k2b-dev/cloud/commit/7e506a01be7f0b70503be622c211f5ea248c3142))

## [0.60.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.59.0...cloud-v0.60.0) (2026-11-01)


### Features

* **cloud:** live dictation endpoint with per-person minute limits ([#2297](https://github.com/k2b-dev/cloud/issues/2297)) ([8ae7d18](https://github.com/k2b-dev/cloud/commit/8ae7d18489f2b00279c233ec68b044ac0e5c2408))
* live dictation in Assistant, Notebooks, Mail and Chat ([#2306](https://github.com/k2b-dev/cloud/issues/2306)) ([d917447](https://github.com/k2b-dev/cloud/commit/d917447eaf52b225c28975357a4e15e24a94a0f0))
* **notes-site:** package the standalone Notes website and verify its image ([#2139](https://github.com/k2b-dev/cloud/issues/2139)) ([f29f24b](https://github.com/k2b-dev/cloud/commit/f29f24b9c8d317fd9c79a8921d57303388b4f851))
* **notes-site:** serve shared-link metadata and local preview images ([#2135](https://github.com/k2b-dev/cloud/issues/2135)) ([3a95d6c](https://github.com/k2b-dev/cloud/commit/3a95d6c77c36a79aabddfdb3050a35126f9fdcdd))
* **notes:** the slash menu and table formulas work as in Notebooks ([#2363](https://github.com/k2b-dev/cloud/issues/2363)) ([a9a277f](https://github.com/k2b-dev/cloud/commit/a9a277ff1136d972d00ae95ec930d18f436a036f))
* **spaces:** every + opens one menu with the Space's templates ([#2329](https://github.com/k2b-dev/cloud/issues/2329)) ([967d59a](https://github.com/k2b-dev/cloud/commit/967d59a5284ee3814a3f8da27669db01801a94a0))
* **spaces:** everyone who can write manages templates, and templates get an icon ([#2324](https://github.com/k2b-dev/cloud/issues/2324)) ([caa55e4](https://github.com/k2b-dev/cloud/commit/caa55e40a9e9c14f4378ff15850b293126075a13))
* **ui:** menus can search their entries and open from a server-rendered link ([#2320](https://github.com/k2b-dev/cloud/issues/2320)) ([98c50d2](https://github.com/k2b-dev/cloud/commit/98c50d2767588c608b7db6b126f65968d4483965))


### Bug Fixes

* **cloud:** app PWAs can be created before platform start ([#2357](https://github.com/k2b-dev/cloud/issues/2357)) ([85bd224](https://github.com/k2b-dev/cloud/commit/85bd224470b35ebf61543f17d3a39b414d454160))
* **core:** a key generation WebKit refuses no longer blocks creating an app key ([#2354](https://github.com/k2b-dev/cloud/issues/2354)) ([f4e0184](https://github.com/k2b-dev/cloud/commit/f4e018467efa7fcd7163a7b0960c4354301b88aa))
* **editor:** a checked box shows its check under a strict content policy ([#2370](https://github.com/k2b-dev/cloud/issues/2370)) ([0c67781](https://github.com/k2b-dev/cloud/commit/0c67781d3268793a5d4f3027fa814d26acbf6dd9))
* **mail:** stop disposed test windows from querying file providers ([#2356](https://github.com/k2b-dev/cloud/issues/2356)) ([40ce1af](https://github.com/k2b-dev/cloud/commit/40ce1af8af7a8323cf32b236da1e693a5eab1c20))
* **mail:** the contact directory accepts every app the admin may use ([#2374](https://github.com/k2b-dev/cloud/issues/2374)) ([ae0225c](https://github.com/k2b-dev/cloud/commit/ae0225c6092a0c2fed9a9597f8616232f6c76d75))
* **notes:** dialogs and block controls look finished ([#2362](https://github.com/k2b-dev/cloud/issues/2362)) ([10c328d](https://github.com/k2b-dev/cloud/commit/10c328daca5b801d75f0227b5441c1c7f3fe4673))
* **notes:** the slash menu knows the familiar names and takes less room ([#2371](https://github.com/k2b-dev/cloud/issues/2371)) ([27c6f6b](https://github.com/k2b-dev/cloud/commit/27c6f6be45697471564af8fbb0e2cef009cf0583))
* **test:** no unit shard runs into its time limit ([#2381](https://github.com/k2b-dev/cloud/issues/2381)) ([3ec64b1](https://github.com/k2b-dev/cloud/commit/3ec64b120f330318e8239bd625a8172ae391e99e))
* **test:** the first browser test no longer pays the engine's warm-up ([#2365](https://github.com/k2b-dev/cloud/issues/2365)) ([0decf0e](https://github.com/k2b-dev/cloud/commit/0decf0e581af9f036c3d15937a97c3283102815c)), closes [#2149](https://github.com/k2b-dev/cloud/issues/2149) [#2073](https://github.com/k2b-dev/cloud/issues/2073)
* **ui:** a long task no longer stops the dayHours week's reveal short of a drawer ([#2379](https://github.com/k2b-dev/cloud/issues/2379)) ([c217a52](https://github.com/k2b-dev/cloud/commit/c217a52696a7791a00497f89677938affcb0c057)), closes [#2199](https://github.com/k2b-dev/cloud/issues/2199)
* **ui:** checked checkboxes keep their rounded corners ([#2360](https://github.com/k2b-dev/cloud/issues/2360)) ([781668c](https://github.com/k2b-dev/cloud/commit/781668c6622074a2b901ffcc42b6b62caa607070))
* **ui:** settings categories and toolbars separate groups with space, not lines ([#2309](https://github.com/k2b-dev/cloud/issues/2309)) ([c2b1435](https://github.com/k2b-dev/cloud/commit/c2b14356c146df0b9139479f2f74b4c22d3b7c02))
* **ui:** text no longer jumps when someone types below a table ([#2380](https://github.com/k2b-dev/cloud/issues/2380)) ([814c4fe](https://github.com/k2b-dev/cloud/commit/814c4fe85b66a994c1f14bec80dfa9695f51f476))

## [0.59.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.58.0...cloud-v0.59.0) (2026-11-01)


### Features

* **cloud:** migrate deployments to app key files with checked upgrade steps ([#2268](https://github.com/k2b-dev/cloud/issues/2268)) ([52c1438](https://github.com/k2b-dev/cloud/commit/52c1438cc02a7746099d672631f513cf12b4ce42))
* **cloud:** require migration evidence before retiring app credentials ([#2266](https://github.com/k2b-dev/cloud/issues/2266)) ([b1ba1da](https://github.com/k2b-dev/cloud/commit/b1ba1dad5319622cecb6b6308446543328f30bc0))
* **ui:** live dictation building blocks for composers and editors ([#2296](https://github.com/k2b-dev/cloud/issues/2296)) ([a45cb4f](https://github.com/k2b-dev/cloud/commit/a45cb4f94bf86a533e08e4dbfe32bee626d19c6c))


### Bug Fixes

* **mail:** preserve compose input across retries and conflicts ([#2308](https://github.com/k2b-dev/cloud/issues/2308)) ([6a3c8f0](https://github.com/k2b-dev/cloud/commit/6a3c8f0ee53deed8fa2eccedd1a494d787f8988f))
* **mail:** the composer always edits formatted, with the toolbar right under the subject ([#2294](https://github.com/k2b-dev/cloud/issues/2294)) ([196a753](https://github.com/k2b-dev/cloud/commit/196a75306c9a4f19b8b3a61498c87755cab60711))
* **mail:** the draft echo test waits for the save request before answering it ([#2351](https://github.com/k2b-dev/cloud/issues/2351)) ([8346242](https://github.com/k2b-dev/cloud/commit/8346242f338145971725242fedf75d15e87dd276))
* **mail:** the draft review answers refused reads through the shared page mapping ([#2285](https://github.com/k2b-dev/cloud/issues/2285)) ([873512d](https://github.com/k2b-dev/cloud/commit/873512d1cf3abffd5e406491a447b8e2965d3a76))
* **mail:** typing never raises a false conflict when the Drafts sync sees Mail's own copy ([#2319](https://github.com/k2b-dev/cloud/issues/2319)) ([8ce5bf1](https://github.com/k2b-dev/cloud/commit/8ce5bf1d1aa71f2a1be309cbf9085e2b0e101a0f))
* **ui:** settings dialogs show every allowed section, so mailbox admins can rename again ([#2299](https://github.com/k2b-dev/cloud/issues/2299)) ([2d0a790](https://github.com/k2b-dev/cloud/commit/2d0a790efd19cb8b7e1592798083ea1e190e38bc))
* **ui:** the icon picker opens wide enough, searches every group strictly, and speaks German ([#2255](https://github.com/k2b-dev/cloud/issues/2255)) ([8f0d4c5](https://github.com/k2b-dev/cloud/commit/8f0d4c534b90cf73a84287a6a919de3a0f42ea84))
* **ui:** the StatGrid header sets itself apart by its surface, not a line ([#2315](https://github.com/k2b-dev/cloud/issues/2315)) ([1196746](https://github.com/k2b-dev/cloud/commit/11967464506569bd6ba2199477ff7b42e2d61609))
* **ui:** the workspace drawer marks its edge with one shade, not a line ([#2321](https://github.com/k2b-dev/cloud/issues/2321)) ([a9188da](https://github.com/k2b-dev/cloud/commit/a9188dad5780f0c678beed1d8c4a5ebee774ca8b))

## [0.58.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.57.0...cloud-v0.58.0) (2026-11-01)


### Features

* **assistant:** skills load their core tools and simple requests finish in fewer rounds ([#2275](https://github.com/k2b-dev/cloud/issues/2275)) ([f290d51](https://github.com/k2b-dev/cloud/commit/f290d519ab7cc8c1ce605bb8ca41b299bd8ce6f7))
* **cli:** administer Cloud with a normal admin login ([#2251](https://github.com/k2b-dev/cloud/issues/2251)) ([c79a019](https://github.com/k2b-dev/cloud/commit/c79a0197c606dabfdab4d12143a34b7d5a2d836b))
* **cloud:** apps use only the platform database and cache clients ([#2260](https://github.com/k2b-dev/cloud/issues/2260)) ([ff7901d](https://github.com/k2b-dev/cloud/commit/ff7901d741ded39c87c413f5b4d63898baa031b8))
* **notebooks:** drop the head above notes; navigation and Details move to the note toolbar ([#2261](https://github.com/k2b-dev/cloud/issues/2261)) ([328ffb8](https://github.com/k2b-dev/cloud/commit/328ffb88daef3bc53ab8cd1595ab37aad53d68c3))
* **notebooks:** show readers in a note's presence ([#2258](https://github.com/k2b-dev/cloud/issues/2258)) ([7c083b6](https://github.com/k2b-dev/cloud/commit/7c083b6918842cd86870013422c0ead0c93c889a))
* **spaces:** tasks without a column go to the first open column ([#2276](https://github.com/k2b-dev/cloud/issues/2276)) ([87439c8](https://github.com/k2b-dev/cloud/commit/87439c87d74400910031785c94b190708e85ebc6))


### Bug Fixes

* **editor:** show other people's carets where they are ([#2234](https://github.com/k2b-dev/cloud/issues/2234)) ([06aeab4](https://github.com/k2b-dev/cloud/commit/06aeab4efe052f49d1d2a4437e297734413dcfc0))
* **mail:** pages answer 404 when a mailbox or draft is not readable ([#2263](https://github.com/k2b-dev/cloud/issues/2263)) ([763d1a0](https://github.com/k2b-dev/cloud/commit/763d1a06df92c7af2c0510e92c78b914f8cb3088))
* **mail:** the automation log page is routed, so its links from the reader and the workspace open it ([#2265](https://github.com/k2b-dev/cloud/issues/2265)) ([3504bec](https://github.com/k2b-dev/cloud/commit/3504bec895b149a1d46bf8406df37f1977f59b71))
* **mail:** the draft review's way back names its mailbox ([#2257](https://github.com/k2b-dev/cloud/issues/2257)) ([ed2c71e](https://github.com/k2b-dev/cloud/commit/ed2c71e5ca981ff45edf3345424ed9a84243194c))
* **notebooks:** keep unsent typing on the device until the server stored it ([#2264](https://github.com/k2b-dev/cloud/issues/2264)) ([434622b](https://github.com/k2b-dev/cloud/commit/434622b254146563daea634bb676f806adb0dc8b))
* **notebooks:** never lose workspace updates when the broker fails ([#2262](https://github.com/k2b-dev/cloud/issues/2262)) ([a0b4211](https://github.com/k2b-dev/cloud/commit/a0b42117216db00124ffd0d457edf5e5f05e591a))
* **notebooks:** reader presence test waits for the last note switch ([#2298](https://github.com/k2b-dev/cloud/issues/2298)) ([ca0bea5](https://github.com/k2b-dev/cloud/commit/ca0bea5d2cd9f7cc3f8da09c3343a8ae25dcd911))
* **notebooks:** the CLI move test waits for the outbox to publish ([#2333](https://github.com/k2b-dev/cloud/issues/2333)) ([35498c6](https://github.com/k2b-dev/cloud/commit/35498c6f17218deff661b099223fa127b0053721))

## [0.57.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.56.0...cloud-v0.57.0) (2026-10-31)


### Features

* **core:** the Apps page says when Core refused an app's start and how to recover ([#2230](https://github.com/k2b-dev/cloud/issues/2230)) ([f9eef29](https://github.com/k2b-dev/cloud/commit/f9eef29a112d46569b833a9de580b5d052466075))
* **editor:** polish table editing with outside grips, scoped menus and full-height cells ([#2226](https://github.com/k2b-dev/cloud/issues/2226)) ([10d326e](https://github.com/k2b-dev/cloud/commit/10d326e35fc4ca35b9c6909d79dc24ee09e1b3c3))


### Bug Fixes

* **core:** account pages drop the back link their tabs and dialog close already offer ([#2247](https://github.com/k2b-dev/cloud/issues/2247)) ([901a337](https://github.com/k2b-dev/cloud/commit/901a3378817e719d5f7e5c35d0dc0b23464db0d4))
* **editor:** give every toolbar icon the same size ([#2235](https://github.com/k2b-dev/cloud/issues/2235)) ([6f992b4](https://github.com/k2b-dev/cloud/commit/6f992b414ce01117b937aeb18c3e82eacb9829b4))
* **editor:** keep the note still while its column is resized ([#2232](https://github.com/k2b-dev/cloud/issues/2232)) ([579a17b](https://github.com/k2b-dev/cloud/commit/579a17bfe0263e99166048cb8bff20e4003b0361))
* **grids:** the empty workflow overview is marked in the sidebar instead of showing a back link ([#2253](https://github.com/k2b-dev/cloud/issues/2253)) ([c18a74b](https://github.com/k2b-dev/cloud/commit/c18a74ba77512c87ca374885cac9c077d38763f6))
* **notebooks:** show CLI edits live in open notes ([#2227](https://github.com/k2b-dev/cloud/issues/2227)) ([9ce093c](https://github.com/k2b-dev/cloud/commit/9ce093ced8e2d2d8f381ee71d85a7b167f410872))
* **notebooks:** show who is here in the detail panel again ([#2236](https://github.com/k2b-dev/cloud/issues/2236)) ([54dcfd0](https://github.com/k2b-dev/cloud/commit/54dcfd0a1ebe42b1950ae482481b04ab0e0b66c7))
* **notebooks:** snapshot error summaries keep no markup from provider pages ([#2244](https://github.com/k2b-dev/cloud/issues/2244)) ([b8ae02c](https://github.com/k2b-dev/cloud/commit/b8ae02c23ba5eda8d411212fd2bf51bd3800c38d))
* **ui:** keep shortcut hints from covering selection toolbar icons ([#2231](https://github.com/k2b-dev/cloud/issues/2231)) ([4880c02](https://github.com/k2b-dev/cloud/commit/4880c022b1ea285a8daf48e2dc273c79f32b3cc1))
* **ui:** the chat command list holds its rows while one is pressed, so arriving rows cannot move it away from the pointer ([#2239](https://github.com/k2b-dev/cloud/issues/2239)) ([c6c6eb6](https://github.com/k2b-dev/cloud/commit/c6c6eb6fc8d4170225e13e9dece3ce17cd3db3ac))

## [0.56.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.55.0...cloud-v0.56.0) (2026-10-31)


### Features

* **capabilities:** call platform capabilities as the app ([#2214](https://github.com/k2b-dev/cloud/issues/2214)) ([de4a979](https://github.com/k2b-dev/cloud/commit/de4a979ca1125d1c314b00479f12fa3aef218b49)), closes [#2213](https://github.com/k2b-dev/cloud/issues/2213)
* **core:** manage an app's domains in Administration › Apps ([#2202](https://github.com/k2b-dev/cloud/issues/2202)) ([0c3e28b](https://github.com/k2b-dev/cloud/commit/0c3e28bcfe1de0c3ff8e4e54da253dcae8b1d624))
* **editor:** show block anchors as quiet labels in Notebooks and the notes site ([#2186](https://github.com/k2b-dev/cloud/issues/2186)) ([a81989c](https://github.com/k2b-dev/cloud/commit/a81989c55bd7c4f78646ffa11e6347136053a9cc))
* **identity:** admins see why an app start was refused ([#2224](https://github.com/k2b-dev/cloud/issues/2224)) ([94e7df1](https://github.com/k2b-dev/cloud/commit/94e7df121f9672f40213bd6f32d94cfac833feb3))
* **identity:** apps sign background and OAuth calls with their key ([#2191](https://github.com/k2b-dev/cloud/issues/2191)) ([d0da761](https://github.com/k2b-dev/cloud/commit/d0da76197d3cb17ec0156547ac9abc60d8b203bc))
* **notes-site:** add reports and password-protected moderation ([#2133](https://github.com/k2b-dev/cloud/issues/2133)) ([7f576a4](https://github.com/k2b-dev/cloud/commit/7f576a4ab9eb4bc6c3526bf141ec0da904c51f77))
* **notes-site:** persist collaborative Yjs changes before acknowledgement ([#2127](https://github.com/k2b-dev/cloud/issues/2127)) ([9b60062](https://github.com/k2b-dev/cloud/commit/9b60062b00857d09eb4d9c4eaeba298425cc4ee2))
* **notes-site:** store checked note attachments in Postgres ([#2129](https://github.com/k2b-dev/cloud/issues/2129)) ([fa6ad27](https://github.com/k2b-dev/cloud/commit/fa6ad27dad18f411cc89a20918bdcb64de618056))


### Bug Fixes

* **mail:** keep list times whole, quiet date headings, and even sidebar counts ([#2223](https://github.com/k2b-dev/cloud/issues/2223)) ([965fa2b](https://github.com/k2b-dev/cloud/commit/965fa2ba10c9001b42f1c92118a44dac878f8e5e))
* **spaces:** the item detail test waits for each save, and test-waits rejects polling loops with a fixed attempt count ([#2221](https://github.com/k2b-dev/cloud/issues/2221)) ([4efc2ae](https://github.com/k2b-dev/cloud/commit/4efc2ae649a58ec137abded4bee6aa91d052779e))
* **test:** a stopped suite's runner waits until its killed descendants have exited and names any survivor ([#2222](https://github.com/k2b-dev/cloud/issues/2222)) ([f7147d8](https://github.com/k2b-dev/cloud/commit/f7147d8783d1bf9123b8b0a0b4704d08d788a321))
* **ui:** give every column edge one shadow in every state ([#2216](https://github.com/k2b-dev/cloud/issues/2216)) ([cdd8ffd](https://github.com/k2b-dev/cloud/commit/cdd8ffdaea8f72d4d25081c68b4da7a6e51e5838))

## [0.55.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.54.0...cloud-v0.55.0) (2026-10-31)


### Features

* **admin:** edit network lists and the Mail AI limit in Administration ([#2185](https://github.com/k2b-dev/cloud/issues/2185)) ([2dc6286](https://github.com/k2b-dev/cloud/commit/2dc6286171de029b9c251797fd03147f7ad41e00))
* **apps:** a shared App status contract with Gateway Ops as first provider ([#2196](https://github.com/k2b-dev/cloud/issues/2196)) ([1be3c7c](https://github.com/k2b-dev/cloud/commit/1be3c7cfd5d16dd3954f3a4ce0f998ce5eeb42df))
* **cloud:** apps create single-use links and derive their own signing keys ([#2195](https://github.com/k2b-dev/cloud/issues/2195)) ([6a059bf](https://github.com/k2b-dev/cloud/commit/6a059bf67b591fcf6ab29c13fe10bdc672ea07ca))
* **cloud:** apps fetch connections from Core with their key ([#2175](https://github.com/k2b-dev/cloud/issues/2175)) ([7ee2791](https://github.com/k2b-dev/cloud/commit/7ee2791f2ed31eeccd2d832abc94857199363bb3))
* **cloud:** apps serve a public site on domains an administrator assigns ([#2198](https://github.com/k2b-dev/cloud/issues/2198)) ([0a28d4e](https://github.com/k2b-dev/cloud/commit/0a28d4e8a00829bbdb8ceb7a37646335cec7116d))
* **cloud:** batch app administration facts ([#2192](https://github.com/k2b-dev/cloud/issues/2192)) ([a68c505](https://github.com/k2b-dev/cloud/commit/a68c505196115dd3d61c6c38bf1c0cfe71d5449a))
* **cloud:** read service connections from the startup snapshot ([#2173](https://github.com/k2b-dev/cloud/issues/2173)) ([d756671](https://github.com/k2b-dev/cloud/commit/d756671833b42b01f5c3b1fdaaa05c1cf1da945d))
* **core:** one Apps page in Administration ([#2197](https://github.com/k2b-dev/cloud/issues/2197)) ([97bfd2b](https://github.com/k2b-dev/cloud/commit/97bfd2be3e218edd6b53f9f73a860511a400d6bb))
* **core:** the Apps page shows each app's key state ([#2200](https://github.com/k2b-dev/cloud/issues/2200)) ([c526eed](https://github.com/k2b-dev/cloud/commit/c526eedd98d3613786cabd0febba39346962ee8e))
* **gateway:** app domains reach the app's public site, and unknown hosts are rejected ([#2193](https://github.com/k2b-dev/cloud/issues/2193)) ([d675cf3](https://github.com/k2b-dev/cloud/commit/d675cf30fdbf060cf366f21c6534036ca71a3ed0))
* **notes-site:** charts in a note are drawn from its tables, and checklists show boxes ([#2163](https://github.com/k2b-dev/cloud/issues/2163)) ([019c6f6](https://github.com/k2b-dev/cloud/commit/019c6f67329fcdc540a6a69f6f31d568cd0d7fe4))
* **notes-site:** the first visit opens a welcome note in the editor ([#2184](https://github.com/k2b-dev/cloud/issues/2184)) ([fc84407](https://github.com/k2b-dev/cloud/commit/fc84407b58c80dafb606dd412dadfda9173ec21b))
* **notes-site:** write together through @k2b/editor/collab ([#2183](https://github.com/k2b-dev/cloud/issues/2183)) ([c8da802](https://github.com/k2b-dev/cloud/commit/c8da802d9340865189977623a7ef494240c58904))

## [0.54.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.53.0...cloud-v0.54.0) (2026-10-30)


### Features

* **chat:** Assistant and MCP take part in item discussions ([#2138](https://github.com/k2b-dev/cloud/issues/2138)) ([20d6804](https://github.com/k2b-dev/cloud/commit/20d6804bf3afab12ceb0599b09f22d8df8dd8601))
* **chat:** discussions come from any app that offers them ([#2119](https://github.com/k2b-dev/cloud/issues/2119)) ([f499372](https://github.com/k2b-dev/cloud/commit/f49937218dfce6cfa4a5d2b9d279160bb9a383e6))
* **chat:** discussions on items notify like other chats ([#2137](https://github.com/k2b-dev/cloud/issues/2137)) ([7dc3506](https://github.com/k2b-dev/cloud/commit/7dc35060f23ff276309b3a94af3fbdc497985b42))
* **cloud:** initialize native clients before loading applications ([#2172](https://github.com/k2b-dev/cloud/issues/2172)) ([bf2041c](https://github.com/k2b-dev/cloud/commit/bf2041c0330bd320c8ea45c90edc65c83a0e89f9))
* **cloud:** manage network lists and AI limits as admin settings ([#2174](https://github.com/k2b-dev/cloud/issues/2174)) ([70c27f5](https://github.com/k2b-dev/cloud/commit/70c27f50ab9d742269368c97125b47cd1f1d8be5))
* **cloud:** read secret environment values from *_FILE files ([#2128](https://github.com/k2b-dev/cloud/issues/2128)) ([6df1a66](https://github.com/k2b-dev/cloud/commit/6df1a6662660125306c7777183391184bba4c03f))
* **core:** register Ed25519 keys per app ([#2157](https://github.com/k2b-dev/cloud/issues/2157)) ([477ade7](https://github.com/k2b-dev/cloud/commit/477ade7132b1b70c3132935c301e6de605ffcb83))
* **discussions:** Spaces and Notebooks offer their items for discussions ([#2113](https://github.com/k2b-dev/cloud/issues/2113)) ([c3f7dca](https://github.com/k2b-dev/cloud/commit/c3f7dca2b751ed311de4565479aa11b9d4396734))
* **editor:** add @k2b/editor with editor, toolbar, bubble and slash menu on one shared state ([#2123](https://github.com/k2b-dev/cloud/issues/2123)) ([3a70b08](https://github.com/k2b-dev/cloud/commit/3a70b08a86b0e3225f262818c216f53a6c48b976))
* **editor:** add the @k2b/editor/collab add-on and use it in Notebooks and Mail ([#2143](https://github.com/k2b-dev/cloud/issues/2143)) ([4421675](https://github.com/k2b-dev/cloud/commit/4421675758c698e76ce4448bfe730639f5eb5ce7))
* **editor:** move formulas, charts and tables into @k2b/editor; @k2b/cloud keeps its exports ([#2146](https://github.com/k2b-dev/cloud/issues/2146)) ([85d5b6c](https://github.com/k2b-dev/cloud/commit/85d5b6cf35ef05a5bd36b2d0bb2310f659fcd058))
* **editor:** move the Notebooks Markdown presentation into @k2b/editor/markdown ([#2142](https://github.com/k2b-dev/cloud/issues/2142)) ([24bf06c](https://github.com/k2b-dev/cloud/commit/24bf06c50b1425b641a5b0fd6aad64fc121a21cf))
* **editor:** show images a host resolves to blob: URLs ([#2165](https://github.com/k2b-dev/cloud/issues/2165)) ([4787ef9](https://github.com/k2b-dev/cloud/commit/4787ef99e75fb11c1c2ea24c02695ceb434e060d))
* **gateway-ops:** configure NATS diagnostics access in Administration ([#2161](https://github.com/k2b-dev/cloud/issues/2161)) ([ba718c2](https://github.com/k2b-dev/cloud/commit/ba718c29eb163b07158cba55d17b5f12a5dea68a))
* **identity:** Core provides app workload credentials automatically ([#2112](https://github.com/k2b-dev/cloud/issues/2112)) ([d907f48](https://github.com/k2b-dev/cloud/commit/d907f48882427f004e7f124edf16ee2b29a32935))
* **notebooks:** build the note toolbar and slash menu from @k2b/editor ([#2134](https://github.com/k2b-dev/cloud/issues/2134)) ([4b855eb](https://github.com/k2b-dev/cloud/commit/4b855ebbacb72351fcc07d555d8d1185c2ca75e7))
* **notes-site:** add standalone Notes server and database readiness ([#2120](https://github.com/k2b-dev/cloud/issues/2120)) ([4728e0b](https://github.com/k2b-dev/cloud/commit/4728e0b556b84fafaa86cbae50a7670fc344fcf9))
* **notes-site:** live cards ask about shared notes in batches of 200 ([#2148](https://github.com/k2b-dev/cloud/issues/2148)) ([631e799](https://github.com/k2b-dev/cloud/commit/631e799e9bc2acbaadcf52c31911affdb643ba84))
* **notes-site:** local-first notes site with sharing and live editing ([#2125](https://github.com/k2b-dev/cloud/issues/2125)) ([3719045](https://github.com/k2b-dev/cloud/commit/37190458680ddf883225d3bfb12e35996a4350a5))
* **notes-site:** notes render notices, lists, links, images and tags like Notebooks ([#2151](https://github.com/k2b-dev/cloud/issues/2151)) ([d5b097c](https://github.com/k2b-dev/cloud/commit/d5b097c570e6fe357fb505a92683a72209a4d3ef))
* **notes-site:** the site build bundles every stylesheet into one ([#2160](https://github.com/k2b-dev/cloud/issues/2160)) ([e50a9e0](https://github.com/k2b-dev/cloud/commit/e50a9e0d3e98cd6a02fcbd6ede500f169835d72a))
* **notes-site:** write with @k2b/editor, its bubble menu and the / menu ([#2145](https://github.com/k2b-dev/cloud/issues/2145)) ([c787563](https://github.com/k2b-dev/cloud/commit/c7875636d915dcffab97101bff6b133ff67d28f3))
* **ui:** search prompt results take an optional id, so a newer answer keeps a pressed row ([#2179](https://github.com/k2b-dev/cloud/issues/2179)) ([7a9fab4](https://github.com/k2b-dev/cloud/commit/7a9fab49a9b7a15224c875d2279658aef759e73d))


### Bug Fixes

* **chat:** the info link does what was clicked, and an info toggle during a chat open runs once the open ends ([#2168](https://github.com/k2b-dev/cloud/issues/2168)) ([5280ec0](https://github.com/k2b-dev/cloud/commit/5280ec00d84cf6dce95b7f633f599abc41dd193e))
* **chat:** the panel catalog test waits for the first read only once the panel is ready, and reports where a dialog is ([#2144](https://github.com/k2b-dev/cloud/issues/2144)) ([775e02a](https://github.com/k2b-dev/cloud/commit/775e02a4ff6325cecd70edcc7f8b0a900c6b1586))
* **editor:** reconfigure reactive extensions after the editor update, never during it ([#2182](https://github.com/k2b-dev/cloud/issues/2182)) ([884964f](https://github.com/k2b-dev/cloud/commit/884964f34776a49bad2e71901a5d8db42d7fb9bf))
* **files:** the batch plan test sets its own data and statistics and checks that only the batch is read ([#2181](https://github.com/k2b-dev/cloud/issues/2181)) ([1cbc3f3](https://github.com/k2b-dev/cloud/commit/1cbc3f30fac58c976987633ffb838686069fc14b))
* **files:** the retention test checks its batch bound with 105 rows, and the test watchdog names what ended work waited on ([#2156](https://github.com/k2b-dev/cloud/issues/2156)) ([adc9b36](https://github.com/k2b-dev/cloud/commit/adc9b36dae19cf4b12b494ee1d56deb4c0926f10))
* **gateway-ops:** ask for NATS diagnostics access again after the servers change ([#2177](https://github.com/k2b-dev/cloud/issues/2177)) ([ed2b731](https://github.com/k2b-dev/cloud/commit/ed2b731038c0cd8255d9aba7a8dcf6d324df2104))
* **mail:** assert lease fairness without runner timing ([#2141](https://github.com/k2b-dev/cloud/issues/2141)) ([d848d66](https://github.com/k2b-dev/cloud/commit/d848d669403a7df2a5eb263c891729059e45dfea))
* **notes-site:** plain-text titles and previews keep no tag ([#2150](https://github.com/k2b-dev/cloud/issues/2150)) ([6e39ea0](https://github.com/k2b-dev/cloud/commit/6e39ea0af7724a38725ee1649b047f507e0e68e6))
* **ssr:** a view transition that has not reached its update within 200 ms is skipped ([#2126](https://github.com/k2b-dev/cloud/issues/2126)) ([4f3d7c2](https://github.com/k2b-dev/cloud/commit/4f3d7c2cdc6d2e46732b95b39e2cf1afaf64b11d))
* **test:** end work a timed-out integration test leaves in its private database, so later hooks do not wait on it ([#2130](https://github.com/k2b-dev/cloud/issues/2130)) ([083296a](https://github.com/k2b-dev/cloud/commit/083296a4546076674b26ffe572cf197ed66d75ed))
* **test:** handle database cancellation after callback timeouts ([#2169](https://github.com/k2b-dev/cloud/issues/2169)) ([1a75e65](https://github.com/k2b-dev/cloud/commit/1a75e65ca23e377b27da613da1bc717690f3aa62))
* **ui:** a click on a chat command runs it even when the host rebuilds its commands during the press ([#2154](https://github.com/k2b-dev/cloud/issues/2154)) ([26ed213](https://github.com/k2b-dev/cloud/commit/26ed213fab3e52488fa8bc9814db4acfdb3bebae))
* **ui:** a click on an option in RichSelect, Combobox or Cloud search lands even when the data is rebuilt during the press ([#2164](https://github.com/k2b-dev/cloud/issues/2164)) ([6f9fdc9](https://github.com/k2b-dev/cloud/commit/6f9fdc9d517334828ecde02499846ae45b5d33da))
* **ui:** a pressed chat command runs on release even when the whole command menu was rebuilt in between ([#2176](https://github.com/k2b-dev/cloud/issues/2176)) ([c1e9f9a](https://github.com/k2b-dev/cloud/commit/c1e9f9a3e6bf0981f32650e41dab712230fef39f))
* **ui:** menus and tabs keep their rows when the host rebuilds equal items, so a click in progress lands ([#2170](https://github.com/k2b-dev/cloud/issues/2170)) ([1d21662](https://github.com/k2b-dev/cloud/commit/1d21662d573f0f3527f887866f2dcc87097b8b3e))
* **ui:** rename the text editor without dispatching, also during a view update ([#2159](https://github.com/k2b-dev/cloud/issues/2159)) ([e1a3fea](https://github.com/k2b-dev/cloud/commit/e1a3fead3626c1bf70ae62eee7308fa0b53934fd))
* **ui:** text editor headings are no longer underlined ([#2147](https://github.com/k2b-dev/cloud/issues/2147)) ([34a06d5](https://github.com/k2b-dev/cloud/commit/34a06d51179280bcf57163c5053403565dd9b3e4))


### Performance Improvements

* **editor:** load Mermaid, KaTeX and code languages only when a host uses them ([#2166](https://github.com/k2b-dev/cloud/issues/2166)) ([d50a731](https://github.com/k2b-dev/cloud/commit/d50a731deb9b906e2b2ed012505f50a562827402))

## [0.53.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.52.0...cloud-v0.53.0) (2026-10-30)


### Features

* **accounts:** grant machines separate group management rights ([#1843](https://github.com/k2b-dev/cloud/issues/1843)) ([63cbcdd](https://github.com/k2b-dev/cloud/commit/63cbcdde9fd6a00d60ed9191b830910e34cf8806))
* **chat:** notification settings and unread marks in Chat ([#2077](https://github.com/k2b-dev/cloud/issues/2077)) ([5a6aca9](https://github.com/k2b-dev/cloud/commit/5a6aca99752a1da767075e8facaeee56e7e7ef9a))
* **chat:** push notifications for mentions, replies and new messages ([#2076](https://github.com/k2b-dev/cloud/issues/2076)) ([3ad40ed](https://github.com/k2b-dev/cloud/commit/3ad40ed8f4afee42dcb5dac7a47b4755be7e9d13))
* **cloud:** resource types name their container and let apps check readers ([#2111](https://github.com/k2b-dev/cloud/issues/2111)) ([0e24a6b](https://github.com/k2b-dev/cloud/commit/0e24a6b2d6945975796491def162c1b119cf6367))
* **cloud:** save and edit maps across Assistant, Contacts and Notebooks ([#1848](https://github.com/k2b-dev/cloud/issues/1848)) ([0831cd2](https://github.com/k2b-dev/cloud/commit/0831cd22824819e86c06df16b37a34ccb5cf2616))
* **filesv2:** observe local file changes and export activity ([#1931](https://github.com/k2b-dev/cloud/issues/1931)) ([12e1c3c](https://github.com/k2b-dev/cloud/commit/12e1c3c726cc9132d43c26b99d7f6ec05d539e7b))


### Bug Fixes

* **admin:** resize the administration sidebar and columns like any app ([#2106](https://github.com/k2b-dev/cloud/issues/2106)) ([a1e434b](https://github.com/k2b-dev/cloud/commit/a1e434beaff4a993838373563a95621127697565))
* **chat:** prevent integration cleanup failures from cascading ([#2121](https://github.com/k2b-dev/cloud/issues/2121)) ([94f99f8](https://github.com/k2b-dev/cloud/commit/94f99f8b8864c30e6d5d4d5d7650906c994334f2)), closes [#2118](https://github.com/k2b-dev/cloud/issues/2118)
* **ui:** keep the same space inside both edges of every workspace column ([#2107](https://github.com/k2b-dev/cloud/issues/2107)) ([e71ac10](https://github.com/k2b-dev/cloud/commit/e71ac1020f6d36b65242fb540ebbaab0b2eef2e8))

## [0.52.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.51.0...cloud-v0.52.0) (2026-10-29)


### Features

* **access:** let machine managers administer shared resources ([#1841](https://github.com/k2b-dev/cloud/issues/1841)) ([5d92f21](https://github.com/k2b-dev/cloud/commit/5d92f21cc2dfbdd081650ad280992f0f75f7e143))
* **accounts:** include agents in local group membership ([#1834](https://github.com/k2b-dev/cloud/issues/1834)) ([d7720d0](https://github.com/k2b-dev/cloud/commit/d7720d0fa61071c89e8c319c2d1fc1010d4f2d68)), closes [#1723](https://github.com/k2b-dev/cloud/issues/1723)
* **accounts:** keep personal Linux groups out of exports ([#1949](https://github.com/k2b-dev/cloud/issues/1949)) ([36268f4](https://github.com/k2b-dev/cloud/commit/36268f4a0bde3bb46435c7114634b1c5f13e4436))
* **ai:** preserve caller identity in Project and Skill access ([eb4fc71](https://github.com/k2b-dev/cloud/commit/eb4fc71e94e51c54a78f4bc1c995d541b0646e66))
* **chat:** per-chat notification levels and following item discussions ([#2072](https://github.com/k2b-dev/cloud/issues/2072)) ([29b69f3](https://github.com/k2b-dev/cloud/commit/29b69f3bb071c3cbf18e8d7338a8f27b69860868))
* **cloud:** give every agent a robot and a page to change its picture ([#1855](https://github.com/k2b-dev/cloud/issues/1855)) ([3612533](https://github.com/k2b-dev/cloud/commit/361253360abe327d645ce3afdffe36b36b9b7d4d))
* **core:** show Administration › Sign-in & security as one area ([#2040](https://github.com/k2b-dev/cloud/issues/2040)) ([91ff763](https://github.com/k2b-dev/cloud/commit/91ff7634b8b4d26a205f224be891a043c3c69bd3))
* **filesv2:** offer authorized history for local Cloud areas ([#1929](https://github.com/k2b-dev/cloud/issues/1929)) ([59cd0a0](https://github.com/k2b-dev/cloud/commit/59cd0a03d5bc54aabb5963fd78f24c43d4804e44))
* **filesv2:** search with typos, folder names, relevance and filters ([#1984](https://github.com/k2b-dev/cloud/issues/1984)) ([628e024](https://github.com/k2b-dev/cloud/commit/628e024ce8fead105b9eeca5f1644d3d895d7de1))
* **filesv2:** show item history and activity recovery ([#1930](https://github.com/k2b-dev/cloud/issues/1930)) ([1a33fc5](https://github.com/k2b-dev/cloud/commit/1a33fc535acf05f975f8ca066c74e0627bfcc628))
* **grids:** include agents in app sharing and principal fields ([#1839](https://github.com/k2b-dev/cloud/issues/1839)) ([bc70415](https://github.com/k2b-dev/cloud/commit/bc70415af51edd4edafd04082085b6f18f1e4d7a)), closes [#1731](https://github.com/k2b-dev/cloud/issues/1731)
* **grids:** run workflows under revocable machine mandates ([#1851](https://github.com/k2b-dev/cloud/issues/1851)) ([7878ff4](https://github.com/k2b-dev/cloud/commit/7878ff490703d63ba7ecfb0383fe455c1c2f976e))
* **mail:** assign conversations to agents and service accounts ([#1838](https://github.com/k2b-dev/cloud/issues/1838)) ([0e75705](https://github.com/k2b-dev/cloud/commit/0e757054912e543d3a7f8e9239c5b5de6644ab66))
* **notebooks:** edit tables directly with the shared text editor ([#1737](https://github.com/k2b-dev/cloud/issues/1737)) ([11ee4f6](https://github.com/k2b-dev/cloud/commit/11ee4f65f176cc2a3646c18a0846dca29e3b7d40)), closes [#1762](https://github.com/k2b-dev/cloud/issues/1762)


### Bug Fixes

* **chat:** message edit and delete tests get the budget of the other Chat browser suites ([#2091](https://github.com/k2b-dev/cloud/issues/2091)) ([1b06adc](https://github.com/k2b-dev/cloud/commit/1b06adc315cbc3d59bb1bce36945ff9ad811bc6e))
* **chat:** the 5000-member channel test creates its bulk members as agents, so cleanup stays fast ([#2094](https://github.com/k2b-dev/cloud/issues/2094)) ([1ceba2d](https://github.com/k2b-dev/cloud/commit/1ceba2d0496409552e7707669fbd59013c68b10a))
* **chat:** the Command Escape tests hold only the opening's own request and wait for the read-only field ([#2096](https://github.com/k2b-dev/cloud/issues/2096)) ([b0af66b](https://github.com/k2b-dev/cloud/commit/b0af66bffe85373ab62b40c9339b6121d8fd7a8b))
* **chat:** the panel catalog recovery test waits for the file-provider discovery before it counts ([#2090](https://github.com/k2b-dev/cloud/issues/2090)) ([578046d](https://github.com/k2b-dev/cloud/commit/578046def4a6627456accafa5cad893b771400e7))
* **ci:** correct Nightly browser setup and test expectations ([#1892](https://github.com/k2b-dev/cloud/issues/1892)) ([2de8a23](https://github.com/k2b-dev/cloud/commit/2de8a2321ca4b4b35d756035584069d685da20a3))
* **mail:** the automation log recovery test reads the whole day before it looks for the restored entry ([#2100](https://github.com/k2b-dev/cloud/issues/2100)) ([4afdd78](https://github.com/k2b-dev/cloud/commit/4afdd7879f9a03a2c230da3ea820cb0c40f9d71a))
* **pwa:** the pairing network-loss test advances the clock until a status check meets the lost network ([#2104](https://github.com/k2b-dev/cloud/issues/2104)) ([3830acd](https://github.com/k2b-dev/cloud/commit/3830acd483d5081c8571d91d4af7929b2299afa0))
* **test:** every browser test page answers the shell's capability catalog read ([#2080](https://github.com/k2b-dev/cloud/issues/2080)) ([0fd10db](https://github.com/k2b-dev/cloud/commit/0fd10db4d1ddd0489b84061ae8a09d65151d814f))
* **ui:** hints let the pointer through, so the row under one gets its hover at once ([#2089](https://github.com/k2b-dev/cloud/issues/2089)) ([6138dcb](https://github.com/k2b-dev/cloud/commit/6138dcb007c0b234528affe77c5cdcfc306a02c5))
* **workflows:** keep expression matching linear on long input ([eb4fc71](https://github.com/k2b-dev/cloud/commit/eb4fc71e94e51c54a78f4bc1c995d541b0646e66))

## [0.51.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.50.0...cloud-v0.51.0) (2026-10-29)


### ⚠ BREAKING CHANGES

* **notebooks:** `cld notebooks comments list|add|update|delete` no longer reaches a note's page discussion; `cld notebooks comments` now works with comments on the text. Use `cld notebooks discussion list|add|update|delete` with the same arguments, flags and JSON output. `comments add` without `--quote` fails and names `discussion add`.
* **cloud:** AI model profiles are replaced by providers, models, variants and the model classes fast, balanced, thorough and maximum. The upgrade drops profiles, provider keys and headers, model access grants, model-specific budget rules, project default models, each person's last model and the settings ai.default_model_id, ai.background_model_id, ai.workflow_model_id, ai.vision_model_id and ai.audio_model_id. Operators recreate providers and models and assign at least the balanced class. `runAiStructured` takes `model: { class } | { id }` instead of `requestedModelId`; `AiTaskRequestSchema` takes `model` instead of `modelProfileId`; workflow AI steps and project defaults take a class or a variant ID. See "Upgrading to model classes".
* **release:** Starting with the next Cloud release, published container images support linux/amd64 only. ARM hosts must build images from source for their architecture or stay on the previous release that provides ARM64 images. Existing image tags remain available. CLI binaries for darwin_arm64, darwin_x64, linux_arm64, and linux_x64 remain supported.

### Features

* **access:** include agents in sharing controls by default ([#1732](https://github.com/k2b-dev/cloud/issues/1732)) ([03dcb3e](https://github.com/k2b-dev/cloud/commit/03dcb3ed80a88c9cf08144cac3164c9fda5d9ea1)), closes [#1720](https://github.com/k2b-dev/cloud/issues/1720) [#1872](https://github.com/k2b-dev/cloud/issues/1872) [#1873](https://github.com/k2b-dev/cloud/issues/1873) [#1875](https://github.com/k2b-dev/cloud/issues/1875) [#1884](https://github.com/k2b-dev/cloud/issues/1884) [#1886](https://github.com/k2b-dev/cloud/issues/1886) [#1889](https://github.com/k2b-dev/cloud/issues/1889)
* **accounts:** administrators pair the Cloud app for a person, who confirms on the device ([#1881](https://github.com/k2b-dev/cloud/issues/1881)) ([de11a60](https://github.com/k2b-dev/cloud/commit/de11a60edac7a3ab654acf06ed50e38002fd2659)), closes [#1103](https://github.com/k2b-dev/cloud/issues/1103)
* **app-pwa:** demonstrate scanned visits and document signing ([#1863](https://github.com/k2b-dev/cloud/issues/1863)) ([dd87dd0](https://github.com/k2b-dev/cloud/commit/dd87dd0adf908cdbf7919d6ff892148721be38e0))
* **assistant:** run Studio apps with explicit machine rights ([#1840](https://github.com/k2b-dev/cloud/issues/1840)) ([bc686e7](https://github.com/k2b-dev/cloud/commit/bc686e7571eaf4822c34de65d010df67fc423e18))
* **capabilities:** include current owner in item readers ([#2057](https://github.com/k2b-dev/cloud/issues/2057)) ([364ac84](https://github.com/k2b-dev/cloud/commit/364ac849d89688ba8e008fc5e21852760273421f))
* **chat:** chats show coloured avatars in the list ([#1905](https://github.com/k2b-dev/cloud/issues/1905)) ([d427070](https://github.com/k2b-dev/cloud/commit/d42707062fab6da9306c077d6c6d784595f74fab))
* **chat:** edit and delete own messages within ten minutes ([#2059](https://github.com/k2b-dev/cloud/issues/2059)) ([4cda876](https://github.com/k2b-dev/cloud/commit/4cda8760e99da2f95e2508fb12291c73f611e9da))
* **chat:** search chats, Spaces, notebooks and threads from the list ([#1908](https://github.com/k2b-dev/cloud/issues/1908)) ([e20f06c](https://github.com/k2b-dev/cloud/commit/e20f06c708fa2552cdc61a2a9c5d5c90041945e2))
* **chat:** send images and documents in messages ([#1902](https://github.com/k2b-dev/cloud/issues/1902)) ([f90156d](https://github.com/k2b-dev/cloud/commit/f90156d9b66824a44a077d702f913b091bcdef1f))
* **cloud:** a notification kind can rule out a channel and say why ([#2070](https://github.com/k2b-dev/cloud/issues/2070)) ([31c1b65](https://github.com/k2b-dev/cloud/commit/31c1b655629491495d2613140e878e5845639781))
* **cloud:** allow paired devices to suggest addresses ([#2069](https://github.com/k2b-dev/cloud/issues/2069)) ([b57bf47](https://github.com/k2b-dev/cloud/commit/b57bf4742701256232a060c6276d34be9ced517c))
* **cloud:** change the profile picture in one dialog with a built avatar ([#1854](https://github.com/k2b-dev/cloud/issues/1854)) ([06bfe8b](https://github.com/k2b-dev/cloud/commit/06bfe8bf19cb66be0b90f29d2ff0b2c79c52c56d))
* **cloud:** choose AI models by class from providers, models and variants ([#2011](https://github.com/k2b-dev/cloud/issues/2011)) ([7974a73](https://github.com/k2b-dev/cloud/commit/7974a73592d1bd5933489f634e861e484d27535d))
* **cloud:** choose the model with a fixed chip and a card with the class slider ([#2020](https://github.com/k2b-dev/cloud/issues/2020)) ([1c2f932](https://github.com/k2b-dev/cloud/commit/1c2f932646090319d5618ba92e18e66e7d30a3b5))
* **cloud:** Cloud element cards show kind, place and status ([#1901](https://github.com/k2b-dev/cloud/issues/1901)) ([9abf58c](https://github.com/k2b-dev/cloud/commit/9abf58c1bde328450b4dcae921946a1e101a99a1))
* **cloud:** copy a resource's Cloud ID from every detail panel and row menu ([#1997](https://github.com/k2b-dev/cloud/issues/1997)) ([d5fba95](https://github.com/k2b-dev/cloud/commit/d5fba954e9d3eee7281505560f7fa2a817ced235))
* **cloud:** declare app events and deliver them to subscribing apps ([#2015](https://github.com/k2b-dev/cloud/issues/2015)) ([e018e17](https://github.com/k2b-dev/cloud/commit/e018e176fc323bb0d5e5f81825f11dee4d7c1a01))
* **cloud:** derive app access from resource rights ([#2071](https://github.com/k2b-dev/cloud/issues/2071)) ([e339a5a](https://github.com/k2b-dev/cloud/commit/e339a5a0a2c56be58db8484f06d920e26b9af1ac))
* **cloud:** derive content provenance for capability handlers ([#2056](https://github.com/k2b-dev/cloud/issues/2056)) ([7e29cd5](https://github.com/k2b-dev/cloud/commit/7e29cd55cdf6e42d2f3d43b98a82f83aced6253a))
* **cloud:** let MCP clients and cld discover declared app events ([#2019](https://github.com/k2b-dev/cloud/issues/2019)) ([a73ee38](https://github.com/k2b-dev/cloud/commit/a73ee38d59b5179956f002a0dc8edfd369792e29))
* **cloud:** notifications can replace their group without a new alert ([#2061](https://github.com/k2b-dev/cloud/issues/2061)) ([e37029e](https://github.com/k2b-dev/cloud/commit/e37029eab4a9142ab27ba086ac5b84065303f384))
* **cloud:** pasted Cloud links become references in the Assistant composer and Notebooks ([#2003](https://github.com/k2b-dev/cloud/issues/2003)) ([f71c2c1](https://github.com/k2b-dev/cloud/commit/f71c2c11342b94b43cd6aed001394713f7cc1740))
* **cloud:** provide package storage for documents and public images ([#2054](https://github.com/k2b-dev/cloud/issues/2054)) ([1a17700](https://github.com/k2b-dev/cloud/commit/1a17700dfe67a8f8f1ae8dcabef4b8c381031329))
* **cloud:** recognize pasted Cloud links as resource references ([#1995](https://github.com/k2b-dev/cloud/issues/1995)) ([4919c36](https://github.com/k2b-dev/cloud/commit/4919c36f1ea271cb284df7fc729ac29bc3d73815))
* **cloud:** show Administration › Observability as one area in columns ([#2034](https://github.com/k2b-dev/cloud/issues/2034)) ([e461047](https://github.com/k2b-dev/cloud/commit/e461047c332caaea94fdc319c2a6c88229736da0))
* **cloud:** the phone bar shows app counts like the rail ([#2064](https://github.com/k2b-dev/cloud/issues/2064)) ([1a5fb00](https://github.com/k2b-dev/cloud/commit/1a5fb006f782586d6cf0bb7e702efaa1b337cf5a))
* **core:** show Administration › AI as one area in columns ([#2012](https://github.com/k2b-dev/cloud/issues/2012)) ([e4a3d64](https://github.com/k2b-dev/cloud/commit/e4a3d646f89fd57f7c4aa938250f7582c4b7dbf2))
* **core:** show Administration › Base settings as one area ([#2039](https://github.com/k2b-dev/cloud/issues/2039)) ([2069f2b](https://github.com/k2b-dev/cloud/commit/2069f2b32ee1ac4d54766344617efe1603d1b4ac))
* **core:** show what each app hears, sends and notifies about in its admin detail view ([#2016](https://github.com/k2b-dev/cloud/issues/2016)) ([2f1f3de](https://github.com/k2b-dev/cloud/commit/2f1f3de4a1d338f67440b23bafb863e83609410f))
* **files:** give machine accounts independent storage ([#1847](https://github.com/k2b-dev/cloud/issues/1847)) ([594c932](https://github.com/k2b-dev/cloud/commit/594c9327d7a36e0a3ba70ddc1f0297659bed8461))
* **filesv2:** record storage and sharing administration ([#1837](https://github.com/k2b-dev/cloud/issues/1837)) ([97b3be7](https://github.com/k2b-dev/cloud/commit/97b3be7952a1665d8f5edfaf0237ae69d62bc1ab))
* **mail:** compare numbers in automations and read text length, attachments, bulk mail and message count ([#1959](https://github.com/k2b-dev/cloud/issues/1959)) ([0b108ce](https://github.com/k2b-dev/cloud/commit/0b108ce4b7983de3a62797326fa085a39d2e9f79))
* **mail:** conversation details in the shared outline, with attachments merged by content ([#2013](https://github.com/k2b-dev/cloud/issues/2013)) ([856ec85](https://github.com/k2b-dev/cloud/commit/856ec8501c4ba923a55a5dcaabe64ac24e8bf4db))
* **mail:** copy a mail's Cloud ID from every menu and open the menu by right-click ([#1989](https://github.com/k2b-dev/cloud/issues/1989)) ([fbfabb9](https://github.com/k2b-dev/cloud/commit/fbfabb9be2004ba6836e63c394d50228cde20a39))
* **mail:** dry run automations on the last mails without AI ([#1971](https://github.com/k2b-dev/cloud/issues/1971)) ([39fd929](https://github.com/k2b-dev/cloud/commit/39fd9298462ddc924ba2ec8a69c93c06490a9c15))
* **mail:** mailboxes open in columns, each person chooses the view per mailbox, and the list shows what was done today ([#2027](https://github.com/k2b-dev/cloud/issues/2027)) ([202b45b](https://github.com/k2b-dev/cloud/commit/202b45b5527777876119dbc74c0dba69d84bc082))
* **mail:** only Cloud administrators lift a keep, and Admin › Mail lists every kept conversation ([#1991](https://github.com/k2b-dev/cloud/issues/1991)) ([af5d113](https://github.com/k2b-dev/cloud/commit/af5d113b285fa8aa28263ca7fd2fc4c120e89556))
* **mail:** overlapping rules follow their order, never reassign, and every rule effect is logged with undo ([#1981](https://github.com/k2b-dev/cloud/issues/1981)) ([d14e8bb](https://github.com/k2b-dev/cloud/commit/d14e8bbd5b89789cd4c2042d0bf04ba9cf6507d0))
* **mail:** summarize long conversations once per burst, with a visible origin and a daily AI limit ([#1986](https://github.com/k2b-dev/cloud/issues/1986)) ([3c0c129](https://github.com/k2b-dev/cloud/commit/3c0c129d08be93afe5d14a93888607069a74b864))
* **notebooks:** `cld notebooks comments` means comments on the text; the page discussion moves to `discussion` ([#1980](https://github.com/k2b-dev/cloud/issues/1980)) ([9a88f63](https://github.com/k2b-dev/cloud/commit/9a88f63d9d070bb3c9e9d7c89f667e61dcad04f1))
* **notebooks:** a new comment shows as a quiet row in the page's chat, linking to the passage ([#1970](https://github.com/k2b-dev/cloud/issues/1970)) ([7fa1184](https://github.com/k2b-dev/cloud/commit/7fa118438f7e8794f576df3ba84e9ebc2b799f3d))
* **notebooks:** comment on a passage in the margin beside the note, on every width and on the phone ([#1969](https://github.com/k2b-dev/cloud/issues/1969)) ([b494237](https://github.com/k2b-dev/cloud/commit/b494237fe9496de6517dadc160d6139db824e3aa))
* **notebooks:** comment on a passage, with replies, suggestions and status, for people, agents and cld ([aa8ad7c](https://github.com/k2b-dev/cloud/commit/aa8ad7c0aaf2065b411e81917f774cef9796040f))
* **notebooks:** find any note by title for [[ links ([#1899](https://github.com/k2b-dev/cloud/issues/1899)) ([b95a4fd](https://github.com/k2b-dev/cloud/commit/b95a4fda717105530e42e7da62f480a16cc5d859))
* **pwa:** Chat in the Cloud app, and Start, sidebar and tabs say what waits in each part ([#1882](https://github.com/k2b-dev/cloud/issues/1882)) ([e7d520a](https://github.com/k2b-dev/cloud/commit/e7d520af86e32e6662a926af1f4a4ecd982cc92b)), closes [#1104](https://github.com/k2b-dev/cloud/issues/1104)
* **pwa:** say device and Cloud app, and guide the installation on the iPad ([#1803](https://github.com/k2b-dev/cloud/issues/1803)) ([409c859](https://github.com/k2b-dev/cloud/commit/409c859ec292f1aaad9362817b7da6e265f3fb8a)), closes [#1104](https://github.com/k2b-dev/cloud/issues/1104)
* **release:** publish container images for linux/amd64 only ([#1956](https://github.com/k2b-dev/cloud/issues/1956)) ([d9c6653](https://github.com/k2b-dev/cloud/commit/d9c6653679c87f1c9411fe9c825c85b8f67fbcee))
* **spaces/notebooks:** report created and completed items and created and changed notebooks and notes as app events ([#2022](https://github.com/k2b-dev/cloud/issues/2022)) ([638ff3f](https://github.com/k2b-dev/cloud/commit/638ff3fb2b12a948754a3249afdeb34888e8b01d))
* **spaces:** comment on a task in the Cloud app, with the text kept on the device until it is sent ([#1883](https://github.com/k2b-dev/cloud/issues/1883)) ([e4bc351](https://github.com/k2b-dev/cloud/commit/e4bc3515397b5520c43ec6d88c5cee193ddcaa4b)), closes [#1104](https://github.com/k2b-dev/cloud/issues/1104)
* **spaces:** details panels in every app follow one outline ([#2021](https://github.com/k2b-dev/cloud/issues/2021)) ([473bbfd](https://github.com/k2b-dev/cloud/commit/473bbfdf192c7135ad33fd0f1f7cfaf931f1acd4))
* **spaces:** exclude discussions from task inactivity ([#2068](https://github.com/k2b-dev/cloud/issues/2068)) ([bb6b697](https://github.com/k2b-dev/cloud/commit/bb6b69739caab0ca00625eea45218b6e22196328))
* **ui:** ChoiceList for a few choices that each need a sentence ([#2066](https://github.com/k2b-dev/cloud/issues/2066)) ([c4a2217](https://github.com/k2b-dev/cloud/commit/c4a22179104d8d7bd0e516a309665deeabfadee2))
* **ui:** choose between a few named stops with ChoiceSlider ([#2008](https://github.com/k2b-dev/cloud/issues/2008)) ([960664e](https://github.com/k2b-dev/cloud/commit/960664ebbc9f4ce8a38365c460bc735556360f58))
* **ui:** details panel building blocks for one outline (file lists, kind line, section summaries) ([#2005](https://github.com/k2b-dev/cloud/issues/2005)) ([64e1102](https://github.com/k2b-dev/cloud/commit/64e110280023ae9ce6a6b9184a4b4d6a1fbe8ebb))
* **ui:** float a toolbar at a text selection ([#1961](https://github.com/k2b-dev/cloud/issues/1961)) ([8a10ec0](https://github.com/k2b-dev/cloud/commit/8a10ec0ac322b2128aaa9c10921c09ac19b5c3cc))
* **ui:** label every category and show values and axis titles in charts ([#1941](https://github.com/k2b-dev/cloud/issues/1941)) ([b1035d4](https://github.com/k2b-dev/cloud/commit/b1035d4fc22981baf1ee8b8c993e5a1782cba17b))
* **ui:** let a wide workspace level push earlier levels aside ([#2025](https://github.com/k2b-dev/cloud/issues/2025)) ([1847482](https://github.com/k2b-dev/cloud/commit/18474829bd1be8b358e2827a34ff5ca6cdd6822a))
* **ui:** name collapsed sidebar entries in the Cloud rail hint ([#2058](https://github.com/k2b-dev/cloud/issues/2058)) ([c43b356](https://github.com/k2b-dev/cloud/commit/c43b356f227eb42e9e5709c8cf2ee67c80604890))
* **ui:** one color per person for avatars, cursors and comments ([#1960](https://github.com/k2b-dev/cloud/issues/1960)) ([82860d4](https://github.com/k2b-dev/cloud/commit/82860d4be9157b5723cdd60e9e6678216e0387b0))
* **ui:** show the deepest workspace level as a flat column ([#1992](https://github.com/k2b-dev/cloud/issues/1992)) ([0ac72de](https://github.com/k2b-dev/cloud/commit/0ac72de368b6e5a949cdf60315f9ce45c90bb77f))


### Bug Fixes

* **accounts:** call the Accounts app "Zugänge" in German ([#1888](https://github.com/k2b-dev/cloud/issues/1888)) ([c0e0bd8](https://github.com/k2b-dev/cloud/commit/c0e0bd8d489cffc6e02bcc242c1eb8eff66ce896))
* **accounts:** open the last page instead of an empty group for a page past the end ([#2037](https://github.com/k2b-dev/cloud/issues/2037)) ([f6970b3](https://github.com/k2b-dev/cloud/commit/f6970b3929be5203973e8613182fbbdaff29cb81))
* **ai:** recover tool discovery from a wrong app hint ([#1887](https://github.com/k2b-dev/cloud/issues/1887)) ([1d66edd](https://github.com/k2b-dev/cloud/commit/1d66edd56c173e949a8cf7bee62894b88ea9ca32))
* **apps:** keep app colors distinct from the AI accent ([#1939](https://github.com/k2b-dev/cloud/issues/1939)) ([95378d4](https://github.com/k2b-dev/cloud/commit/95378d439fc1c7fd33133ef201d5de3a457d7c94))
* **assistant:** a quieter side panel with "All chats" below the composer ([#2029](https://github.com/k2b-dev/cloud/issues/2029)) ([288d547](https://github.com/k2b-dev/cloud/commit/288d547e78e17f7f564e1beba0b8e447f94a0f85))
* **assistant:** panel tests wait for the document after the one-time timezone reload ([#2042](https://github.com/k2b-dev/cloud/issues/2042)) ([11fee5f](https://github.com/k2b-dev/cloud/commit/11fee5f765a74f1c9ed930386fb89aedbbcec085))
* **chat:** keep phone composer above Cloud tab bar ([#1687](https://github.com/k2b-dev/cloud/issues/1687)) ([17727b8](https://github.com/k2b-dev/cloud/commit/17727b892674c7d9ac5a71538083ae87c2334101))
* **chat:** show the thread head as designed in v12 ([#1893](https://github.com/k2b-dev/cloud/issues/1893)) ([d61b435](https://github.com/k2b-dev/cloud/commit/d61b4350bf34253c9dd7987b98f9a2212fb36630))
* **chat:** wait for navigation and read-state test completion ([#1975](https://github.com/k2b-dev/cloud/issues/1975)) ([1cdf34c](https://github.com/k2b-dev/cloud/commit/1cdf34cc3c3da422b2308208146c812ba57196e4))
* **chat:** wait for the remaining row before counting a filtered shared list ([#1973](https://github.com/k2b-dev/cloud/issues/1973)) ([da79e5f](https://github.com/k2b-dev/cloud/commit/da79e5f03a5545d133b3a8681b823aad3e5e8b38))
* **ci:** balance test shards by measured runtime ([#1983](https://github.com/k2b-dev/cloud/issues/1983)) ([7a5ffa1](https://github.com/k2b-dev/cloud/commit/7a5ffa15fc27a8c3bce472e40aaacd5b28e30756))
* **cloud-login:** say "all set" when nothing needs confirming ([#1915](https://github.com/k2b-dev/cloud/issues/1915)) ([e5dd51f](https://github.com/k2b-dev/cloud/commit/e5dd51f2182e46cfa3c07827b10e618a668c72b9))
* **cloud:** server edits to shared text change only the changed passages ([#1964](https://github.com/k2b-dev/cloud/issues/1964)) ([d55dc45](https://github.com/k2b-dev/cloud/commit/d55dc45e629f6680908291ef3deafef3b81b9a5f))
* **core:** preserve sign-in method during identity confirmation ([#1849](https://github.com/k2b-dev/cloud/issues/1849)) ([fbec698](https://github.com/k2b-dev/cloud/commit/fbec698fa88cb01308ba5e3d0e68539c8f47cefc))
* **dashboard:** widgets show their whole content without an inner scrollbar ([#2051](https://github.com/k2b-dev/cloud/issues/2051)) ([f4e8bfb](https://github.com/k2b-dev/cloud/commit/f4e8bfbe0ad97462e0c8200d06118b8c13ea902a))
* **grids:** open field settings from every view ([#2035](https://github.com/k2b-dev/cloud/issues/2035)) ([a2fd2cb](https://github.com/k2b-dev/cloud/commit/a2fd2cb3c43576a9b5e3f648a3920d0f3eb92bee))
* **mail:** keep inference bounded and recoverable ([#1950](https://github.com/k2b-dev/cloud/issues/1950)) ([0383691](https://github.com/k2b-dev/cloud/commit/03836917dd545c299b726c80c17318dda0017158)), closes [#1942](https://github.com/k2b-dev/cloud/issues/1942) [#1943](https://github.com/k2b-dev/cloud/issues/1943) [#1944](https://github.com/k2b-dev/cloud/issues/1944) [#1945](https://github.com/k2b-dev/cloud/issues/1945) [#1946](https://github.com/k2b-dev/cloud/issues/1946)
* **mail:** name every Mail shell browser case and spread the suite over five bounded files ([#1990](https://github.com/k2b-dev/cloud/issues/1990)) ([7e26d39](https://github.com/k2b-dev/cloud/commit/7e26d39bfe1c09045a8d89795892a476e558e948))
* **mail:** the slow-move fairness test counts move sets instead of milliseconds ([#2074](https://github.com/k2b-dev/cloud/issues/2074)) ([36bd9c8](https://github.com/k2b-dev/cloud/commit/36bd9c89290afcab8d5337f7c0fbcf174b76c95a)), closes [#1492](https://github.com/k2b-dev/cloud/issues/1492)
* **mandates:** check background Actions consistently against the live capability policy ([aa8ad7c](https://github.com/k2b-dev/cloud/commit/aa8ad7c0aaf2065b411e81917f774cef9796040f))
* **notebooks:** show one notice at a time in the PDF dialog ([#2052](https://github.com/k2b-dev/cloud/issues/2052)) ([296cade](https://github.com/k2b-dev/cloud/commit/296caded202d516d70c6de3435e9192922fae93b))
* **pulse:** count an alert check only when it runs, not when a cancelled claim is released ([#2065](https://github.com/k2b-dev/cloud/issues/2065)) ([db75463](https://github.com/k2b-dev/cloud/commit/db75463f2b42064fe6c5035f867efad706edebd5))
* **pulse:** show Pulse in the app menu instead of the rail by default ([#1910](https://github.com/k2b-dev/cloud/issues/1910)) ([7af9198](https://github.com/k2b-dev/cloud/commit/7af91988d04554f38e12bf782b06c89ca67aa0d1))
* **pulse:** wait for maintenance admission after cancellation ([#2010](https://github.com/k2b-dev/cloud/issues/2010)) ([72677f8](https://github.com/k2b-dev/cloud/commit/72677f84e5aad405ca0117be6251d64e66193ebc))
* **spaces:** settle the dayHours week on a whole pixel beside a tablet drawer ([#2018](https://github.com/k2b-dev/cloud/issues/2018)) ([562d401](https://github.com/k2b-dev/cloud/commit/562d40175135e1af43d360b300c3078fff54a92f)), closes [#1713](https://github.com/k2b-dev/cloud/issues/1713)
* **test:** Chat browser tests wait for view transitions and collect page errors with pageErrors() ([#2053](https://github.com/k2b-dev/cloud/issues/2053)) ([fd222d9](https://github.com/k2b-dev/cloud/commit/fd222d933117e9647258e87e370ea0a846566973))
* **test:** clone migrated databases for integration setup ([#2023](https://github.com/k2b-dev/cloud/issues/2023)) ([5e8c724](https://github.com/k2b-dev/cloud/commit/5e8c724c8983fb3018d2ebde2193cec6b48fe065))
* **test:** isolate delayed chat fixture reads ([#2014](https://github.com/k2b-dev/cloud/issues/2014)) ([bcf699d](https://github.com/k2b-dev/cloud/commit/bcf699de2b2b12e104c9a356c684bbfa3d6aae93))
* **test:** run every suite named by repeated --filter options ([#1891](https://github.com/k2b-dev/cloud/issues/1891)) ([3762200](https://github.com/k2b-dev/cloud/commit/376220047ce2de0901e9ecbb0ae80cdf4251306d))
* **ui:** let settled() await the view transition of a navigation ([#1976](https://github.com/k2b-dev/cloud/issues/1976)) ([4d1f14c](https://github.com/k2b-dev/cloud/commit/4d1f14c0e52767b7c4163cf27468a76d315e5e16))
* **ui:** preserve workspace stepping and Escape under tooltips ([#2009](https://github.com/k2b-dev/cloud/issues/2009)) ([7999596](https://github.com/k2b-dev/cloud/commit/79995969281e29095d2ca8ca547d103f10518ebf))
* **ui:** QR scanner offers to restart a camera picture that does not start and keeps its frame centred ([#2049](https://github.com/k2b-dev/cloud/issues/2049)) ([24c28f3](https://github.com/k2b-dev/cloud/commit/24c28f365e26e0e22432ab177c0f2494bef77968))
* **ui:** show the quiet column shadow at every workspace boundary ([#2002](https://github.com/k2b-dev/cloud/issues/2002)) ([dc57d5d](https://github.com/k2b-dev/cloud/commit/dc57d5d0f6980bc600e8dcc244d4d54f8c51258c))
* **ui:** sidebar rows keep long names readable next to hover actions ([#1925](https://github.com/k2b-dev/cloud/issues/1925)) ([3962a21](https://github.com/k2b-dev/cloud/commit/3962a2167c5fd850c7a28eb5a9bf454648159f78)), closes [#1972](https://github.com/k2b-dev/cloud/issues/1972)
* **ui:** the Cloud app's sidebar is white with a tinted selection, like the web's ([#1879](https://github.com/k2b-dev/cloud/issues/1879)) ([28d96d7](https://github.com/k2b-dev/cloud/commit/28d96d7a51bfc6047a4a9f16adf3acbf5e5e3c63)), closes [#1104](https://github.com/k2b-dev/cloud/issues/1104)
* **ui:** the sidebar label room test waits for the row's hover before it measures ([#2088](https://github.com/k2b-dev/cloud/issues/2088)) ([e52b1df](https://github.com/k2b-dev/cloud/commit/e52b1dfde1ab94f32c096d23b02ca2e9bdd39c74))


### Performance Improvements

* **mail:** reduce repeated work when switching mailboxes ([#1912](https://github.com/k2b-dev/cloud/issues/1912)) ([7687ae0](https://github.com/k2b-dev/cloud/commit/7687ae092febe14415f4804a205e66a7e4393b89))
* **mail:** switch mailboxes with less client and server work ([#1798](https://github.com/k2b-dev/cloud/issues/1798)) ([82cbba3](https://github.com/k2b-dev/cloud/commit/82cbba3aaba1353e4d1828a81ab130ece98f6c4e))
* **notebooks:** index and bound note lists, paths, search and exports for 20,000 pages ([#1896](https://github.com/k2b-dev/cloud/issues/1896)) ([a41de13](https://github.com/k2b-dev/cloud/commit/a41de13cfe510b4792ed92a06c924e0a82c2036c))
* **notebooks:** load Book's navigation a level at a time in the reading order ([#1900](https://github.com/k2b-dev/cloud/issues/1900)) ([d9ee91b](https://github.com/k2b-dev/cloud/commit/d9ee91b3c08ae745e1dc857fb9838d77a5e99de2))

## [0.50.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.49.0...cloud-v0.50.0) (2026-10-27)


### Features

* **accounts:** share exact directory entries with machine accounts ([#1832](https://github.com/k2b-dev/cloud/issues/1832)) ([e733ec2](https://github.com/k2b-dev/cloud/commit/e733ec27eec85c4c67745e1fb8b2f4a50d501848))
* **ai:** support models-only keys for machine accounts ([#1826](https://github.com/k2b-dev/cloud/issues/1826)) ([301b4c6](https://github.com/k2b-dev/cloud/commit/301b4c6534965e46b5ee47ae80601e69ea41f2df))
* **app-pwa:** pair devices and authorize customer visits ([#1862](https://github.com/k2b-dev/cloud/issues/1862)) ([4b68a01](https://github.com/k2b-dev/cloud/commit/4b68a012a8c3155c99ba3e35e11f945b1ddd636d))
* **apps:** declare access rules for every built-in application ([#1852](https://github.com/k2b-dev/cloud/issues/1852)) ([4cf7b8e](https://github.com/k2b-dev/cloud/commit/4cf7b8eca70615fccc6f10ccbd7e0f2782804ab0))
* **capabilities:** preserve caller authority in nested Queries ([#1940](https://github.com/k2b-dev/cloud/issues/1940)) ([a228d05](https://github.com/k2b-dev/cloud/commit/a228d05d15c2157c5cce75f555415799091d0995))
* **chat:** changes to Space items and notes show as quiet rows ([#1903](https://github.com/k2b-dev/cloud/issues/1903)) ([ee1c216](https://github.com/k2b-dev/cloud/commit/ee1c2164ad7aaaf36b3162215dbb7badc1dfbed5))
* **chat:** open a composer for a selected person ([#1937](https://github.com/k2b-dev/cloud/issues/1937)) ([d2d511a](https://github.com/k2b-dev/cloud/commit/d2d511a5a2cf8e35a98686dedd2b6f4e6a84d5cf))
* **chat:** threads with All threads, replies, and a thread column from 1800 px ([#1856](https://github.com/k2b-dev/cloud/issues/1856)) ([470f6b4](https://github.com/k2b-dev/cloud/commit/470f6b481af518e0e566a56a9a7a58ee73c3bb17))
* **cloud-login:** suggest pairing names and protect enrollment ([#1831](https://github.com/k2b-dev/cloud/issues/1831)) ([5322433](https://github.com/k2b-dev/cloud/commit/5322433f40bf3f5b7d3cb6acccb0daaaca3b494f))
* **cloud:** let apps offer calendars and show them all in one Spaces calendar ([#1955](https://github.com/k2b-dev/cloud/issues/1955)) ([00c8503](https://github.com/k2b-dev/cloud/commit/00c85034c22cce71a7cc84dcbc0de6bf1b492093))
* **cloud:** store and serve built avatars, robots for every agent ([#1853](https://github.com/k2b-dev/cloud/issues/1853)) ([190da4c](https://github.com/k2b-dev/cloud/commit/190da4c493743aaddedba2dd894c7c9867bd5aad))
* **cloud:** support independently installable application surfaces ([#1850](https://github.com/k2b-dev/cloud/issues/1850)) ([ea77ecc](https://github.com/k2b-dev/cloud/commit/ea77ecc43c8ac62416fadc32956920de2ca52045))
* **core:** reserve routing costs from distance estimates ([#1766](https://github.com/k2b-dev/cloud/issues/1766)) ([5087cdd](https://github.com/k2b-dev/cloud/commit/5087cdd8dcdee10ea06ac34a93a441591dda67f1))
* **filesv2:** record trash, version changes and permanent deletion ([#1836](https://github.com/k2b-dev/cloud/issues/1836)) ([8ad9c52](https://github.com/k2b-dev/cloud/commit/8ad9c52439e28276d266f65e7ffec1babb6f020e))
* **filesv2:** upgrade Filegate to 7.1.0 ([#1758](https://github.com/k2b-dev/cloud/issues/1758)) ([79b754f](https://github.com/k2b-dev/cloud/commit/79b754ffaba798379e93927ccea1880f1d0ac340))
* **notebooks:** draw the Links graph of a large notebook around the open page ([#1897](https://github.com/k2b-dev/cloud/issues/1897)) ([9bc0778](https://github.com/k2b-dev/cloud/commit/9bc07783f3d4952b5038cc33fdfde29b1af488b8))
* **notebooks:** page long query lists 20 at a time in Book and the editor ([#1895](https://github.com/k2b-dev/cloud/issues/1895)) ([ac28c06](https://github.com/k2b-dev/cloud/commit/ac28c06923f2ec4c2d7f119cabadd76cf0a0d4ba))
* **pulse:** keep SQL retention and rollup boundaries consistent ([#1708](https://github.com/k2b-dev/cloud/issues/1708)) ([422436f](https://github.com/k2b-dev/cloud/commit/422436f711c502ce68e664c5c44d1c00a9093806))
* **pwa:** the Cloud app restarts at its last place, keeps drafts and picks up new releases at a safe moment ([#1880](https://github.com/k2b-dev/cloud/issues/1880)) ([00e7630](https://github.com/k2b-dev/cloud/commit/00e7630b5c4791c7016bce7797c983a12f5ab6f7)), closes [#1104](https://github.com/k2b-dev/cloud/issues/1104)
* **pwa:** the Cloud app uses iPad and monitor widths, and Spaces opens a task beside the list ([#1802](https://github.com/k2b-dev/cloud/issues/1802)) ([c1026c1](https://github.com/k2b-dev/cloud/commit/c1026c1452a9cfef0545657d24be447b59e1d3e9)), closes [#1104](https://github.com/k2b-dev/cloud/issues/1104)


### Bug Fixes

* **accounts:** keep personal Linux groups out of membership views ([#1932](https://github.com/k2b-dev/cloud/issues/1932)) ([e620388](https://github.com/k2b-dev/cloud/commit/e620388686e60977c365657318d699628309c311)), closes [#1934](https://github.com/k2b-dev/cloud/issues/1934) [#1846](https://github.com/k2b-dev/cloud/issues/1846)
* **accounts:** name audit actors recorded without a login name ([#1806](https://github.com/k2b-dev/cloud/issues/1806)) ([3cc9f96](https://github.com/k2b-dev/cloud/commit/3cc9f966d384194f72351f08f82013a08de7740c))
* **accounts:** retire personal groups when their account is deleted ([19a6d61](https://github.com/k2b-dev/cloud/commit/19a6d612ddcdca2e0e0393ba8aa36b98392f1108))
* **ai:** record provider errors as fixed codes in runs and traces ([19a6d61](https://github.com/k2b-dev/cloud/commit/19a6d612ddcdca2e0e0393ba8aa36b98392f1108))
* **auth:** check the OAuth scope of every administrative change ([19a6d61](https://github.com/k2b-dev/cloud/commit/19a6d612ddcdca2e0e0393ba8aa36b98392f1108))
* **ci:** split integration tests into shards so each finishes within its budget ([#1938](https://github.com/k2b-dev/cloud/issues/1938)) ([9b5d96a](https://github.com/k2b-dev/cloud/commit/9b5d96adcb94d817931646bd2896c9834d37c20f))
* **ci:** use public origin for Grids smoke sockets ([#1684](https://github.com/k2b-dev/cloud/issues/1684)) ([87099e2](https://github.com/k2b-dev/cloud/commit/87099e2d5a0ff050fb9b57a1bca3930252a35792))
* **cld:** retain bundles used by other configurations ([#1728](https://github.com/k2b-dev/cloud/issues/1728)) ([11f3adb](https://github.com/k2b-dev/cloud/commit/11f3adb1bcce83aacdecc3bb3b69fed9ce794559))
* **mail:** AI workflows create drafts for review instead of sending ([e5aaad9](https://github.com/k2b-dev/cloud/commit/e5aaad98ff7332d78a09a7ea53d1383dba623c41))
* **mail:** preserve composer progress through slow sources and expired sign-in ([#1776](https://github.com/k2b-dev/cloud/issues/1776)) ([824030d](https://github.com/k2b-dev/cloud/commit/824030d4b3715be9e730e3a15f28cd117e55c9bc)), closes [#1587](https://github.com/k2b-dev/cloud/issues/1587) [#1563](https://github.com/k2b-dev/cloud/issues/1563) [#1565](https://github.com/k2b-dev/cloud/issues/1565)
* **mail:** reduce database round trips during first sync ([#1772](https://github.com/k2b-dev/cloud/issues/1772)) ([86adc61](https://github.com/k2b-dev/cloud/commit/86adc6115a24931657c037c2b9f210e3e88972a1)), closes [#1487](https://github.com/k2b-dev/cloud/issues/1487)
* **mail:** retry unconfirmed IMAP flags and source downloads ([#1770](https://github.com/k2b-dev/cloud/issues/1770)) ([4f935c9](https://github.com/k2b-dev/cloud/commit/4f935c99f867a2a55ac9f47bdbcf79e7e8bdd39b)), closes [#1360](https://github.com/k2b-dev/cloud/issues/1360) [#1359](https://github.com/k2b-dev/cloud/issues/1359)
* **notebooks:** keep the graph around a page within its bound for every tree shape ([#1914](https://github.com/k2b-dev/cloud/issues/1914)) ([6e03de1](https://github.com/k2b-dev/cloud/commit/6e03de188b2f76af5e79240f2cfafae5963ef503))
* **ssr:** a skipped view transition raises no unhandled error ([#1918](https://github.com/k2b-dev/cloud/issues/1918)) ([e21b7e6](https://github.com/k2b-dev/cloud/commit/e21b7e6d1e4d608f0185c08a4d1a79883854f576))
* **sync:** keep valid leases when a follower answers a stale read ([19a6d61](https://github.com/k2b-dev/cloud/commit/19a6d612ddcdca2e0e0393ba8aa36b98392f1108))
* **test:** include the personal group table in test schemas ([#1951](https://github.com/k2b-dev/cloud/issues/1951)) ([e538e0e](https://github.com/k2b-dev/cloud/commit/e538e0e00acf111899b5b9d7ec26947f25efc936))
* **test:** isolate route tests and correct integration fixtures ([#1924](https://github.com/k2b-dev/cloud/issues/1924)) ([9b688e7](https://github.com/k2b-dev/cloud/commit/9b688e75a40da547f09cc03d2fab474458aef692))
* **ui:** keep focus in text inputs after clearing ([#1936](https://github.com/k2b-dev/cloud/issues/1936)) ([2373758](https://github.com/k2b-dev/cloud/commit/237375836d270e86891d1b6734fd91c558cd338c))


### Performance Improvements

* **notebooks:** open notes from their saved text and connect collaboration on the first edit ([#1898](https://github.com/k2b-dev/cloud/issues/1898)) ([40ca359](https://github.com/k2b-dev/cloud/commit/40ca35988d43e45062216263afce8299a62872f1))

## [0.49.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.48.0...cloud-v0.49.0) (2026-10-23)


### ⚠ BREAKING CHANGES

* **cloud:** Remove `geoService` (and `geo`, `services.geo`, legacy `GeoPlace`/`GeoService` exports); use `geoClient` or Core address capabilities with current request credentials. Remove `weather.geo_url`; configure Core's secret `geo.api_key` and budgets for its fixed Geoapify EU endpoint. Remove `GEO_ALLOWED_TARGETS`; Core's fixed provider endpoint replaces the legacy configurable target path, so no replacement allowlist is needed. Remove `weather.city.search`; use Core `address.autocomplete` with `type: "city"` and `countryCode: "DE"`, then Weather by coordinates. Remove the legacy geo container. City endpoints require authentication and consume the caller's Core geo budget; coordinate forecasts remain anonymous. The public display uses station names without paid reverse geocoding. See the operations replacement table and migration guide. This breaking scope was explicitly approved.
* **mail:** `mail.draft.send` and the Mail send command require `expectedContentHash`. Read `draft.send.review` under the same actor and pass its `contentHash` with the current draft revision. Update external send clients with Mail. A confirmed content conflict requires a new review, approval and idempotency key; an unknown network outcome retains the existing outcome/retry identity.
* **pulse:** Pulse now needs a ClickHouse data store that the operator provides and connects under Administration -> Pulse. This update deletes all existing Pulse data: bases, members, sources, tokens, measurements, dashboards and saved queries. The query and dashboard languages, the explorer and public dashboards are gone; SQL and new dashboards follow in the next releases. PULSE_SCRAPE_ALLOWED_TARGETS is removed; Cloud admins allow internal scrape targets per base under Administration -> Pulse -> Interne Ziele.

### Features

* **access:** people, groups and agents show their names instead of UUIDs in access dialogs, admin views and the CLI ([#1643](https://github.com/k2b-dev/cloud/issues/1643)) ([e364e33](https://github.com/k2b-dev/cloud/commit/e364e33119b492e84fed0bcc373e2ff70b0844af))
* **cloud:** bound outbound requests through completion ([#1734](https://github.com/k2b-dev/cloud/issues/1734)) ([6659360](https://github.com/k2b-dev/cloud/commit/6659360cc8bf09e3a18228d2606410630ea8dbd6))
* **cloud:** enforce declarative application access ([#1726](https://github.com/k2b-dev/cloud/issues/1726)) ([3c4ee4d](https://github.com/k2b-dev/cloud/commit/3c4ee4d529428721ccc879a1b5381153aa2cf77e))
* **cloud:** give capability queries one 45-second deadline ([#1654](https://github.com/k2b-dev/cloud/issues/1654)) ([186ec67](https://github.com/k2b-dev/cloud/commit/186ec67989170e84dbd8384fc66d4ac6b46eb93a))
* **cloud:** keep the shell and panel during in-app page changes ([#1653](https://github.com/k2b-dev/cloud/issues/1653)) ([7dc9247](https://github.com/k2b-dev/cloud/commit/7dc92472f4eada6534a6a55c4e9bef3d0e90168d))
* **cloud:** offer Chat and Assistant in the universal panel ([#1693](https://github.com/k2b-dev/cloud/issues/1693)) ([3763710](https://github.com/k2b-dev/cloud/commit/37637105f57d56808ddb1b83766882848bbf2070)), closes [#1692](https://github.com/k2b-dev/cloud/issues/1692)
* **cloud:** open apps from global search ([#1673](https://github.com/k2b-dev/cloud/issues/1673)) ([c520e4e](https://github.com/k2b-dev/cloud/commit/c520e4effbda51ef64c2e16a551a037628f4a8df))
* **cloud:** share IPv6 request budgets by network ([#1727](https://github.com/k2b-dev/cloud/issues/1727)) ([1fc710f](https://github.com/k2b-dev/cloud/commit/1fc710f42df536c37513e8b5d9ac0f13f42da47a))
* **cloud:** share text snapshots and reconciliation ([#1651](https://github.com/k2b-dev/cloud/issues/1651)) ([2215b05](https://github.com/k2b-dev/cloud/commit/2215b053358dc924b9c2d359854f7820003c89f1))
* **cloud:** use Core address autocomplete for weather locations ([#1702](https://github.com/k2b-dev/cloud/issues/1702)) ([2a802b1](https://github.com/k2b-dev/cloud/commit/2a802b1529d5f380cd1b2f3d5efae7dab2156d02))
* **core:** find addresses and places through Geoapify EU within an operator budget ([#1647](https://github.com/k2b-dev/cloud/issues/1647)) ([9bf71f9](https://github.com/k2b-dev/cloud/commit/9bf71f92eefb22536c27ccaf0de98d0216547d5a))
* **core:** provide budgeted maps and editable routes through Geoapify EU ([#1703](https://github.com/k2b-dev/cloud/issues/1703)) ([90f996d](https://github.com/k2b-dev/cloud/commit/90f996d801fa654f14e0189d7639a30555b68aeb))
* **filesv2:** record every upload and document save ([#1711](https://github.com/k2b-dev/cloud/issues/1711)) ([2714c3c](https://github.com/k2b-dev/cloud/commit/2714c3cee601854242a839cc12bba934cb571bff))
* **filesv2:** record folder creation in a per-item history that no write can bypass ([#1645](https://github.com/k2b-dev/cloud/issues/1645)) ([0952f76](https://github.com/k2b-dev/cloud/commit/0952f76784605f393dcc8c8cadd8718229a990ab))
* **filesv2:** record renames, moves and copies ([#1697](https://github.com/k2b-dev/cloud/issues/1697)) ([6604726](https://github.com/k2b-dev/cloud/commit/6604726584d7f83c1929bd57a754d72fc0dc377e))
* **mail:** allow audited reads of approved application mail content ([#1674](https://github.com/k2b-dev/cloud/issues/1674)) ([262ebcd](https://github.com/k2b-dev/cloud/commit/262ebcdb6ccdc204383cc212ac80428cfd778fce))
* **mail:** bind sending to complete reviewed content ([#1686](https://github.com/k2b-dev/cloud/issues/1686)) ([7369248](https://github.com/k2b-dev/cloud/commit/73692489356a889a73bbbec42f48dc066e1364bf))
* **mail:** keep search, filters and reader actions in the workspace head ([#1665](https://github.com/k2b-dev/cloud/issues/1665)) ([c4956a5](https://github.com/k2b-dev/cloud/commit/c4956a5096fc3fd6d7016dd3f4359dd219d7232e))
* **mail:** retain the workspace when switching mailbox contexts ([#1659](https://github.com/k2b-dev/cloud/issues/1659)) ([660704b](https://github.com/k2b-dev/cloud/commit/660704b93f17f8c242704d461ea65f1577052b20))
* **notebooks:** print external HTTPS images in PDFs ([#1648](https://github.com/k2b-dev/cloud/issues/1648)) ([a6d5966](https://github.com/k2b-dev/cloud/commit/a6d5966f4b030407af8c3e49085795f9a751b4e5))
* **pulse:** ask Pulse in SQL from the console, the CLI and the Assistant ([#1662](https://github.com/k2b-dev/cloud/issues/1662)) ([a74c42c](https://github.com/k2b-dev/cloud/commit/a74c42cc0cb09acc9bf828aba8f99f4cc8278d6d))
* **pulse:** bound alert checks independently of questions ([#1704](https://github.com/k2b-dev/cloud/issues/1704)) ([44976de](https://github.com/k2b-dev/cloud/commit/44976deaf6b2d113cd805ce30c8f28b417d73a32)), closes [#1698](https://github.com/k2b-dev/cloud/issues/1698)
* **pulse:** give every Pulse base its own ClickHouse database, read access, limits, retention and internal targets ([#1535](https://github.com/k2b-dev/cloud/issues/1535)) ([9734d0c](https://github.com/k2b-dev/cloud/commit/9734d0c96525f0a7e0bbb25899d06402ec96ed97))
* **pulse:** let agents analyze backend website traffic ([#1707](https://github.com/k2b-dev/cloud/issues/1707)) ([d37b2c6](https://github.com/k2b-dev/cloud/commit/d37b2c6b9df591901c84709d1a0d88c322a60701))
* **pulse:** serialize maintenance and deliver base health notices ([#1712](https://github.com/k2b-dev/cloud/issues/1712)) ([ca11415](https://github.com/k2b-dev/cloud/commit/ca114152974fe7a4220176a9b74e2d6b7e413131))
* **pulse:** show what needs attention in a base and alert its admins through Cloud ([#1669](https://github.com/k2b-dev/cloud/issues/1669)) ([d81ee2a](https://github.com/k2b-dev/cloud/commit/d81ee2a08628e0014e809b928a2c197f4dd6ae48)), closes [#1309](https://github.com/k2b-dev/cloud/issues/1309)
* **pulse:** store Pulse measurements in ClickHouse and drop all old Pulse data ([#1583](https://github.com/k2b-dev/cloud/issues/1583)) ([4693604](https://github.com/k2b-dev/cloud/commit/469360445d2cad6c440402dcda865cf50940dae2))
* **runtime:** drain requests before dependencies and share service budgets ([#1736](https://github.com/k2b-dev/cloud/issues/1736)) ([9f66052](https://github.com/k2b-dev/cloud/commit/9f66052b46f8265772ad18b80f958c74585193d5)), closes [#1748](https://github.com/k2b-dev/cloud/issues/1748)
* **settings:** preserve unreadable values in administrative editors ([#1738](https://github.com/k2b-dev/cloud/issues/1738)) ([5231c2f](https://github.com/k2b-dev/cloud/commit/5231c2f8b8c2991013b5dbc28888d0d86d3be1ef))
* **ui:** explain rich selections with optional previews ([#1655](https://github.com/k2b-dev/cloud/issues/1655)) ([4b03a10](https://github.com/k2b-dev/cloud/commit/4b03a1040eba27660dabf23c673cfc6ec2551d8a))
* **ui:** keep workspace controls reachable across layouts ([#1661](https://github.com/k2b-dev/cloud/issues/1661)) ([9a53dff](https://github.com/k2b-dev/cloud/commit/9a53dff2d06dd60749e15b08dc5056570652b0ca))


### Bug Fixes

* **assistant:** check project access for every capability call ([ec70b57](https://github.com/k2b-dev/cloud/commit/ec70b578c094546d2cc4e3f039296693015a149d))
* **chat:** follow input mode for member actions ([#1699](https://github.com/k2b-dev/cloud/issues/1699)) ([8412d4b](https://github.com/k2b-dev/cloud/commit/8412d4b109997de190b307f336ad07a7b804e4ce))
* **chat:** make chat creation retries idempotent ([#1681](https://github.com/k2b-dev/cloud/issues/1681)) ([f0a6bdc](https://github.com/k2b-dev/cloud/commit/f0a6bdc149c563ab34ebd5e1b2fa0065f36c76c8))
* **chat:** preserve invalid message drafts ([#1675](https://github.com/k2b-dev/cloud/issues/1675)) ([ed719e7](https://github.com/k2b-dev/cloud/commit/ed719e76b9f03dde6d26d3217ef69457265300a7))
* **ci:** build UI before nightly dependency checks ([#1678](https://github.com/k2b-dev/cloud/issues/1678)) ([30cb2d6](https://github.com/k2b-dev/cloud/commit/30cb2d6d03e66841f7b3462dd2bef27e7a635751))
* **ci:** prevent transient download and calendar-dependent test failures ([#1696](https://github.com/k2b-dev/cloud/issues/1696)) ([2bd4750](https://github.com/k2b-dev/cloud/commit/2bd4750a6143516a9122768954a3c405297d4413))
* **ci:** retain failed nightly Grids certification reports ([#1679](https://github.com/k2b-dev/cloud/issues/1679)) ([d9158c5](https://github.com/k2b-dev/cloud/commit/d9158c5ba0ceb8250e490760c6ca37b3a1757594))
* **cloud:** allow safe additive capability input unions ([#1666](https://github.com/k2b-dev/cloud/issues/1666)) ([70075ae](https://github.com/k2b-dev/cloud/commit/70075aed9e4d01f31b8b4eb71a21edc146a2c32b))
* **cloud:** keep settings validation work linear ([#1730](https://github.com/k2b-dev/cloud/issues/1730)) ([180856b](https://github.com/k2b-dev/cloud/commit/180856bcd7c6478e244469cbe90e52129b4cbd0b))
* **cloud:** release unread badge error responses ([#1660](https://github.com/k2b-dev/cloud/issues/1660)) ([56ca88f](https://github.com/k2b-dev/cloud/commit/56ca88f957f75e3597bc8efef1c317eebb0f3b35))
* **contacts:** keep editing feedback with its action ([#1649](https://github.com/k2b-dev/cloud/issues/1649)) ([394dfb4](https://github.com/k2b-dev/cloud/commit/394dfb48a590f47c10d9c1335a96a9108f94f1fc))
* **deps:** remove vulnerable runtime and build dependency copies ([#1682](https://github.com/k2b-dev/cloud/issues/1682)) ([fba8cb9](https://github.com/k2b-dev/cloud/commit/fba8cb99b44b4684f74ff00a91e6e61237e17c9c))
* **mail:** keep principal IDs out of assignee labels ([#1656](https://github.com/k2b-dev/cloud/issues/1656)) ([24dc3f9](https://github.com/k2b-dev/cloud/commit/24dc3f9a1f28e16f99fea20e2cf3a095a138a246))
* **mail:** preserve table rows and columns in text alternatives ([#1773](https://github.com/k2b-dev/cloud/issues/1773)) ([e01e4e0](https://github.com/k2b-dev/cloud/commit/e01e4e06178131a6d78d923d13a75e02679e625b)), closes [#1607](https://github.com/k2b-dev/cloud/issues/1607)
* **mail:** reconcile conversation rows beyond the detail page ([#1710](https://github.com/k2b-dev/cloud/issues/1710)) ([cfee488](https://github.com/k2b-dev/cloud/commit/cfee488a4b1b376ccb253fa474de3b8f3dfe9301)), closes [#1748](https://github.com/k2b-dev/cloud/issues/1748)
* **mail:** reject stale performance ranking references ([#1709](https://github.com/k2b-dev/cloud/issues/1709)) ([fc200d4](https://github.com/k2b-dev/cloud/commit/fc200d4a927fcadf7d6a300bff92e6e211aeec89)), closes [#1748](https://github.com/k2b-dev/cloud/issues/1748)
* **mail:** retain script transfers at fractional window boundaries ([#1694](https://github.com/k2b-dev/cloud/issues/1694)) ([906abd8](https://github.com/k2b-dev/cloud/commit/906abd82819f814503b2152442946ad61720ef77))
* **mail:** run only infrastructure suites in integration jobs ([#1667](https://github.com/k2b-dev/cloud/issues/1667)) ([5de3500](https://github.com/k2b-dev/cloud/commit/5de35006c230ac9d0621a4bb862e7c0679e81bf3))
* **mail:** select the smoke conversation by identity ([#1680](https://github.com/k2b-dev/cloud/issues/1680)) ([fba936f](https://github.com/k2b-dev/cloud/commit/fba936fbd10789cb867500b972cf88df75b9a93a))
* **notebooks:** open PDF links at the public Cloud origin ([#1658](https://github.com/k2b-dev/cloud/issues/1658)) ([57fcb1b](https://github.com/k2b-dev/cloud/commit/57fcb1b5afbdace9023634276431d39860a6fa63))
* **notebooks:** size the AI edit action like the view control ([#1700](https://github.com/k2b-dev/cloud/issues/1700)) ([e123893](https://github.com/k2b-dev/cloud/commit/e12389323e9315ac911964c1431b586b52443757))
* **notifications:** retry registration for Bun schema errors ([#1683](https://github.com/k2b-dev/cloud/issues/1683)) ([2983a42](https://github.com/k2b-dev/cloud/commit/2983a42c1a544bdb840765954f4ef1fca7d50e57))
* **pulse:** group settings under app administration ([#1685](https://github.com/k2b-dev/cloud/issues/1685)) ([b5a9c15](https://github.com/k2b-dev/cloud/commit/b5a9c15aab7ea16ba897228345a0826e88db9154))
* **pulse:** serve the Pulse stylesheet through the gateway ([#1782](https://github.com/k2b-dev/cloud/issues/1782)) ([f9de239](https://github.com/k2b-dev/cloud/commit/f9de2390f4b0ad149feaec3c8da77892b56a3834))
* **ssr:** pass spread island props to the browser ([#1781](https://github.com/k2b-dev/cloud/issues/1781)) ([9c0cc00](https://github.com/k2b-dev/cloud/commit/9c0cc00ec7a50f1790ee851300596b92a66c385c))
* **ui:** await phone picker readiness before accessibility audits ([#1668](https://github.com/k2b-dev/cloud/issues/1668)) ([3fe4f84](https://github.com/k2b-dev/cloud/commit/3fe4f84c1a41dbb74d9702f1c3d34cc5b36ee8ee))
* **ui:** guard formatted chart values when copying ([#1729](https://github.com/k2b-dev/cloud/issues/1729)) ([ec5a399](https://github.com/k2b-dev/cloud/commit/ec5a399faaf3aa14dff38702661065b38379bd90))
* **ui:** keep phone workspace heads with their list pane ([#1663](https://github.com/k2b-dev/cloud/issues/1663)) ([9ac019e](https://github.com/k2b-dev/cloud/commit/9ac019e917a515e356102a01e7bf9753193d4cc6))
* **ui:** refine workspace Details presentation and focus ([#1672](https://github.com/k2b-dev/cloud/issues/1672)) ([ceec88c](https://github.com/k2b-dev/cloud/commit/ceec88c68d11cf861614ee7a71e4c532bcb3f631))
* **ui:** round card corners on Core Administration and every app when the sidebar is hidden ([#1644](https://github.com/k2b-dev/cloud/issues/1644)) ([e44abea](https://github.com/k2b-dev/cloud/commit/e44abeaf066dfa4404aaa56f3a6e7dbaf68ce36c))
* **ui:** settle theme transitions before RichSelect contrast audits ([#1664](https://github.com/k2b-dev/cloud/issues/1664)) ([658b226](https://github.com/k2b-dev/cloud/commit/658b226b0db4a0e8bdc29e9452f600fc2827d99f))
* **ui:** show a consistent resize shadow on every resizable edge ([#1652](https://github.com/k2b-dev/cloud/issues/1652)) ([8f99273](https://github.com/k2b-dev/cloud/commit/8f9927348d0466d5e09088c5fb93498c966aa8a4))

## [0.48.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.47.0...cloud-v0.48.0) (2026-10-20)


### ⚠ BREAKING CHANGES

* **cloud:** The Help panel reader `LayoutHelpPanel` and its `LayoutHelpPanelProps` now come from `@k2b/cloud/ssr` and render in a server page, not inside an island. `@k2b/cloud/ssr/islands` no longer exports `Layout.HelpPanel`, `LayoutHelpPanel` or `LayoutHelpPanelProps`, and there is no alias. Applications that get Help in the panel through the automatic registration need no change.

### Features

* **assistant:** show 'Wartet auf dich' above the composer and a dot on chats with an open question ([#1579](https://github.com/k2b-dev/cloud/issues/1579)) ([b16523b](https://github.com/k2b-dev/cloud/commit/b16523b8877df50c6dc5a8eda22ad7a1072c6d30))
* **cloud:** Help in the panel draws its start and articles on the server and loads only small islands ([#1639](https://github.com/k2b-dev/cloud/issues/1639)) ([01d11e6](https://github.com/k2b-dev/cloud/commit/01d11e6f9cabfac64b5fa2e988e117574df3b209))
* **cloud:** keep an app routed while one of its replicas stops ([#1631](https://github.com/k2b-dev/cloud/issues/1631)) ([b4bae47](https://github.com/k2b-dev/cloud/commit/b4bae47c5bd029a0536452b2941f37ce03c88caf))
* **cloud:** run an app's startup setup on one replica at a time ([#1620](https://github.com/k2b-dev/cloud/issues/1620)) ([a5ffac9](https://github.com/k2b-dev/cloud/commit/a5ffac96e9aeb3b25d9e5f680a7f34c066f32262))
* **cloud:** word Assistant questions the same way in cld, notifications, Cloud Login and for Cloud tools ([#1612](https://github.com/k2b-dev/cloud/issues/1612)) ([3d4a857](https://github.com/k2b-dev/cloud/commit/3d4a8578462248edaf8ef85686ef5bf26a4a3fe2))
* **core:** end other sign-ins when a person changes their password ([4375a88](https://github.com/k2b-dev/cloud/commit/4375a883cd927c9017bd36fa2d9cddc2defbdcd7))
* **mail:** a calm reader on wide windows, three-line rows, and reader actions that move into '…' when space is tight ([#1635](https://github.com/k2b-dev/cloud/issues/1635)) ([31d81f0](https://github.com/k2b-dev/cloud/commit/31d81f0791dfccdcfa6a236544428ab0c8075491)), closes [#1545](https://github.com/k2b-dev/cloud/issues/1545) [#1467](https://github.com/k2b-dev/cloud/issues/1467)
* **ssr:** give history one owner, so Back and Forward swap between server pages and islands keep their own entries ([#1616](https://github.com/k2b-dev/cloud/issues/1616)) ([50192a8](https://github.com/k2b-dev/cloud/commit/50192a883d417c6136659de59e86cf9f320719cf))
* **ssr:** let islands veto a page swap, and roll Back and Forward back when they do ([#1628](https://github.com/k2b-dev/cloud/issues/1628)) ([fc6520f](https://github.com/k2b-dev/cloud/commit/fc6520fa955a3b184f3191f8434f1d9225fa899a))
* **ui:** a flat Cloud map style in light and dark, built from the @k2b/ui tokens, with self-served label glyphs ([#1630](https://github.com/k2b-dev/cloud/issues/1630)) ([9c8ae1f](https://github.com/k2b-dev/cloud/commit/9c8ae1f9e49d604122a5945f1a131308dbeda4e6))
* **ui:** MapView shows numbered places, routes and areas on a flat map that loads only when visible ([#1611](https://github.com/k2b-dev/cloud/issues/1611)) ([12367d7](https://github.com/k2b-dev/cloud/commit/12367d7a10e66e7c4fe21f3d881a4b179d01a3c0))


### Bug Fixes

* **assistant:** `cld assistant code check` works with the chat's short id ([#1638](https://github.com/k2b-dev/cloud/issues/1638)) ([479b481](https://github.com/k2b-dev/cloud/commit/479b481a3b50a13cabf36848b4b093a117ddde5f))
* **cloud:** a Help article named in the address travels once in the page props ([#1606](https://github.com/k2b-dev/cloud/issues/1606)) ([9db1ad1](https://github.com/k2b-dev/cloud/commit/9db1ad12aedd543962151e678e5e74a0199dbf87))
* **cloud:** a mail draft question no longer says the mail is sent ([#1640](https://github.com/k2b-dev/cloud/issues/1640)) ([0266608](https://github.com/k2b-dev/cloud/commit/02666083b4e371ab147559ebe918e4f33ccc0473))
* **cloud:** keep a question valid for every mail recipient name ([#1636](https://github.com/k2b-dev/cloud/issues/1636)) ([843caa1](https://github.com/k2b-dev/cloud/commit/843caa15f1381608213c0cf0832eff9dec5e3b71))
* **cloud:** PDF tables keep short columns such as 'Nr.' on one line in every template ([#1627](https://github.com/k2b-dev/cloud/issues/1627)) ([9795e33](https://github.com/k2b-dev/cloud/commit/9795e33177c2cd10ab041e430f8c24048c4f6a6e))
* **mail:** table columns in mail keep short values such as numbers on one line ([#1608](https://github.com/k2b-dev/cloud/issues/1608)) ([8f5a2a2](https://github.com/k2b-dev/cloud/commit/8f5a2a27f4601fb1b613ae0713b5fef19ba7c4cd))

## [0.47.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.46.0...cloud-v0.47.0) (2026-10-20)


### ⚠ BREAKING CHANGES

* **cloud:** OAuth access tokens, API keys and Cloud app sessions can no longer create API keys or passkeys, and cld account api-keys create now sends you to the browser. A new OAuth sign-in that stays signed in (cld login, MCP clients and other apps asking for offline access) needs a browser sign-in from the last 10 minutes or an approval in Cloud Login, and cld login shows a consent page in the browser.

### Features

* **ai:** check the app's review before a routine changes anything ([#1507](https://github.com/k2b-dev/cloud/issues/1507)) ([6cdf19c](https://github.com/k2b-dev/cloud/commit/6cdf19c77da7ce81c74cdd77a462bdfcb7a891c9))
* **assistant:** show recently sent references first in the slash menu ([#1531](https://github.com/k2b-dev/cloud/issues/1531)) ([5082c87](https://github.com/k2b-dev/cloud/commit/5082c870415bb020e3d7db161aa342dcda119c28))
* chosen views, ranges and filters use tabs, segments and chips instead of filled primary buttons ([#1578](https://github.com/k2b-dev/cloud/issues/1578)) ([55490a1](https://github.com/k2b-dev/cloud/commit/55490a149441e533ee285462d75936e8620036cb))
* **cloud-login:** show who asks before approving ([#1517](https://github.com/k2b-dev/cloud/issues/1517)) ([b1d9883](https://github.com/k2b-dev/cloud/commit/b1d9883263323ccccea721ada68a96b162e250ba))
* **cloud:** create lasting access only from a confirmed browser sign-in ([7513c61](https://github.com/k2b-dev/cloud/commit/7513c61b7e7216782d16f26f4dcf70ca873bbf88))
* **cloud:** describe sign-in requests by browser and approximate place ([#1425](https://github.com/k2b-dev/cloud/issues/1425)) ([6c4457d](https://github.com/k2b-dev/cloud/commit/6c4457de03c375c22d6ed8299b233466e5a23398))
* **cloud:** let an Action describe each call as a sentence with typed slots ([#1524](https://github.com/k2b-dev/cloud/issues/1524)) ([bd93dd4](https://github.com/k2b-dev/cloud/commit/bd93dd412b3f122bc0d6f39a205f38eca2ad66b0))
* **cloud:** live subscriptions report whether they are caught up ([#1514](https://github.com/k2b-dev/cloud/issues/1514)) ([8dd2faf](https://github.com/k2b-dev/cloud/commit/8dd2fafacc89a1ca85f3eed442f90e981591f3a2))
* **cloud:** open app commands from the slash menu and return to the chat ([#1521](https://github.com/k2b-dev/cloud/issues/1521)) ([397bda5](https://github.com/k2b-dev/cloud/commit/397bda59590ee28289cdbb1e59827f2e6bf38da5))
* **cloud:** panels know the page's place through getContext() and onContextChange(), with consent per app ([#1471](https://github.com/k2b-dev/cloud/issues/1471)) ([2a225ea](https://github.com/k2b-dev/cloud/commit/2a225ea00b3e0d767dcb26fb15b34483054ecef6))
* **cloud:** remember browsers that signed in ([#1483](https://github.com/k2b-dev/cloud/issues/1483)) ([fb5dcc2](https://github.com/k2b-dev/cloud/commit/fb5dcc2bb6e111e09b1dd69f5a2241414431460a))
* **cloud:** send sign-in context to Cloud Login ([#1504](https://github.com/k2b-dev/cloud/issues/1504)) ([72e9f5e](https://github.com/k2b-dev/cloud/commit/72e9f5e2babb060bdc4002ac197be8fc4ade0a86))
* **cloud:** shared text documents with one log, fresh reads and authored server writes; Notebooks uses them ([#1576](https://github.com/k2b-dev/cloud/issues/1576)) ([ef08117](https://github.com/k2b-dev/cloud/commit/ef0811751fc58410dc563e9c5bbf14f19ec05498))
* **cloud:** show Assistant questions as one sentence with the thing itself ([#1556](https://github.com/k2b-dev/cloud/issues/1556)) ([a1d1389](https://github.com/k2b-dev/cloud/commit/a1d13895389a010514bd757a917edb30c0e94375))
* **cloud:** the platform's own panels list the page's keyboard shortcuts ([#1546](https://github.com/k2b-dev/cloud/issues/1546)) ([fd121b7](https://github.com/k2b-dev/cloud/commit/fd121b7d6c221f18e13283f565b4d8c2abd657c5))
* **cloud:** version stylesheets by content so restarts and app switches reuse cached CSS ([#1551](https://github.com/k2b-dev/cloud/issues/1551)) ([b842c03](https://github.com/k2b-dev/cloud/commit/b842c033b669c83a2fe534afd0d65af89971979a))
* **core:** let administrators upload their own sign-in location databases ([#1474](https://github.com/k2b-dev/cloud/issues/1474)) ([baf7aef](https://github.com/k2b-dev/cloud/commit/baf7aefe2580a8ef1614c1e3970a71545a2f1f59))
* **core:** notify after a sign-in from a new browser ([#1529](https://github.com/k2b-dev/cloud/issues/1529)) ([b516afa](https://github.com/k2b-dev/cloud/commit/b516afa1ac164d0b9f61b844f49912246f1e3b65))
* **core:** open Help as the first panel beside the app, starting with tasks ([#1582](https://github.com/k2b-dev/cloud/issues/1582)) ([3939b53](https://github.com/k2b-dev/cloud/commit/3939b533fe5b310fb9ecfc543b4d4f2a362967dc))
* **gateway:** compress dynamic responses, except where text from other people sits next to private content ([#1503](https://github.com/k2b-dev/cloud/issues/1503)) ([590187c](https://github.com/k2b-dev/cloud/commit/590187cb447b9d5eafdb64d7e723a5befd1f2cab))
* **mail:** --- on its own line becomes a divider in the preview and the sent mail ([#1599](https://github.com/k2b-dev/cloud/issues/1599)) ([e69652d](https://github.com/k2b-dev/cloud/commit/e69652d8461f456775a6693aa918f0a6b3ab7371))
* **mail:** extra blank lines in Markdown add visible space in the sent mail ([#1595](https://github.com/k2b-dev/cloud/issues/1595)) ([aeb556b](https://github.com/k2b-dev/cloud/commit/aeb556b93465765d74d5f34714a928bbe45d1b6f))
* **mail:** manage the mailbox logo in settings and see it in the composer ([#1478](https://github.com/k2b-dev/cloud/issues/1478)) ([c2d67af](https://github.com/k2b-dev/cloud/commit/c2d67af0242bb960b53987edcf90371f34d9b930))
* **mail:** one sidebar with Focus and the mailboxes, views as tabs in the head, and tags as a chip ([#1598](https://github.com/k2b-dev/cloud/issues/1598)) ([dc4b504](https://github.com/k2b-dev/cloud/commit/dc4b5044b3c19f45e51d574b4f11543a3c4cfb8f))
* **mail:** suggest addresses the mailbox knows in To/Cc/Bcc, and hide contacts calmly without a Contacts app ([#1588](https://github.com/k2b-dev/cloud/issues/1588)) ([d1e0bce](https://github.com/k2b-dev/cloud/commit/d1e0bce8a2eafc7a05453d951414dccb85cee247))
* **pulse:** connect Pulse to a ClickHouse data store in Administration ([#1442](https://github.com/k2b-dev/cloud/issues/1442)) ([13f8e65](https://github.com/k2b-dev/cloud/commit/13f8e65e5733ffd25e196384424f40420c8c9d56))
* **spaces:** spaces on the left, views as tabs in the head, and Kanban cards as calm objects on one white surface ([#1527](https://github.com/k2b-dev/cloud/issues/1527)) ([cc19239](https://github.com/k2b-dev/cloud/commit/cc19239b0203dafb0daea5b4ee4450b7b7270bed))
* **spaces:** task deadlines are all-day by default, a time is optional ([#1432](https://github.com/k2b-dev/cloud/issues/1432)) ([a4db766](https://github.com/k2b-dev/cloud/commit/a4db766d53e7b6439ebe57582e14abbf43216c95))
* **ssr:** let nav swap a server-rendered page into the content column, newest navigation wins, any failure loads the document ([#1589](https://github.com/k2b-dev/cloud/issues/1589)) ([353e3fa](https://github.com/k2b-dev/cloud/commit/353e3fa069b2e16825ccd5e4a3ac8a0c7db5260a))
* **ssr:** mount islands in inserted content, and on removal dispose them and close open dialogs ([#1570](https://github.com/k2b-dev/cloud/issues/1570)) ([1c176dd](https://github.com/k2b-dev/cloud/commit/1c176dd731b4854629e5bd39bf7737f32c04e8fe)), closes [#1560](https://github.com/k2b-dev/cloud/issues/1560)
* **ui:** a minimal table, empty and error states without a box, and a one-time hint for moved paths ([#1508](https://github.com/k2b-dev/cloud/issues/1508)) ([c757e0d](https://github.com/k2b-dev/cloud/commit/c757e0d3c32e576eb9f3da8d9aa4ae07a7a0411d))
* **ui:** app and shell chrome follow the app host beside the panel, and watchAppHostWidth for scripts ([#1482](https://github.com/k2b-dev/cloud/issues/1482)) ([8208c75](https://github.com/k2b-dev/cloud/commit/8208c759021307bf6e202d9460985e6c35c98582))
* **ui:** calendars shade the weekend, and one click picks a one-day range ([#1479](https://github.com/k2b-dev/cloud/issues/1479)) ([766c757](https://github.com/k2b-dev/cloud/commit/766c757e6a14f88b07f84f38d8d089dc0bb4ca06))
* **ui:** darker secondary text and the C Kontrast type scale ([#1415](https://github.com/k2b-dev/cloud/issues/1415)) ([0e14415](https://github.com/k2b-dev/cloud/commit/0e14415e10d8f0d1051ff8702b9e4b57aefbb5ea))
* **ui:** navigation labels that do not fit fade out instead of ending in an ellipsis ([#1480](https://github.com/k2b-dev/cloud/issues/1480)) ([7b0b36b](https://github.com/k2b-dev/cloud/commit/7b0b36b958d289f5592579d0ca070e3a0ba08b53))
* **ui:** one white workspace surface, and a detail that keeps Main's minimum and waits behind Details ([#1468](https://github.com/k2b-dev/cloud/issues/1468)) ([e497a3d](https://github.com/k2b-dev/cloud/commit/e497a3d0c72e6613ece7904aedd35609d7a1ec8b))
* **ui:** open the slash list from + with a search field ([#1540](https://github.com/k2b-dev/cloud/issues/1540)) ([5fe13bf](https://github.com/k2b-dev/cloud/commit/5fe13bf02000c44f92d685650b986c731a6e37e6))
* **ui:** selected rows and navigation carry the app color ([#1429](https://github.com/k2b-dev/cloud/issues/1429)) ([6bcb69c](https://github.com/k2b-dev/cloud/commit/6bcb69c5069116e46a1442ee8c7ea5e528e5ee86))
* **ui:** step rows open at their count, and question cards follow the chat's width ([#1532](https://github.com/k2b-dev/cloud/issues/1532)) ([747a852](https://github.com/k2b-dev/cloud/commit/747a8520946eb76d59c13967df5dfc7617a77393))
* **ui:** views as tabs and filters as chips in one head row that wraps by the workspace's width, with the platform rule 'objects left, views in the head' ([#1493](https://github.com/k2b-dev/cloud/issues/1493)) ([24f6273](https://github.com/k2b-dev/cloud/commit/24f627300b4edda049db22fb300740d762344966))


### Bug Fixes

* **ai:** tell background runs that Code Mode is available ([#1366](https://github.com/k2b-dev/cloud/issues/1366)) ([db393e4](https://github.com/k2b-dev/cloud/commit/db393e4672c17e2409446799aab96bff16d110c8))
* app icons in Grids, Notebooks, Tools and Mail sit in the shared soft chip ([4dc13b5](https://github.com/k2b-dev/cloud/commit/4dc13b557440cbb50ad7c7f3a8c0a5b919db4f6d))
* **cloud:** Cloud and Core icons sit in the shared soft chip, with no decorative app tints ([#1536](https://github.com/k2b-dev/cloud/issues/1536)) ([e05960e](https://github.com/k2b-dev/cloud/commit/e05960e6b7c3112adb7b2f82c9c17925be9cd8a8))
* **cloud:** depend on @k2b/stdlib 0.30.0 ([#1500](https://github.com/k2b-dev/cloud/issues/1500)) ([2342456](https://github.com/k2b-dev/cloud/commit/2342456df0ae93fa79393a722f5586f39a9042a4))
* **cloud:** dialogs opened from an app keep that app's selection color ([#1518](https://github.com/k2b-dev/cloud/issues/1518)) ([0b8238d](https://github.com/k2b-dev/cloud/commit/0b8238d88563d3d4d0e03659e7499727495aee5d)), closes [#1458](https://github.com/k2b-dev/cloud/issues/1458)
* **cloud:** mix the selected navigation fill over the white sidebar it sits on ([#1512](https://github.com/k2b-dev/cloud/issues/1512)) ([a45fb98](https://github.com/k2b-dev/cloud/commit/a45fb98f0527483c77fef99f3e11916d995598bc))
* **cloud:** move Cloud and Core selection and secondary text onto the shared tokens ([#1526](https://github.com/k2b-dev/cloud/issues/1526)) ([0c1c54a](https://github.com/k2b-dev/cloud/commit/0c1c54aabc64ad34edb3380146b235294a5aaf65))
* **cloud:** pair or remove a Cloud Login device only with approval from a paired device ([401cbf6](https://github.com/k2b-dev/cloud/commit/401cbf6fd2469cb963a66f074598da615f075fe7))
* **mail:** bound memory while hydrating large messages and attachments ([#1549](https://github.com/k2b-dev/cloud/issues/1549)) ([#1571](https://github.com/k2b-dev/cloud/issues/1571)) ([f56815d](https://github.com/k2b-dev/cloud/commit/f56815d665856938017cda2a118203d3c5f135a1))
* **mail:** one person editing one draft never sees 'being edited elsewhere' ([#1567](https://github.com/k2b-dev/cloud/issues/1567)) ([4edb15a](https://github.com/k2b-dev/cloud/commit/4edb15acabb5b9af199424b4327a7925858acf2d))
* **mail:** retry a throttled IMAP read instead of reporting the message as missing ([#1361](https://github.com/k2b-dev/cloud/issues/1361)) ([9af4517](https://github.com/k2b-dev/cloud/commit/9af45172098816bf8672d1b9d9554aa530e6c7f2)), closes [#1244](https://github.com/k2b-dev/cloud/issues/1244)
* **mail:** set Needs action for new mail that Mail cannot load ([#1394](https://github.com/k2b-dev/cloud/issues/1394)) ([8605d75](https://github.com/k2b-dev/cloud/commit/8605d7587682e4dd8b72d65b6754104d6a075f7c))
* **oauth:** end command-line and app sign-ins when Cloud signs a person out everywhere ([7513c61](https://github.com/k2b-dev/cloud/commit/7513c61b7e7216782d16f26f4dcf70ca873bbf88))
* selected rows in Mail, Files, Grids, Notebooks and Contacts carry the app color ([#1543](https://github.com/k2b-dev/cloud/issues/1543)) ([33f312a](https://github.com/k2b-dev/cloud/commit/33f312a295a16419e3e4dda0cbf9d07d1b7a08d5))
* **ui:** one color and selection guide for Cloud apps, with live states ([#1591](https://github.com/k2b-dev/cloud/issues/1591)) ([540a005](https://github.com/k2b-dev/cloud/commit/540a005f1f6255fb2a7204e64cd3bdc1c4bec420))
* **ui:** view tabs keep their full labels on phones, and the strip scrolls sideways to the current view ([#1569](https://github.com/k2b-dev/cloud/issues/1569)) ([2d496b7](https://github.com/k2b-dev/cloud/commit/2d496b70c41f12d2ef463db3ccabe1fff544f50d))
* Weather, Gateway Ops, Pulse, Tools, Venue, Assistant and the small apps use the shared color tokens ([#1566](https://github.com/k2b-dev/cloud/issues/1566)) ([13156f7](https://github.com/k2b-dev/cloud/commit/13156f73c44b3ae64166cb260a2de82ffbd9b1ff))


### Performance Improvements

* **mail:** load further list pages without rebuilding the whole mailbox ([#1489](https://github.com/k2b-dev/cloud/issues/1489)) ([4754eb1](https://github.com/k2b-dev/cloud/commit/4754eb165ec4953816a5d9ebd0be1a23ff75eb40))
* **mail:** open a conversation in the shown list by loading only its detail ([#1509](https://github.com/k2b-dev/cloud/issues/1509)) ([0a14a34](https://github.com/k2b-dev/cloud/commit/0a14a340a8485ae781c1080931716e57cd5c7deb))
* **mail:** switch folders and views by loading only the new list ([#1534](https://github.com/k2b-dev/cloud/issues/1534)) ([e9789a6](https://github.com/k2b-dev/cloud/commit/e9789a6d75cbec7cd47c31c44a279fcbe0b5bcfb)), closes [#1519](https://github.com/k2b-dev/cloud/issues/1519)

## [0.46.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.45.0...cloud-v0.46.0) (2026-10-18)


### ⚠ BREAKING CHANGES

* **contacts:** In Contacts, Cloud administrators now see and change only the contact books they hold a grant on, in the app, the API, app tools, the CLI, and live updates. To reach every book, use Administration → Contacts or the admin API at /api/contacts/admin/books/:bookId/access and grant yourself access there.
* **contacts:** Contacts refuses to start on a database whose short IDs were never finished, such as one coming straight from the June 23, 2026 production baseline. Start Contacts once on Cloud v0.45.0 until it is ready, then upgrade. Installations that started Contacts on any Cloud release since v0.7.0 need no action.

### Features

* **ai:** say which routine stopped and why ([#1448](https://github.com/k2b-dev/cloud/issues/1448)) ([da8fc05](https://github.com/k2b-dev/cloud/commit/da8fc0511451965593d7e530e6c4569cdb764a50))
* **assistant:** call Assistant tasks routines ([#1416](https://github.com/k2b-dev/cloud/issues/1416)) ([f651e11](https://github.com/k2b-dev/cloud/commit/f651e11821e6f452a4f1246664892bd9eb1bc01a))
* **cli:** sign in with cld login --user through Cloud Login, and limit any login with --ttl ([#1428](https://github.com/k2b-dev/cloud/issues/1428)) ([48d2dcd](https://github.com/k2b-dev/cloud/commit/48d2dcd032d79e79b6904acdf6593367d2b7c4db))
* **cloud-login:** show a terminal sign-in with its rights and lifetime before approving ([#1404](https://github.com/k2b-dev/cloud/issues/1404)) ([7ac34de](https://github.com/k2b-dev/cloud/commit/7ac34dedbf2834029657a2fe816c8405183a51fe))
* **cloud-login:** show when a sign-in request started ([#1414](https://github.com/k2b-dev/cloud/issues/1414)) ([edb60ba](https://github.com/k2b-dev/cloud/commit/edb60baf08b94b6a6c18b36efdd347d2def47fc8))
* **cloud:** a panel beside every app that any app can offer with `panel` in defineApp ([#1439](https://github.com/k2b-dev/cloud/issues/1439)) ([53bf2e7](https://github.com/k2b-dev/cloud/commit/53bf2e77757ac8d3211ee4d54f312fb90d3665c1))
* **cloud:** approve terminal sign-ins in Cloud Login, with client, rights and lifetime ([#1395](https://github.com/k2b-dev/cloud/issues/1395)) ([1dcf324](https://github.com/k2b-dev/cloud/commit/1dcf324abb4952c6e9137f232a8e4b049e278dea))
* **cloud:** insert notes, contacts, tasks and other Cloud content from the slash menu ([#1370](https://github.com/k2b-dev/cloud/issues/1370)) ([d2514a7](https://github.com/k2b-dev/cloud/commit/d2514a7133277868624074cbbdf66812ed80a912))
* **cloud:** prepare images for PDFs in an isolated worker ([#1407](https://github.com/k2b-dev/cloud/issues/1407)) ([244f067](https://github.com/k2b-dev/cloud/commit/244f0673cd95035f2da50c687b6f42ab526647e0))
* **cloud:** show stored settings that cannot be read as unreadable and refuse to write over them ([#1303](https://github.com/k2b-dev/cloud/issues/1303)) ([#1422](https://github.com/k2b-dev/cloud/issues/1422)) ([3745c92](https://github.com/k2b-dev/cloud/commit/3745c92b8ef69516aade682def91dd3ff3cc3448))
* **cloud:** soft shell on iPad and phone: rail in an app-gradient container and the app as a card (I5), a soft card on the gradient and a floating bottom bar (P5) ([#1419](https://github.com/k2b-dev/cloud/issues/1419)) ([99e9e3e](https://github.com/k2b-dev/cloud/commit/99e9e3e626967cf08ff4020bbe09b53d2f07b79a))
* **contacts:** show Cloud administrators only the contact books they are granted ([#1424](https://github.com/k2b-dev/cloud/issues/1424)) ([a7f62a7](https://github.com/k2b-dev/cloud/commit/a7f62a7621e75e906f43e5268b958de7923fc29b))
* **grids:** custom-app charts show named, formatted tooltips in the browser ([#1399](https://github.com/k2b-dev/cloud/issues/1399)) ([854dc4e](https://github.com/k2b-dev/cloud/commit/854dc4ec4eb24a142cf75a400960e227f00d1e41))
* **mail:** add a stored mailbox logo to signatures, sent as an inline part ([#1459](https://github.com/k2b-dev/cloud/issues/1459)) ([4fcb914](https://github.com/k2b-dev/cloud/commit/4fcb91417d3cec65a3e867c7fad3e36a7228fab6))
* **notebooks:** print attached images in note PDFs ([#1455](https://github.com/k2b-dev/cloud/issues/1455)) ([86da2f9](https://github.com/k2b-dev/cloud/commit/86da2f902f1313e0d14291e79b436a672499ea75))
* **notebooks:** show a note's neighborhood with In die Mitte, the default on phones ([#1374](https://github.com/k2b-dev/cloud/issues/1374)) ([8297885](https://github.com/k2b-dev/cloud/commit/829788503c8871903f3683a8b14427e2a0a67842))
* **notebooks:** show all notes on a circle with links as chords per area ([#1393](https://github.com/k2b-dev/cloud/issues/1393)) ([edf8438](https://github.com/k2b-dev/cloud/commit/edf8438caf24c13ce0228c1a2e0e5afb759eae41))
* **notebooks:** show notes by last change with links as arcs, and sort the list by Last changed ([#1405](https://github.com/k2b-dev/cloud/issues/1405)) ([eac0a10](https://github.com/k2b-dev/cloud/commit/eac0a1040b857007e8fcda0a89566717a6ba7e02))
* **notebooks:** the PDF export says what it left out ([#1369](https://github.com/k2b-dev/cloud/issues/1369)) ([ec9f208](https://github.com/k2b-dev/cloud/commit/ec9f208fc18ba53fee09c01cbc906f76f67ad002))
* **oauth:** end a sign-in sooner with a requested lifetime, capped at the session length ([#1368](https://github.com/k2b-dev/cloud/issues/1368)) ([aa84d15](https://github.com/k2b-dev/cloud/commit/aa84d15ede5bc8c10976a31d7db63d0eaebb9bdc))
* **oauth:** send a device sign-in to the person's Cloud Login with login_hint ([#1402](https://github.com/k2b-dev/cloud/issues/1402)) ([8778b5f](https://github.com/k2b-dev/cloud/commit/8778b5f38545962e655fbc57225138a27f9483cd))
* **pulse:** dashboard charts name and format their values in tooltips ([#1389](https://github.com/k2b-dev/cloud/issues/1389)) ([9f66703](https://github.com/k2b-dev/cloud/commit/9f66703a642410a1395cf40a57d417f55ffe92b8))
* **spaces:** let service accounts be assignees so an agent that claims a task is responsible like a person ([#1384](https://github.com/k2b-dev/cloud/issues/1384)) ([c3199d1](https://github.com/k2b-dev/cloud/commit/c3199d15a96ee54007a00a9d81c0d75d5d9a6751)), closes [#1269](https://github.com/k2b-dev/cloud/issues/1269)
* **spaces:** react to items with emoji through the API, capabilities and cld ([#1362](https://github.com/k2b-dev/cloud/issues/1362)) ([fc55f73](https://github.com/k2b-dev/cloud/commit/fc55f73496f2a838cbab908f733d249b804df53d))
* **spaces:** react to tasks with emoji on Kanban cards and in the item ([#1400](https://github.com/k2b-dev/cloud/issues/1400)) ([8adf09c](https://github.com/k2b-dev/cloud/commit/8adf09c4db20be4f0eab36325f2a5b8c65841546))
* **ui:** add chat questions with typed chips and an object preview ([#1412](https://github.com/k2b-dev/cloud/issues/1412)) ([899b7bf](https://github.com/k2b-dev/cloud/commit/899b7bfe5a8dd81b32ee698d6ff44ead7c7e27e7))
* **ui:** app and file-type icons sit in a soft chip of their color ([#1451](https://github.com/k2b-dev/cloud/issues/1451)) ([4589907](https://github.com/k2b-dev/cloud/commit/45899070079ba3e5321d51c2b5956c7fe208f510))
* **ui:** every Chart shows tooltips by default ([#1357](https://github.com/k2b-dev/cloud/issues/1357)) ([a2605a0](https://github.com/k2b-dev/cloud/commit/a2605a065473f9824463fc45cbe8129c9ff2e9b2))
* **ui:** lay out workspaces by the width their host gives them and let a detail that does not fit wait ([#1380](https://github.com/k2b-dev/cloud/issues/1380)) ([a57ba45](https://github.com/k2b-dev/cloud/commit/a57ba45bac687e335b96d134e0ea2c848c33cd85))
* **ui:** one drag and drop for rows, tasks, events and paragraphs, with a keyboard and menu path ([#1376](https://github.com/k2b-dev/cloud/issues/1376)) ([682e08b](https://github.com/k2b-dev/cloud/commit/682e08babc1500275b413e30336a9a7a9b474ffb)), closes [#1255](https://github.com/k2b-dev/cloud/issues/1255)
* **ui:** show an overview's objects as chips on iPad and phone instead of the grey block, with an All sheet and a phone title menu ([#1441](https://github.com/k2b-dev/cloud/issues/1441)) ([6643a73](https://github.com/k2b-dev/cloud/commit/6643a73dbc14a864d1658a6ea6871254814529d1))
* **ui:** stat trends name and format their values in tooltips ([#1420](https://github.com/k2b-dev/cloud/issues/1420)) ([7f42bb3](https://github.com/k2b-dev/cloud/commit/7f42bb35afadaf701bbf3c31617f2431dafae050))
* **venue/tools:** chart tooltips name their values with dates and units ([#1411](https://github.com/k2b-dev/cloud/issues/1411)) ([9dc1fb8](https://github.com/k2b-dev/cloud/commit/9dc1fb8002db7c1cd6d8c4193d1d486d3fd44ce4))


### Bug Fixes

* **access:** keep keyboard focus and open member lists when access settings refresh after a change ([#1346](https://github.com/k2b-dev/cloud/issues/1346)) ([da4353b](https://github.com/k2b-dev/cloud/commit/da4353bef18a5cac5ff8ec058dfd6224c6c35f9d))
* **ai:** audit remembered approvals and their revocation ([#1378](https://github.com/k2b-dev/cloud/issues/1378)) ([1771214](https://github.com/k2b-dev/cloud/commit/1771214a2921186a3ec4b127e8e9319a92578b2b))
* **cli:** keep plugin version labels current and update the other profiles when one cannot sign in ([#1392](https://github.com/k2b-dev/cloud/issues/1392)) ([239a561](https://github.com/k2b-dev/cloud/commit/239a5618e9490ae584ee9752d60c255b950a099f)), closes [#1265](https://github.com/k2b-dev/cloud/issues/1265) [#1266](https://github.com/k2b-dev/cloud/issues/1266)
* **cloud:** keep app-colored text readable and give each app its selection fills ([#1398](https://github.com/k2b-dev/cloud/issues/1398)) ([c486eb9](https://github.com/k2b-dev/cloud/commit/c486eb93a1f463ae2c525e92f65cd784aedae489))
* **contacts:** document the 401, 403, and 404 answers of the Contacts API ([#1386](https://github.com/k2b-dev/cloud/issues/1386)) ([2a27b5b](https://github.com/k2b-dev/cloud/commit/2a27b5babfad3053e5f86a57565d8fee49bb122e)), closes [#1239](https://github.com/k2b-dev/cloud/issues/1239)
* **contacts:** drop the startup short-ID backfill and refuse a database that never finished it ([#1242](https://github.com/k2b-dev/cloud/issues/1242)) ([#1385](https://github.com/k2b-dev/cloud/issues/1385)) ([4d3f8b9](https://github.com/k2b-dev/cloud/commit/4d3f8b9d0fa0e2317ada7c3b008996bc0f636072))
* **contacts:** keep books with the same name in one stable order across pages ([#1372](https://github.com/k2b-dev/cloud/issues/1372)) ([a6ce1ab](https://github.com/k2b-dev/cloud/commit/a6ce1ab91a65276d89976685ac0a9fe05ca9f07c)), closes [#1240](https://github.com/k2b-dev/cloud/issues/1240)
* **contacts:** keep localized row labels in the quick editor and name the next step in each empty list ([#1397](https://github.com/k2b-dev/cloud/issues/1397)) ([e12cca4](https://github.com/k2b-dev/cloud/commit/e12cca4053f5a52b46e8e32f8c0ed9de5edaccfb)), closes [#1237](https://github.com/k2b-dev/cloud/issues/1237) [#1238](https://github.com/k2b-dev/cloud/issues/1238)
* **contacts:** use the shared checkbox, icon links, and inline notices instead of local markup ([#1410](https://github.com/k2b-dev/cloud/issues/1410)) ([11350ec](https://github.com/k2b-dev/cloud/commit/11350ecc7a645a5b66a0af28f2d0bbfad8232020))
* **filesv2:** keep the upload list following the file in flight once the pointer leaves ([#1417](https://github.com/k2b-dev/cloud/issues/1417)) ([0eb2e42](https://github.com/k2b-dev/cloud/commit/0eb2e427fa704928ef5620af9d4c990f3a854a3b))
* **filesv2:** let guests upload many files through a public link, capped per client across all links ([#1168](https://github.com/k2b-dev/cloud/issues/1168)) ([#1353](https://github.com/k2b-dev/cloud/issues/1353)) ([6273a1d](https://github.com/k2b-dev/cloud/commit/6273a1deb5d3ba01b9177053a18eb391347befc7))
* **mail:** fail a hand-written workflow's move step when the message already moved ([#1401](https://github.com/k2b-dev/cloud/issues/1401)) ([418483a](https://github.com/k2b-dev/cloud/commit/418483a3e1798419c9bfb2d5acc3df9021c1b89b))
* **mail:** index per-message command lookups so they stop scanning the command history ([#1413](https://github.com/k2b-dev/cloud/issues/1413)) ([58f7c3f](https://github.com/k2b-dev/cloud/commit/58f7c3fc60894adb85ed77f5f2b93b8c80243a39)), closes [#1247](https://github.com/k2b-dev/cloud/issues/1247)
* **mail:** pass message references instead of bodies in workflow events ([#1437](https://github.com/k2b-dev/cloud/issues/1437)) ([54936cf](https://github.com/k2b-dev/cloud/commit/54936cf061b2f09ae4f1a8f033624ed11ea2f034))
* **notebooks:** attachment preview focus lands on the content as it opens ([#1456](https://github.com/k2b-dev/cloud/issues/1456)) ([#1461](https://github.com/k2b-dev/cloud/issues/1461)) ([94db165](https://github.com/k2b-dev/cloud/commit/94db16556f21fcb8f83564289d2d79b83885eeb1))
* **spaces:** keep kanban cards and columns in place while a refresh updates them ([#1396](https://github.com/k2b-dev/cloud/issues/1396)) ([0cd224d](https://github.com/k2b-dev/cloud/commit/0cd224d99cd9c952916a83d4a2eafdb0a9ea8085))
* stop WebKit's network process from crashing on Back in browser tests ([#1431](https://github.com/k2b-dev/cloud/issues/1431)) ([#1447](https://github.com/k2b-dev/cloud/issues/1447)) ([4c5d68d](https://github.com/k2b-dev/cloud/commit/4c5d68d9e8a18fb960970e7cbf80815da29c9ff8))

## [0.45.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.44.0...cloud-v0.45.0) (2026-10-17)


### Features

* **ai:** delete finished scheduled task runs and their transcripts after 90 days ([#1347](https://github.com/k2b-dev/cloud/issues/1347)) ([9e5c53d](https://github.com/k2b-dev/cloud/commit/9e5c53d10d134a75d9596ff340f0dcaab460a268))
* **ai:** let charts name and format the value their tooltips show ([#1300](https://github.com/k2b-dev/cloud/issues/1300)) ([6047e6f](https://github.com/k2b-dev/cloud/commit/6047e6f309773dbe4e4197cca44dbe2aa9c76af3))
* **ai:** save a readable Markdown copy next to each web page fetch_file downloads ([#1286](https://github.com/k2b-dev/cloud/issues/1286)) ([7c9ca08](https://github.com/k2b-dev/cloud/commit/7c9ca08195edd3bde25f302e0a8c96139f88d6d8))
* **assistant:** choose the model, search the chat, and run scheduled tasks from the slash menu ([#1305](https://github.com/k2b-dev/cloud/issues/1305)) ([8f63bf4](https://github.com/k2b-dev/cloud/commit/8f63bf4560aa24fb03d034b5b1d6fed1fb0fffea))
* **assistant:** Studio charts print their values as a table ([#1343](https://github.com/k2b-dev/cloud/issues/1343)) ([6c72058](https://github.com/k2b-dev/cloud/commit/6c7205814c51a932a1c0f5a1ac09318986699729))
* **assistant:** Studio charts show tooltips by default ([#1329](https://github.com/k2b-dev/cloud/issues/1329)) ([6cbfff0](https://github.com/k2b-dev/cloud/commit/6cbfff0ba065b9d21dfc941c6c8417b9927eaffb))
* **cloud:** pass the caller's context to file providers so they can offer only matching files ([#1302](https://github.com/k2b-dev/cloud/issues/1302)) ([4ec47b8](https://github.com/k2b-dev/cloud/commit/4ec47b8b7e69dc47342bfc6662a3d3e518c0a6ee))
* **cloud:** send administrator-chosen outbound endpoints through the network guard ([#1325](https://github.com/k2b-dev/cloud/issues/1325)) ([97928d0](https://github.com/k2b-dev/cloud/commit/97928d05fe32a5475adeb3a8ecf33859a1b5130a))
* **cloud:** start app Help with tasks, then Get started, Look up, Solve problems and shortcuts ([#1345](https://github.com/k2b-dev/cloud/issues/1345)) ([5a93645](https://github.com/k2b-dev/cloud/commit/5a93645dbf76772c3fcb309a99ae11ac873a9484))
* **cloud:** write Help with task kinds, needs, next steps, key caps and details ([#1324](https://github.com/k2b-dev/cloud/issues/1324)) ([48560d3](https://github.com/k2b-dev/cloud/commit/48560d3c861dd4f0d61c03899a583b2928a4379f))
* **contacts:** keep a person, group, or agent managing every contact book ([#1333](https://github.com/k2b-dev/cloud/issues/1333)) ([4e59c2c](https://github.com/k2b-dev/cloud/commit/4e59c2c961595185543c3f8161d2bfb9ce4be4f9))
* **mail:** mark many conversations Done or reopen them with one command ([#1328](https://github.com/k2b-dev/cloud/issues/1328)) ([3c03583](https://github.com/k2b-dev/cloud/commit/3c035839d17a686c605bb96f14da0f08891cebc2))
* **notebooks:** a calm note side panel with one action row, clear sections and translated activity ([#1339](https://github.com/k2b-dev/cloud/issues/1339)) ([c1682b4](https://github.com/k2b-dev/cloud/commit/c1682b4bbc0b3e7dd9fe4791697e992f3ec2cc71))
* **notebooks:** draw charts from a note's own tables, lists and data blocks with :::chart ([#1322](https://github.com/k2b-dev/cloud/issues/1322)) ([9ecc090](https://github.com/k2b-dev/cloud/commit/9ecc090bdf095a42a5c86fe457d1e6cd6a9f54df))
* **notebooks:** open Links from the sidebar, also for people who may only read ([#1323](https://github.com/k2b-dev/cloud/issues/1323)) ([8363a90](https://github.com/k2b-dev/cloud/commit/8363a90e0b6d188773d37aeb324dc36bd67c62fb))
* **notebooks:** read chart values by pointer, tap and keyboard, as a table, or copy them ([#1344](https://github.com/k2b-dev/cloud/issues/1344)) ([3d423e7](https://github.com/k2b-dev/cloud/commit/3d423e7c2114d0674079125943e71288eb26f573))
* **notebooks:** show links as a calm network with areas, filters, search and a full-width list ([#1358](https://github.com/k2b-dev/cloud/issues/1358)) ([52b5112](https://github.com/k2b-dev/cloud/commit/52b51120677ba61c2c164463c3d3582d22a82baa))
* **notebooks:** the link graph returns each note's parent page, position, and last change ([#1301](https://github.com/k2b-dev/cloud/issues/1301)) ([0ef79d8](https://github.com/k2b-dev/cloud/commit/0ef79d8a1e692b98780112676e85e7dbe93e88aa))
* **spaces:** claiming a task makes you responsible for it, and removing a working person ends their claim ([#1334](https://github.com/k2b-dev/cloud/issues/1334)) ([2d55a8a](https://github.com/k2b-dev/cloud/commit/2d55a8a433445c66cb3e7b9d90fd70e4121f8aa6))
* **spaces:** show 'working on it' as a state of the assigned person in one Assigned list ([#1350](https://github.com/k2b-dev/cloud/issues/1350)) ([e588f91](https://github.com/k2b-dev/cloud/commit/e588f91af01614d8db58d939246f2311967193ac))
* **ui:** a floating bottom toolbar that keeps its most important actions and shows key hints ([#1318](https://github.com/k2b-dev/cloud/issues/1318)) ([efdc555](https://github.com/k2b-dev/cloud/commit/efdc5557d69160830306ab0199d2b4ff98cca31f))
* **ui:** draw an avatar's status ring inside the avatar so panels never cut it off ([#1320](https://github.com/k2b-dev/cloud/issues/1320)) ([0d675c0](https://github.com/k2b-dev/cloud/commit/0d675c066d7df8dbcee592a2448deef7bcf26aa5))
* **ui:** know whether a person uses touch, a trackpad or a keyboard without moving anything ([#1291](https://github.com/k2b-dev/cloud/issues/1291)) ([558cb3f](https://github.com/k2b-dev/cloud/commit/558cb3fefaceb22d70c3316aece6658e31b51252))
* **ui:** offer chart inspection without Solid for sandboxed hosts ([#1316](https://github.com/k2b-dev/cloud/issues/1316)) ([6c7d65d](https://github.com/k2b-dev/cloud/commit/6c7d65d4197a16663f67d04a198ce4b18be3e9aa))
* **ui:** open the hold menu at the finger on tablets ([#1335](https://github.com/k2b-dev/cloud/issues/1335)) ([7278cf7](https://github.com/k2b-dev/cloud/commit/7278cf76c497cc303fbd4fcf159153419206a0a6))
* **ui:** print page content without the app chrome, starting with Notebooks ([#1321](https://github.com/k2b-dev/cloud/issues/1321)) ([e1b2b21](https://github.com/k2b-dev/cloud/commit/e1b2b2188d08c9426af13261969a6db12ed03485)), closes [#1281](https://github.com/k2b-dev/cloud/issues/1281)
* **ui:** share the message reaction chips as ReactionBar, with names on hover, focus and a long press ([#1337](https://github.com/k2b-dev/cloud/issues/1337)) ([14e5055](https://github.com/k2b-dev/cloud/commit/14e50552a25d1300f38e801fbe3253e0fd61ec50))
* **ui:** show the slash menu as a sheet above the phone keyboard ([#1336](https://github.com/k2b-dev/cloud/issues/1336)) ([3b4dff1](https://github.com/k2b-dev/cloud/commit/3b4dff10ef1db29409d54a38091510cb5c6dd46e))
* **workflows:** cap workflow event payloads at 16 MiB and expire them after 30 days ([#1327](https://github.com/k2b-dev/cloud/issues/1327)) ([51d1da7](https://github.com/k2b-dev/cloud/commit/51d1da756cc8c1259a38576de12ec9f0fe09d274))


### Bug Fixes

* **cloud:** never overwrite a settings row that this app cannot decrypt ([#1295](https://github.com/k2b-dev/cloud/issues/1295)) ([#1304](https://github.com/k2b-dev/cloud/issues/1304)) ([6fe064e](https://github.com/k2b-dev/cloud/commit/6fe064e227b8283d7dd0a0ec9e3b3d90c566c0b4))
* **contacts:** export every contact of a book and stop when the download is cancelled ([#1352](https://github.com/k2b-dev/cloud/issues/1352)) ([9f214d8](https://github.com/k2b-dev/cloud/commit/9f214d83dd6986557bd6b3c2a4bdc6b920fa080a))
* **filesv2:** finish committing large uploads instead of cutting them off after 10 s ([#1314](https://github.com/k2b-dev/cloud/issues/1314)) ([7d01ff8](https://github.com/k2b-dev/cloud/commit/7d01ff89fe007e9b8ee8307c30590a8682165693))
* **filesv2:** keep uploads going through network drops and busy file servers ([#1285](https://github.com/k2b-dev/cloud/issues/1285)) ([5e42e7d](https://github.com/k2b-dev/cloud/commit/5e42e7d22776b04eaed9ff90f451b85b8ac40742))
* **filesv2:** let parallel upload commits wait their turn instead of failing with 503 ([#1331](https://github.com/k2b-dev/cloud/issues/1331)) ([d8efe19](https://github.com/k2b-dev/cloud/commit/d8efe19a757f36664b797087c16592017e7d0788))
* **mail:** follow the Reduce motion choice for Jump to newest and the quoted-text chevron ([#1294](https://github.com/k2b-dev/cloud/issues/1294)) ([eba34c1](https://github.com/k2b-dev/cloud/commit/eba34c1a2486510a602cfd71cc857fd063315bf4)), closes [#1230](https://github.com/k2b-dev/cloud/issues/1230)
* **mail:** settle a whole move set at once so folder syncs keep their turn ([#1315](https://github.com/k2b-dev/cloud/issues/1315)) ([12eb7a4](https://github.com/k2b-dev/cloud/commit/12eb7a4694559eece502ec8071df1b9203f330c1))
* **notebooks:** let people who may edit leave Book view from the sidebar with Write ([#1297](https://github.com/k2b-dev/cloud/issues/1297)) ([6cb1836](https://github.com/k2b-dev/cloud/commit/6cb1836f7b1c5ca8a7b721640a8be9c7d62552cf))
* **notebooks:** show images with a size suffix in the editor ([#1307](https://github.com/k2b-dev/cloud/issues/1307)) ([5f3016c](https://github.com/k2b-dev/cloud/commit/5f3016cfb5e8443201d3a2bee3c6a79752e05f4d)), closes [#1278](https://github.com/k2b-dev/cloud/issues/1278)
* **tools:** convert iPhone HEIC photos and show one calm drop state ([#1284](https://github.com/k2b-dev/cloud/issues/1284)) ([#1330](https://github.com/k2b-dev/cloud/issues/1330)) ([da468f4](https://github.com/k2b-dev/cloud/commit/da468f4d99650caef34578e0802f475017d706ea))

## [0.44.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.43.0...cloud-v0.44.0) (2026-10-16)


### ⚠ BREAKING CHANGES

* **cli:** `cld plugins install` refuses package plugins in the old `cld.apiVersion`/`cld.entry` format, and already installed old-format directories are listed as `incompatible` and no longer load. Authors re-pack with `bun run node_modules/@k2b/cloud/scripts/cli-pack.ts <module.ts> --references <dir> --out <dir>` and republish. Users reinstall with `cld plugins install <source>` and remove old directories with `cld plugins remove <id>`. `cld mail reference …` is now `cld mail reference-number …` with unchanged flags and output.

### Features

* **ai:** show a visible reason when the Assistant stops without an answer after a failed step ([#1256](https://github.com/k2b-dev/cloud/issues/1256)) ([d6b8764](https://github.com/k2b-dev/cloud/commit/d6b87643e1fde4bc210db0900f5e06b2911351f2)), closes [#1150](https://github.com/k2b-dev/cloud/issues/1150)
* **chat:** start chats and manage members from the full view ([#1252](https://github.com/k2b-dev/cloud/issues/1252)) ([dc04b5c](https://github.com/k2b-dev/cloud/commit/dc04b5ce4c929d7db1b4ec1c809431c46c9ae13d))
* **cli:** package plugins ship skill references in the same verified bundle as served plugins ([#1227](https://github.com/k2b-dev/cloud/issues/1227)) ([f951e96](https://github.com/k2b-dev/cloud/commit/f951e967437834941fe48b9a91803b63265e9a1c))
* **cloud:** hide the app bar and app navigation with Cmd/Ctrl+\ and bring them back from the left edge ([#1272](https://github.com/k2b-dev/cloud/issues/1272)) ([5994db9](https://github.com/k2b-dev/cloud/commit/5994db9f1e5568641e8be43d5c5c678571e80a92))
* **cloud:** show the app as a rounded card from 1024 px with a 56 px rail on every tablet and desktop width ([#1261](https://github.com/k2b-dev/cloud/issues/1261)) ([52e392e](https://github.com/k2b-dev/cloud/commit/52e392e2ba945c3fe47e8d05377f1c16c19b7d7f))
* **notebooks:** send snapshot uploads only to public storage unless the operator allows internal targets ([#1243](https://github.com/k2b-dev/cloud/issues/1243)) ([c7336a3](https://github.com/k2b-dev/cloud/commit/c7336a37c613d6852a5979615f75ec1e282680ad))
* **ssr:** content-hashed island asset URLs and modulepreload for the page's island modules ([#1219](https://github.com/k2b-dev/cloud/issues/1219)) ([a254388](https://github.com/k2b-dev/cloud/commit/a254388aad6301f3d8afe57e41cd1e0a33fcdc9f))
* **ui:** group the slash menu into fixed sections with forgiving German and English search ([#1276](https://github.com/k2b-dev/cloud/issues/1276)) ([42f7894](https://github.com/k2b-dev/cloud/commit/42f7894bdb47d37e51d2769185bb0831baacd841))
* **ui:** keep the slash list steady, find commands by German words, and say why one is unavailable ([#1264](https://github.com/k2b-dev/cloud/issues/1264)) ([907e798](https://github.com/k2b-dev/cloud/commit/907e79811fe337e011cee5f61dbf14f93592af78))
* **ui:** show bottom sheets as a centered dialog on tablets, starting with Cloud Login approvals ([#1270](https://github.com/k2b-dev/cloud/issues/1270)) ([af93a95](https://github.com/k2b-dev/cloud/commit/af93a95d5b9f5f48104ada493ba2095e59ccc4a6))
* **ui:** workspace columns that collapse by width, with a fixed back step and resizable widths ([#1249](https://github.com/k2b-dev/cloud/issues/1249)) ([144f2ab](https://github.com/k2b-dev/cloud/commit/144f2abc0afc8e2af014f60fa8a173226dffe238))


### Bug Fixes

* **ai:** open Cloud resource links in Assistant answers even when the model drops the leading slash ([#1262](https://github.com/k2b-dev/cloud/issues/1262)) ([5de9eb6](https://github.com/k2b-dev/cloud/commit/5de9eb6c5f80cd340b4159505624dfe451cab15a))
* **filesv2:** end upload requests that never answer instead of freezing the batch ([#1257](https://github.com/k2b-dev/cloud/issues/1257)) ([3564daf](https://github.com/k2b-dev/cloud/commit/3564daf69d1cb7b1bb075dd5f5fd2a5a78d1e1a3))
* **filesv2:** keep upload progress after temporary errors and stop retry dead ends ([#1271](https://github.com/k2b-dev/cloud/issues/1271)) ([be07efb](https://github.com/k2b-dev/cloud/commit/be07efbdb297216d8859c1b48ec1b696c929b007))
* **mail:** let an automation's status step apply while older mail of the thread still loads ([#1267](https://github.com/k2b-dev/cloud/issues/1267)) ([2084d42](https://github.com/k2b-dev/cloud/commit/2084d4268e3d1d03ff3e48404a4b1bcc301a30b8))
* **mail:** let queued user commands get the provider lease between folder syncs ([#1268](https://github.com/k2b-dev/cloud/issues/1268)) ([#1273](https://github.com/k2b-dev/cloud/issues/1273)) ([54b1e5e](https://github.com/k2b-dev/cloud/commit/54b1e5e56b7a86c62d719658a49951d484537b8b))
* **mail:** run two incoming automations on the same message without failing each other ([#1250](https://github.com/k2b-dev/cloud/issues/1250)) ([67fea2c](https://github.com/k2b-dev/cloud/commit/67fea2c7a96479b0e01abec78c62bdda2bd5026e)), closes [#1036](https://github.com/k2b-dev/cloud/issues/1036)
* **mail:** show HTML mail adapted to dark mode and never show an empty text part ([#1253](https://github.com/k2b-dev/cloud/issues/1253)) ([fd4c51e](https://github.com/k2b-dev/cloud/commit/fd4c51eb6b8ded8fdcd1b194904bb88725592358))
* **notebooks:** one workspace surface in the graph view, no back button on attachments, labeled sidebar footer items ([#1279](https://github.com/k2b-dev/cloud/issues/1279)) ([a931a47](https://github.com/k2b-dev/cloud/commit/a931a470f1f6df406bb82f92aeb6d53473fa7e32))
* **ui:** keep focus on a day view run of empty days while days load into it ([#1245](https://github.com/k2b-dev/cloud/issues/1245)) ([df01d61](https://github.com/k2b-dev/cloud/commit/df01d61995e59bbd6d3a253b033c3368d5b86e9c))

## [0.43.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.42.0...cloud-v0.43.0) (2026-10-16)


### Features

* **pulse:** scrape only public metrics endpoints unless the operator allows internal targets ([#1218](https://github.com/k2b-dev/cloud/issues/1218)) ([9bdeaaf](https://github.com/k2b-dev/cloud/commit/9bdeaaf281855a8237617b9900c4f01cc22846e8))


### Bug Fixes

* **mail:** keep a status set by an automation or a person when Mail finishes loading the message ([#1217](https://github.com/k2b-dev/cloud/issues/1217)) ([e01cf14](https://github.com/k2b-dev/cloud/commit/e01cf146813b67da7dd5e87dade879585c95ba96))
* **spaces:** keep the space settings open when a person is added ([#1222](https://github.com/k2b-dev/cloud/issues/1222)) ([3de096b](https://github.com/k2b-dev/cloud/commit/3de096badaa71c54d0f7ca5ef3acf6668f2c003c))
* **ui:** keep the app sidebar list in place after a reload ([#1197](https://github.com/k2b-dev/cloud/issues/1197)) ([1486c00](https://github.com/k2b-dev/cloud/commit/1486c002c832f7095058890f473452fa73d478dc))

## [0.42.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.41.0...cloud-v0.42.0) (2026-10-15)


### Features

* **cloud:** keep the webhook tester and other person-chosen requests away from internal addresses ([#1192](https://github.com/k2b-dev/cloud/issues/1192)) ([7efd4e7](https://github.com/k2b-dev/cloud/commit/7efd4e7e64d8e66cb9322bc0a0cadaebab36afc1))


### Bug Fixes

* **ai:** describe capability inputs to every model provider in a shape it accepts (Closes [#1149](https://github.com/k2b-dev/cloud/issues/1149)) ([#1203](https://github.com/k2b-dev/cloud/issues/1203)) ([7cdd720](https://github.com/k2b-dev/cloud/commit/7cdd720962eaf43388bcaca1bed88500330479c7))
* **chat:** send the messages of a chat one after the other in the order typed ([#1185](https://github.com/k2b-dev/cloud/issues/1185)) ([9c93635](https://github.com/k2b-dev/cloud/commit/9c936358d1256a8911af2677d876e09c39b9208d))
* **mail:** return to the view a search started from when the search is cleared ([#1202](https://github.com/k2b-dev/cloud/issues/1202)) ([2f6098c](https://github.com/k2b-dev/cloud/commit/2f6098c897fea3debc598d70d4abe8119d7718c7)), closes [#1156](https://github.com/k2b-dev/cloud/issues/1156)
* **notebooks:** keep unsent text on screen when sync ends instead of reloading ([#1198](https://github.com/k2b-dev/cloud/issues/1198)) ([80f2445](https://github.com/k2b-dev/cloud/commit/80f2445a5313d3169c383003df71f8da032bb2e5))
* **spaces:** reject a literal \n that agents send instead of a line break ([#1196](https://github.com/k2b-dev/cloud/issues/1196)) ([5fd97f0](https://github.com/k2b-dev/cloud/commit/5fd97f0e486001fa48cc9c5682a320ff8c066640)), closes [#1178](https://github.com/k2b-dev/cloud/issues/1178)

## [0.41.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.40.0...cloud-v0.41.0) (2026-10-15)


### Features

* **chat:** keep read positions and unread counts ([#1083](https://github.com/k2b-dev/cloud/issues/1083)) ([9df2652](https://github.com/k2b-dev/cloud/commit/9df2652d330911c7cfb118d3805631c93c602b71))
* **cli:** print a permalink for every resource in cld JSON output ([#1153](https://github.com/k2b-dev/cloud/issues/1153)) ([f3f60e3](https://github.com/k2b-dev/cloud/commit/f3f60e35d0f9f72f8f6d5ed1950ab0776ec3ffa4))
* **cli:** show a proper page in the browser after cld login ([#1107](https://github.com/k2b-dev/cloud/issues/1107)) ([352cb2d](https://github.com/k2b-dev/cloud/commit/352cb2d890c01699f0789989546e78583166c54b)), closes [#1090](https://github.com/k2b-dev/cloud/issues/1090)
* **cloud:** let widgets declare a few settings and get them per board entry ([#1094](https://github.com/k2b-dev/cloud/issues/1094)) ([e9273f1](https://github.com/k2b-dev/cloud/commit/e9273f16988e457e9959e33c94dfa55fcca2c520))
* **cloud:** switch appearance with one button that cycles Automatic, Light, Dark ([#1131](https://github.com/k2b-dev/cloud/issues/1131)) ([aefeb09](https://github.com/k2b-dev/cloud/commit/aefeb0955897b6f5b85515aa51e5e538e260bd87))
* **core:** pair the phone app by scanning a QR code on every device ([#1127](https://github.com/k2b-dev/cloud/issues/1127)) ([eb44239](https://github.com/k2b-dev/cloud/commit/eb442393cdfaa52a64f0e5aaeffe1f2d5c7a63a8)), closes [#1102](https://github.com/k2b-dev/cloud/issues/1102)
* **dashboard:** adjust a widget's settings on the board, place a widget with settings more than once, and move widgets without dragging ([#1133](https://github.com/k2b-dev/cloud/issues/1133)) ([d756c22](https://github.com/k2b-dev/cloud/commit/d756c223b5981a9247c3e5bea8831423f0aaf0e0))
* **filesv2:** create nested and several folders at once with a live path preview ([#1114](https://github.com/k2b-dev/cloud/issues/1114)) ([4c711eb](https://github.com/k2b-dev/cloud/commit/4c711ebc527daca4bc1f77e6c81cd75f5a7d99ef))
* **filesv2:** start Files at an overview of all storage places ([#1129](https://github.com/k2b-dev/cloud/issues/1129)) ([6820878](https://github.com/k2b-dev/cloud/commit/6820878c14a435ac8c7a283e2359964dacc08b91)), closes [#1096](https://github.com/k2b-dev/cloud/issues/1096)
* **mail:** remove a deleted or archived mail from the list at once, with Undo ([#1125](https://github.com/k2b-dev/cloud/issues/1125)) ([b1264fc](https://github.com/k2b-dev/cloud/commit/b1264fcd1c66e2363061d56b4404f22b95259327)), closes [#1098](https://github.com/k2b-dev/cloud/issues/1098)
* **notebooks:** a clear toolbar with active states, one shortcut dialect, and finer undo steps ([#1087](https://github.com/k2b-dev/cloud/issues/1087)) ([96e05ce](https://github.com/k2b-dev/cloud/commit/96e05ceda9e47cce42b977f274324b411ac446d0))
* **notebooks:** keep the editor toolbar above the phone keyboard ([#1105](https://github.com/k2b-dev/cloud/issues/1105)) ([b8cad4f](https://github.com/k2b-dev/cloud/commit/b8cad4f78bc8c9681357b2c6d12236996618470d))
* **spaces:** scroll the month view continuously through weeks ([#1108](https://github.com/k2b-dev/cloud/issues/1108)) ([88e5aee](https://github.com/k2b-dev/cloud/commit/88e5aeec2e59be4ecdf4af3b740aa615e9feea22)), closes [#813](https://github.com/k2b-dev/cloud/issues/813)
* **ssr:** mount island props without eval so pages run under a CSP without unsafe-eval ([#1106](https://github.com/k2b-dev/cloud/issues/1106)) ([06b0b42](https://github.com/k2b-dev/cloud/commit/06b0b4280a1dfa858ee4ee4be5b6922106659d72)), closes [#1080](https://github.com/k2b-dev/cloud/issues/1080)
* **ui:** add key caps, label chips, a table of contents, and callout icons ([#1134](https://github.com/k2b-dev/cloud/issues/1134)) ([ae8c68c](https://github.com/k2b-dev/cloud/commit/ae8c68c546bc188add1df26f15c4b1e553a8f777))


### Bug Fixes

* **cloud:** an approval no longer runs after its device was removed or the person signed out everywhere ([#1136](https://github.com/k2b-dev/cloud/issues/1136)) ([d1ac47c](https://github.com/k2b-dev/cloud/commit/d1ac47c8eadad60347ac7b24378c30536c19199f))
* **cloud:** keep Help in its app and stop the search jump ([#1109](https://github.com/k2b-dev/cloud/issues/1109)) ([771b89c](https://github.com/k2b-dev/cloud/commit/771b89cc7cd44405e2b826400f4ed16e2231bc51))
* **filesv2:** one way up in Files: the parent row, never a back arrow ([#1112](https://github.com/k2b-dev/cloud/issues/1112)) ([e9cdd7c](https://github.com/k2b-dev/cloud/commit/e9cdd7ca5eb647f50c910f4253de0315a8cd4aae))
* **mail:** finish an accepted Undo on the server even when the tab closes ([#1138](https://github.com/k2b-dev/cloud/issues/1138)) ([e54494e](https://github.com/k2b-dev/cloud/commit/e54494e539374e11ef2de794709f76768618005f)), closes [#1128](https://github.com/k2b-dev/cloud/issues/1128)
* **mail:** open links from HTML mail as normal tabs ([#1091](https://github.com/k2b-dev/cloud/issues/1091)) ([355a76e](https://github.com/k2b-dev/cloud/commit/355a76efcde06d8250fcb85db639b620034d1305))
* **mail:** pick the signature from a button in the compose action bar ([#1113](https://github.com/k2b-dev/cloud/issues/1113)) ([6d57cea](https://github.com/k2b-dev/cloud/commit/6d57cea3084ff3e89b4d3c19429c7dac311a93c5))
* **notebooks:** formatting gives valid Markdown and the toolbar keeps focus in the note ([#1081](https://github.com/k2b-dev/cloud/issues/1081)) ([10e04b4](https://github.com/k2b-dev/cloud/commit/10e04b44b693866254a2644d170aafc3514cff70))
* **ui:** calm sidebar hover and wrap long row names instead of scrolling them ([#1093](https://github.com/k2b-dev/cloud/issues/1093)) ([f8a0a44](https://github.com/k2b-dev/cloud/commit/f8a0a4426ff19c7e18c05805fdb88f33ae539274))
* **ui:** keep hover and focus from moving or lifting elements ([#1162](https://github.com/k2b-dev/cloud/issues/1162)) ([2778d49](https://github.com/k2b-dev/cloud/commit/2778d4931a85d408a549b53479ffd073254c0f42))
* **ui:** keep server-rendered month rows in place in WebKit after mount ([#1157](https://github.com/k2b-dev/cloud/issues/1157)) ([1b1561e](https://github.com/k2b-dev/cloud/commit/1b1561e9b5406c74c036b270f75f9fefae2cdf17)), closes [#1132](https://github.com/k2b-dev/cloud/issues/1132)
* **ui:** keep the rounded app card on wide screens for flat workspaces too ([#1135](https://github.com/k2b-dev/cloud/issues/1135)) ([480faf5](https://github.com/k2b-dev/cloud/commit/480faf515983a00cd44e84c8a03f336881756124)), closes [#1088](https://github.com/k2b-dev/cloud/issues/1088)

## [0.40.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.39.0...cloud-v0.40.0) (2026-10-13)


### Features

* **chat:** add directory groups, guests and account lifecycle to chats ([#1071](https://github.com/k2b-dev/cloud/issues/1071)) ([d07a6cf](https://github.com/k2b-dev/cloud/commit/d07a6cf3f447d8cc008c15e8ee2b8b377159b2a2))
* **chat:** open chats in a full view and keep it live ([#1038](https://github.com/k2b-dev/cloud/issues/1038)) ([99a4e3f](https://github.com/k2b-dev/cloud/commit/99a4e3f71a0d609fa216d7c73f670e7d27e75d7c))
* **cloud:** follow the system light or dark appearance automatically ([#1048](https://github.com/k2b-dev/cloud/issues/1048)) ([fa6a391](https://github.com/k2b-dev/cloud/commit/fa6a391d1a6e02c090f4ee811d0e00651f2fd1f1))
* **mail:** let one automation mark mail read and move it, and exclude senders or text ([#1042](https://github.com/k2b-dev/cloud/issues/1042)) ([e6a3ded](https://github.com/k2b-dev/cloud/commit/e6a3dede32a6a702be6c8fb2da0de3b4de545a8f))
* **notebooks:** a personal 'Full width' switch for wide screens ([#1052](https://github.com/k2b-dev/cloud/issues/1052)) ([2978663](https://github.com/k2b-dev/cloud/commit/2978663f382c905b49a021018a78ded91160200c))
* **notebooks:** restore a version in place, or as a copy next to the original ([#1073](https://github.com/k2b-dev/cloud/issues/1073)) ([05fcb57](https://github.com/k2b-dev/cloud/commit/05fcb57877904b4f7c3b24bd37aa268123fe8d00))
* **ui:** let the app area reach the window edge in the installed iPad app ([#1067](https://github.com/k2b-dev/cloud/issues/1067)) ([5d6493e](https://github.com/k2b-dev/cloud/commit/5d6493eb92a39fed8e6349e0587c0ce073bc7d71)), closes [#1049](https://github.com/k2b-dev/cloud/issues/1049)
* **ui:** one sidebar switcher for the current notebook, space, mailbox or base in every app ([#1059](https://github.com/k2b-dev/cloud/issues/1059)) ([9783993](https://github.com/k2b-dev/cloud/commit/9783993ffd04b327fc242c38a009a49a874a05e1)), closes [#1047](https://github.com/k2b-dev/cloud/issues/1047)


### Bug Fixes

* **ai:** find relevant memories for long messages too ([#1068](https://github.com/k2b-dev/cloud/issues/1068)) ([4a654ad](https://github.com/k2b-dev/cloud/commit/4a654ad605d74ce018a9b85bbe7ca11b0795abb3))
* **ai:** learn only about the person, skip sensitive data, keep project knowledge in projects, and use memories only when they matter ([#1062](https://github.com/k2b-dev/cloud/issues/1062)) ([e739ca3](https://github.com/k2b-dev/cloud/commit/e739ca38fec1a8f9dac44303b26eca2abd003357))
* **assistant:** build requested apps as Studio apps, quickly, instead of visualizations ([#1074](https://github.com/k2b-dev/cloud/issues/1074)) ([25409be](https://github.com/k2b-dev/cloud/commit/25409bef7810c7bea419c98fdf3f57ca0c6ad006)), closes [#1051](https://github.com/k2b-dev/cloud/issues/1051)
* **cloud:** keep outbox claims bounded when the outbox statistics are from an empty table ([#1070](https://github.com/k2b-dev/cloud/issues/1070)) ([2bc7772](https://github.com/k2b-dev/cloud/commit/2bc77727718a1b7e3c993e3a4f8c416cf4007ce6)), closes [#1046](https://github.com/k2b-dev/cloud/issues/1046)
* **mail:** end a move set after a time budget, not only after 50 moves ([#1014](https://github.com/k2b-dev/cloud/issues/1014)) ([738d198](https://github.com/k2b-dev/cloud/commit/738d1988752b9d36caf9ceccfa1b0ea024e78dc8)), closes [#982](https://github.com/k2b-dev/cloud/issues/982)
* **notebooks:** search finds word starts and ranks exact titles first ([#1077](https://github.com/k2b-dev/cloud/issues/1077)) ([0e3145b](https://github.com/k2b-dev/cloud/commit/0e3145bece0009454c90050814bb4e2a1a50839d))
* **spaces:** move Kanban cards by touch without selecting their text ([#1057](https://github.com/k2b-dev/cloud/issues/1057)) ([085adf6](https://github.com/k2b-dev/cloud/commit/085adf6279a6819de6fe0ca4dda18927554428ef)), closes [#1050](https://github.com/k2b-dev/cloud/issues/1050)
* **ssr:** fail the build when an island imports another island ([#1069](https://github.com/k2b-dev/cloud/issues/1069)) ([aea0429](https://github.com/k2b-dev/cloud/commit/aea0429f2fef9acf03c5df01bb79056433d56b4b))
* **ui:** keep the selected event beside the detail in the day and week views with dayHours ([#1076](https://github.com/k2b-dev/cloud/issues/1076)) ([5095e7f](https://github.com/k2b-dev/cloud/commit/5095e7fb4abce838fe6d0f7fbd11d9f201f52c3b)), closes [#1066](https://github.com/k2b-dev/cloud/issues/1066)
* **ui:** keep wide boards and tables tidy beside the detail panel ([#1015](https://github.com/k2b-dev/cloud/issues/1015)) ([2dd2777](https://github.com/k2b-dev/cloud/commit/2dd2777438e12cb59ae1fd7a9a1fa2adf4f8ac52)), closes [#1031](https://github.com/k2b-dev/cloud/issues/1031)
* **ui:** leave the focus where the person went when a slow quick create save closes ([#1072](https://github.com/k2b-dev/cloud/issues/1072)) ([b674abf](https://github.com/k2b-dev/cloud/commit/b674abf8a32700d9e35a07703e4df0d35188e08f)), closes [#1063](https://github.com/k2b-dev/cloud/issues/1063)
* **ui:** let the week's hours glide to a selected day and keep items clear of the hour gutter ([#1061](https://github.com/k2b-dev/cloud/issues/1061)) ([2361b12](https://github.com/k2b-dev/cloud/commit/2361b12049baf19cd18941230c36d18517ca859d))
* **ui:** sidebar switcher keeps app colors on phones, never covers or jumps around its trigger, and keeps one head height ([#1075](https://github.com/k2b-dev/cloud/issues/1075)) ([6eaef4b](https://github.com/k2b-dev/cloud/commit/6eaef4b7d46d1f94a38934eecd7b69011c7b2ad0))


### Performance Improvements

* **cloud:** render the app shell with at most four islands ([#1033](https://github.com/k2b-dev/cloud/issues/1033)) ([759266b](https://github.com/k2b-dev/cloud/commit/759266bc70bf702871832013dc3cfdaf98afff94))
* **cloud:** stop loading dayjs and big.js on pages that do not use them ([#1065](https://github.com/k2b-dev/cloud/issues/1065)) ([84fcc0b](https://github.com/k2b-dev/cloud/commit/84fcc0bb258aeb22f0e9152800c8c7411d82e65e))

## [0.39.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.38.0...cloud-v0.39.0) (2026-10-12)


### Features

* **ai:** chart groups with a shared cursor, more chart kinds and one render path ([#965](https://github.com/k2b-dev/cloud/issues/965)) ([98fd68a](https://github.com/k2b-dev/cloud/commit/98fd68af0d2a6c09a7bff6c6b858f27c493091a3))
* **ai:** explore a computed dataset in the chat with views, filters and comparison ([#986](https://github.com/k2b-dev/cloud/issues/986)) ([cf55b85](https://github.com/k2b-dev/cloud/commit/cf55b850f6a15d1c1f71cecf247dfac83aa54c3d))
* **ai:** serve Assistant models through an OpenAI-compatible endpoint with models-only keys ([#969](https://github.com/k2b-dev/cloud/issues/969)) ([fff481b](https://github.com/k2b-dev/cloud/commit/fff481bd88056531c9125745c25b867dcfd25c81))
* **ai:** show charts and tables computed in code runs without retyping their values ([#949](https://github.com/k2b-dev/cloud/issues/949)) ([49399e0](https://github.com/k2b-dev/cloud/commit/49399e0a7f3d9f4e0880697e60794bfa1f30e52f))
* **ai:** show key figures, record details and linked Cloud objects from code runs ([#972](https://github.com/k2b-dev/cloud/issues/972)) ([0898cc3](https://github.com/k2b-dev/cloud/commit/0898cc380ba2f7b77eee23286113a18bac56fbaa))
* **ai:** show the time on approval receipts, live and in history ([#959](https://github.com/k2b-dev/cloud/issues/959)) ([d585ebc](https://github.com/k2b-dev/cloud/commit/d585ebcdab91e4afd5e54f52f1553ee1acf21ce1)), closes [#810](https://github.com/k2b-dev/cloud/issues/810)
* **assistant:** keep Cloud skills compatible with Agent Skills ([#987](https://github.com/k2b-dev/cloud/issues/987)) ([a04da4b](https://github.com/k2b-dev/cloud/commit/a04da4b5343293851928c4535f124aab77de2580))
* **assistant:** let cld work with local files and folders ([#971](https://github.com/k2b-dev/cloud/issues/971)) ([0926d75](https://github.com/k2b-dev/cloud/commit/0926d756f3b7e042e4d32e98c6558976b19de240))
* **assistant:** run the Cloud Assistant in editors through ACP ([#980](https://github.com/k2b-dev/cloud/issues/980)) ([df00d89](https://github.com/k2b-dev/cloud/commit/df00d89d550913e072d7c019227aac23aef4b1ba))
* **chat:** create chats and manage direct members through Cloud access ([#1004](https://github.com/k2b-dev/cloud/issues/1004)) ([39303fa](https://github.com/k2b-dev/cloud/commit/39303fac072fed71487848d7e08e8200f706dfb7))
* **chat:** deliver live updates and recover after reconnects and gaps ([#1029](https://github.com/k2b-dev/cloud/issues/1029)) ([953aad1](https://github.com/k2b-dev/cloud/commit/953aad1bb7368f9acd6f2123e2b5d918a3923c38))
* **chat:** post messages in gapless order with idempotent retries ([#1017](https://github.com/k2b-dev/cloud/issues/1017)) ([33fe78d](https://github.com/k2b-dev/cloud/commit/33fe78db9156d5f6467564570d6e5da8f4f6de0c))
* **cloud-login:** approve Cloud actions from the Cloud Login app ([#973](https://github.com/k2b-dev/cloud/issues/973)) ([73eab63](https://github.com/k2b-dev/cloud/commit/73eab63fa6bafe4a840ed28adcf071f778d7c6ae))
* **cloud:** approve pending actions inside Cloud, in the owning app and in the Assistant ([#963](https://github.com/k2b-dev/cloud/issues/963)) ([cf15171](https://github.com/k2b-dev/cloud/commit/cf151710d46bceb04f21059f46179f63f1831c6f))
* **cloud:** keep Zod out of the mailbox first load and add a validator-free isCommandPath ([#1009](https://github.com/k2b-dev/cloud/issues/1009)) ([0843aec](https://github.com/k2b-dev/cloud/commit/0843aec9ec819891661e25d6d58d2d286757790e))
* **mail:** keep quotes and code blocks in sent Markdown mail ([#1022](https://github.com/k2b-dev/cloud/issues/1022)) ([ac68216](https://github.com/k2b-dev/cloud/commit/ac6821637c67bfbb6617c685cc2232d08d90a0b5))
* **mail:** keep the signature outside the editable mail body ([#967](https://github.com/k2b-dev/cloud/issues/967)) ([a46c9e3](https://github.com/k2b-dev/cloud/commit/a46c9e35c1c7254ecf5010c34ac86e1c61ef41f5))
* **mail:** move a sender's or domain's mail in bulk and list failed commands ([#1035](https://github.com/k2b-dev/cloud/issues/1035)) ([ae17250](https://github.com/k2b-dev/cloud/commit/ae172507d9dce4ac7d8c0a2d6364e33505ceb2e1)), closes [#487](https://github.com/k2b-dev/cloud/issues/487)
* **mail:** queue sender verification behind running provider work instead of rejecting it ([#956](https://github.com/k2b-dev/cloud/issues/956)) ([d6cbf8d](https://github.com/k2b-dev/cloud/commit/d6cbf8d8dbe738ac3ce2c321187c47a1782df4a2)), closes [#879](https://github.com/k2b-dev/cloud/issues/879)
* **mail:** show recent failed sync runs with their reasons ([#962](https://github.com/k2b-dev/cloud/issues/962)) ([bc98b91](https://github.com/k2b-dev/cloud/commit/bc98b916d3b4fbbd86ab2a785fb4e76598e6d60e)), closes [#877](https://github.com/k2b-dev/cloud/issues/877)
* **notebooks:** Enter, Backspace and list buttons behave like Docs ([#1019](https://github.com/k2b-dev/cloud/issues/1019)) ([7d48648](https://github.com/k2b-dev/cloud/commit/7d48648766008e4a0f51a08b56fd32251ebe628f))
* **notebooks:** list numbers repair themselves, indent without Tab, and move items with their sub-items ([#1010](https://github.com/k2b-dev/cloud/issues/1010)) ([6e7b973](https://github.com/k2b-dev/cloud/commit/6e7b9737dc7d0b599c53732e67385e6a8f9139e0))
* **notebooks:** lists indent by structure with guides and show numbers 1./a./i. like Book ([#1001](https://github.com/k2b-dev/cloud/issues/1001)) ([8015de4](https://github.com/k2b-dev/cloud/commit/8015de4a70239e9ed15938690a1c83ba8330f3bd))
* **notebooks:** one 44rem reading column and one typography for writing, reading and Book ([#1030](https://github.com/k2b-dev/cloud/issues/1030)) ([75a70f9](https://github.com/k2b-dev/cloud/commit/75a70f9385ecc671fe7a415cda8a181d3a848d45))
* **spaces:** day and week views with a 06:00 day start, folded nights and scrolling between days ([#1025](https://github.com/k2b-dev/cloud/issues/1025)) ([d8d1bdf](https://github.com/k2b-dev/cloud/commit/d8d1bdf8a9d3ae55601914f2b5601eef32bdeb7b))
* **spaces:** step through items with J and K while the detail panel is open ([#1040](https://github.com/k2b-dev/cloud/issues/1040)) ([d1d84b4](https://github.com/k2b-dev/cloud/commit/d1d84b40a9de586d02a01dac812f65b6c3353656))
* **ui:** give the detail panel the full height and drop page titles the sidebar already shows ([#1003](https://github.com/k2b-dev/cloud/issues/1003)) ([081daf9](https://github.com/k2b-dev/cloud/commit/081daf9c4497590c181648ac5d3f13de7cde5038))
* **ui:** show row actions only on the hovered row when a tablet has a mouse ([#989](https://github.com/k2b-dev/cloud/issues/989)) ([32bb9d0](https://github.com/k2b-dev/cloud/commit/32bb9d0dd118e86c9d6716280c7f82f0829d7124))


### Bug Fixes

* **ai:** let the model repair a malformed tool call instead of ending the turn silently ([#968](https://github.com/k2b-dev/cloud/issues/968)) ([6e28096](https://github.com/k2b-dev/cloud/commit/6e28096c5985aca6f0319e45f906f8cac0c6d834)), closes [#833](https://github.com/k2b-dev/cloud/issues/833)
* **ai:** stop chat compaction when the model provider stalls ([#993](https://github.com/k2b-dev/cloud/issues/993)) ([7b938cd](https://github.com/k2b-dev/cloud/commit/7b938cdfe0c7bb51e58c62dbee599d6f6afbc368)), closes [#960](https://github.com/k2b-dev/cloud/issues/960) [#961](https://github.com/k2b-dev/cloud/issues/961)
* **cloud:** mark required flags in cld help and document Mail template variables ([#951](https://github.com/k2b-dev/cloud/issues/951)) ([c69438b](https://github.com/k2b-dev/cloud/commit/c69438b9c9df8e3e29849689bfb9afa7f4a1b11f))
* **cloud:** update the MCP SDK past its OAuth credential advisory ([#988](https://github.com/k2b-dev/cloud/issues/988)) ([c019fc5](https://github.com/k2b-dev/cloud/commit/c019fc50835773159c23ff7e59d1dc44344a3401))
* **mail:** keep a mailbox sending when its saved design has a value the stricter CSS check rejects ([#966](https://github.com/k2b-dev/cloud/issues/966)) ([2813bf6](https://github.com/k2b-dev/cloud/commit/2813bf62858af5442754ff14404dee64f1ebbd3b))
* **mail:** keep move sets short so new mail arrives while a bulk move drains ([#984](https://github.com/k2b-dev/cloud/issues/984)) ([a2147f3](https://github.com/k2b-dev/cloud/commit/a2147f333bbf9db83516632baba858c2f23b6d65)), closes [#913](https://github.com/k2b-dev/cloud/issues/913)
* **mail:** let a folder sync bring in new mail on time while body hydration runs ([#999](https://github.com/k2b-dev/cloud/issues/999)) ([8079951](https://github.com/k2b-dev/cloud/commit/8079951778bc729006e77e1fbbed8f91e912e67b)), closes [#983](https://github.com/k2b-dev/cloud/issues/983)
* **mail:** run incoming automations once per message and never on an all-mail copy ([#950](https://github.com/k2b-dev/cloud/issues/950)) ([be81604](https://github.com/k2b-dev/cloud/commit/be816049432280d279da922cabea0ed2af01698b)), closes [#882](https://github.com/k2b-dev/cloud/issues/882)
* **mail:** send a long message with the built-in design when the mailbox design would make it too complex ([#1005](https://github.com/k2b-dev/cloud/issues/1005)) ([030c38f](https://github.com/k2b-dev/cloud/commit/030c38fdf31f03ff72bb3a0c7b65f516022ac069)), closes [#991](https://github.com/k2b-dev/cloud/issues/991)
* **mail:** show formatting warnings in the automatic-reply preview ([#1027](https://github.com/k2b-dev/cloud/issues/1027)) ([4672035](https://github.com/k2b-dev/cloud/commit/46720354cbf1d573104b4ef5f730509d08f5544b)), closes [#990](https://github.com/k2b-dev/cloud/issues/990)
* **notebooks:** hide a collaborator's name label after a few idle seconds ([#975](https://github.com/k2b-dev/cloud/issues/975)) ([3ba2233](https://github.com/k2b-dev/cloud/commit/3ba223318489612d0d455f19c3d163e07aa56279))
* **notebooks:** make text selection and collaborator cursors reliable in the editor ([#985](https://github.com/k2b-dev/cloud/issues/985)) ([d7f2a6b](https://github.com/k2b-dev/cloud/commit/d7f2a6bd34ba5b5758033eaee253c8950d7cf3bf))
* **scripts:** let the page-weight baseline accept the mirrored Bun image ([#1006](https://github.com/k2b-dev/cloud/issues/1006)) ([e358c33](https://github.com/k2b-dev/cloud/commit/e358c337840d1f2ce5964661af0e5eab5761c526))
* **spaces:** count a task as overdue from the day after its deadline in the List and My tasks ([#954](https://github.com/k2b-dev/cloud/issues/954)) ([0a3e7ef](https://github.com/k2b-dev/cloud/commit/0a3e7efbb99581449cc1287043fc163a20de2411)), closes [#818](https://github.com/k2b-dev/cloud/issues/818)
* **spaces:** count and order List groups across all matching items ([#964](https://github.com/k2b-dev/cloud/issues/964)) ([e72935c](https://github.com/k2b-dev/cloud/commit/e72935cad992eb6d32958895c74f33d9ac4cb84e))
* **spaces:** count only the shown month's entries in the month view ([#1008](https://github.com/k2b-dev/cloud/issues/1008)) ([ca62338](https://github.com/k2b-dev/cloud/commit/ca623383e463b741733387d72f9ce0fb5dfb7dd0)), closes [#809](https://github.com/k2b-dev/cloud/issues/809)
* **spaces:** move Kanban cards with the keyboard from their grip ([#1024](https://github.com/k2b-dev/cloud/issues/1024)) ([1219c21](https://github.com/k2b-dev/cloud/commit/1219c21147cd435570061588898f6ccbd192839d)), closes [#821](https://github.com/k2b-dev/cloud/issues/821)
* **spaces:** show a completed item's status in its column's color in the Table ([#1002](https://github.com/k2b-dev/cloud/issues/1002)) ([8fbba5b](https://github.com/k2b-dev/cloud/commit/8fbba5bff62202d9eebda04f86c36cd6d1c55de9)), closes [#823](https://github.com/k2b-dev/cloud/issues/823)
* **spaces:** show the Kanban card grip and claim button on touch screens, with 44 px targets ([#1011](https://github.com/k2b-dev/cloud/issues/1011)) ([7758751](https://github.com/k2b-dev/cloud/commit/7758751e33e92a8c47f5cbeeb37df89c46206ebf)), closes [#819](https://github.com/k2b-dev/cloud/issues/819) [#820](https://github.com/k2b-dev/cloud/issues/820)
* **spaces:** translate Kanban and List labels and call the List view "List" everywhere ([#958](https://github.com/k2b-dev/cloud/issues/958)) ([3649fbc](https://github.com/k2b-dev/cloud/commit/3649fbc299dc2e51c1d0672f96f2b704f2c8b898))
* **ui:** give sidebar rows the same inset on the right as on the left ([#974](https://github.com/k2b-dev/cloud/issues/974)) ([514b9f9](https://github.com/k2b-dev/cloud/commit/514b9f9a8dff7b3f656e18becaaef77cbd54a067))
* **ui:** keep the conversation composer's placeholder on one line on phones ([#995](https://github.com/k2b-dev/cloud/issues/995)) ([3cbd442](https://github.com/k2b-dev/cloud/commit/3cbd4429aaa6bcad3e7e653157d323b3a05af34c))
* **ui:** keep the selected week or day calendar event beside the tablet detail drawer ([#1032](https://github.com/k2b-dev/cloud/issues/1032)) ([f220f1e](https://github.com/k2b-dev/cloud/commit/f220f1ec0679d9906dc6f9feb5613b33c4bd21d3)), closes [#945](https://github.com/k2b-dev/cloud/issues/945)
* **ui:** let one Escape close a dialog whose first field is a Combobox ([#970](https://github.com/k2b-dev/cloud/issues/970)) ([c68cb37](https://github.com/k2b-dev/cloud/commit/c68cb375599197df0722c0bbeebe4e313f5d2628))


### Performance Improvements

* **notebooks:** show the note text in the first paint ([#1039](https://github.com/k2b-dev/cloud/issues/1039)) ([18dae60](https://github.com/k2b-dev/cloud/commit/18dae60e3e5c7df2c34ee54202e4153247088af9))

## [0.38.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.37.0...cloud-v0.38.0) (2026-10-11)


### Features

* **ai:** ask once per website and per chat instead of for every request ([#861](https://github.com/k2b-dev/cloud/issues/861)) ([52fe800](https://github.com/k2b-dev/cloud/commit/52fe8003e1109c69b8f5e1c863da17145ae844a6))
* **ai:** write Studio source as top-level text so providers cannot cut files to their first line ([#940](https://github.com/k2b-dev/cloud/issues/940)) ([9557a82](https://github.com/k2b-dev/cloud/commit/9557a8244f2d5817f00f0418e6659f0f5fda3be9)), closes [#884](https://github.com/k2b-dev/cloud/issues/884)
* **assistant:** make cld assistant a comfortable line-based agent with permissions and more slash commands ([#938](https://github.com/k2b-dev/cloud/issues/938)) ([29b475d](https://github.com/k2b-dev/cloud/commit/29b475d6fbdcd1646cac063d634f24a24fb48a1b))
* **cli:** let plugins declare short module aliases and command shortcuts ([#947](https://github.com/k2b-dev/cloud/issues/947)) ([75b2ce2](https://github.com/k2b-dev/cloud/commit/75b2ce2bf9621efca926b269a95a3b1bad957e11))
* **cloud:** record every pending approval as one platform request with scope, binding and expiry ([#943](https://github.com/k2b-dev/cloud/issues/943)) ([e5d874c](https://github.com/k2b-dev/cloud/commit/e5d874c003144fd02116bbf2908f919e10915843))
* **cloud:** use the whole window on tablets and laptops, and show the way up to the pages above ([#908](https://github.com/k2b-dev/cloud/issues/908)) ([677cf5d](https://github.com/k2b-dev/cloud/commit/677cf5dbde0dd7f66f2f91a7826f3aad9ae6ea52))
* **dashboard:** one board of widgets in three sizes that people can arrange themselves ([#885](https://github.com/k2b-dev/cloud/issues/885)) ([0ff5872](https://github.com/k2b-dev/cloud/commit/0ff5872d5f558b41b27dfa43b50e7d3da6f4b67e))
* **mail:** keep conversations that must not be deleted ([#795](https://github.com/k2b-dev/cloud/issues/795)) ([5bf51dd](https://github.com/k2b-dev/cloud/commit/5bf51dda16fa57f113b03533f0ec2580fa5ce5ac))
* **mail:** keep phone links, let mailbox CSS win, and report what email removes from a message ([#946](https://github.com/k2b-dev/cloud/issues/946)) ([82132c0](https://github.com/k2b-dev/cloud/commit/82132c09bd1c95335973ac393a1de6f86ba78c25))
* **mail:** re-run automations for messages whose earlier run failed ([#941](https://github.com/k2b-dev/cloud/issues/941)) ([3a62d00](https://github.com/k2b-dev/cloud/commit/3a62d00b84df4e7db6f30653a7b408d7cfda5eec)), closes [#914](https://github.com/k2b-dev/cloud/issues/914)
* **notebooks:** one sidebar instead of the Navigator and simple modes ([#916](https://github.com/k2b-dev/cloud/issues/916)) ([42df3f6](https://github.com/k2b-dev/cloud/commit/42df3f610df8daad48a0edaaec9984a6e7aa7cc0))
* **spaces:** give ticking a task off hover feedback, a short animation, and Undo ([#906](https://github.com/k2b-dev/cloud/issues/906)) ([6e85414](https://github.com/k2b-dev/cloud/commit/6e85414594e375bdac11f2b9569edfacb343e279))
* **spaces:** let claimed tasks move between Kanban columns and let any writer take a claim over ([#835](https://github.com/k2b-dev/cloud/issues/835)) ([7875d2b](https://github.com/k2b-dev/cloud/commit/7875d2b596ccb56681999ec3cf1cbb9af1f2c0ee))
* **ui:** float the workspace detail panel instead of docking it ([#934](https://github.com/k2b-dev/cloud/issues/934)) ([cf25e0b](https://github.com/k2b-dev/cloud/commit/cf25e0b06f009dda6a8c51321bdfd7ce31e9147f))
* **ui:** keep drags from selecting page text on iPad ([#902](https://github.com/k2b-dev/cloud/issues/902)) ([d65a827](https://github.com/k2b-dev/cloud/commit/d65a827d24a8a7fa10589d07be52e8dc561a1ea4))


### Bug Fixes

* **ai:** align the expanded work flush left and fold repeated steps into one row ([#928](https://github.com/k2b-dev/cloud/issues/928)) ([ffa193b](https://github.com/k2b-dev/cloud/commit/ffa193be5202be3ae74908df3aa3897f701f929a))
* **ai:** show the status text of a running turn quietly so it does not look like the answer ([#933](https://github.com/k2b-dev/cloud/issues/933)) ([b0832f1](https://github.com/k2b-dev/cloud/commit/b0832f1c74ce8c8379167742ba86dc3dd25c5a77))
* **assistant:** keep cld approval prompts consistent and safe in the terminal ([#910](https://github.com/k2b-dev/cloud/issues/910)) ([064ba54](https://github.com/k2b-dev/cloud/commit/064ba542d5c93a88571a6042ffa00e8fedfaf538))
* **assistant:** let one website approval cover a Studio app that reads with harmless headers ([#904](https://github.com/k2b-dev/cloud/issues/904)) ([407696c](https://github.com/k2b-dev/cloud/commit/407696cef84c2a60d39276153fc8b051807a92c7))
* **cloud:** keep Cloud pages within the window when vh is taller ([#880](https://github.com/k2b-dev/cloud/issues/880)) ([5fbe2dc](https://github.com/k2b-dev/cloud/commit/5fbe2dc414c38c48ea7ee7808b03fadf2199b036))
* **cloud:** keep pop-out windows and public displays within the window when vh is taller ([#948](https://github.com/k2b-dev/cloud/issues/948)) ([8670aa2](https://github.com/k2b-dev/cloud/commit/8670aa252abc81f67b8fe64720722d12637b0266)), closes [#881](https://github.com/k2b-dev/cloud/issues/881)
* **cloud:** only follow the way up to a URL on this origin ([#927](https://github.com/k2b-dev/cloud/issues/927)) ([8777efa](https://github.com/k2b-dev/cloud/commit/8777efa72de194e6958d16a514449280c43d4f59))
* **dev:** give the development Postgres 1 GB of shared memory ([#912](https://github.com/k2b-dev/cloud/issues/912)) ([159bfa8](https://github.com/k2b-dev/cloud/commit/159bfa832f87a0ac064952055aa86e4019b90a3e))
* **mail:** let a folder sync keep its turn on the provider lease between its batches ([#942](https://github.com/k2b-dev/cloud/issues/942)) ([01164ea](https://github.com/k2b-dev/cloud/commit/01164ea1183ca715118508ed16807e3a2b5efd9f))
* **mail:** let incoming automations move messages instead of cancelling their commands ([#899](https://github.com/k2b-dev/cloud/issues/899)) ([23ff84d](https://github.com/k2b-dev/cloud/commit/23ff84d044a19610e90abda051cec7ee60a69dcd)), closes [#876](https://github.com/k2b-dev/cloud/issues/876)
* **mail:** never let a hand-edited signature break preview or sending ([#903](https://github.com/k2b-dev/cloud/issues/903)) ([1049363](https://github.com/k2b-dev/cloud/commit/10493630468086c8294b0d5e572153d5073fa3f1))
* **mail:** open Focus views instantly and read them in about 100 ms in large mailboxes ([#909](https://github.com/k2b-dev/cloud/issues/909)) ([2852300](https://github.com/k2b-dev/cloud/commit/285230061e07c727c6cc2cf2ec708bbb594bd67a))
* **mail:** preset the Sent and Drafts folders so sender identities can be verified ([#939](https://github.com/k2b-dev/cloud/issues/939)) ([64720c1](https://github.com/k2b-dev/cloud/commit/64720c1d423d0e05ea54665e886a10db3b8b881c)), closes [#878](https://github.com/k2b-dev/cloud/issues/878)
* **notebooks:** keep the editor still when a checklist box is ticked with the mouse ([#900](https://github.com/k2b-dev/cloud/issues/900)) ([cb3b91b](https://github.com/k2b-dev/cloud/commit/cb3b91b7e03002bc74facfd3c227d44e7f7448c1))
* **notebooks:** render headings, tables, links and other smart markers in long notes once the editor has parsed them ([#905](https://github.com/k2b-dev/cloud/issues/905)) ([b043383](https://github.com/k2b-dev/cloud/commit/b04338381182e17b5b20b7a25f735aeefafefb11))
* **spaces:** reload only the Kanban columns a live change touches ([#937](https://github.com/k2b-dev/cloud/issues/937)) ([3dc2886](https://github.com/k2b-dev/cloud/commit/3dc2886be0ef1308e7bf627a106d3f8161bc4674)), closes [#822](https://github.com/k2b-dev/cloud/issues/822)
* **ui:** open hover previews only for the row still under the mouse ([#883](https://github.com/k2b-dev/cloud/issues/883)) ([d9718f7](https://github.com/k2b-dev/cloud/commit/d9718f7695d46b7aff46e33584f6533f619f5e9f))


### Performance Improvements

* **ui:** split the message catalog per component family so small imports stay small ([#936](https://github.com/k2b-dev/cloud/issues/936)) ([b8373dc](https://github.com/k2b-dev/cloud/commit/b8373dc432eea88a183ad652b3e09d90c722ba74)), closes [#841](https://github.com/k2b-dev/cloud/issues/841)

## [0.37.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.36.0...cloud-v0.37.0) (2026-10-10)


### ⚠ BREAKING CHANGES

* **mail:** let conversations have several assignees and grant access to assigned conversations only ([#830](https://github.com/k2b-dev/cloud/issues/830))

### Features

* **ai:** show charts directly in the chat without building an app ([#847](https://github.com/k2b-dev/cloud/issues/847)) ([18a129d](https://github.com/k2b-dev/cloud/commit/18a129dcb05d9ed4043a7a416b2c6cca727997c6))
* **capabilities:** let apps word their own approval and receipt sentences ([#846](https://github.com/k2b-dev/cloud/issues/846)) ([cc5a4d6](https://github.com/k2b-dev/cloud/commit/cc5a4d69d03f42f10ebd67b3b91ab0bd83c7386b)), closes [#811](https://github.com/k2b-dev/cloud/issues/811)
* **cloud:** let apps ship their own Assistant skills ([#840](https://github.com/k2b-dev/cloud/issues/840)) ([d0b1ac6](https://github.com/k2b-dev/cloud/commit/d0b1ac6db6d3199b072684704f84dc0a74d6a506))
* **cloud:** show Help only to people who may open the app ([#827](https://github.com/k2b-dev/cloud/issues/827)) ([cce4f28](https://github.com/k2b-dev/cloud/commit/cce4f280fc39e5b90647bccebef4ac2dbbde90dd))
* **dashboard:** stream widgets in as they load instead of failing the whole board ([#831](https://github.com/k2b-dev/cloud/issues/831)) ([e7ff2ce](https://github.com/k2b-dev/cloud/commit/e7ff2ce2c13a4a6e2e49fc4c2ef7b9a236ca78b9))
* **mail:** let conversations have several assignees and grant access to assigned conversations only ([#830](https://github.com/k2b-dev/cloud/issues/830)) ([631c73a](https://github.com/k2b-dev/cloud/commit/631c73a05bf8eafe74b0af61920237657678193a))
* **spaces:** remove the timeline view ([#798](https://github.com/k2b-dev/cloud/issues/798)) ([ca4f890](https://github.com/k2b-dev/cloud/commit/ca4f89045130cca74bc75107b153b534fb0b3c20))
* **spaces:** select days, create over a range, and show long events as one bar in the month view ([#826](https://github.com/k2b-dev/cloud/issues/826)) ([ed10713](https://github.com/k2b-dev/cloud/commit/ed1071320af6a09e177d4115f15328bcfb7bc8a7))
* **ui:** mark today in every date picker ([#839](https://github.com/k2b-dev/cloud/issues/839)) ([de47b30](https://github.com/k2b-dev/cloud/commit/de47b3010ac5a6f0ef32aff638edaa30dadf50d2))


### Bug Fixes

* **ai:** keep code runs from failing while they wait for an approval ([#832](https://github.com/k2b-dev/cloud/issues/832)) ([cbdaa0f](https://github.com/k2b-dev/cloud/commit/cbdaa0fee308e890fd940b242d8d2ce6c78bc2f2))
* **notebooks:** count lines through a mirror file as the file shows them, in cat and edit ([#802](https://github.com/k2b-dev/cloud/issues/802)) ([de3f6d2](https://github.com/k2b-dev/cloud/commit/de3f6d23d2d547ae07eae6f35d8d43c1da7469cc))
* **ui:** keep busy buttons at their width and name them by their loading label ([#845](https://github.com/k2b-dev/cloud/issues/845)) ([1bd875a](https://github.com/k2b-dev/cloud/commit/1bd875ae479b276cdcea6e3d11a1f95cc1257325))
* **ui:** show bare dialogs on iPad instead of only blurring the page ([#799](https://github.com/k2b-dev/cloud/issues/799)) ([285b00f](https://github.com/k2b-dev/cloud/commit/285b00ff6b655443e468bf6e167a82ad5ffd2fec))


### Performance Improvements

* keep Zod, KaTeX, Liquid and on-demand dialogs out of the shell and Mail first load ([#851](https://github.com/k2b-dev/cloud/issues/851)) ([90d919a](https://github.com/k2b-dev/cloud/commit/90d919ac1ab8ca65c8b99d0e7617824c73ce9e69))

## [0.36.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.35.0...cloud-v0.36.0) (2026-10-09)


### Features

* **ui:** add swipe, long-press and double-tap gestures ([#786](https://github.com/k2b-dev/cloud/issues/786)) ([6f72eae](https://github.com/k2b-dev/cloud/commit/6f72eae8d64a6d9f5a728a93e6cee31e83a04579))


### Bug Fixes

* **cloud:** document the Postgres outbox and public HTTPS fetch, and end an outbox batch with its claim ([#787](https://github.com/k2b-dev/cloud/issues/787)) ([d613448](https://github.com/k2b-dev/cloud/commit/d6134480ce7f2ce3f3fe1cd488a30896d76f3899))
* **scripts:** run one heavy check or test run per machine with bounded type checkers ([#791](https://github.com/k2b-dev/cloud/issues/791)) ([bbc4932](https://github.com/k2b-dev/cloud/commit/bbc493290e9088dbbf2c3f14b4ea141a6609eca5))
* **ui:** keep phone keyboards from capitalizing user names and addresses ([#792](https://github.com/k2b-dev/cloud/issues/792)) ([5b9b9a1](https://github.com/k2b-dev/cloud/commit/5b9b9a14d91593014a8f1f71e50d4e5e650b2a6b))
* **ui:** keep short table columns readable next to long ones ([#785](https://github.com/k2b-dev/cloud/issues/785)) ([4f12a78](https://github.com/k2b-dev/cloud/commit/4f12a7807795dc66e68e38d834bb7be4e8ed2967))
* **ui:** keep the chat composer's formatting row short and aligned with the field ([#789](https://github.com/k2b-dev/cloud/issues/789)) ([ae018fc](https://github.com/k2b-dev/cloud/commit/ae018fc7a8a27389aaad7bd33aeb89f78d2ed607))

## [0.35.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.34.0...cloud-v0.35.0) (2026-10-09)


### Features

* **access:** let the permission editor count managers as the service does ([#775](https://github.com/k2b-dev/cloud/issues/775)) ([f82f707](https://github.com/k2b-dev/cloud/commit/f82f7077c7d3d4681aa4ee2b3641dcd59b459b09))
* **ai:** notice when an offer fits and tell the Assistant, so weaker models make it too ([#780](https://github.com/k2b-dev/cloud/issues/780)) ([ec3d0e3](https://github.com/k2b-dev/cloud/commit/ec3d0e379607af21c306e26015c96087465e2c9f))
* **ai:** show the Studio check calmly in the chat ([#766](https://github.com/k2b-dev/cloud/issues/766)) ([f3c6342](https://github.com/k2b-dev/cloud/commit/f3c63426d16e2ffe512f4b08b4ac9463ca53e03f))
* **ai:** update nessi to 0.17 for clean failed turns and provider-stopped answers ([#741](https://github.com/k2b-dev/cloud/issues/741)) ([2ba86f9](https://github.com/k2b-dev/cloud/commit/2ba86f9533b43a330fe15a4f2821fb44f885f5fb))
* **assistant:** catch misaligned layouts and check the whole page before a Studio app is shown ([#758](https://github.com/k2b-dev/cloud/issues/758)) ([1598f02](https://github.com/k2b-dev/cloud/commit/1598f02a789cc401e3d74409226d573155e8aeaa))
* attach files from Cloud apps in Spaces, Grids, Notebooks and Assistant ([#749](https://github.com/k2b-dev/cloud/issues/749)) ([435d7ae](https://github.com/k2b-dev/cloud/commit/435d7aedea05cf4ab42d7911e2b2fc57c2f84815))
* **chat:** add the chat app behind an unreleased Compose profile ([#750](https://github.com/k2b-dev/cloud/issues/750)) ([5e71315](https://github.com/k2b-dev/cloud/commit/5e71315799a0dd0fa2fa4498177d626737f24132))
* **cloud:** bound Liquid render time and output size separately ([#759](https://github.com/k2b-dev/cloud/issues/759)) ([ce861a7](https://github.com/k2b-dev/cloud/commit/ce861a7bb8377035320b11061cd8f178c119fa30))
* **cloud:** keep bearer tokens in URLs out of logs and gateway telemetry ([#747](https://github.com/k2b-dev/cloud/issues/747)) ([817b341](https://github.com/k2b-dev/cloud/commit/817b34198c489a83f27fe338dfbd66842d73f50f))
* **cloud:** remove location data from photos embedded in notes and comments ([#757](https://github.com/k2b-dev/cloud/issues/757)) ([deb0f00](https://github.com/k2b-dev/cloud/commit/deb0f00cfd5b35afd3258c02d483b2749896ceae))
* **cloud:** show a calm error state instead of a frozen app view ([#740](https://github.com/k2b-dev/cloud/issues/740)) ([1fd7220](https://github.com/k2b-dev/cloud/commit/1fd7220f21382424ded073a5e843a02949a25930))
* **layout:** show app badges in the rail and app grid ([#769](https://github.com/k2b-dev/cloud/issues/769)) ([9f9587b](https://github.com/k2b-dev/cloud/commit/9f9587b9ff5de6207ba5c485d48fbea45875face))
* **notifications:** add do not disturb and quiet hours for every app ([#779](https://github.com/k2b-dev/cloud/issues/779)) ([ddce3b0](https://github.com/k2b-dev/cloud/commit/ddce3b07c7067cf8306a4436cf417bf8c94b5b9b))
* **notifications:** allow message previews in push payloads ([#762](https://github.com/k2b-dev/cloud/issues/762)) ([8f086b7](https://github.com/k2b-dev/cloud/commit/8f086b7b984683034d9baafcc76cc57d097ae023))
* **notifications:** group browser notifications and show an app badge ([#752](https://github.com/k2b-dev/cloud/issues/752)) ([9c4d77e](https://github.com/k2b-dev/cloud/commit/9c4d77ee0900d53eaf0fc15053c036cb8a895c09))
* **oauth:** approve a device or app on a calm, centered page ([#755](https://github.com/k2b-dev/cloud/issues/755)) ([baff695](https://github.com/k2b-dev/cloud/commit/baff695581dcc4a1217d7096f177cdccdaf83cbb))
* save attachments into Files from Mail and other apps ([#765](https://github.com/k2b-dev/cloud/issues/765)) ([a6d9ae9](https://github.com/k2b-dev/cloud/commit/a6d9ae939a94886750904160ab904524b1e79d45))
* **spaces:** add a timeline calendar view ([#763](https://github.com/k2b-dev/cloud/issues/763)) ([fae29fa](https://github.com/k2b-dev/cloud/commit/fae29fa06de80b69059ab04f794ff7eedde59a76))
* **spaces:** add task and event templates ([#764](https://github.com/k2b-dev/cloud/issues/764)) ([8c98ecd](https://github.com/k2b-dev/cloud/commit/8c98ecd44e17bf517554caad1c74eb9051d2b076))
* **spaces:** color calendar items by their tags and choose what the color shows ([#754](https://github.com/k2b-dev/cloud/issues/754)) ([c396691](https://github.com/k2b-dev/cloud/commit/c3966915d0fdaaef59182a7d75d99f8035dcf5aa))
* **spaces:** say which tasks are overdue in task lists ([#774](https://github.com/k2b-dev/cloud/issues/774)) ([9dcfb7e](https://github.com/k2b-dev/cloud/commit/9dcfb7e2040d1206ea634ffe4e0287811a8362b3))
* **spaces:** show overdue and undated tasks under the timeline ([#773](https://github.com/k2b-dev/cloud/issues/773)) ([d7168ea](https://github.com/k2b-dev/cloud/commit/d7168ea01de889b2f21bb3cade436c1ac69f799e))
* **ui:** add a resource card that keeps its height in every state ([#746](https://github.com/k2b-dev/cloud/issues/746)) ([01c1a95](https://github.com/k2b-dev/cloud/commit/01c1a95d60fff513fa574bec9f1384584ce0c974))
* **ui:** add a SignatureInput that draws with finger, pen or mouse or types the name ([#782](https://github.com/k2b-dev/cloud/issues/782)) ([b85ebd8](https://github.com/k2b-dev/cloud/commit/b85ebd8bef26699613b8e3c56d209944b17f7efc)), closes [#708](https://github.com/k2b-dev/cloud/issues/708)
* **ui:** add a Timeline that shows time as a continuous filmstrip ([#751](https://github.com/k2b-dev/cloud/issues/751)) ([fe0980d](https://github.com/k2b-dev/cloud/commit/fe0980d684e6b0a7596737aa8abd18e9cd3658da))
* **ui:** add an emoji picker with search, recents and skin tones ([#778](https://github.com/k2b-dev/cloud/issues/778)) ([1e291a9](https://github.com/k2b-dev/cloud/commit/1e291a9b5e3f4dc69b25a50bdef30ddef97f89c0))
* **ui:** grow the chat composer from one line with formatting on demand ([#770](https://github.com/k2b-dev/cloud/issues/770)) ([d5e7ff2](https://github.com/k2b-dev/cloud/commit/d5e7ff2c5f4b222ec20a59ac3756728f165274ba))
* **ui:** show counts, dots and mention marks in sidebar items ([#756](https://github.com/k2b-dev/cloud/issues/756)) ([16122af](https://github.com/k2b-dev/cloud/commit/16122afd3883741c79911ef6753758160443742d))


### Bug Fixes

* **ai:** keep Assistant turns working when an older CLI offers retired client tools ([#760](https://github.com/k2b-dev/cloud/issues/760)) ([f9598e7](https://github.com/k2b-dev/cloud/commit/f9598e74585ef1c358bb5fb64fe426ef7283f6f9))
* **ai:** keep scheduled runs inside their grants instead of failing on a tool they may not use ([#776](https://github.com/k2b-dev/cloud/issues/776)) ([5b1f50e](https://github.com/k2b-dev/cloud/commit/5b1f50eae763bc74165dbb06812632530e1fcc28))
* **ai:** offer audio transcription only when it can run and say why when it cannot ([#748](https://github.com/k2b-dev/cloud/issues/748)) ([f63fc3f](https://github.com/k2b-dev/cloud/commit/f63fc3fcb10cd45b546437ac89a41e7f0effcba1))
* **ai:** stop learning from archived chats ([#743](https://github.com/k2b-dev/cloud/issues/743)) ([28e8ba1](https://github.com/k2b-dev/cloud/commit/28e8ba134d1a8795c9fab2a0e1cf32cca43f543b))
* **assistant:** keep CLI replies readable and chat titles as given ([#761](https://github.com/k2b-dev/cloud/issues/761)) ([c20e88c](https://github.com/k2b-dev/cloud/commit/c20e88c9e4ffe0dc9de60a3e45301a518913c58e))
* **gateway:** keep proxied requests on the app's own origin ([#777](https://github.com/k2b-dev/cloud/issues/777)) ([01ab1b4](https://github.com/k2b-dev/cloud/commit/01ab1b463db5f86e31e0571ddc5033b9e7e083e0))
* **mail:** stop stale statistics from slowing incoming automation backfills ([#742](https://github.com/k2b-dev/cloud/issues/742)) ([9c8e839](https://github.com/k2b-dev/cloud/commit/9c8e8392517eee1664aa142f002cd70539ca0ceb))
* **spaces:** load video tiles only in the browser so WebKit pages cannot freeze ([#781](https://github.com/k2b-dev/cloud/issues/781)) ([53d6b41](https://github.com/k2b-dev/cloud/commit/53d6b412f2bc5c86cd57d81461a39ab6597cc92f))
* **ui:** keep PdfPreview loading until the PDF has loaded and explain a missing viewer ([#767](https://github.com/k2b-dev/cloud/issues/767)) ([938dbb1](https://github.com/k2b-dev/cloud/commit/938dbb14c1979e6349feeb3c0fe1f67f56979fd8))
* **ui:** make a renewed VideoPlayer address continue where it stopped in WebKit ([#768](https://github.com/k2b-dev/cloud/issues/768)) ([be7b95c](https://github.com/k2b-dev/cloud/commit/be7b95ce52dd64600700207af4f37d706e5b2a37))

## [0.34.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.33.0...cloud-v0.34.0) (2026-10-08)


### ⚠ BREAKING CHANGES

* **assistant:** Studio apps are plain HTML ([#716](https://github.com/k2b-dev/cloud/issues/716))

### Features

* **ai:** calm, clear Assistant surfaces ([#719](https://github.com/k2b-dev/cloud/issues/719)) ([400da10](https://github.com/k2b-dev/cloud/commit/400da1004a259e12135050f249f565d45fe4de9b))
* **ai:** keep failed turns visible with a clear next step ([#712](https://github.com/k2b-dev/cloud/issues/712)) ([2edd0da](https://github.com/k2b-dev/cloud/commit/2edd0da4d48a98ade02a23a4604f4c81a1abdce6))
* **ai:** tell the Assistant what users see and suggest next steps ([#720](https://github.com/k2b-dev/cloud/issues/720)) ([37b8839](https://github.com/k2b-dev/cloud/commit/37b883986d85916c809a9a95d88220ff29e15f8b))
* **assistant:** check every Studio app before it is shown ([#723](https://github.com/k2b-dev/cloud/issues/723)) ([e5ec357](https://github.com/k2b-dev/cloud/commit/e5ec357b61f127b802d167be5d6df7e1024d79fb))
* **assistant:** Studio apps are plain HTML ([#716](https://github.com/k2b-dev/cloud/issues/716)) ([6863ebc](https://github.com/k2b-dev/cloud/commit/6863ebc843a82d0ac4d05fda5614adeacf842439))
* **cloud:** let apps send mail and read their send log ([#717](https://github.com/k2b-dev/cloud/issues/717)) ([3a9da9a](https://github.com/k2b-dev/cloud/commit/3a9da9af2fd242b81000f14c7734aa27b5ec9da4))
* **cloud:** mark bounced mail from delivery reports ([#734](https://github.com/k2b-dev/cloud/issues/734)) ([97fd6a7](https://github.com/k2b-dev/cloud/commit/97fd6a79f02cfeaef807f8a4e92b59f400989746))
* **cloud:** send mail in the background with pacing and retries ([#721](https://github.com/k2b-dev/cloud/issues/721)) ([05dc7d1](https://github.com/k2b-dev/cloud/commit/05dc7d117e6f5431754b1c7ce64989b4898872f6))
* **filesv2:** play videos in Files and attach them in Spaces ([#714](https://github.com/k2b-dev/cloud/issues/714)) ([6cd619d](https://github.com/k2b-dev/cloud/commit/6cd619dd4fa1a17a1b3d6e8ad7d12024f38cb610))
* **notebooks:** let writers order notes by hand ([#731](https://github.com/k2b-dev/cloud/issues/731)) ([0835dee](https://github.com/k2b-dev/cloud/commit/0835dee1ebedd72323089d1156abf62b98245f5e))
* **notebooks:** list the homepage note in the tree with a home icon ([#726](https://github.com/k2b-dev/cloud/issues/726)) ([304d103](https://github.com/k2b-dev/cloud/commit/304d1031d681735c88286bc8e95f0623397ec86a))
* **notifications:** deliver email through the default sender profile ([#725](https://github.com/k2b-dev/cloud/issues/725)) ([ab9f999](https://github.com/k2b-dev/cloud/commit/ab9f999aad1437b42ce685fe41a37bcde54ccf04))
* **ui:** calm reference pills and quiet links in every Markdown view ([#733](https://github.com/k2b-dev/cloud/issues/733)) ([4b00e92](https://github.com/k2b-dev/cloud/commit/4b00e92e52a9a54e28b4020732e96fe830d46be9))
* **ui:** drop files anywhere on the page, not into a thin strip ([#718](https://github.com/k2b-dev/cloud/issues/718)) ([732e64a](https://github.com/k2b-dev/cloud/commit/732e64a49cacf2fcd2608200a18da6815cba2a75))


### Bug Fixes

* **core:** keep Core boot migrations from failing when replicas race on a new schema ([#732](https://github.com/k2b-dev/cloud/issues/732)) ([6c07b51](https://github.com/k2b-dev/cloud/commit/6c07b516fbdb9008f63baed4588c7831943e568b))
* **mail:** give read-only users the mailbox details in the compose slot ([#728](https://github.com/k2b-dev/cloud/issues/728)) ([652c90f](https://github.com/k2b-dev/cloud/commit/652c90ff84fdd686b37064f5932d9c6218cdc408))
* **spaces:** confirm saved blockers and say how many people a task really has ([#736](https://github.com/k2b-dev/cloud/issues/736)) ([c481d05](https://github.com/k2b-dev/cloud/commit/c481d05e2143629b0e46c3693c1358a57b4a564f))
* **ui:** give table lines and hover highlights one consistent width ([#722](https://github.com/k2b-dev/cloud/issues/722)) ([e9bd63e](https://github.com/k2b-dev/cloud/commit/e9bd63e84a6208cdca8e2f0b947a720823da142e))
* **ui:** make the VideoPlayer playback tests reach the end reliably in WebKit ([#724](https://github.com/k2b-dev/cloud/issues/724)) ([be41bb8](https://github.com/k2b-dev/cloud/commit/be41bb81d87af0e29e9199cbd0f942897ee35021))

## [0.33.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.32.0...cloud-v0.33.0) (2026-10-07)


### ⚠ BREAKING CHANGES

* **assistant:** give Studio scripts and actions one cloud.* library ([#705](https://github.com/k2b-dev/cloud/issues/705))

### Features

* **ai:** end looping or long turns with an answer ([#704](https://github.com/k2b-dev/cloud/issues/704)) ([781f4e6](https://github.com/k2b-dev/cloud/commit/781f4e6d60973a6312861a3ef4e514d748e16bde))
* **ai:** offer Skills for recurring work ([#709](https://github.com/k2b-dev/cloud/issues/709)) ([d884e21](https://github.com/k2b-dev/cloud/commit/d884e211ce7265607055552c3ef203c11f751e70))
* **ai:** set the thinking level, extra headers and extra parameters per model ([#711](https://github.com/k2b-dev/cloud/issues/711)) ([28fec41](https://github.com/k2b-dev/cloud/commit/28fec411e9f75d5d299a55aa8ba2a8d9ebc614e0))
* **ai:** show chat results first in an always-available sidebar ([#699](https://github.com/k2b-dev/cloud/issues/699)) ([616e3c2](https://github.com/k2b-dev/cloud/commit/616e3c2199b1a6887fb5b235bbd6b9ad71f0aef8))
* **assistant:** give Studio scripts and actions one cloud.* library ([#705](https://github.com/k2b-dev/cloud/issues/705)) ([730d9dc](https://github.com/k2b-dev/cloud/commit/730d9dcc60471cec1856fd29a5bba8699dd9875a))
* **core:** manage outgoing mail sender profiles ([#710](https://github.com/k2b-dev/cloud/issues/710)) ([967022a](https://github.com/k2b-dev/cloud/commit/967022a630204a559ebc2c0aea141a7c448f0f3b))
* **mail:** show mailbox details to everyone who can read it ([#703](https://github.com/k2b-dev/cloud/issues/703)) ([2b5b306](https://github.com/k2b-dev/cloud/commit/2b5b306c1eb913cdeec589bf8eaab665220ce110))


### Bug Fixes

* **ai:** keep every page of chat sources when timestamps share a millisecond ([#706](https://github.com/k2b-dev/cloud/issues/706)) ([7bab886](https://github.com/k2b-dev/cloud/commit/7bab8863ed97f4c3aee41783db44ac0cb83ea717))
* **ai:** keep the live assistant view in sync ([#702](https://github.com/k2b-dev/cloud/issues/702)) ([3e6e1d5](https://github.com/k2b-dev/cloud/commit/3e6e1d5e66c3a05b53a2123337b38817eaaeb76f))
* **ai:** offer runtime tools everywhere and explain missing tools ([#707](https://github.com/k2b-dev/cloud/issues/707)) ([daae0f3](https://github.com/k2b-dev/cloud/commit/daae0f360984de59ba4cbe0adec821d3934dbee8))
* **ai:** report code tool failures as errors ([#698](https://github.com/k2b-dev/cloud/issues/698)) ([3734ed9](https://github.com/k2b-dev/cloud/commit/3734ed9023aee3855a624e3402b812253713ac56))

## [0.32.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.31.0...cloud-v0.32.0) (2026-10-07)


### ⚠ BREAKING CHANGES

* **ai:** fold finished work into one summary line ([#692](https://github.com/k2b-dev/cloud/issues/692))

### Features

* **access:** show who a group grant actually reaches in the access editor ([#697](https://github.com/k2b-dev/cloud/issues/697)) ([4d0e8b1](https://github.com/k2b-dev/cloud/commit/4d0e8b1a84e67ba5f103881edea9d6bf35682ff3)), closes [#688](https://github.com/k2b-dev/cloud/issues/688)
* **ai:** fold finished work into one summary line ([#692](https://github.com/k2b-dev/cloud/issues/692)) ([b4cd708](https://github.com/k2b-dev/cloud/commit/b4cd708d85581db60c51ebd7a863ea77c32cefca))
* **ai:** retry transient model provider errors ([#687](https://github.com/k2b-dev/cloud/issues/687)) ([5228701](https://github.com/k2b-dev/cloud/commit/5228701e5affb38fe22e6a166dc973ba244c3a48))
* **cli:** explain how the Assistant works for agents that configure it ([#696](https://github.com/k2b-dev/cloud/issues/696)) ([da06fed](https://github.com/k2b-dev/cloud/commit/da06fedee211ecbed2b8ab065747a43039a54747))
* **ui:** add a classless base stylesheet for HTML apps ([#695](https://github.com/k2b-dev/cloud/issues/695)) ([8a83654](https://github.com/k2b-dev/cloud/commit/8a83654754e200e85f624ffb104a756b21b36bcd))
* **venue:** plan one-off shifts and name opening-hour exceptions clearly ([#690](https://github.com/k2b-dev/cloud/issues/690)) ([5208134](https://github.com/k2b-dev/cloud/commit/5208134d48087e29af56d9a19756f50c5067d60c))


### Bug Fixes

* **ai:** show capabilities and approvals in the reader's language ([#682](https://github.com/k2b-dev/cloud/issues/682)) ([2c70089](https://github.com/k2b-dev/cloud/commit/2c700894d34f4b0ef5608931433f41a749dc9a10))
* **mail:** open every clicked conversation instead of freezing after the first switch ([#694](https://github.com/k2b-dev/cloud/issues/694)) ([a2d9f83](https://github.com/k2b-dev/cloud/commit/a2d9f8370af8160c3ed95083655bfb85c07b9627))

## [0.31.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.30.0...cloud-v0.31.0) (2026-10-06)


### Features

* **access:** keep at least one manager and show people by name in Grids access ([#677](https://github.com/k2b-dev/cloud/issues/677)) ([6a4aa5c](https://github.com/k2b-dev/cloud/commit/6a4aa5ca207341363af43438269e6bdd04f37b76))
* **browser:** attach files from Cloud apps through one source chooser ([#672](https://github.com/k2b-dev/cloud/issues/672)) ([be21047](https://github.com/k2b-dev/cloud/commit/be21047cabbe011445242a62636fac25fcb3b33f))
* **ui:** add a virtualized message list that keeps the reading position ([#668](https://github.com/k2b-dev/cloud/issues/668)) ([67b39a4](https://github.com/k2b-dev/cloud/commit/67b39a4b85f8f218984b71ba328e1da8ca499666))
* **ui:** add message rows for conversations with many people ([#676](https://github.com/k2b-dev/cloud/issues/676)) ([0598121](https://github.com/k2b-dev/cloud/commit/059812142bfb38e60ac10aa981cf69a0b949304b))
* **ui:** keep the QR camera running and say why it cannot start ([#675](https://github.com/k2b-dev/cloud/issues/675)) ([8861ae7](https://github.com/k2b-dev/cloud/commit/8861ae7a562b70898b05fead34f530630fbd78b2))
* **ui:** send Samsung Internet to Chrome to install apps on Android ([#674](https://github.com/k2b-dev/cloud/issues/674)) ([c23e072](https://github.com/k2b-dev/cloud/commit/c23e07260d64160845c01b5d5a7f79586d083dc2))
* **ui:** show quotes, reactions, threads and rich content in message rows ([#680](https://github.com/k2b-dev/cloud/issues/680)) ([626a12c](https://github.com/k2b-dev/cloud/commit/626a12c6ff9abce21707fa305a6735e752678ccf))


### Bug Fixes

* **access:** show agent managers in every access editor so people are not locked by mistake ([#679](https://github.com/k2b-dev/cloud/issues/679)) ([b06e391](https://github.com/k2b-dev/cloud/commit/b06e391d316bb0839ddd6fdc9c95c32ad95c4a42))
* **i18n:** name the admin area Administration in German ([#670](https://github.com/k2b-dev/cloud/issues/670)) ([31d3f56](https://github.com/k2b-dev/cloud/commit/31d3f569b3a8928250a1476e3d3e060ab81c67a6))
* **ui:** keep VirtualFeed's place through flings, resizes and keyboard scrolling ([#678](https://github.com/k2b-dev/cloud/issues/678)) ([147a2e0](https://github.com/k2b-dev/cloud/commit/147a2e011c95e859fe883de5cf6bf53449e612cf))

## [0.30.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.29.0...cloud-v0.30.0) (2026-10-06)


### ⚠ BREAKING CHANGES

* **ai:** deliver Assistant live updates over the shared live layer ([#652](https://github.com/k2b-dev/cloud/issues/652))

### Features

* **accounts:** tell people when a phone is paired with their account ([#658](https://github.com/k2b-dev/cloud/issues/658)) ([bbe3f6a](https://github.com/k2b-dev/cloud/commit/bbe3f6ab01bb24c31b14bc218be0c6a7189739cc))
* **ai:** deliver Assistant live updates over the shared live layer ([#652](https://github.com/k2b-dev/cloud/issues/652)) ([662c62f](https://github.com/k2b-dev/cloud/commit/662c62fb10b29ee53b1570534beeb85ec756d52c))
* **cloud:** add the file-provider contract and Files provider operations ([#664](https://github.com/k2b-dev/cloud/issues/664)) ([0e22339](https://github.com/k2b-dev/cloud/commit/0e223391e948beaafd6835adaabde7ffcec3dad6))
* **cloud:** read capability manifests from newer Cloud releases ([#662](https://github.com/k2b-dev/cloud/issues/662)) ([c34ae94](https://github.com/k2b-dev/cloud/commit/c34ae942dfb7dd299f4f13b96c8aa0fd127c2966))
* **files:** keep file references stable across rename and move ([#654](https://github.com/k2b-dev/cloud/issues/654)) ([133ae2a](https://github.com/k2b-dev/cloud/commit/133ae2a9f24dabcabd64d49bf933ad01aa9ebc22))
* **pwa:** switch app tabs at the first touch ([#640](https://github.com/k2b-dev/cloud/issues/640)) ([74cad11](https://github.com/k2b-dev/cloud/commit/74cad11ad1accdc9267c90e5fdc7c7695547f802))
* **search:** show fast results at once and say which apps are still searching ([#642](https://github.com/k2b-dev/cloud/issues/642)) ([2997ac7](https://github.com/k2b-dev/cloud/commit/2997ac7d07fa3fe99ed698b7380bd3287b27a8ce))
* **ui:** render info blocks in every Markdown view ([#655](https://github.com/k2b-dev/cloud/issues/655)) ([d1382ed](https://github.com/k2b-dev/cloud/commit/d1382ed0d25ad8ef149e484dbcb401429b6f09fd))


### Bug Fixes

* **cloud:** compute and compare table dates as dates ([#643](https://github.com/k2b-dev/cloud/issues/643)) ([f708d28](https://github.com/k2b-dev/cloud/commit/f708d28b7f557de8f3a00a9a55d29bd709d566b5))
* **cloud:** show a formula error for impossible table dates ([#650](https://github.com/k2b-dev/cloud/issues/650)) ([148fa1c](https://github.com/k2b-dev/cloud/commit/148fa1c91125105ea184c0b2522fffd468b4667e))
* **core:** sign-in actions read in the order they are shown ([#660](https://github.com/k2b-dev/cloud/issues/660)) ([4b3bf97](https://github.com/k2b-dev/cloud/commit/4b3bf9727a0ca3bf00156a80db04cae3a567f65c))
* **filesv2:** create new office documents on A4 paper ([#661](https://github.com/k2b-dev/cloud/issues/661)) ([6189217](https://github.com/k2b-dev/cloud/commit/6189217dec966080d32bd135872b14c0fb4d53f3))
* **filesv2:** open Collabora in the Cloud language ([#659](https://github.com/k2b-dev/cloud/issues/659)) ([75bfe28](https://github.com/k2b-dev/cloud/commit/75bfe2816bc8ae8a92a9d540989472b74fb5c042))
* **live:** resync returning subscriptions after access changes they missed ([#666](https://github.com/k2b-dev/cloud/issues/666)) ([7850a18](https://github.com/k2b-dev/cloud/commit/7850a183a1a374bde9e8a48b66b4bbe1a3aa6316))
* **mail:** answer searches in large mailboxes within the time limit ([#646](https://github.com/k2b-dev/cloud/issues/646)) ([8c38d37](https://github.com/k2b-dev/cloud/commit/8c38d37034f853980ba0ac20b43e1b2248a21a60))
* **mail:** hold scheduled sends while the mailbox needs a new login and tell the author ([#629](https://github.com/k2b-dev/cloud/issues/629)) ([62125be](https://github.com/k2b-dev/cloud/commit/62125be838964b09da4c225456b03ac398192b9b))
* **notebooks:** open note links that point to a heading ([#644](https://github.com/k2b-dev/cloud/issues/644)) ([222cebd](https://github.com/k2b-dev/cloud/commit/222cebdd61237324a30deb6946bb1bca1e647278))
* **notebooks:** stop late heading jumps and keep PDF note links inside the PDF ([#645](https://github.com/k2b-dev/cloud/issues/645)) ([0d879b0](https://github.com/k2b-dev/cloud/commit/0d879b0c9afcadc99696773502ae9585646d3202))
* **ui:** keep focus that moved before a dialog's first frame ([#665](https://github.com/k2b-dev/cloud/issues/665)) ([2573f5c](https://github.com/k2b-dev/cloud/commit/2573f5cec1019a2e146c458f4dfc85a64b96443a))

## [0.29.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.28.0...cloud-v0.29.0) (2026-10-05)


### Features

* **accounts:** let administrators see and remove app devices ([#614](https://github.com/k2b-dev/cloud/issues/614)) ([9ba1a35](https://github.com/k2b-dev/cloud/commit/9ba1a357d8344d52daf75ca1c52992feccf9f6d7))
* **cloud:** keep live updates quiet when a background tab returns ([#570](https://github.com/k2b-dev/cloud/issues/570)) ([#583](https://github.com/k2b-dev/cloud/issues/583)) ([b075650](https://github.com/k2b-dev/cloud/commit/b0756506e8b42d13e0d50b6138ddf8d2d772d56c))
* **cloud:** let applications add pages to the mobile app ([#609](https://github.com/k2b-dev/cloud/issues/609)) ([bd64ddb](https://github.com/k2b-dev/cloud/commit/bd64ddb620b4597df336b4410019d4392e819461))
* **cloud:** pair phones with long-lived app sessions ([#602](https://github.com/k2b-dev/cloud/issues/602)) ([cdea338](https://github.com/k2b-dev/cloud/commit/cdea3389f00c73d247ab431f919ccb2a19fbdb83))
* **core:** flatten the account pages ([#572](https://github.com/k2b-dev/cloud/issues/572)) ([deaf537](https://github.com/k2b-dev/cloud/commit/deaf537c25414d89785ef24407b839d880c49252))
* **core:** pair a phone in a dialog on a calmer App page ([#628](https://github.com/k2b-dev/cloud/issues/628)) ([97f0e63](https://github.com/k2b-dev/cloud/commit/97f0e6341ecfd66ad51cb8bb1d08be540a6665b7))
* **events:** write live updates in the domain transaction through one platform outbox ([#599](https://github.com/k2b-dev/cloud/issues/599)) ([864f459](https://github.com/k2b-dev/cloud/commit/864f459465f7c39a0af21b053fa7a6504af987c2))
* **gateway:** pass the real client address behind a reverse proxy so rate limits apply per client ([#617](https://github.com/k2b-dev/cloud/issues/617)) ([ba1f92b](https://github.com/k2b-dev/cloud/commit/ba1f92b333a48ccd19078db39fd232626a9b911a))
* **grids:** confirm only what the screen does not show, and offer Retry when an action fails ([#580](https://github.com/k2b-dev/cloud/issues/580)) ([1d5a42a](https://github.com/k2b-dev/cloud/commit/1d5a42a06e334e0895c1a828bcb9cda85903709a))
* keep rejected notes in their composer in Contacts and Notebooks, and report failed clicks in a toast ([#582](https://github.com/k2b-dev/cloud/issues/582)) ([bf252b1](https://github.com/k2b-dev/cloud/commit/bf252b1f5b27c21c4f47c62567b426c24f55eb7a))
* **live:** serve live channels over one socket per app and check access at delivery ([#610](https://github.com/k2b-dev/cloud/issues/610)) ([2a77a14](https://github.com/k2b-dev/cloud/commit/2a77a14583f407e02887497b50e755eb60ededab))
* **mail:** apply message actions only to the chosen messages and undo failed changes correctly ([#594](https://github.com/k2b-dev/cloud/issues/594)) ([b8727a9](https://github.com/k2b-dev/cloud/commit/b8727a9f1593df6eb2c5f8aa4db49109bf3286a7))
* **mail:** confirm only what the screen does not show, and offer Retry when an action fails ([#578](https://github.com/k2b-dev/cloud/issues/578)) ([c455391](https://github.com/k2b-dev/cloud/commit/c45539126e0e663cfdb4260379a98293ed98ae6d))
* **mail:** keep mails of a folder inside that folder when asked ([#619](https://github.com/k2b-dev/cloud/issues/619)) ([ab5d9dc](https://github.com/k2b-dev/cloud/commit/ab5d9dc1980ff536cb5a070a1dfef8ce3ca79a34))
* **mail:** keep pinned and hidden mailboxes per person or agent on every device ([#579](https://github.com/k2b-dev/cloud/issues/579)) ([16b8e7d](https://github.com/k2b-dev/cloud/commit/16b8e7d8cef0c99e1358e53ffbe058b9804400c1))
* **mail:** make sync --wait wait until its folders have synced ([#571](https://github.com/k2b-dev/cloud/issues/571)) ([2a106ee](https://github.com/k2b-dev/cloud/commit/2a106ee3394a01b178e341559d33a886701e9339))
* **mail:** show folder settings as a compact tree ([#623](https://github.com/k2b-dev/cloud/issues/623)) ([8dd56f9](https://github.com/k2b-dev/cloud/commit/8dd56f983bee8b9bd494f5a13fd1f78d3a53decf))
* **notebooks:** let admins reserve locking notes along with deleting them ([#575](https://github.com/k2b-dev/cloud/issues/575)) ([5a4e929](https://github.com/k2b-dev/cloud/commit/5a4e9299d41326154e9270f78eaaea9086799333))
* **notebooks:** preview attached files instead of only downloading them ([#574](https://github.com/k2b-dev/cloud/issues/574)) ([8c443eb](https://github.com/k2b-dev/cloud/commit/8c443eb73cde98ff26c98035d0ab15d7fc9f80c1))
* **pwa:** add the installable mobile app ([#605](https://github.com/k2b-dev/cloud/issues/605)) ([27e42cc](https://github.com/k2b-dev/cloud/commit/27e42cc1eccaf4b1943645fcb7cf34855507bc22))
* **pwa:** calm app shell without lines and warn when the install page is not open in Safari ([#626](https://github.com/k2b-dev/cloud/issues/626)) ([4a64cc8](https://github.com/k2b-dev/cloud/commit/4a64cc874e7e10e180b5b90d0ccf58fc24af6abd))
* **spaces:** check off my tasks in the mobile app ([#611](https://github.com/k2b-dev/cloud/issues/611)) ([227ddfc](https://github.com/k2b-dev/cloud/commit/227ddfccb271b37c046a8e2b6eb2666eb4ffc94e))
* **spaces:** confirm only what the screen does not show, and offer Retry when an action fails ([#577](https://github.com/k2b-dev/cloud/issues/577)) ([4643b0a](https://github.com/k2b-dev/cloud/commit/4643b0a85882fb2b453827b58942573fe80f66ae))
* **ui:** announce action outcomes to screen readers in every app ([#616](https://github.com/k2b-dev/cloud/issues/616)) ([e19e7ac](https://github.com/k2b-dev/cloud/commit/e19e7ac8b67ab7bfb0c5433a97cce68197f01485))
* **ui:** share phone app building blocks with Cloud Login ([#591](https://github.com/k2b-dev/cloud/issues/591)) ([394af22](https://github.com/k2b-dev/cloud/commit/394af22d4053b7418481ee25beda9288b88d038b))


### Bug Fixes

* **ai:** stop the turn stream when access ends and report errors instead of retrying forever ([#606](https://github.com/k2b-dev/cloud/issues/606)) ([b6f6fb5](https://github.com/k2b-dev/cloud/commit/b6f6fb57ea3974e3ef4d0df0b910b4b63789202e))
* announce quiet confirmations in Spaces, confirm hidden completions with Undo, and keep create and edit dialogs open until saved ([#585](https://github.com/k2b-dev/cloud/issues/585)) ([0a40a67](https://github.com/k2b-dev/cloud/commit/0a40a675282a976597c0a6f5d406cecb3e5d45aa))
* **events:** keep live updates flowing under load and behind one busy key ([#620](https://github.com/k2b-dev/cloud/issues/620)) ([a6a15bf](https://github.com/k2b-dev/cloud/commit/a6a15bf3e7ac37ffc514b63768c94fa53ef9d034))
* **files:** keep trash and archive recovery working with Filegate 7 ([#627](https://github.com/k2b-dev/cloud/issues/627)) ([2bebab7](https://github.com/k2b-dev/cloud/commit/2bebab7d698ee572f2195ee33e812372704f95e1))
* give every detail panel section the same flat frame, comments included ([#592](https://github.com/k2b-dev/cloud/issues/592)) ([42e81a6](https://github.com/k2b-dev/cloud/commit/42e81a6a6d9ff36d01fda71b73ac23b5a423795c))
* **grids:** create each workflow email delivery once when two runs race ([#615](https://github.com/k2b-dev/cloud/issues/615)) ([11b35d6](https://github.com/k2b-dev/cloud/commit/11b35d63b00aaa5fc7783c1f500256ec497791d6))
* **grids:** deliver records, structure and workflow runs over one live socket ([#636](https://github.com/k2b-dev/cloud/issues/636)) ([88034a2](https://github.com/k2b-dev/cloud/commit/88034a29df459860e1df4375a21b5b90cc2bc28f))
* **grids:** never skip committed records in the change feed ([#612](https://github.com/k2b-dev/cloud/issues/612)) ([99a9778](https://github.com/k2b-dev/cloud/commit/99a97786b55cf78176063b45bb9b8a9c00f320a6))
* **grids:** offer to publish a Custom App again after a Form or other used resource changed ([#593](https://github.com/k2b-dev/cloud/issues/593)) ([8840635](https://github.com/k2b-dev/cloud/commit/88406358c73d9c97c136e3fdf8a3531d6beb9ade)), closes [#539](https://github.com/k2b-dev/cloud/issues/539)
* **grids:** tell App readers who can bring back a changed Form ([#596](https://github.com/k2b-dev/cloud/issues/596)) ([daf6d7a](https://github.com/k2b-dev/cloud/commit/daf6d7a4b5986a8da6bfa792e1473e6c573643be))
* **live:** stop live engine timers before Sync shuts down ([#637](https://github.com/k2b-dev/cloud/issues/637)) ([390c15a](https://github.com/k2b-dev/cloud/commit/390c15ae92a781a21f82d94ee018fd2a2dc07a44))
* **mail:** finish every send reliably and run commands queued with personal API keys ([#573](https://github.com/k2b-dev/cloud/issues/573)) ([9232582](https://github.com/k2b-dev/cloud/commit/92325823486d9190c981f78457e5b9b655457001))
* **mail:** keep a Sent copy for messages that reached only some recipients ([#635](https://github.com/k2b-dev/cloud/issues/635)) ([d458e4b](https://github.com/k2b-dev/cloud/commit/d458e4bdb7218835ea384a3c38fa07d358f7b481))
* **mail:** keep drafts correct across Mail, the Drafts folder and other mail programs ([#604](https://github.com/k2b-dev/cloud/issues/604)) ([c11a596](https://github.com/k2b-dev/cloud/commit/c11a596955544e7a1582124377ad230289a344d0))
* **mail:** keep folders and message bodies syncing through restarts and provider outages ([#587](https://github.com/k2b-dev/cloud/issues/587)) ([4c1bd2a](https://github.com/k2b-dev/cloud/commit/4c1bd2a56ddb83dda93bad0071d8021306a488d6))
* **mail:** keep healthy mailboxes syncing while one provider host is down ([#618](https://github.com/k2b-dev/cloud/issues/618)) ([fe9eaf5](https://github.com/k2b-dev/cloud/commit/fe9eaf51e8d2d36f7abb6084754d8407f616cc26))
* **mail:** keep mailboxes syncing when a provider refuses connections at its limit ([#590](https://github.com/k2b-dev/cloud/issues/590)) ([3a2c0dc](https://github.com/k2b-dev/cloud/commit/3a2c0dcfd76e529a366b50a67cf07a9b2401e5de))
* **mail:** list recently deleted mailboxes again ([#588](https://github.com/k2b-dev/cloud/issues/588)) ([64e890b](https://github.com/k2b-dev/cloud/commit/64e890b6a488db58e440c1fa32128a934af1b8ae))
* **mail:** load the Mail workspace view counts quickly in large mailboxes ([#613](https://github.com/k2b-dev/cloud/issues/613)) ([fa3cc76](https://github.com/k2b-dev/cloud/commit/fa3cc769d855350a64c9af6dd5015bc5de1ff9d0))
* **mail:** project finished draft attachments and export drafts that change mid-append ([#625](https://github.com/k2b-dev/cloud/issues/625)) ([85d1757](https://github.com/k2b-dev/cloud/commit/85d1757b90b96d17297b2492b177fe94f0b6ce18))
* **mail:** report a Send problems row in no folder instead of calling it already moved ([#600](https://github.com/k2b-dev/cloud/issues/600)) ([abe0421](https://github.com/k2b-dev/cloud/commit/abe042143573a7da1100856762ed6a1b3cf80331))
* **mail:** return full search pages and correct unread and Send problems in message mode ([#598](https://github.com/k2b-dev/cloud/issues/598)) ([e2efea7](https://github.com/k2b-dev/cloud/commit/e2efea7651c258ddd2b6b140433c73a356e2eeb7))
* **mail:** run queued mailbox commands in the order the mailbox lock accepted them ([#621](https://github.com/k2b-dev/cloud/issues/621)) ([9a779fe](https://github.com/k2b-dev/cloud/commit/9a779feb8789169faaf6ad146060facc8dfde217))
* **mail:** share one live connection per tab for the mailbox, composer and dialogs ([#630](https://github.com/k2b-dev/cloud/issues/630)) ([da155cf](https://github.com/k2b-dev/cloud/commit/da155cf1d00cc564c343bc24a59540ff95b69bf3))
* match the Files preview in Mail, Grids and Assistant previews ([#568](https://github.com/k2b-dev/cloud/issues/568)) ([47c34ef](https://github.com/k2b-dev/cloud/commit/47c34efc975255a6e0d2bd025ae7769c11894e0d))
* **notebooks:** keep live updates for long notes by sending only references ([#608](https://github.com/k2b-dev/cloud/issues/608)) ([c16cf0c](https://github.com/k2b-dev/cloud/commit/c16cf0c37745b5cfab0de57366d510d7b7d4d09e))
* **oauth:** let people approve app access in the browser again ([#638](https://github.com/k2b-dev/cloud/issues/638)) ([9b8001d](https://github.com/k2b-dev/cloud/commit/9b8001de33cd2b7fdd7c00348d2d8b6c39909485))
* **pwa-auth:** keep icons the same width while the inlined icon font decodes ([#586](https://github.com/k2b-dev/cloud/issues/586)) ([04414a7](https://github.com/k2b-dev/cloud/commit/04414a7c6233e0dfa0d7909f54a4cc0a262058b5))
* **pwa:** open app pages on the first tap and check off tasks instantly ([#622](https://github.com/k2b-dev/cloud/issues/622)) ([0c063eb](https://github.com/k2b-dev/cloud/commit/0c063ebcd856cfd4991a2830d0fc940bd4cdf9ec))
* **spaces:** stop losing Space live updates by moving them onto the shared live layer ([#624](https://github.com/k2b-dev/cloud/issues/624)) ([3780886](https://github.com/k2b-dev/cloud/commit/3780886a9bcbda93bc5e7ff4a7a3fb29b239218b))
* **ui:** finish the flat-frame sweep in dialogs and keep Mail's detail layout ([#595](https://github.com/k2b-dev/cloud/issues/595)) ([ff405ea](https://github.com/k2b-dev/cloud/commit/ff405eacda76c76b3e81182568b0f6494f6a2a02))
* **ui:** keep icons the same width while the icon font loads ([#581](https://github.com/k2b-dev/cloud/issues/581)) ([cb58bbc](https://github.com/k2b-dev/cloud/commit/cb58bbc157f8f838c442d4c06036701358ff27f5))

## [0.28.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.27.0...cloud-v0.28.0) (2026-10-03)


### Features

* **files:** open previews with the document title and no second frame ([#563](https://github.com/k2b-dev/cloud/issues/563)) ([79864a1](https://github.com/k2b-dev/cloud/commit/79864a1d21e4e11db9ae22545ed09651588c9e5e))
* **files:** show every upload in one calm list with the total progress ([#533](https://github.com/k2b-dev/cloud/issues/533)) ([5100c3e](https://github.com/k2b-dev/cloud/commit/5100c3eb32c1d7fa98f13ef781aa1413c771ff4f))
* **grids:** show an empty table as one calm empty state with a way to add the first record ([#557](https://github.com/k2b-dev/cloud/issues/557)) ([17f4085](https://github.com/k2b-dev/cloud/commit/17f40859190dd5a83f576f99fecd54e387875a3f))
* **mail:** hide mailboxes from your sidebar and focus ([#566](https://github.com/k2b-dev/cloud/issues/566)) ([f6e1996](https://github.com/k2b-dev/cloud/commit/f6e199629e5ecec6bb596da2bfa4d11007f3ead9))
* **mail:** move many messages at once with one IMAP command ([#554](https://github.com/k2b-dev/cloud/issues/554)) ([a79d3bf](https://github.com/k2b-dev/cloud/commit/a79d3bf8e03299dadcc01965521b338896860503))
* **notebooks:** let admins reserve deleting notes for themselves ([#552](https://github.com/k2b-dev/cloud/issues/552)) ([53c89c1](https://github.com/k2b-dev/cloud/commit/53c89c153079fb43b99b382916b8897558619fe2))
* show attachment and artifact previews the same calm way as Files ([#565](https://github.com/k2b-dev/cloud/issues/565)) ([4352fe5](https://github.com/k2b-dev/cloud/commit/4352fe548a23cf7b64c81932a031a35287a15ee1))
* **spaces:** show blockers, properties and who is working at a glance ([#551](https://github.com/k2b-dev/cloud/issues/551)) ([7348cf8](https://github.com/k2b-dev/cloud/commit/7348cf8d8088e16f5a5d20d56c2b2fb7635110b6))
* **ui:** calmer Markdown tables, quotes and code ([#561](https://github.com/k2b-dev/cloud/issues/561)) ([666ebae](https://github.com/k2b-dev/cloud/commit/666ebae2669bcc2054ed964dab64231464ab54e5))
* **ui:** give every surface a single frame ([#541](https://github.com/k2b-dev/cloud/issues/541)) ([9d613ed](https://github.com/k2b-dev/cloud/commit/9d613edf6afd047fb0f56c95bf0e02d7ae691f59))
* **ui:** group dialog sections without frames ([#558](https://github.com/k2b-dev/cloud/issues/558)) ([e6ec679](https://github.com/k2b-dev/cloud/commit/e6ec67959355bbca8c296b1cd64d76714dc9a402))
* **ui:** show toasts as one calm line ([#536](https://github.com/k2b-dev/cloud/issues/536)) ([8b3b358](https://github.com/k2b-dev/cloud/commit/8b3b358ee3c627e5b58cd037d7cee3bbb8c5f692))


### Bug Fixes

* **mail:** act on the folder in view, report refused actions, and run automations on Gmail labels ([#547](https://github.com/k2b-dev/cloud/issues/547)) ([7ba01c7](https://github.com/k2b-dev/cloud/commit/7ba01c704a4a74ea7dd193db8bd95ab5d2bc289d))
* **mail:** keep a message's date and size when another copy of it syncs ([#560](https://github.com/k2b-dev/cloud/issues/560)) ([e6b6675](https://github.com/k2b-dev/cloud/commit/e6b6675e043ba9d6e48707075629bc0f05aae2fa))
* **mail:** keep finding removals that race a search and show recent flag changes at every sync without CONDSTORE ([#556](https://github.com/k2b-dev/cloud/issues/556)) ([7444566](https://github.com/k2b-dev/cloud/commit/744456688ab93528ecedb0a39421ef1b1636f633))
* **mail:** keep Gmail labels when archiving from views across folders ([#549](https://github.com/k2b-dev/cloud/issues/549)) ([02dc11e](https://github.com/k2b-dev/cloud/commit/02dc11ecba67ae38175118896fd5469db8e16ea8))
* **mail:** keep mail that arrived after Send in Needs action ([#564](https://github.com/k2b-dev/cloud/issues/564)) ([c5b0ffe](https://github.com/k2b-dev/cloud/commit/c5b0ffe459b8f544b685aeb15a5feefbe68741e7))
* **mail:** keep Needs action, Unassigned, counts and search results accurate ([#562](https://github.com/k2b-dev/cloud/issues/562)) ([82a06b3](https://github.com/k2b-dev/cloud/commit/82a06b302d39c47414f2c853815a837c4a2af758))
* **mail:** keep quoted text open across live updates and show it with a proper toggle ([#544](https://github.com/k2b-dev/cloud/issues/544)) ([19ca148](https://github.com/k2b-dev/cloud/commit/19ca1486eb32d220c8f6548888473a4142196cda))
* **mail:** let folder sync take its turn while commands and hydration run ([#548](https://github.com/k2b-dev/cloud/issues/548)) ([adc5e07](https://github.com/k2b-dev/cloud/commit/adc5e077122865246306932506bf897b42e5f157))
* **mail:** retry sends and actions after brief provider failures instead of dropping them ([#545](https://github.com/k2b-dev/cloud/issues/545)) ([d770035](https://github.com/k2b-dev/cloud/commit/d770035d196e0eaffc2b7b139df3f7082298b168))
* **mail:** show deletes, moves and flag changes from other apps within minutes and finish large Drafts reconciliations ([#553](https://github.com/k2b-dev/cloud/issues/553)) ([b00d16f](https://github.com/k2b-dev/cloud/commit/b00d16f721663e3b8af9112dd15637d058ea6609))
* **mail:** show sent messages in Sent right after sending and store the copy once ([#538](https://github.com/k2b-dev/cloud/issues/538)) ([92371af](https://github.com/k2b-dev/cloud/commit/92371af43370655faff99bfcd766e39cce141265))
* **mail:** treat moved and copied messages as one message and thread only related mail together ([#559](https://github.com/k2b-dev/cloud/issues/559)) ([90e0ae6](https://github.com/k2b-dev/cloud/commit/90e0ae6393355e9487e8eca2c9bdc4c5cb73065d))
* **pwa-auth:** give the status bar its color back after a dialog closes ([#542](https://github.com/k2b-dev/cloud/issues/542)) ([ce7fab8](https://github.com/k2b-dev/cloud/commit/ce7fab85741204aa5364a6a0d81dfa8880b37786))
* **spaces:** center the column drop indicator and show previews without Markdown syntax ([#546](https://github.com/k2b-dev/cloud/issues/546)) ([d2cb394](https://github.com/k2b-dev/cloud/commit/d2cb394ca92d0f782f81ede670d7beba85eaeefd))
* **ui:** keep dialog headers in view and apply the code and table styles meant for previews ([#532](https://github.com/k2b-dev/cloud/issues/532)) ([cc93131](https://github.com/k2b-dev/cloud/commit/cc931312f21e7b11d05528c1a418c8072bd0c35a))
* **ui:** keep toasts timing out after a held control leaves the page ([#555](https://github.com/k2b-dev/cloud/issues/555)) ([e191790](https://github.com/k2b-dev/cloud/commit/e191790f56a3c5a67313d5df19e70f8bc4c4c099))


### Performance Improvements

* **mail:** run each message action in one IMAP session ([#550](https://github.com/k2b-dev/cloud/issues/550)) ([9ff5ce5](https://github.com/k2b-dev/cloud/commit/9ff5ce507163e1887f6ff8195dea041f5472bdd1))

## [0.27.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.26.0...cloud-v0.27.0) (2026-10-01)


### Features

* **mail:** show a quick look card when hovering a conversation ([#517](https://github.com/k2b-dev/cloud/issues/517)) ([a8402c8](https://github.com/k2b-dev/cloud/commit/a8402c8ceac8d54960f13d9d1145542eee3e0a46))
* **notebooks:** hide the navigation completely for focused writing ([#520](https://github.com/k2b-dev/cloud/issues/520)) ([e78fd79](https://github.com/k2b-dev/cloud/commit/e78fd797e6d7e5a190fa3906bf4796a7308260a5))
* **spaces:** filter the kanban board and fold columns away ([#521](https://github.com/k2b-dev/cloud/issues/521)) ([1ba5d98](https://github.com/k2b-dev/cloud/commit/1ba5d9841cbc7ccd968c8c88064891406ac02ce0))
* **spaces:** show blocked and overdue tasks in their own kanban columns ([#524](https://github.com/k2b-dev/cloud/issues/524)) ([ba95fd1](https://github.com/k2b-dev/cloud/commit/ba95fd14e84cb1c9032f54368ef12eb5740c7740))


### Bug Fixes

* **notebooks:** hide Book view's contents list together with the navigation ([#523](https://github.com/k2b-dev/cloud/issues/523)) ([b735196](https://github.com/k2b-dev/cloud/commit/b735196fe11a379700a1745462bc62bbdb097ffc))
* **notebooks:** keep the text at the top of a note in place when the navigation hides or shows ([#525](https://github.com/k2b-dev/cloud/issues/525)) ([23c5957](https://github.com/k2b-dev/cloud/commit/23c59572a290a7bbc54e65f358285741c4913a00))
* open the notebook, space, or base you used last ([#519](https://github.com/k2b-dev/cloud/issues/519)) ([4f0d92c](https://github.com/k2b-dev/cloud/commit/4f0d92cbf80a6e6b36f2bcc9fb81888836d6fbbe))

## [0.26.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.25.0...cloud-v0.26.0) (2026-10-01)


### ⚠ BREAKING CHANGES

* **assistant:** the exported browser-safe type `AiChatQuotaSnapshot` and `GET /api/ai/quotas` (and `getAiChatQuotas()`) no longer carry money: `unit`, `limit`, `used`, `input`, `output`, and `estimated` are gone. Each balance is now `{ scope, unlimited, usedPercent, resetsAt }`. `usedPercent` is a whole number from 0 to 100, reaches 100 only when the allowance is used up, and is `null` when the allowance is unlimited or cannot be measured. Administrators still configure allowances in money in the admin settings, and the administrator endpoints keep amounts.

### Features

* **assistant:** show chat usage as a quiet ring without money ([#486](https://github.com/k2b-dev/cloud/issues/486)) ([27f6b77](https://github.com/k2b-dev/cloud/commit/27f6b7721c44d5328387c5cdfa99b1473f22a84a))
* **cloud:** show sign-in and other simple pages without a card on phones ([#481](https://github.com/k2b-dev/cloud/issues/481)) ([d6a805e](https://github.com/k2b-dev/cloud/commit/d6a805e462f968a1c472ef0289fee3d74f8c8a2c))
* **ui:** add a hover preview card that opens beside its anchor ([#516](https://github.com/k2b-dev/cloud/issues/516)) ([3a05dd3](https://github.com/k2b-dev/cloud/commit/3a05dd3ec8528766bcee25cd8f49f553b19b540a))
* **ui:** keep focus rings visible inside clipping containers ([#484](https://github.com/k2b-dev/cloud/issues/484)) ([b5051f9](https://github.com/k2b-dev/cloud/commit/b5051f99cd6238c12cd7f99aac1e25803a488b8a))


### Bug Fixes

* **cloud:** keep focus rings whole on flat standalone cards on phones ([#498](https://github.com/k2b-dev/cloud/issues/498)) ([ecd61ee](https://github.com/k2b-dev/cloud/commit/ecd61ee52cd56e0015949f7334b76128af449697))
* **cloud:** keep starting until NATS and JetStream answer instead of staying unhealthy ([#482](https://github.com/k2b-dev/cloud/issues/482)) ([d3c8cdc](https://github.com/k2b-dev/cloud/commit/d3c8cdc61c4d1914756724cdfb91c3f40e7e1ec5))
* **cloud:** preload the Latin Plex faces so pages keep their first-frame layout ([#483](https://github.com/k2b-dev/cloud/issues/483)) ([82bbf3f](https://github.com/k2b-dev/cloud/commit/82bbf3fa65bcc00178b400f2f28ebba5b5e28823))
* **cloud:** show each service account's kind the same way in access editors, pickers, and cost limits ([#488](https://github.com/k2b-dev/cloud/issues/488)) ([89f9db9](https://github.com/k2b-dev/cloud/commit/89f9db99f7091d9b1001e27d24197538308f3cc4))
* keep phone footers on finger-sized targets with a compact language and theme control ([#510](https://github.com/k2b-dev/cloud/issues/510)) ([2a2f564](https://github.com/k2b-dev/cloud/commit/2a2f564fd3ae0bfc5f0f928ec3bcf36dbcd23a4f))
* let agent and standalone service accounts use their grants in Pulse and Venue ([#494](https://github.com/k2b-dev/cloud/issues/494)) ([3b7480c](https://github.com/k2b-dev/cloud/commit/3b7480c779368c3e6b6198c83ee6db2c958c3027))
* **mail:** cap agent and standalone tokens by their scopes like every other app ([#492](https://github.com/k2b-dev/cloud/issues/492)) ([b37aad8](https://github.com/k2b-dev/cloud/commit/b37aad8d373644fefbc70d8a078ee37e3104e9c9))
* **mail:** keep a stuck IMAP connection from crashing the Mail process ([#507](https://github.com/k2b-dev/cloud/issues/507)) ([a987442](https://github.com/k2b-dev/cloud/commit/a987442f847c66a8062b1480bd1b81892e5772db))
* **mail:** keep IMAP push listeners through short lease-store stalls and record why a lease was lost ([#514](https://github.com/k2b-dev/cloud/issues/514)) ([65a3f5c](https://github.com/k2b-dev/cloud/commit/65a3f5c5fb8e04126aaa15cfef4995b23dbd5aea))
* **mail:** keep one unstorable envelope value from stalling a folder's sync ([#515](https://github.com/k2b-dev/cloud/issues/515)) ([ffed951](https://github.com/k2b-dev/cloud/commit/ffed951381d5ddb4f26083297c10d0887462eb58))
* **mail:** move to imapflow 2 and sync messages with an unreadable Date header ([#502](https://github.com/k2b-dev/cloud/issues/502)) ([2e400f1](https://github.com/k2b-dev/cloud/commit/2e400f196e5ab0052ae5f205dddde54a80abc89f)), closes [#464](https://github.com/k2b-dev/cloud/issues/464)
* **notebooks:** keep the line you type above the editor's bottom fade ([#499](https://github.com/k2b-dev/cloud/issues/499)) ([0ae8d3c](https://github.com/k2b-dev/cloud/commit/0ae8d3c78825d4a3b64c8eb2d92c9b6d9e373875))
* **notebooks:** list the home note first in the book sidebar ([#478](https://github.com/k2b-dev/cloud/issues/478)) ([93f10a9](https://github.com/k2b-dev/cloud/commit/93f10a980240b582c4f37b6d03341e2c6bccd02d))
* **ui:** give icon-only controls a tooltip with their label ([#497](https://github.com/k2b-dev/cloud/issues/497)) ([f3119bc](https://github.com/k2b-dev/cloud/commit/f3119bc687158c0209699273e77798ab08b53664))
* **ui:** keep a just-opened context menu open ([#512](https://github.com/k2b-dev/cloud/issues/512)) ([591c840](https://github.com/k2b-dev/cloud/commit/591c8409414a9a14df0fd224d4fb28db97a3086e))
* **ui:** keep field errors red inside dialog sections ([#501](https://github.com/k2b-dev/cloud/issues/501)) ([6ee0b0a](https://github.com/k2b-dev/cloud/commit/6ee0b0a8d6494797b375e397bc2069fed82bf2ec))
* **ui:** keep multi-line fields with a description inside form dialogs ([#508](https://github.com/k2b-dev/cloud/issues/508)) ([ef6738f](https://github.com/k2b-dev/cloud/commit/ef6738f4e1678bb5cee9a3b8022797c3f1c129e6))
* **ui:** keep the tab list from scrolling vertically ([#500](https://github.com/k2b-dev/cloud/issues/500)) ([fac3137](https://github.com/k2b-dev/cloud/commit/fac3137141f37871555de2381ec4349f1708f0cf))
* **ui:** return focus without a ring when a pointer opened the overlay ([#496](https://github.com/k2b-dev/cloud/issues/496)) ([5be160b](https://github.com/k2b-dev/cloud/commit/5be160bbc2e62078b0da6bb6ac181d2677c1c7bc))
* **ui:** reveal the sidebar preview button without shrinking the item label ([#511](https://github.com/k2b-dev/cloud/issues/511)) ([8f0ffa5](https://github.com/k2b-dev/cloud/commit/8f0ffa5a6463705d13bf9328e9f9545426ee4f08))
* **ui:** show the loading placeholder while a PDF preview loads ([#506](https://github.com/k2b-dev/cloud/issues/506)) ([b94acfd](https://github.com/k2b-dev/cloud/commit/b94acfdbab3b16bf78c9a2be23484996bd55bd05))
* **ui:** size menus to their content so every label is readable ([#503](https://github.com/k2b-dev/cloud/issues/503)) ([2f38dae](https://github.com/k2b-dev/cloud/commit/2f38daed413d962715fe754be8cf8ebd92709b30))

## [0.25.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.24.0...cloud-v0.25.0) (2026-09-30)


### ⚠ BREAKING CHANGES

* **files:** remove the legacy Files app ([#465](https://github.com/k2b-dev/cloud/issues/465))

### Features

* **cloud:** document the real validation error in every OpenAPI route ([#459](https://github.com/k2b-dev/cloud/issues/459)) ([d2a080d](https://github.com/k2b-dev/cloud/commit/d2a080db520577bad87bf77a375fa25cd489058e))
* **cloud:** end public minimal pages with legal links and labeled language and theme settings ([#446](https://github.com/k2b-dev/cloud/issues/446)) ([163cc8f](https://github.com/k2b-dev/cloud/commit/163cc8fd9e64228eb385f2088f40ac50af2f63f2))
* **cloud:** move to @k2b/sync 7 and bound dead-letter storage for topics ([#467](https://github.com/k2b-dev/cloud/issues/467)) ([e4c2397](https://github.com/k2b-dev/cloud/commit/e4c2397897e3eac6dfd81afabeae98b4319d399b))
* **cloud:** reserve small JetStream budgets for Sync jobs and queues by default ([#449](https://github.com/k2b-dev/cloud/issues/449)) ([8304632](https://github.com/k2b-dev/cloud/commit/830463293e3361b808d3daab6bf5f4b6db30938f)), closes [#362](https://github.com/k2b-dev/cloud/issues/362)
* **cloud:** set the Gotenberg URL from GOTENBERG_URL ([#456](https://github.com/k2b-dev/cloud/issues/456)) ([e49fadc](https://github.com/k2b-dev/cloud/commit/e49fadcbbb27fb7d00058f12678ce0f79843d7c6))
* **core:** offer the password first when signing in with a FreeIPA account ([#471](https://github.com/k2b-dev/cloud/issues/471)) ([c5ffd3b](https://github.com/k2b-dev/cloud/commit/c5ffd3bdb3409be0d998505245324a0f2b9f509d))
* **files:** ask whether to include hidden system files when uploading folders ([#441](https://github.com/k2b-dev/cloud/issues/441)) ([88b4a9c](https://github.com/k2b-dev/cloud/commit/88b4a9c0d4547ce26f96978a0af54fe99b0b14ca))
* **files:** remove the legacy Files app ([#465](https://github.com/k2b-dev/cloud/issues/465)) ([f6a6a2f](https://github.com/k2b-dev/cloud/commit/f6a6a2fb41337044611e83d7b0de478d56159de3))
* **notebooks:** render info boxes and other note blocks in PDF exports ([#444](https://github.com/k2b-dev/cloud/issues/444)) ([2602a44](https://github.com/k2b-dev/cloud/commit/2602a44b4ad437718a746b208113e980af191eb9))


### Bug Fixes

* **cloud:** form ligatures in report PDFs ([#452](https://github.com/k2b-dev/cloud/issues/452)) ([d88e867](https://github.com/k2b-dev/cloud/commit/d88e867a30fe92a002e2adb5b506c4ec956a5019))
* **cloud:** pick the first supported language from the browser ([#450](https://github.com/k2b-dev/cloud/issues/450)) ([51a18da](https://github.com/k2b-dev/cloud/commit/51a18da275968482d7968500731035e85459b9a2))
* **cloud:** stop app pages from coming back stale from the browser cache ([#442](https://github.com/k2b-dev/cloud/issues/442)) ([5669879](https://github.com/k2b-dev/cloud/commit/566987982580284f1a56d966287861e7ebe7d74f))
* **deps:** move to @k2b/stdlib 0.27.0 and show dates in each locale's order ([#472](https://github.com/k2b-dev/cloud/issues/472)) ([163ace1](https://github.com/k2b-dev/cloud/commit/163ace136dd89d587a700d579df9a42502d71f60))
* **deps:** move to marked 18 ([#474](https://github.com/k2b-dev/cloud/issues/474)) ([5dd1d3a](https://github.com/k2b-dev/cloud/commit/5dd1d3aca52b03744fc0059fc5619a32e9972143)), closes [#463](https://github.com/k2b-dev/cloud/issues/463)
* **deps:** resolve undici past GHSA-rfgv-xxqx-mfg5 and GHSA-w293-vg96-wgc3 ([#470](https://github.com/k2b-dev/cloud/issues/470)) ([be76413](https://github.com/k2b-dev/cloud/commit/be76413df84f9cf388710f159ea73a5ca8d95807))
* **files:** handle dot-files Safari leaves out of folder uploads and drops ([#458](https://github.com/k2b-dev/cloud/issues/458)) ([a4bcea8](https://github.com/k2b-dev/cloud/commit/a4bcea89e951327d1951c22952d24471baf7ce73))
* **grids:** drop the gradient that ended above the public document page footer ([#453](https://github.com/k2b-dev/cloud/issues/453)) ([7fb18b9](https://github.com/k2b-dev/cloud/commit/7fb18b9f4f6dd982dd1a3f5230b4acf4eeaeea4c))
* **notebooks:** print ligature arrows and symbols cleanly in PDF exports ([#447](https://github.com/k2b-dev/cloud/issues/447)) ([ac916a9](https://github.com/k2b-dev/cloud/commit/ac916a96e731f12826cf465d78c97bd1520ac9a5))
* **notebooks:** render info boxes that follow a table of contents in the editor ([#455](https://github.com/k2b-dev/cloud/issues/455)) ([172584e](https://github.com/k2b-dev/cloud/commit/172584e1ed5c8850ab9880bb005226d49f3c8b73))
* **ui:** keep iPhones from zooming when a text field takes focus ([#477](https://github.com/k2b-dev/cloud/issues/477)) ([8b480ec](https://github.com/k2b-dev/cloud/commit/8b480ec6e27b51e4cf3c445cee2e23509f57d197))
* **ui:** keep the CheckboxCard input inside its card when lists scroll ([#445](https://github.com/k2b-dev/cloud/issues/445)) ([e466802](https://github.com/k2b-dev/cloud/commit/e466802ee642192ab5035f53c78c54b5d0f1c2ac)), closes [#404](https://github.com/k2b-dev/cloud/issues/404)
* **ui:** make dropdown and menu items finger-sized on phones ([#448](https://github.com/k2b-dev/cloud/issues/448)) ([8c843b3](https://github.com/k2b-dev/cloud/commit/8c843b31c93bf5a92c32177233fe973e9cfe77c7))
* **ui:** scroll the settings panel, not the dialog frame, when a hidden control takes focus ([#473](https://github.com/k2b-dev/cloud/issues/473)) ([849f439](https://github.com/k2b-dev/cloud/commit/849f439b2a11ee988e43eeb2668e83ffa9ef8a70))

## [0.24.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.23.0...cloud-v0.24.0) (2026-09-29)


### Features

* **accounts:** show the Cloud Login install step before pairing a device ([#386](https://github.com/k2b-dev/cloud/issues/386)) ([3a903f9](https://github.com/k2b-dev/cloud/commit/3a903f9375680cdbbfb84ca717b58139b714c552))
* **cloud:** give rendered PDFs their document title instead of a random file name ([#431](https://github.com/k2b-dev/cloud/issues/431)) ([325ce15](https://github.com/k2b-dev/cloud/commit/325ce1543eedda32b66eec36e2c43a98867c7255))
* **files:** open a previewed PDF in a new tab at a stable address ([#415](https://github.com/k2b-dev/cloud/issues/415)) ([6cdb6c9](https://github.com/k2b-dev/cloud/commit/6cdb6c9351a04300f8983c25d77a5827341f0d11))
* **venue:** clear shift states and wording, a calendar subscription, a comments filter, and no internal shift names in public ([#402](https://github.com/k2b-dev/cloud/issues/402)) ([0958280](https://github.com/k2b-dev/cloud/commit/0958280d328cb73cbd00329ad83288b9daacdb96))
* **venue:** navigation by role with a Public page view for admins ([#417](https://github.com/k2b-dev/cloud/issues/417)) ([b9f9276](https://github.com/k2b-dev/cloud/commit/b9f92761a5b7cfcb9c13765421ed26d465691478))
* **venue:** open a shift with one tap to take, leave, or manage it, also on phones ([#407](https://github.com/k2b-dev/cloud/issues/407)) ([7c1b283](https://github.com/k2b-dev/cloud/commit/7c1b283b91a26a7a02f1285a3069c315de890358))
* **venue:** remind staff before shifts and tell coordinators about cancellations and gaps ([#420](https://github.com/k2b-dev/cloud/issues/420)) ([609a67f](https://github.com/k2b-dev/cloud/commit/609a67f958d22769f7f3e7e0c686cd7a01ad2077))
* **venue:** set up and run a venue entirely from the interface ([#411](https://github.com/k2b-dev/cloud/issues/411)) ([cc80ba7](https://github.com/k2b-dev/cloud/commit/cc80ba7c2b3737fd3ed6ac8081060ef796d5e55c))
* **venue:** show upcoming exceptions on a calmer public page that matches its preview ([#414](https://github.com/k2b-dev/cloud/issues/414)) ([3c9bad6](https://github.com/k2b-dev/cloud/commit/3c9bad68f0eaaf31a05b30a4a0e1927c3ef617d0))


### Bug Fixes

* **cli:** use the local timezone for day-based filters ([#408](https://github.com/k2b-dev/cloud/issues/408)) ([84b50aa](https://github.com/k2b-dev/cloud/commit/84b50aaa4186e187f94e5c464efc3befab29921a)), closes [#333](https://github.com/k2b-dev/cloud/issues/333)
* **cloud:** keep Tailwind utilities above the property fallback layer in older browsers ([#426](https://github.com/k2b-dev/cloud/issues/426)) ([6729676](https://github.com/k2b-dev/cloud/commit/672967631f061eaee49ca8f87379801568ece666))
* **contacts:** let agent and standalone service accounts use their granted address books ([#410](https://github.com/k2b-dev/cloud/issues/410)) ([9f2e730](https://github.com/k2b-dev/cloud/commit/9f2e7306fd0c38517e05834d3a1104f8a8a43dc3)), closes [#289](https://github.com/k2b-dev/cloud/issues/289)
* **deps:** resolve fast-uri to 3.1.8 for GHSA-qw65-cvwx-89v3 and GHSA-58mr-gqgx-xq4g ([#438](https://github.com/k2b-dev/cloud/issues/438)) ([a1f8b57](https://github.com/k2b-dev/cloud/commit/a1f8b573c8f7b2724a45c53c7e293fb896ae3f7e))
* **files:** download or open a previewed PDF in a new tab ([#392](https://github.com/k2b-dev/cloud/issues/392)) ([ce978d1](https://github.com/k2b-dev/cloud/commit/ce978d1de3b2b60cc414a30308bc344577c52617))
* **files:** offer PDF actions only for PDFs and show loading instead of an error before the preview starts ([#434](https://github.com/k2b-dev/cloud/issues/434)) ([08e5c47](https://github.com/k2b-dev/cloud/commit/08e5c478bda33335f324d6f9033a1ba86a1d960f))
* **files:** open PDFs in a new tab at a Files page that signs in again and shows localized errors ([#423](https://github.com/k2b-dev/cloud/issues/423)) ([19d99a6](https://github.com/k2b-dev/cloud/commit/19d99a6bc43b88f96d8b50aaa6ff67203a4b79df))
* **grids:** keep chart axis values readable on phones ([#418](https://github.com/k2b-dev/cloud/issues/418)) ([e4c8c6e](https://github.com/k2b-dev/cloud/commit/e4c8c6ed17514613ee320c97008fa72dc6e6dbfb))
* **grids:** show people and groups in tables and Grids App record blocks ([#397](https://github.com/k2b-dev/cloud/issues/397)) ([c36f909](https://github.com/k2b-dev/cloud/commit/c36f909909b5d9695a18d97bdff322e4b5b58033)), closes [#332](https://github.com/k2b-dev/cloud/issues/332)
* **grids:** show that a new form is saved and let people finish ([#409](https://github.com/k2b-dev/cloud/issues/409)) ([16d9849](https://github.com/k2b-dev/cloud/commit/16d9849baa4185e9fadff30b5c5a82836c4f0d2a)), closes [#290](https://github.com/k2b-dev/cloud/issues/290)
* **grids:** size app charts to their block and show axis labels ([#406](https://github.com/k2b-dev/cloud/issues/406)) ([44b272d](https://github.com/k2b-dev/cloud/commit/44b272d1579320360620357524725299a44e2737)), closes [#323](https://github.com/k2b-dev/cloud/issues/323) [#324](https://github.com/k2b-dev/cloud/issues/324)
* **mail:** explain sync timeouts in Mailbox health, capitalize Conversation sections, and repair the nightly browser smokes ([#405](https://github.com/k2b-dev/cloud/issues/405)) ([4eaa30c](https://github.com/k2b-dev/cloud/commit/4eaa30c512704dedccd275893fb3433ef187b475)), closes [#334](https://github.com/k2b-dev/cloud/issues/334) [#335](https://github.com/k2b-dev/cloud/issues/335)
* **mail:** insert template placeholders as plain text and send links without brackets ([#394](https://github.com/k2b-dev/cloud/issues/394)) ([61145ab](https://github.com/k2b-dev/cloud/commit/61145abf68fe2c8fce5b927ae2a38562dc70e508))
* **mail:** search conversations by tag and show the tag name ([#388](https://github.com/k2b-dev/cloud/issues/388)) ([0b04cb5](https://github.com/k2b-dev/cloud/commit/0b04cb5eedbb8521f9d36c2383c2ebc303c7d38f))
* **mail:** show the remaining Mail interface texts in the reader's language ([#390](https://github.com/k2b-dev/cloud/issues/390)) ([a8bfba0](https://github.com/k2b-dev/cloud/commit/a8bfba0725dffca05296494afbd385f222e41dd0))
* **notebooks:** keep book view folders open or closed as the reader chose ([#396](https://github.com/k2b-dev/cloud/issues/396)) ([fbdea93](https://github.com/k2b-dev/cloud/commit/fbdea935af32acf37b2c6036050132c3a93c43c5)), closes [#363](https://github.com/k2b-dev/cloud/issues/363)
* **notebooks:** keep phone menu folds and settings categories usable on narrow screens ([#416](https://github.com/k2b-dev/cloud/issues/416)) ([4bedff0](https://github.com/k2b-dev/cloud/commit/4bedff059361d3f711e60d94a4f4fad5ef85da29))
* **notebooks:** stop reloading in a loop when live updates need a new sign-in ([#427](https://github.com/k2b-dev/cloud/issues/427)) ([7d4ae28](https://github.com/k2b-dev/cloud/commit/7d4ae283906f2794a5fbec6c067350b288214744))
* **ui:** give toast actions and close buttons finger-sized touch targets ([#435](https://github.com/k2b-dev/cloud/issues/435)) ([31174a7](https://github.com/k2b-dev/cloud/commit/31174a75b6b640366f5672ec19dde457ab353ae6))
* **ui:** keep phone header and settings close touch targets finger-sized without overlap ([#424](https://github.com/k2b-dev/cloud/issues/424)) ([9024d79](https://github.com/k2b-dev/cloud/commit/9024d7948687182472381dd1063301a975ae02a3))
* **ui:** keep phone tap areas clear of neighbouring controls and give the header Home link a finger-sized target ([#433](https://github.com/k2b-dev/cloud/issues/433)) ([b0be346](https://github.com/k2b-dev/cloud/commit/b0be34624d7840f0f4e87a4691958b9a47b899d5))
* **ui:** make compact controls, toasts and the detail panel work on phones ([#419](https://github.com/k2b-dev/cloud/issues/419)) ([fa92fd0](https://github.com/k2b-dev/cloud/commit/fa92fd081d435764f5247d2675ded32d84b20993))
* **ui:** make detail panel action rows finger-sized on phones ([#437](https://github.com/k2b-dev/cloud/issues/437)) ([9f68b99](https://github.com/k2b-dev/cloud/commit/9f68b99b0c6007547a66be4d2df99f3774df7219))
* **ui:** show built-in confirmation, toast and form messages in the reader's language ([#425](https://github.com/k2b-dev/cloud/issues/425)) ([8545490](https://github.com/k2b-dev/cloud/commit/8545490d8868491722bf299fe808336e0f0878d6))
* **venue:** keep the venue calendar token private and word calendar feeds and assistant text in the workspace language ([#430](https://github.com/k2b-dev/cloud/issues/430)) ([a36b252](https://github.com/k2b-dev/cloud/commit/a36b252fbe35671c5f209323592f16ad48da6814))
* **venue:** make sections, times, settings, sign-up, and feedback do what they say ([#391](https://github.com/k2b-dev/cloud/issues/391)) ([0615b11](https://github.com/k2b-dev/cloud/commit/0615b116cf262aa5b1e8bb4bda49408886cfa98b))
* **venue:** only offer sign-up to people who can, and show shifts you already joined ([#395](https://github.com/k2b-dev/cloud/issues/395)) ([e047cc6](https://github.com/k2b-dev/cloud/commit/e047cc67407597c491fb29d048e923cbed520adf))
* **venue:** open the right day from calendar links and show every feedback rating ([#422](https://github.com/k2b-dev/cloud/issues/422)) ([e381f9c](https://github.com/k2b-dev/cloud/commit/e381f9c978e0ad719461c81bd19c873eb2edc855))
* **venue:** polish schedule, feedback, monitor and public page details on desktop and phones ([#428](https://github.com/k2b-dev/cloud/issues/428)) ([72c9452](https://github.com/k2b-dev/cloud/commit/72c945262ab3effc4a1b50a0d2dbe0a702cb0629))
* **venue:** show visitor feedback and hidden sections only to staff and admins ([#387](https://github.com/k2b-dev/cloud/issues/387)) ([4f4391f](https://github.com/k2b-dev/cloud/commit/4f4391f9fe5fcbab415c6bac4968d51aea3f03a0))

## [0.23.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.22.0...cloud-v0.23.0) (2026-09-28)


### Features

* **notebooks:** indent with Tab in the note editor ([#384](https://github.com/k2b-dev/cloud/issues/384)) ([f1b743c](https://github.com/k2b-dev/cloud/commit/f1b743c7b53f44d346762f963ea6f16bab9778b9))


### Bug Fixes

* **venue:** accept public venue IDs in every authenticated request ([#382](https://github.com/k2b-dev/cloud/issues/382)) ([0164513](https://github.com/k2b-dev/cloud/commit/01645131cfcccc8bac36527cf5f2262cd9dabce7)), closes [#381](https://github.com/k2b-dev/cloud/issues/381)

## [0.22.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.21.0...cloud-v0.22.0) (2026-09-28)


### Features

* **accounts:** allow local accounts without email when enabled ([#371](https://github.com/k2b-dev/cloud/issues/371)) ([9b46e69](https://github.com/k2b-dev/cloud/commit/9b46e6964d558eeee8af77e132707cf5cfc79400))
* **accounts:** let admins revoke a user's paired sign-in devices ([#369](https://github.com/k2b-dev/cloud/issues/369)) ([a0ac811](https://github.com/k2b-dev/cloud/commit/a0ac8115b555172b042051a63abb27170344867b))
* **assistant:** turn HTML with CSS into PDF ([#367](https://github.com/k2b-dev/cloud/issues/367)) ([f3467ea](https://github.com/k2b-dev/cloud/commit/f3467eadb0649f6f28b6e0f36599195626eed994))
* **cloud:** render every HTML-to-PDF path offline ([#354](https://github.com/k2b-dev/cloud/issues/354)) ([5c2f159](https://github.com/k2b-dev/cloud/commit/5c2f159439b3b3c8a8d69651d051e1043c388597))
* **grids:** keep table columns in sync when fields change ([#360](https://github.com/k2b-dev/cloud/issues/360)) ([1648231](https://github.com/k2b-dev/cloud/commit/1648231104448fc6995786a5560430f027c4f40c))
* **pwa-auth:** show which account each connected Cloud signs in ([#358](https://github.com/k2b-dev/cloud/issues/358)) ([a123878](https://github.com/k2b-dev/cloud/commit/a123878ce8b1cde33130bce98dc758a897a78603))
* **ui:** add an inline Placeholder for empty lists and use it in empty notebooks ([#365](https://github.com/k2b-dev/cloud/issues/365)) ([792c256](https://github.com/k2b-dev/cloud/commit/792c256f2798d9ac3efbe237bffbf24331617ed1)), closes [#359](https://github.com/k2b-dev/cloud/issues/359)


### Bug Fixes

* **apps:** use the shared inline placeholder for empty lists ([#372](https://github.com/k2b-dev/cloud/issues/372)) ([bdb6550](https://github.com/k2b-dev/cloud/commit/bdb6550d53e614d85ae151e1104e376121f1c27c))
* **assistant:** align fullscreen Studio apps with the workspace frame ([#368](https://github.com/k2b-dev/cloud/issues/368)) ([d9789f0](https://github.com/k2b-dev/cloud/commit/d9789f05e2fd2a3a051da4357997176c83b58916))
* **cloud:** use the flat app background on phones in dark mode ([#376](https://github.com/k2b-dev/cloud/issues/376)) ([b8c465f](https://github.com/k2b-dev/cloud/commit/b8c465f7d7309d97412dd9c9cfb97658d090f1e0))
* **deps:** resolve lodash-es to 4.18.1 for GHSA-r5fr-rjxr-66jc ([#356](https://github.com/k2b-dev/cloud/issues/356)) ([5b53e85](https://github.com/k2b-dev/cloud/commit/5b53e859df2dd8495078eaf89f62b10dc3f1527e))
* **files:** keep the trash out of the sidebar folder tree ([#370](https://github.com/k2b-dev/cloud/issues/370)) ([034526a](https://github.com/k2b-dev/cloud/commit/034526a3ccd8b1a8a5b2602127a43287ead6afb4))
* **files:** mark the active row in list mode like in tree mode ([#366](https://github.com/k2b-dev/cloud/issues/366)) ([ad5dd1a](https://github.com/k2b-dev/cloud/commit/ad5dd1ab66f8c758e1c0e89c46e590df74c475fd)), closes [#361](https://github.com/k2b-dev/cloud/issues/361)
* **grids:** keep search fields in step with the table schema ([#380](https://github.com/k2b-dev/cloud/issues/380)) ([c52f133](https://github.com/k2b-dev/cloud/commit/c52f133c62967b84e9067b8e23ff289eab9d7435))
* **grids:** reload filtered and sorted table URLs ([#375](https://github.com/k2b-dev/cloud/issues/375)) ([a3978d6](https://github.com/k2b-dev/cloud/commit/a3978d672a479097658df305dc62fc1e01442f86))
* **grids:** render loaded records without the loading state ([#379](https://github.com/k2b-dev/cloud/issues/379)) ([dceddb4](https://github.com/k2b-dev/cloud/commit/dceddb491e984a1500da889c2d1827a0cbccd33c))
* **grids:** show record titles in group details ([#378](https://github.com/k2b-dev/cloud/issues/378)) ([9cdd084](https://github.com/k2b-dev/cloud/commit/9cdd084bd186724d0996c85e3cfff2417de8d7c5))
* **pwa-auth:** keep Cloud Login still and simplify the PIN prompt ([#350](https://github.com/k2b-dev/cloud/issues/350)) ([43dfe36](https://github.com/k2b-dev/cloud/commit/43dfe3635f2c8fcb1f8090ef3281d2b8532520be))
* **ui:** load more table rows when the page scrolls ([#377](https://github.com/k2b-dev/cloud/issues/377)) ([a9d4e6d](https://github.com/k2b-dev/cloud/commit/a9d4e6dfca2971fb154ca5470ddde25c5dbdc0f6))
* **ui:** show how many selections a narrow multi-select hides ([#357](https://github.com/k2b-dev/cloud/issues/357)) ([38c1b2c](https://github.com/k2b-dev/cloud/commit/38c1b2cc7e2102e3de553dfd588bf5187cc45638))

## [0.21.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.20.0...cloud-v0.21.0) (2026-09-27)


### Features

* **assistant:** delete chat files from the Files list ([#347](https://github.com/k2b-dev/cloud/issues/347)) ([5246601](https://github.com/k2b-dev/cloud/commit/52466014b27cc5405041ecfe4a8c01fe9709483a))
* **spaces:** group the item detail panel by planning, content, work, and context ([#325](https://github.com/k2b-dev/cloud/issues/325)) ([38436fa](https://github.com/k2b-dev/cloud/commit/38436fac87380971530c6b7b1471f299da6667ea)), closes [#322](https://github.com/k2b-dev/cloud/issues/322)
* **spaces:** keep dropped cards where they land in paged Kanban columns ([#327](https://github.com/k2b-dev/cloud/issues/327)) ([174b2e3](https://github.com/k2b-dev/cloud/commit/174b2e319af571c7522de559ddf23520d7cdd853)), closes [#312](https://github.com/k2b-dev/cloud/issues/312)


### Bug Fixes

* **cloud:** keep lone reasoning rows at the full chat column width ([#340](https://github.com/k2b-dev/cloud/issues/340)) ([cc85a41](https://github.com/k2b-dev/cloud/commit/cc85a41f9670f51656eaab2bdcfb63a4ae13c07e))
* **grids:** keep all columns visible when saving a field on a new table ([#344](https://github.com/k2b-dev/cloud/issues/344)) ([f0988ad](https://github.com/k2b-dev/cloud/commit/f0988ad1c7e1d0ae216a4762f0a6cc4d99f1e0ee)), closes [#330](https://github.com/k2b-dev/cloud/issues/330)
* **grids:** keep the records search on one line ([#346](https://github.com/k2b-dev/cloud/issues/346)) ([a7b7520](https://github.com/k2b-dev/cloud/commit/a7b75200a9ba45d9b24109f9fd301a9085d43ab8))
* **grids:** show linked record labels in relation cells, pickers, and filters ([#339](https://github.com/k2b-dev/cloud/issues/339)) ([0491e6e](https://github.com/k2b-dev/cloud/commit/0491e6e7d294e6327ae85b5e5c4347b6a12a5300))
* **grids:** show record loading in the search icon instead of a transient refresh button ([#342](https://github.com/k2b-dev/cloud/issues/342)) ([6fccac8](https://github.com/k2b-dev/cloud/commit/6fccac8bbfd68cd66c934ec0cb44457369ac62c8)), closes [#329](https://github.com/k2b-dev/cloud/issues/329)
* **spaces:** read CLI dates in the user's timezone like the web interface ([#348](https://github.com/k2b-dev/cloud/issues/348)) ([93fe6b5](https://github.com/k2b-dev/cloud/commit/93fe6b5f303dd19045772b0ff33828b167958a43))
* **test:** delete the Sync namespaces integration tests leave on the broker ([#328](https://github.com/k2b-dev/cloud/issues/328)) ([42709f2](https://github.com/k2b-dev/cloud/commit/42709f232cd8bd1489b32f5db40f09781b370edd))
* **ui:** keep sidebar row menus open while the pointer moves into them ([#338](https://github.com/k2b-dev/cloud/issues/338)) ([fdae52d](https://github.com/k2b-dev/cloud/commit/fdae52de7bbedbb5fbfed050d37cc7ffdd6398f7))
* **ui:** preview PDFs from loaded bytes when no inline URL exists ([#341](https://github.com/k2b-dev/cloud/issues/341)) ([1f15850](https://github.com/k2b-dev/cloud/commit/1f158501cb1d84dacc81db58abf6a92d2a0590f7))
* **ui:** reveal a nav tree row's actions only for that row ([#343](https://github.com/k2b-dev/cloud/issues/343)) ([f039ab2](https://github.com/k2b-dev/cloud/commit/f039ab2ba1e99226d2746c86582cc8c3b415c5e5))

## [0.20.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.19.3...cloud-v0.20.0) (2026-09-27)


### Features

* **cli:** remove a profile with cld profile rm ([#304](https://github.com/k2b-dev/cloud/issues/304)) ([961c12a](https://github.com/k2b-dev/cloud/commit/961c12affc66b0770fdef7b143a27a95dbfe0d75)), closes [#281](https://github.com/k2b-dev/cloud/issues/281)


### Bug Fixes

* **apps:** color the Files selection marquee and show the Grids card focus ring ([#317](https://github.com/k2b-dev/cloud/issues/317)) ([c0d1c95](https://github.com/k2b-dev/cloud/commit/c0d1c95a41eab70aa1283f39e9913c4d19fc8417)), closes [#313](https://github.com/k2b-dev/cloud/issues/313)
* **cli:** print help for core cld commands instead of running them ([#299](https://github.com/k2b-dev/cloud/issues/299)) ([73641dd](https://github.com/k2b-dev/cloud/commit/73641ddac48f6fe0363f0e3261cff36c141d8bfe)), closes [#282](https://github.com/k2b-dev/cloud/issues/282)
* **cloud:** keep mixed token colors in compiled stylesheets ([#319](https://github.com/k2b-dev/cloud/issues/319)) ([9b9e937](https://github.com/k2b-dev/cloud/commit/9b9e937fcb10cc8cff9be794e42f851d1993ec28)), closes [#315](https://github.com/k2b-dev/cloud/issues/315)
* **cloud:** keep the PDF decoder within its memory limit on many-core hosts ([#318](https://github.com/k2b-dev/cloud/issues/318)) ([94cb4ff](https://github.com/k2b-dev/cloud/commit/94cb4ffd73f1f12f2a8e9d06a3174fa12bf004f6)), closes [#314](https://github.com/k2b-dev/cloud/issues/314)
* **cloud:** show agent and standalone service-account grants in access list tables ([#306](https://github.com/k2b-dev/cloud/issues/306)) ([4114ccf](https://github.com/k2b-dev/cloud/commit/4114ccf921215a56be2545c86a54b7ca3e4a1c36)), closes [#295](https://github.com/k2b-dev/cloud/issues/295)
* **cloud:** stop page content from shifting when the scrollbar appears ([#309](https://github.com/k2b-dev/cloud/issues/309)) ([aef9539](https://github.com/k2b-dev/cloud/commit/aef9539bb169a87693f24d98a7783df116d4c80e)), closes [#287](https://github.com/k2b-dev/cloud/issues/287)
* **mail:** let mailboxes take turns hydrating message bodies ([#311](https://github.com/k2b-dev/cloud/issues/311)) ([718f335](https://github.com/k2b-dev/cloud/commit/718f3357eb6ff85cbe6282019f5cd5a23f820427)), closes [#294](https://github.com/k2b-dev/cloud/issues/294)
* **mail:** recover a transiently degraded mailbox on its next sync ([#307](https://github.com/k2b-dev/cloud/issues/307)) ([8b0f9cb](https://github.com/k2b-dev/cloud/commit/8b0f9cb1a950e2bece7e91ee0cbcae985cf45378)), closes [#291](https://github.com/k2b-dev/cloud/issues/291)
* **mail:** refresh the open reader when message body hydration completes ([#301](https://github.com/k2b-dev/cloud/issues/301)) ([d2a43d4](https://github.com/k2b-dev/cloud/commit/d2a43d4f864af45ceddd7d01e493ccd9cdcfc46f)), closes [#293](https://github.com/k2b-dev/cloud/issues/293)
* **mail:** stop a hung provider rediscovery from starving other mailboxes ([#302](https://github.com/k2b-dev/cloud/issues/302)) ([2df030c](https://github.com/k2b-dev/cloud/commit/2df030cd49cccb81530a420038a9609cd3b66a61)), closes [#292](https://github.com/k2b-dev/cloud/issues/292)
* **notebooks:** rewrite note links to mirror file paths in cld notebooks pull ([#308](https://github.com/k2b-dev/cloud/issues/308)) ([1fb425a](https://github.com/k2b-dev/cloud/commit/1fb425a658050a2e61c93a84a63b16e421f15791)), closes [#277](https://github.com/k2b-dev/cloud/issues/277)
* **spaces:** show one avatar initials style, localize the detail Edit button, and stop claim clicks leaking computations ([#316](https://github.com/k2b-dev/cloud/issues/316)) ([970bc87](https://github.com/k2b-dev/cloud/commit/970bc87416f996dadfa8cfcd917656576e0cf322))
* **spaces:** show the claim holder like an assignee, confirm take-overs, and add the card claim tooltip ([#298](https://github.com/k2b-dev/cloud/issues/298)) ([6524b8b](https://github.com/k2b-dev/cloud/commit/6524b8b13b58634f25b4ebdea81e8593a2bfb258)), closes [#296](https://github.com/k2b-dev/cloud/issues/296) [#285](https://github.com/k2b-dev/cloud/issues/285)
* **spaces:** show where a dragged card will land on the Kanban board ([#303](https://github.com/k2b-dev/cloud/issues/303)) ([201e3e3](https://github.com/k2b-dev/cloud/commit/201e3e347a797627543ef426d829d61fb9571fbb)), closes [#288](https://github.com/k2b-dev/cloud/issues/288)

## [0.19.3](https://github.com/k2b-dev/cloud/compare/cloud-v0.19.2...cloud-v0.19.3) (2026-09-26)


### Bug Fixes

* **access:** let standalone and agent service accounts use their Spaces and Notebooks grants ([#286](https://github.com/k2b-dev/cloud/issues/286)) ([4093af9](https://github.com/k2b-dev/cloud/commit/4093af9bc7504b2632a02ea9b2662b85b12da92f))
* **dev:** keep the dev CLI's state inside the checkout ([#280](https://github.com/k2b-dev/cloud/issues/280)) ([d02ad19](https://github.com/k2b-dev/cloud/commit/d02ad191281f583016d6f71000f725607078d536))
* **dev:** pass APP_URL to the development containers ([#284](https://github.com/k2b-dev/cloud/issues/284)) ([c08c28e](https://github.com/k2b-dev/cloud/commit/c08c28e2497eb64f62e5dacf15126d44fc1ae421))

## [0.19.2](https://github.com/k2b-dev/cloud/compare/cloud-v0.19.1...cloud-v0.19.2) (2026-09-26)


### Bug Fixes

* **cli:** ask for the skill target when an upgraded config has none ([#276](https://github.com/k2b-dev/cloud/issues/276)) ([079f481](https://github.com/k2b-dev/cloud/commit/079f481f4b73d311b0ddfea5ffa1401d9c742dfc))
* **cli:** let cld update finish slow downloads ([#275](https://github.com/k2b-dev/cloud/issues/275)) ([fc28fe1](https://github.com/k2b-dev/cloud/commit/fc28fe10a2f42f8e85a353a7b682cf12d1d9a98f))

## [0.19.1](https://github.com/k2b-dev/cloud/compare/cloud-v0.19.0...cloud-v0.19.1) (2026-09-26)


### Bug Fixes

* **grids:** keep the workspace revision header out of the server module the browser bundles ([#270](https://github.com/k2b-dev/cloud/issues/270)) ([3093e2d](https://github.com/k2b-dev/cloud/commit/3093e2d94cc955f79a6f0f936110705c6b202d38))

## [0.19.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.18.0...cloud-v0.19.0) (2026-09-26)


### ⚠ BREAKING CHANGES

* **cli:** write the cloud-cli agent skill with every installed module's references ([#265](https://github.com/k2b-dev/cloud/issues/265))
* **cli:** serve every first-party module as a plugin of its application ([#261](https://github.com/k2b-dev/cloud/issues/261))
* **cli:** install and lock each profile's served plugins ([#255](https://github.com/k2b-dev/cloud/issues/255))

### Features

* **cli:** install and lock each profile's served plugins ([#255](https://github.com/k2b-dev/cloud/issues/255)) ([4c6be90](https://github.com/k2b-dev/cloud/commit/4c6be90b748ba77fcaf736ea8ce4f67b4c96439b))
* **cli:** serve every first-party module as a plugin of its application ([#261](https://github.com/k2b-dev/cloud/issues/261)) ([40a9690](https://github.com/k2b-dev/cloud/commit/40a9690ce5843a08bbc60e5117fb967be9e51396))
* **cli:** write the cloud-cli agent skill with every installed module's references ([#265](https://github.com/k2b-dev/cloud/issues/265)) ([f02142d](https://github.com/k2b-dev/cloud/commit/f02142d56db75451401e304bf9e96e0bdbd336ea))
* **cloud:** serve each app's cld plugin and skill references from the app ([#253](https://github.com/k2b-dev/cloud/issues/253)) ([c89ffa0](https://github.com/k2b-dev/cloud/commit/c89ffa0d4dd6406d9d0246844ff307a0f31c6e54))
* **core:** merge the account overview into the profile page ([#260](https://github.com/k2b-dev/cloud/issues/260)) ([8eb4540](https://github.com/k2b-dev/cloud/commit/8eb45401efc55ff470fa8e51e1ef9488adb39988))
* **spaces:** let people claim, release, and take over tasks from the board and details ([#266](https://github.com/k2b-dev/cloud/issues/266)) ([9fb4cc3](https://github.com/k2b-dev/cloud/commit/9fb4cc31aea41050eaa6c72d5fc65b688d39035e))
* **spaces:** link items to GitHub issues and external pages ([#267](https://github.com/k2b-dev/cloud/issues/267)) ([335aa41](https://github.com/k2b-dev/cloud/commit/335aa41876f4e82312827cdb0cbd3d4b4aa7d639)), closes [#263](https://github.com/k2b-dev/cloud/issues/263)


### Bug Fixes

* **core:** polish account pages and settings source labels ([#259](https://github.com/k2b-dev/cloud/issues/259)) ([c73dbf8](https://github.com/k2b-dev/cloud/commit/c73dbf80b3bd345b8aa5036ef0f5d99f3fc51d5a))
* **grids:** keep saving while the workspace notice only informs ([#258](https://github.com/k2b-dev/cloud/issues/258)) ([53b4809](https://github.com/k2b-dev/cloud/commit/53b48095ed9853b0d49acdf8824a1cd7310d3ebe))
* **grids:** open shared views that filter on non-selected fields ([#257](https://github.com/k2b-dev/cloud/issues/257)) ([ef53ec7](https://github.com/k2b-dev/cloud/commit/ef53ec70ca2a7557743ecde85cab8e3dfdd982bd)), closes [#256](https://github.com/k2b-dev/cloud/issues/256)

## [0.18.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.17.0...cloud-v0.18.0) (2026-09-26)


### ⚠ BREAKING CHANGES

* **grids:** `cld grids` renamed `list`/`bases list` → `bases ls`, `bases|tables|records get|create|update|delete` → `show|add|set|rm`, and `tables list`/`records list` → `ls`, without aliases.
* **mail:** renamed everyday `cld mail` commands without aliases: `list`→`ls`, `conversation list`→`ls <mailbox>[:<folder>]`, `conversation get`→`show`, `message get`→`cat`, `conversation assign`→`assign … --to`, `conversation archive|move|trash|read|unread|star|unstar`→`archive|mv --to|rm --yes|read|unread|flag|unflag` with `--in` instead of `--source`, `conversation tag add`→`tag add`, `comment list|add|edit|delete`→`comments list|add|update|delete`, `send` now sends an existing draft (`send <draft>`); `conversation junk|not-spam|keyword` take `--in` and `--keyword`.
* **filesv2:** the old cld filesv2 commands are removed without aliases. bases list -> ls; list <base> --path P -> ls <area>:/P; stat <base> P -> stat <file>; download <base> P --out F -> get <file> [F]; archive -> get <folder> or zip <entry>... --out F; upload <base> F --to P -> put F <file> [--parents]; mkdir <base> P -> mkdir [-p] <folder>; rename -> mv in the same folder; move --to -> mv <entry>... <folder>/; copy --to [--target-base] -> cp <entry>... <folder>; delete -> rm --yes; search <base> Q --path P -> search <folder> Q; trash list|restore <base> -> trash list|restore <area>; versions download -> versions get; versions comment -> versions update --comment; shares create -> shares add; shares revoke -> shares rm --yes; documents markdown -> documents create --kind markdown; thumbnail --out F -> thumbnail <file> F; templates get -> templates show; templates use <id> <base> P -> templates use <id> <file>; admin templates import <base> P -> admin templates import <file>; admin --area -> --storage; admin files list|download|delete -> admin files ls|get|rm <storage>/<kind>/<name>:/P or <storage>/archive/<id>:/P; admin versions list|delete and admin directories archive|retire|delete take the same directory address; admin shares revoke -> admin shares rm --yes. Every other command keeps its name and file arguments use the new address form.
* **spaces:** `cld spaces` command names changed without aliases. `list` → `ls`; `use`/`current` removed; `get` → `show <space>:`; `items` → `ls <space>`; `item` → `show`; `add-item` → `add <space>:<title>`; `update-item` → `set` (`--column` → `mv`); `blockers`/`blocks`/`block`/`unblock` → `deps [--add|--rm]`; `comments`/`comment` → `comments list|add`; `attachments`/`add-attachment`/`download-attachment`/`delete-attachment` → `attachments list|add|download|delete`; `references remove` → `references delete`; `calendar`/`overlap --from --to` → `<start> <end>`; `--file`/`--stdin` → `--from`; `--page-size` → `--per-page`; `--output` → `--out`; `--space` → addresses.
* **contacts:** address contacts by book and name and use the shared CLI verbs ([#247](https://github.com/k2b-dev/cloud/issues/247))
* **notebooks:** `cld notebooks` command names changed without aliases. `list` → `ls`; `use`/`current` removed; `get` → `stat <notebook>:`; `notes` → `ls <notebook>[:<path>]`; `note`/`content`/`read` → `stat`/`cat`; `block` → `cat --block`; `create-note` → `write <notebook>:<path> [--parents]`; `edit --set-content` → `write`; `move-note` → `mv`; `copy-note` → `cp`; `delete-note` → `rm`; `lock-note` → `lock`; `search --all`/`tag-notes` → `search [--notebook] [--tags]`; `favorite`/`unfavorite`/`favorites` → `favorites add|remove|list`; `comments`/`add-comment`/`update-comment`/`delete-comment` → `comments list|add|update|delete`; `versions`/`version`/`restore-version` → `versions list|cat|restore --into`; `upload-attachment` → `attach`; `attachments`/`download-attachment`/`delete-attachment` → `attachments list|download|delete`; `attachment`/`attachment-usage` → `attachments list --json` / shown by `attachments delete`; `create-from-template` → `create --template`; `api-keys`/`create-api-key`/`revoke-api-key` → `api-keys list|create|revoke`; `snapshot`/`update-snapshot`/`snapshot-logs`/`run-snapshot` → `snapshots show|set|logs|run`. `--notebook`/`--note` flags are replaced by addresses; `--file`/`--stdin` by `--from <file|->`; `--output-file` by `--out`. `cld notebooks create` makes an empty notebook.

### Features

* **cli:** share the command convention and address parsing for app CLIs ([#244](https://github.com/k2b-dev/cloud/issues/244)) ([3567c29](https://github.com/k2b-dev/cloud/commit/3567c29be73fd11522cde91516b0da119366ea51))
* **contacts:** address contacts by book and name and use the shared CLI verbs ([#247](https://github.com/k2b-dev/cloud/issues/247)) ([6fc4f10](https://github.com/k2b-dev/cloud/commit/6fc4f101fd38692d7262cfdaa863067d97c9d42c))
* **filesv2:** address files by area and path and use shell-like CLI verbs ([#249](https://github.com/k2b-dev/cloud/issues/249)) ([063e058](https://github.com/k2b-dev/cloud/commit/063e058c80c4b49450879ce57fe0b9743c646f76))
* **grids:** address bases, tables and records the shared way ([#250](https://github.com/k2b-dev/cloud/issues/250)) ([bb26d6a](https://github.com/k2b-dev/cloud/commit/bb26d6ad7dd5fefa727a208a046a2bf4fa62aaa5))
* **mail:** short shared verbs and mailbox/folder addressing for everyday CLI commands ([#251](https://github.com/k2b-dev/cloud/issues/251)) ([74354ee](https://github.com/k2b-dev/cloud/commit/74354eee32623f91c0b19e4dc6334218c61b5beb))
* **notebooks:** address notes by path and mirror notebooks as Markdown folders ([#241](https://github.com/k2b-dev/cloud/issues/241)) ([172bd53](https://github.com/k2b-dev/cloud/commit/172bd534987438c1222a2aad8cabe29a63788444))
* **spaces:** address items by space and title and use the shared CLI verbs ([#248](https://github.com/k2b-dev/cloud/issues/248)) ([9b2cdb6](https://github.com/k2b-dev/cloud/commit/9b2cdb6e7338044704723a13bafbd192f6fb0b8c))


### Bug Fixes

* **filesv2:** name the share command revoke ([#252](https://github.com/k2b-dev/cloud/issues/252)) ([086be50](https://github.com/k2b-dev/cloud/commit/086be5076fa334b5faa6d73aa1ad720ecb158369))
* **mail:** keep common template styles such as inline-block buttons in received HTML mail ([#246](https://github.com/k2b-dev/cloud/issues/246)) ([0d4d450](https://github.com/k2b-dev/cloud/commit/0d4d450613f4c54c0fc9329a7dd58b2d86ed97e6))
* **ui:** open bottom sheets without a focus ring and extend the footer into the safe area ([#243](https://github.com/k2b-dev/cloud/issues/243)) ([fa82d9b](https://github.com/k2b-dev/cloud/commit/fa82d9bb2df4f310287df67f60f8048e3bc8d804))


### Performance Improvements

* **cli:** load only the module a command needs ([#245](https://github.com/k2b-dev/cloud/issues/245)) ([cce4711](https://github.com/k2b-dev/cloud/commit/cce4711d08c432bf3f5fe483578cbb8b37ab0531))

## [0.17.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.16.0...cloud-v0.17.0) (2026-09-25)


### Features

* **cli:** sign in on headless machines with cld login --device ([#236](https://github.com/k2b-dev/cloud/issues/236)) ([199850f](https://github.com/k2b-dev/cloud/commit/199850f6b6ea191063f6ab8a808eeba27cc0b5f2))
* **cloud:** send sign-in push hints to paired devices ([#232](https://github.com/k2b-dev/cloud/issues/232)) ([7227cff](https://github.com/k2b-dev/cloud/commit/7227cff17d30bb31ed7ae8bedfc327e934aa27dc))
* **mail:** assign many conversations at once ([#238](https://github.com/k2b-dev/cloud/issues/238)) ([eb3c9ff](https://github.com/k2b-dev/cloud/commit/eb3c9ff21fdd080eb10fe2d626523c85d5022685))
* **notebooks:** show callout blocks with colour only ([#226](https://github.com/k2b-dev/cloud/issues/226)) ([e75336d](https://github.com/k2b-dev/cloud/commit/e75336dc59f29d0b9f80a3b2bd58ae9039132ea1))
* **oauth:** support the device authorization grant ([#235](https://github.com/k2b-dev/cloud/issues/235)) ([2ef8d79](https://github.com/k2b-dev/cloud/commit/2ef8d795797a82767c74b47e61c006b3e463d736))
* **pwa-auth:** wake Cloud Login with push notifications ([#230](https://github.com/k2b-dev/cloud/issues/230)) ([ffe639a](https://github.com/k2b-dev/cloud/commit/ffe639ac4c6ee5fb26022c65e10a14fcb177b6c5))


### Bug Fixes

* **mail:** accept real folder ids in guided move_to_folder automations ([#227](https://github.com/k2b-dev/cloud/issues/227)) ([8d743e5](https://github.com/k2b-dev/cloud/commit/8d743e5392a3e6efa5d162b099574b0222a64474)), closes [#216](https://github.com/k2b-dev/cloud/issues/216)
* **mail:** accept tag names and name unknown tags in guided add_local_tag automations ([#234](https://github.com/k2b-dev/cloud/issues/234)) ([b495d3f](https://github.com/k2b-dev/cloud/commit/b495d3fc4d6405d9a9d9fb4a9636061af8791537)), closes [#231](https://github.com/k2b-dev/cloud/issues/231)
* **notebooks:** show toolbar focus as a blue icon instead of a clipped ring ([#229](https://github.com/k2b-dev/cloud/issues/229)) ([7f1e04f](https://github.com/k2b-dev/cloud/commit/7f1e04ff006a3f1f4670a3c5cbd72aad6e5b04c3))
* **ui:** localize default toast titles ([#239](https://github.com/k2b-dev/cloud/issues/239)) ([9bcf6e9](https://github.com/k2b-dev/cloud/commit/9bcf6e90b02f7da8d7a123977cb3f45a2079befe))

## [0.16.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.15.0...cloud-v0.16.0) (2026-09-24)


### Features

* **accounts:** capitalise group names for display in German ([#202](https://github.com/k2b-dev/cloud/issues/202)) ([08b34e9](https://github.com/k2b-dev/cloud/commit/08b34e9a5d7e57da8d406a88b1c85644ba7cb0b1))
* **accounts:** hide personal Linux groups from group lists and pickers by default ([#197](https://github.com/k2b-dev/cloud/issues/197)) ([1e640c4](https://github.com/k2b-dev/cloud/commit/1e640c453cdb83bb87f8f405cb93b843f71ac475))
* **filesv2:** show display names next to usernames in the directory admin list ([#195](https://github.com/k2b-dev/cloud/issues/195)) ([e893392](https://github.com/k2b-dev/cloud/commit/e8933925fe6c47d606f424732c491eb038c7d223))
* **mail:** name folders by path in move approvals and folder maintenance ([#223](https://github.com/k2b-dev/cloud/issues/223)) ([71da4a2](https://github.com/k2b-dev/cloud/commit/71da4a2dd0401006405ca5a9f34ff4a36a571e28))
* **notebooks:** show typographic ligatures for arrows and symbols ([#196](https://github.com/k2b-dev/cloud/issues/196)) ([52b0d0b](https://github.com/k2b-dev/cloud/commit/52b0d0b3c04e4105b92dbee6a5c5fbf5032e5085))
* **notebooks:** zoom, pan, and open Mermaid diagrams fullscreen ([#194](https://github.com/k2b-dev/cloud/issues/194)) ([b88ac25](https://github.com/k2b-dev/cloud/commit/b88ac253479f3ba01676383fe06107cd31813614))


### Bug Fixes

* **cli:** flush complete output before exiting ([#212](https://github.com/k2b-dev/cloud/issues/212)) ([4937f49](https://github.com/k2b-dev/cloud/commit/4937f4990ff76834352f4f47aad2e5248a0d91c6))
* **cloud:** bound automatic page reloads so live errors cannot loop ([#221](https://github.com/k2b-dev/cloud/issues/221)) ([cd513d8](https://github.com/k2b-dev/cloud/commit/cd513d8f4220612a966ffc5517d4e4e05dd944b5))
* **core:** delete passkeys reliably and explain failures ([#203](https://github.com/k2b-dev/cloud/issues/203)) ([b72e51f](https://github.com/k2b-dev/cloud/commit/b72e51f6c3ec1b2004be0509c400f1787abe13d6))
* **core:** finish app sign-in immediately without flashing the form ([#191](https://github.com/k2b-dev/cloud/issues/191)) ([074825d](https://github.com/k2b-dev/cloud/commit/074825df64a25681787b848be83b668dd37c044b))
* **mail:** archive Gmail conversations to All Mail ([#218](https://github.com/k2b-dev/cloud/issues/218)) ([204e6b2](https://github.com/k2b-dev/cloud/commit/204e6b2826ecd063e4e050e353c396008fa11a6c)), closes [#211](https://github.com/k2b-dev/cloud/issues/211)
* **mail:** filter search by folder id and reject unknown folders ([#215](https://github.com/k2b-dev/cloud/issues/215)) ([354d486](https://github.com/k2b-dev/cloud/commit/354d486c7178aadb977bb1f1dfcbfb8947aa9fa3)), closes [#209](https://github.com/k2b-dev/cloud/issues/209)
* **mail:** let archive automations use Gmail's All Mail ([#225](https://github.com/k2b-dev/cloud/issues/225)) ([f5c0734](https://github.com/k2b-dev/cloud/commit/f5c0734950aa6d52202cc11e5f9ff8e6483fc68b))
* **mail:** name the invalid field in automation definition errors ([#220](https://github.com/k2b-dev/cloud/issues/220)) ([82c7079](https://github.com/k2b-dev/cloud/commit/82c7079b9308b99c4511d84a0c5df8569cb71b44)), closes [#208](https://github.com/k2b-dev/cloud/issues/208)
* **mail:** report limited backfills and keep their progress monotonic ([#219](https://github.com/k2b-dev/cloud/issues/219)) ([11ac285](https://github.com/k2b-dev/cloud/commit/11ac2854f791ce4221887c64a7ebf64498c422cf)), closes [#207](https://github.com/k2b-dev/cloud/issues/207)
* **mail:** serve the automation catalog without a 500 ([#214](https://github.com/k2b-dev/cloud/issues/214)) ([357be49](https://github.com/k2b-dev/cloud/commit/357be499d2196583ba4b490b87fea82f4c757ae9)), closes [#206](https://github.com/k2b-dev/cloud/issues/206)
* **mail:** set up the default sender after connecting and explain partial success ([#205](https://github.com/k2b-dev/cloud/issues/205)) ([58fd537](https://github.com/k2b-dev/cloud/commit/58fd537e3ed2de2c0a59574de5ed0def68c1f080)), closes [#198](https://github.com/k2b-dev/cloud/issues/198)
* **mail:** show IMAP folders as a tree again ([#204](https://github.com/k2b-dev/cloud/issues/204)) ([778fb9c](https://github.com/k2b-dev/cloud/commit/778fb9cf0cf2e19dd4a34d3740ff6b5708e1f8b0)), closes [#200](https://github.com/k2b-dev/cloud/issues/200)
* **mail:** show the provider's error detail with invalid-input messages ([#222](https://github.com/k2b-dev/cloud/issues/222)) ([6b82311](https://github.com/k2b-dev/cloud/commit/6b82311ec309b484205256a14abeb72479dbc770))
* **notebooks:** let the CLI edit notes that are open in the editor ([#213](https://github.com/k2b-dev/cloud/issues/213)) ([8f8fcb8](https://github.com/k2b-dev/cloud/commit/8f8fcb84344407e78fff33b253775c2dbc36caab))
* **notebooks:** show top-level notes without sub-notes in the navigator ([#190](https://github.com/k2b-dev/cloud/issues/190)) ([20c790f](https://github.com/k2b-dev/cloud/commit/20c790f3b8322bef6f9059c84524ea8174c58ff3))
* **ui:** align entity search results left with the action on the right ([#192](https://github.com/k2b-dev/cloud/issues/192)) ([8f34e22](https://github.com/k2b-dev/cloud/commit/8f34e22db573839de5831992d8f9a5d6e00a9ed1))
* **ui:** keep a custom TextInput icon while the field is focused ([#199](https://github.com/k2b-dev/cloud/issues/199)) ([07f0a5b](https://github.com/k2b-dev/cloud/commit/07f0a5b08bfef32777a2cac2cd53a5b5d84b08db))
* **ui:** keep the TextInput focus ring visible over browser autofill ([#188](https://github.com/k2b-dev/cloud/issues/188)) ([714e658](https://github.com/k2b-dev/cloud/commit/714e6585b7bb5913afcebaa6605ac1875ff34bf5))
* **ui:** spin the pull-to-refresh indicator and calm the Mail search summary link ([#217](https://github.com/k2b-dev/cloud/issues/217)) ([ac77eb7](https://github.com/k2b-dev/cloud/commit/ac77eb7e98855eb3e146a8b4afcfabd4a03afbe8))

## [0.15.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.14.1...cloud-v0.15.0) (2026-09-23)


### Features

* **notebooks:** render diagrams with mermaid 12 ([#181](https://github.com/k2b-dev/cloud/issues/181)) ([5a41b0a](https://github.com/k2b-dev/cloud/commit/5a41b0a47537bae93daa3ddd26aa04c5014462db))


### Bug Fixes

* **cloud:** recover stalled live connections when a tab or network returns ([#184](https://github.com/k2b-dev/cloud/issues/184)) ([230c402](https://github.com/k2b-dev/cloud/commit/230c4026cf11cd353127664e1157b872c3f1cccb))
* **grids:** pluralise document counts and download mixed run results as a ZIP ([#183](https://github.com/k2b-dev/cloud/issues/183)) ([1bd5f10](https://github.com/k2b-dev/cloud/commit/1bd5f1009852b1dbb2a39c6dfcc252b4406501e7))
* **mail:** keep forwarded attachments and automations in their original order ([#180](https://github.com/k2b-dev/cloud/issues/180)) ([491972c](https://github.com/k2b-dev/cloud/commit/491972c0f65bc95b2823d61336ee160fef9af143))
* **mail:** list message attachments in their original order ([#185](https://github.com/k2b-dev/cloud/issues/185)) ([9ac2b00](https://github.com/k2b-dev/cloud/commit/9ac2b00bdf14b1a0e98932d0c4b1f14d80fad90e))
* page notifications, bases and telemetry with a stable order ([#182](https://github.com/k2b-dev/cloud/issues/182)) ([b04cffb](https://github.com/k2b-dev/cloud/commit/b04cffb535b244562ff5f29d6e5e044d7219852d))

## [0.14.1](https://github.com/k2b-dev/cloud/compare/cloud-v0.14.0...cloud-v0.14.1) (2026-09-23)


### Bug Fixes

* **mail:** show one aligned needs-action count per mailbox ([#176](https://github.com/k2b-dev/cloud/issues/176)) ([4239477](https://github.com/k2b-dev/cloud/commit/4239477c3f44ad5e21f1ed282df511b46d8d8e79)), closes [#175](https://github.com/k2b-dev/cloud/issues/175)

## [0.14.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.13.0...cloud-v0.14.0) (2026-09-23)


### Features

* **mail:** configure the contact directory in a dialog and through cld ([#173](https://github.com/k2b-dev/cloud/issues/173)) ([18c78db](https://github.com/k2b-dev/cloud/commit/18c78db2f5205eac6a31b13e47241dbebcf3d257))

## [0.13.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.12.0...cloud-v0.13.0) (2026-09-23)


### Features

* **notebooks:** share one Yjs log across notes so JetStream reservations stay constant ([#168](https://github.com/k2b-dev/cloud/issues/168)) ([977d1d2](https://github.com/k2b-dev/cloud/commit/977d1d2d0b91b53caa408f9f4d61db0876f06f05))


### Bug Fixes

* **pulse:** keep events from the last millisecond inside live query windows ([#171](https://github.com/k2b-dev/cloud/issues/171)) ([38ee659](https://github.com/k2b-dev/cloud/commit/38ee65959ee99ae28a9696d3b290479554958ec8))

## [0.12.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.11.0...cloud-v0.12.0) (2026-09-23)


### Features

* **cli:** load third-party application modules as plugins ([#135](https://github.com/k2b-dev/cloud/issues/135)) ([94607d4](https://github.com/k2b-dev/cloud/commit/94607d4906fbcf0c6e765a44dfa6931281b58da5)), closes [#123](https://github.com/k2b-dev/cloud/issues/123)
* **grids:** filter and sort the document catalog by origin and type ([#156](https://github.com/k2b-dev/cloud/issues/156)) ([8a245eb](https://github.com/k2b-dev/cloud/commit/8a245ebc744a3b509729333a2add0095190e2edf)), closes [#52](https://github.com/k2b-dev/cloud/issues/52)
* **release:** sign and verify the CLI checksums with Sigstore bundles ([#142](https://github.com/k2b-dev/cloud/issues/142)) ([4ac9a92](https://github.com/k2b-dev/cloud/commit/4ac9a922978548c055243bcfa69309f709a48ec4))


### Bug Fixes

* **ai:** explain which setting blocks removing a model profile ([#139](https://github.com/k2b-dev/cloud/issues/139)) ([45aafcd](https://github.com/k2b-dev/cloud/commit/45aafcd930bdab910bfba1904c9a988c0dd68ce1))
* **dev:** let every dev container write its SSR output ([#138](https://github.com/k2b-dev/cloud/issues/138)) ([3577fd0](https://github.com/k2b-dev/cloud/commit/3577fd018c53c77c8e11a9537bab3c39679d4dc7))
* **mail:** keep HTML messages stable and show allowed images ([#143](https://github.com/k2b-dev/cloud/issues/143)) ([a1c8442](https://github.com/k2b-dev/cloud/commit/a1c8442aa3ba65d46089535ab52231fcec38c077))
* **notebooks:** import Bun statically so the minified reindex runs ([#140](https://github.com/k2b-dev/cloud/issues/140)) ([ed9ba97](https://github.com/k2b-dev/cloud/commit/ed9ba97a17552768c7ebc0695f7f9142f78ee3c6))

## [0.11.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.10.0...cloud-v0.11.0) (2026-09-22)


### Features

* align Weather, Pulse, Venue, and Capabilities overviews as cards ([#130](https://github.com/k2b-dev/cloud/issues/130)) ([ce747fa](https://github.com/k2b-dev/cloud/commit/ce747fa0137ee0edc30cbdea6878d9f66edd4056))
* **grids:** show bases as the overview sidebar with a centered activity column ([#129](https://github.com/k2b-dev/cloud/issues/129)) ([45795c1](https://github.com/k2b-dev/cloud/commit/45795c1e4f076fa9a835c08b0c402e40bc81521f))
* **mail:** pull to refresh the conversation list ([#109](https://github.com/k2b-dev/cloud/issues/109)) ([ad3a5f4](https://github.com/k2b-dev/cloud/commit/ad3a5f4a6166138e4a27622578f5eeb3d625d5d1))
* **overview:** sidebar-first Mail and Notebooks overviews ([#125](https://github.com/k2b-dev/cloud/issues/125)) ([311972c](https://github.com/k2b-dev/cloud/commit/311972c0b8f642983422273891e79cdd1e6eb9fd))
* **spaces:** show spaces as the overview sidebar with a centered activity column ([#127](https://github.com/k2b-dev/cloud/issues/127)) ([79cb07e](https://github.com/k2b-dev/cloud/commit/79cb07e084c4ea8be3f489b80f9fe39f5ece55d7))
* **tools:** calm card overview with the shared page header ([#128](https://github.com/k2b-dev/cloud/issues/128)) ([d0234db](https://github.com/k2b-dev/cloud/commit/d0234dbc52fc4d62895bceeff6e99afea9be72b7))


### Bug Fixes

* **cli:** send an optional GitHub token with release metadata requests ([#124](https://github.com/k2b-dev/cloud/issues/124)) ([fcc64fa](https://github.com/k2b-dev/cloud/commit/fcc64face21a0d08896f441bf6c69b1a6a4bf3ca))

## [0.10.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.9.1...cloud-v0.10.0) (2026-09-22)


### Features

* **ai:** show hosted reasoning streams and keep per-call timings and errors ([#122](https://github.com/k2b-dev/cloud/issues/122)) ([f6d781f](https://github.com/k2b-dev/cloud/commit/f6d781fadcad4c2ef426a3ece2d280c0a9c9abc4))
* **assistant:** write ODS workbooks in code mode ([#113](https://github.com/k2b-dev/cloud/issues/113)) ([163e285](https://github.com/k2b-dev/cloud/commit/163e28514ffe103741ce5e0c404e16034a48580b)), closes [#112](https://github.com/k2b-dev/cloud/issues/112)
* **grids:** package query-selected document files as a streamed ZIP Document ([#117](https://github.com/k2b-dev/cloud/issues/117)) ([93569d4](https://github.com/k2b-dev/cloud/commit/93569d4f7e83f32e9f52653d1e3ecce46a002daa))
* **grids:** return download links for every generated document ([#114](https://github.com/k2b-dev/cloud/issues/114)) ([5e3cbe2](https://github.com/k2b-dev/cloud/commit/5e3cbe22cefdc5f14d2c10623fc60c057f2b6a73))
* **grids:** share any document format through explicit workflow links ([#115](https://github.com/k2b-dev/cloud/issues/115)) ([b26020e](https://github.com/k2b-dev/cloud/commit/b26020e4b830bf5357352b1c04f3ce7c69ff9c5f))


### Bug Fixes

* **ai:** resolve Unicode-equivalent file names consistently ([#121](https://github.com/k2b-dev/cloud/issues/121)) ([70a0d78](https://github.com/k2b-dev/cloud/commit/70a0d78c548cb2db8212eef2605b93302ed7e207)), closes [#119](https://github.com/k2b-dev/cloud/issues/119)

## [0.9.1](https://github.com/k2b-dev/cloud/compare/cloud-v0.9.0...cloud-v0.9.1) (2026-09-22)


### Bug Fixes

* **accounts:** keep user deletion from failing after the row is gone ([#111](https://github.com/k2b-dev/cloud/issues/111)) ([a6b67d7](https://github.com/k2b-dev/cloud/commit/a6b67d77db0c25a535fced0e616cb50db6d61b05)), closes [#107](https://github.com/k2b-dev/cloud/issues/107)
* **cloud:** give the mobile launchpad the full sheet when an app has no menu ([#106](https://github.com/k2b-dev/cloud/issues/106)) ([c58af23](https://github.com/k2b-dev/cloud/commit/c58af233e73f3ee1fe355b9b94c0b54b35742109)), closes [#101](https://github.com/k2b-dev/cloud/issues/101)
* **filesv2:** resolve bundled document templates and name the failing step ([#104](https://github.com/k2b-dev/cloud/issues/104)) ([18bd9fd](https://github.com/k2b-dev/cloud/commit/18bd9fdeb38df023286ed8ccc67b54576fb2eb48)), closes [#100](https://github.com/k2b-dev/cloud/issues/100)
* **mail:** treat the advertised RFC822.SIZE as advisory during hydration ([#105](https://github.com/k2b-dev/cloud/issues/105)) ([eddcf92](https://github.com/k2b-dev/cloud/commit/eddcf92987c8bf90c92698de574fa1a0f2b4c4e7)), closes [#99](https://github.com/k2b-dev/cloud/issues/99)
* **ui:** align paired field controls regardless of description length ([#110](https://github.com/k2b-dev/cloud/issues/110)) ([6ddad3e](https://github.com/k2b-dev/cloud/commit/6ddad3ed5267353c72267880a2f2eb05657acd7b)), closes [#92](https://github.com/k2b-dev/cloud/issues/92)
* **ui:** show dialog and sheet focus rings only for keyboard focus ([#103](https://github.com/k2b-dev/cloud/issues/103)) ([98a8ae7](https://github.com/k2b-dev/cloud/commit/98a8ae74a9c52db080d0fd8049ddb4b07ad6e1c7)), closes [#102](https://github.com/k2b-dev/cloud/issues/102)

## [0.9.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.8.0...cloud-v0.9.0) (2026-09-22)


### Features

* **cloud:** ship server-side application assets with the bundle ([#73](https://github.com/k2b-dev/cloud/issues/73)) ([52f818c](https://github.com/k2b-dev/cloud/commit/52f818cb4a627e55ee77e140493391357c6fd15e)), closes [#66](https://github.com/k2b-dev/cloud/issues/66)
* **core:** request sign-in links with the username ([#64](https://github.com/k2b-dev/cloud/issues/64)) ([e487187](https://github.com/k2b-dev/cloud/commit/e487187acc14f5fc57ebcada1f7fb85c236bcce2)), closes [#62](https://github.com/k2b-dev/cloud/issues/62)
* **filesv2:** label the personal base "My files" and keep technical names as meta ([#87](https://github.com/k2b-dev/cloud/issues/87)) ([5429a4a](https://github.com/k2b-dev/cloud/commit/5429a4ac21618fced68c5c3571bd578b849acfed)), closes [#84](https://github.com/k2b-dev/cloud/issues/84)
* **filesv2:** name the app Files and mark the previous app as legacy ([#80](https://github.com/k2b-dev/cloud/issues/80)) ([7512a85](https://github.com/k2b-dev/cloud/commit/7512a856137be61d19584d20e0fda82bdf81dfb8))


### Bug Fixes

* **cloud:** make revoke-during-verification API key test deterministic ([#58](https://github.com/k2b-dev/cloud/issues/58)) ([5caf896](https://github.com/k2b-dev/cloud/commit/5caf896ea3dbe3ca98bf97ebe4908c1516bbf6af))
* **core:** allow decimal AI model prices ([#75](https://github.com/k2b-dev/cloud/issues/75)) ([603ab9e](https://github.com/k2b-dev/cloud/commit/603ab9e278a6ca6660e888138a5421db98f5ad75)), closes [#72](https://github.com/k2b-dev/cloud/issues/72)
* **filesv2:** hide intentionally disabled storage areas from user notices ([#76](https://github.com/k2b-dev/cloud/issues/76)) ([2c11327](https://github.com/k2b-dev/cloud/commit/2c1132785a5c3bb564691216cd94a8e2f4a468e0)), closes [#69](https://github.com/k2b-dev/cloud/issues/69)
* **filesv2:** show search as a sidebar item above Recent ([#88](https://github.com/k2b-dev/cloud/issues/88)) ([c9c8869](https://github.com/k2b-dev/cloud/commit/c9c886969754d6574368cf36c75be416294433c9)), closes [#85](https://github.com/k2b-dev/cloud/issues/85)
* **filesv2:** show the external-edit notice once instead of a permanent banner ([#68](https://github.com/k2b-dev/cloud/issues/68)) ([f70ba38](https://github.com/k2b-dev/cloud/commit/f70ba38e3cb01c678811893463014214b80fba01)), closes [#67](https://github.com/k2b-dev/cloud/issues/67)
* **mail:** derive the provider identity from stable IMAP ID fields ([#96](https://github.com/k2b-dev/cloud/issues/96)) ([30dc3ff](https://github.com/k2b-dev/cloud/commit/30dc3ffd377d265424207726873edea6707554fd)), closes [#94](https://github.com/k2b-dev/cloud/issues/94)
* **mail:** give the provider settings lookup its own row in the account section ([#82](https://github.com/k2b-dev/cloud/issues/82)) ([3f5d173](https://github.com/k2b-dev/cloud/commit/3f5d17325fb629e743c2d7b8f977597a006dd452))
* **mail:** keep the workspace route relative across SSR hydration ([#90](https://github.com/k2b-dev/cloud/issues/90)) ([ccbd143](https://github.com/k2b-dev/cloud/commit/ccbd143df212065180c1c860f7e4cbe006cbfe54)), closes [#86](https://github.com/k2b-dev/cloud/issues/86)
* **notebooks:** keep the awareness topic's dedupe window within its retention ([#74](https://github.com/k2b-dev/cloud/issues/74)) ([d9ef8dc](https://github.com/k2b-dev/cloud/commit/d9ef8dc2af06a068e10f566ece8f2312c255a175)), closes [#70](https://github.com/k2b-dev/cloud/issues/70)
* **release:** boot the smoke stack with the core secrets and skip npm versions already published ([#56](https://github.com/k2b-dev/cloud/issues/56)) ([a739cf8](https://github.com/k2b-dev/cloud/commit/a739cf83e38da563139b228514151da5666ad3dc))
* **release:** pin Cosign 2 for the CLI signature and allow finishing a release again ([#54](https://github.com/k2b-dev/cloud/issues/54)) ([8c446ee](https://github.com/k2b-dev/cloud/commit/8c446ee196621acfafb33708fcebd5b338bff177))
* replace session advisory locks with pooling-safe coordination ([#77](https://github.com/k2b-dev/cloud/issues/77)) ([21834e3](https://github.com/k2b-dev/cloud/commit/21834e394cd411b1037df95bba6444a1c8656a6d))
* **spaces:** honour --completed when adding a checklist entry ([#95](https://github.com/k2b-dev/cloud/issues/95)) ([d538e95](https://github.com/k2b-dev/cloud/commit/d538e951dc98d793efa9be6322a05432478647df)), closes [#93](https://github.com/k2b-dev/cloud/issues/93)
* **ui:** keep check and switch inputs inside their label ([#71](https://github.com/k2b-dev/cloud/issues/71)) ([3a451c0](https://github.com/k2b-dev/cloud/commit/3a451c04da7741f3ba49c3e63ae69d4fb9015cb2)), closes [#63](https://github.com/k2b-dev/cloud/issues/63)
* **ui:** keep the workspace sidebar scroll position across navigations ([#81](https://github.com/k2b-dev/cloud/issues/81)) ([fe52d9d](https://github.com/k2b-dev/cloud/commit/fe52d9dedb6555b40a009e44ebbc57faf228176e)), closes [#78](https://github.com/k2b-dev/cloud/issues/78)

## [0.8.0](https://github.com/k2b-dev/cloud/compare/cloud-v0.7.0...cloud-v0.8.0) (2026-09-21)


### Features

* adopt a release train with gated CI and one configuration model ([7fa46ac](https://github.com/k2b-dev/cloud/commit/7fa46ac88f7af9fe5c58152beae2bda5180fcd55))
* **assistant:** run scheduled code with task-scoped grants ([#33](https://github.com/k2b-dev/cloud/issues/33)) ([391572e](https://github.com/k2b-dev/cloud/commit/391572e5c62341f735bea12bc9f099758531691b)), closes [#15](https://github.com/k2b-dev/cloud/issues/15)
* **filesv2:** download private files from resource references ([35e3d7f](https://github.com/k2b-dev/cloud/commit/35e3d7f834d2ddbc27bcaecc2d3f2d80038b4489))
* **grids:** download document folders and expose authenticated file links ([#23](https://github.com/k2b-dev/cloud/issues/23)) ([fb2725a](https://github.com/k2b-dev/cloud/commit/fb2725afb463f42224f8f616d9684873641d8837))
* **grids:** select and open generic Cloud resource references ([#26](https://github.com/k2b-dev/cloud/issues/26)) ([622448c](https://github.com/k2b-dev/cloud/commit/622448cc51cccc5c35e2c1808f61220087b7aff6))


### Bug Fixes

* **ai:** rank fuzzy name matches above description hits in skill search ([#35](https://github.com/k2b-dev/cloud/issues/35)) ([92b620f](https://github.com/k2b-dev/cloud/commit/92b620f375afbf842d14a8993a5fd969511e8d74)), closes [#34](https://github.com/k2b-dev/cloud/issues/34)
* **ci:** first nightly run findings ([#21](https://github.com/k2b-dev/cloud/issues/21)) ([72e07eb](https://github.com/k2b-dev/cloud/commit/72e07eb3fa110ba118c131bbfa4663ee088e3671)), closes [#11](https://github.com/k2b-dev/cloud/issues/11)
* **ci:** ship the test environment mapping in the Cloud Login image build ([#50](https://github.com/k2b-dev/cloud/issues/50)) ([732dc8c](https://github.com/k2b-dev/cloud/commit/732dc8c40d768f152b961832026889ef91274330))
* **cloud:** re-enable the request-cache outage test ([#24](https://github.com/k2b-dev/cloud/issues/24)) ([03d6b49](https://github.com/k2b-dev/cloud/commit/03d6b49963680708d29508850f91c798c44ea7ea)), closes [#9](https://github.com/k2b-dev/cloud/issues/9)
* **core:** answer 401 for an invalid emergency recovery token ([#30](https://github.com/k2b-dev/cloud/issues/30)) ([40d45fd](https://github.com/k2b-dev/cloud/commit/40d45fdc2c1072009e5103710f0ab42a35d897c4)), closes [#4](https://github.com/k2b-dev/cloud/issues/4)
* **grids:** preserve relation labels across workspace rendering ([#17](https://github.com/k2b-dev/cloud/issues/17)) ([fbf7256](https://github.com/k2b-dev/cloud/commit/fbf72566fee468e1ce17d047dc911ded54a94e3d))
* **notebooks:** keep the ordering test's notes in different partitions ([#48](https://github.com/k2b-dev/cloud/issues/48)) ([ccd62f7](https://github.com/k2b-dev/cloud/commit/ccd62f7f1611ef29d8672d300fc34db04334d5cd)), closes [#42](https://github.com/k2b-dev/cloud/issues/42)
* **release:** bump workspace dependents when a published package releases ([#51](https://github.com/k2b-dev/cloud/issues/51)) ([51f2b83](https://github.com/k2b-dev/cloud/commit/51f2b834194abb19a0dec6b73d3dc82d791c30d8))
* **release:** start the changelog at the 0.7.0 release commit ([#36](https://github.com/k2b-dev/cloud/issues/36)) ([153f340](https://github.com/k2b-dev/cloud/commit/153f34035f046b32ea252cf749449bb0f0947fe3))
* **test:** bind the default Redis handle to the test target before Bun starts ([#43](https://github.com/k2b-dev/cloud/issues/43)) ([9b3a0da](https://github.com/k2b-dev/cloud/commit/9b3a0daba07943eea255d004b8cca8458a6c65e7)), closes [#39](https://github.com/k2b-dev/cloud/issues/39)

## [0.7.0]

The last release before automated releases. It shipped `@k2b/cloud` 0.7.0,
`@k2b/ui` 0.3.0, the Cloud CLI 0.1.0, and the matching application images.
