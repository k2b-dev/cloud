# Changelog

## 0.94.0

### Minor Changes

- 7839beb: A mistake in an email template no longer stops sign-in links, password resets, and other emails. Cloud refuses a template with a placeholder that its email does not know, on the page, through the API, and with `cld`, and names the wrong placeholder and the allowed ones. When a template stored earlier cannot be filled, Cloud sends the text it ships with, and the settings page shows what is wrong with it. The same applies to the global instructions of the AI: instructions that cannot be filled are left out instead of reaching the model unfilled.
  
  The reminder about an expiring account names the kind of account in words, and the links and the sentence at the end of an email are in the language of its subject. The link suggestion of `TemplateEditor` inserts an address that the template knows.
  
  For applications: a setting of the kind `template` with `templateVars` refuses a placeholder that `templateVars` does not name, so list every one. `renderTemplateSetting` fills such a setting and falls back to its default. A part that one value does not have, such as the second word of a name, stays empty. Use `renderLiquidTemplate` with `lenient: true` to fill other templates the same way. The entry of a setting can carry `templateProblem`.

### Patch Changes

- d4380fa: In a dialog that collects changes, such as the one for access, the line with **Discard** and **Save** is low: 44 px instead of 76 px, and 52 px on phones and touch screens. Its buttons still react on 44 px there. The access dialog shows **Close** in the same line while nothing is open, so its foot keeps its height at the first change. After a failed save, the line grows over the end of the content. The buttons and what you read stay where they are, and the field you are writing in is never covered.
  
  In `@k2b/ui/v2`, an `UnsavedBar` that is the `foot` of a `Dialog`, or stands directly in it, gets this line without a change. Inside an element of your own there, such as a `<div>`, the bar looks and works as before. Two options are new. `idle` says what stands in the line while nothing is open, such as a **Close** button, so the first change moves nothing. For that, the words of `saveLabel` have to fit beside the number, for example "Save", "Preview" or "Review changes": longer words take a second row. `onShow` turns the number and its words into one button that shows what changes. In a dialog, Escape belongs to the dialog and not to the bar, so ask in `onOpenChange` before open changes are lost. A bar on a page and dialogs with ordinary buttons look and work as before, with one correction: Escape closes a dialog or a menu that is open above a page and no longer discards the change on the page at the same time.
- Updated dependencies [47791c0]
- Updated dependencies [da328c6]
- Updated dependencies [7839beb]
- Updated dependencies [d4380fa]
- Updated dependencies [435209a]
- Updated dependencies [435209a]
- Updated dependencies [d838be1]
  - @k2b/ui@0.86.0
  - @k2b/editor@0.25.1

## 0.93.0

### Minor Changes

- 970eee9: A search result with `priority: 0` now stands below the results of every other app. In the search dialog it appears once all other apps have answered, failed or run out of time, so nothing on screen moves. Results without a priority stay ordinary results.
- 06147c2: The table host of the text editor accepts `isUndoing`, and the provider of a shared text has it. It is true only while an undo
  or a redo of this person changes the text. With it, Tab, Enter and the arrow keys go on in the table after an undo that takes
  the chosen cell away. Without it, the editor can choose no cell then: the next word comes back to copy, and no text is lost.
- 251d9a4: Cloud shows the icons of Tabler 3.61.0. A page loads only the parts of the icon font whose icons it shows, 41 to 121 KB on a phone and 121 to 162 KB on a desktop instead of 507 KB, so the icons appear earlier on a slow connection. The place of an icon that is still loading stays empty. A note can have one of 466 more icons, and 39 icons have a new drawing. The Cloud app for phones keeps the whole icon font, so an icon you first meet without a network still appears. The stylesheet `@k2b/ui/icons/tabler.css` now names about fifty font files: serve all of them, and keep your bundler from writing them into the stylesheet. Serve `tabler-icons-complete.woff2` with `Cache-Control: no-cache` and an `ETag` or `Last-Modified`, because its name stays the same in every version. The README of `@k2b/ui` has an example for Bun.
- 76748bd: A file or a calendar with any name can be downloaded and keeps this name. Before, a file in an Assistant chat and the calendar of a Space failed when the name held a dash, "€", an emoji or letters outside Latin-1. Attachments in Spaces and Notebooks and the export of a notebook now carry the exact name too. Applications write the header with `contentDisposition` from `@k2b/cloud/server`.
- 7cf2ce0: The Assistant loads less code before a chat works: about 450 KB less on its page, 60 KB less in the panel and 30 KB less on the phone. A Code project, the settings, the list of Code and a Project load their code by themselves once the chat works. When you open one by its address, you see the same picture as before, and what you type and set in it before its code arrives stays. Applications can load a whole view the same way with `onDemandView` and `takeOverDrawing`. The server now draws the rows of `VirtualTableBody` with their keys, and a v2 switch shows its new position before the code of the page is there.
- e6d0fa9: Gustav asks before "Answer again" deletes later messages, and says how many. This holds for Answer again, More detailed, More concise and Edit and try again. At the newest answer nothing changes. A host that draws its own "Edit and try again" dialog through `messageDialogs` can pass the words in its field and a `leave` function to `send`, so the question takes the dialog's place.
- 38e6697: In Administration, the questions for a new AI provider, for who may use a model, for an announcement or a banner and for the senders of an app now say what each choice does before you make it. The provider and the announcement show it with a picture. Nothing moves while you choose, type or get an error, and an error stands at its field and keeps your input. A `Disclosure` in a `Field.Swap` starts where the fields do. In a `Field` with a hint, what an `ImageInput` says about a file it cannot read takes the place of the hint, so nothing below it moves. A refused step always shows its reason in view, also on a phone. An extra header with a name or value the server would refuse, or one more than the 32 a provider may have, is marked at its row before a provider is created. A wrong value of a model, a variant or a provider stands at its field in the language of the page, and a change someone else saved first comes into view. The end of an announcement that lies before its start is marked at its field, and the API answers 400 and names the field where it answered 500. An ID of a provider or model that is taken answers 400 with the code `id_taken`. An address of a provider that is not complete answers 400 where it answered 500, and access of a model for someone who no longer exists answers 400 with the code `access_invalid`. `aiRequestHeaderIssues` and `aiExtraBodyIssues` in `@k2b/cloud/shared` name what is wrong with a header or an extra parameter. `connectionMessages` in `@k2b/cloud/browser` holds the words of a lost connection.
- ae4ae20: The profile lists all your groups by name, also those you belong to through another group, in the order of your language. The list has no links or buttons.
  
  `accountsAppService.user.group.named({ userId })` reads them in one query, each with its label.

### Patch Changes

- e1eb748: When you answer a question of the Assistant and it is interrupted again and again, or runs into its time limit, your answer now stays in the chat. Your next message continues from there, and you do not have to give the answer again. This also holds when you declined a request for approval: the chat shows that you declined, and the Assistant knows it.
- 970eee9: "Find a setting" in your account opens the Cloud search with the filter "My account". It lists every setting your account has, with the page it is on, and opens the page at that setting. From any page, type `#profile` or `#profil` in the Cloud search to get the same list, or just a word such as "passkey" or "quiet". You find only what you have, for example a password only with a FreeIPA account.
- 06147c2: Text in a table cell and text that you type in the note right after it are two steps of Undo.
- 20c54e7: When somebody moves a row or a column of a table while you type in it, your text now stays whole in its cell, also after several moves in a row, with a slow connection, and when you take the text back at that moment. A row that you add right after you moved a column has each word below the right title. Before, the editor could stop and ask you to reopen the note or the draft.
- 3ded604: A change to an AI provider, its models or its variants is only saved for the provider you see. If someone deleted that provider and created it again under the same ID, Cloud shows the one that is stored now, keeps your changes, and saves or deletes only after you confirm.
- 6e8d714: **My account → Activity** has three tabs: **History**, **Notifications** and **Approvals**, which shows how many requests wait. The history and the notifications are tables with a heading for each day. The numbers of denied and failed entries beside the filters count the whole range; one press shows only those entries, and a second press shows everything again. A list that cannot be loaded says so and offers to try again. Every address of before still opens the right tab.
- 83bd4ad: A text that cannot be read as Markdown is shown as it was written.
- 191b833: The notice "Part of this page could not load" about a view now goes as soon as the view is there, also when the page loads it again by itself.
- dae66ea: After a restart, a mailbox no longer waits up to three minutes for its next change, such as moving a message. An application that stops now finishes the work it has received, and within one process the next worker starts only after the old one has finished. An answer of the Assistant or a preview that has not begun goes to the next worker. **If you restrict the subjects of an application's NATS account**, grant it `$JS.API.STREAM.MSG.GET.KV_<bucket>` before you update, for every ephemeral bucket in which it renews or deletes entries and for every pump bucket it uses. Without it, applications can disappear from the gateway. "Upgrade to Sync 7.4.1" in the NATS operations guide lists the buckets.
- 7b2ac56: When you lose access to a skill that you selected for a message, the Assistant says so right away. Before, the chat worked for minutes and then ended without the reason. The message in the chat names the skill if your message does, and you can send your message again without it. Your message and the results so far stay, also an answer that you had just given to a question of the Assistant. When the app that a skill belongs to is only away for a while, the Assistant keeps trying as before. If you get the skill back, trying the same message again works.
- 476f13f: On the page of a Code, the link to the newest failure no longer has a line under it at rest. The line comes under the pointer
  and with keyboard focus.
- Updated dependencies [e9ed094]
- Updated dependencies [06147c2]
- Updated dependencies [d6e8c5b]
- Updated dependencies [251d9a4]
- Updated dependencies [970eee9]
- Updated dependencies [d38697a]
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
- Updated dependencies [efa672b]
- Updated dependencies [a1601fa]
- Updated dependencies [06147c2]
- Updated dependencies [7cf2ce0]
- Updated dependencies [83bd4ad]
- Updated dependencies [6250e75]
- Updated dependencies [29d515b]
- Updated dependencies [fc2a1ec]
- Updated dependencies [45f2703]
- Updated dependencies [aa45680]
- Updated dependencies [896a498]
- Updated dependencies [b4cc9fd]
- Updated dependencies [06147c2]
- Updated dependencies [aaa11b2]
- Updated dependencies [f52bcc7]
- Updated dependencies [f35f043]
- Updated dependencies [d25606d]
- Updated dependencies [38e6697]
- Updated dependencies [f6faeab]
- Updated dependencies [f35f043]
- Updated dependencies [f4e4fc5]
- Updated dependencies [43d2b45]
- Updated dependencies [6a444fb]
- Updated dependencies [3ded604]
- Updated dependencies [e248c7a]
- Updated dependencies [c2a87bd]
- Updated dependencies [21b26c6]
  - @k2b/ui@0.85.0
  - @k2b/ssr@0.26.5
  - @k2b/editor@0.25.0
  - @k2b/stdlib@0.45.1

## 0.92.0

### Minor Changes

- 9b4a41f: A script can write a large text or CSV file piece by piece, for example 20,000 rows for Files, and hand it to any
  application that accepts files. `core.file.sheet.rowsToCsv.v1` takes rows and `core.file.text.fromPieces.v1` takes text
  from a generator. A file holds up to 50 MiB. Deploy Core, the Assistant and the runner together.
- 387511f: New for app developers: `isManagerEntry` and `ManagerCandidate` can also be imported from `@k2b/cloud/server`, so a server can tell which access entries manage a resource without loading browser code.
- a6a4be6: Notebooks: formulas in tables have the functions SUMIFS, COUNTIFS, LOOKUP, JOIN and RANK, and `&` joins text. `&` and JOIN write a value as its cell shows it, such as "98,34 EUR" for `=C2 & " EUR"` or the words of a link. A condition such as `">" & C2` compares with the value of the cell, as `=B2 > C2` does. Existing formulas calculate as before.
- 9a9cca3: A form in an app's view can ask for a date and for a date with a time, in the chat, in a search preview and on the dashboard. The new field kinds `date` and `datetime` take a first value and an earliest and latest value. People pick or type them in their own time zone. The app receives a day as `YYYY-MM-DD` and a time as one moment in UTC. A Core or a page of an older release shows such a form as text, and so does a browser tab that stayed open during the update until it is reloaded.
- b72efbc: `> [!recipe] Pancakes` is a box now, whatever the word is, as on GitHub and in Obsidian. This also means that a quote that starts with `> [!NOTE]` shows as a box in every application that shows Markdown: Notebooks, Spaces, Chat, Mail, the Assistant, announcements, and your own applications. `note`, `info`, `success`, `warning`, and `danger` look as they do today, `tip`, `important`, and `caution` have an icon and a color of their own, and every other word is gray with a bookmark and shows its name. The older form `:::note` stays readable and looks the same, and no stored text changes. Words that you quote or forward in Mail stay a quotation, also when they start with `[!word]`. For applications, `scanMarkdownInfoBlock()` returns the `word` of such a quote, `renderMarkdownInfoBlock()` takes it, and `findMarkdownInfoBlocks()` finds every box of a document.

### Patch Changes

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
- 89fc999: Cleaning up old traces costs far less. Core still removes traces and minute counts that are older than `logs.trace_retention_days` every five minutes, but it checks the size limit `logs.trace_max_bytes` only once an hour, in the new job "Trace size check". The tables can therefore be larger than the limit in between. The check no longer loads large values to measure them. Both jobs report to NATS every 24 seconds instead of after every few pages, so large trace tables no longer cause thousands of writes there, and a slow step no longer lets a second worker start the same run. The limit now counts each row a little smaller than before, so slightly more history fits into it.
- 5912883: The hourly size limit for stored traces no longer takes minutes when nearly all trace events belong to a few long runs.
- 9022e4b: On a phone, the window that saves a file into Files shows folder and file names across the whole row instead of cutting them after a few letters.
- 9a9cca3: Pages that use capabilities, such as the Assistant and the phone page of Spaces, no longer load the definitions for outgoing mail with their first script. It is about 6 KB smaller.
- e80c4c8: The Assistant loads less code before a chat works: about 196 KB less on its page, 122 KB less on the phone and 93 KB less in the panel. Maps and the files of Skills load when somebody needs them. The list of Skills shows while an import is under way, and an import ends when you leave the list, so it never replaces what you do next.
- acf3f93: A double click or double tap in a `Lookup` now counts as one press, as in the other fields that search while you type. In "Add people" of a chat and in other lists of people and groups, it adds only the person you pressed. Before, the chosen person moved to the top of the list, and the second press could add the next one. Now a choice moves no row: it gets its tick where it stands, and the chosen ones stand first after the next search, except with several values in a touch workspace. The arrow keys go on from the pressed row and never stop at a row that nobody can choose.
- 8cef303: A small change on a page no longer makes the browser compute the styles of the whole page again. Rules for divided lists, dialog sections, the month of the calendar, the Markdown preview, forms in answers and the phone shell (`MobileShell`) made every element that came or went do that, and the typography classes did it for every class that changed, in every application. These rules now look only at their own place. One limit is left: in a list whose rows have a `+` rule of their own, such as `.row + .row`, a row that comes or goes still styles that list again, because the typography rules for what follows a heading or an `<hr>` count there. `k2b-divided`, `k2b-divided-inline`, `k2b-panel-dialog__section` and `not-prose` keep their names, their markup and their look. One case looks different: inside `.prose`, a custom element of your own that comes directly after a heading or an `<hr>` and has a top margin now keeps that margin, because the rule names only the standard tags, `solid-island` and `solid-client`. If you want no gap there, set `margin-top: 0` on that element.
- Updated dependencies [2f3f65a]
- Updated dependencies [57cdeed]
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
- Updated dependencies [e153c58]
- Updated dependencies [cadaa36]
- Updated dependencies [ba1d42c]
- Updated dependencies [06a58e4]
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
- Updated dependencies [a6a4be6]
- Updated dependencies [bd53784]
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
  - @k2b/editor@0.24.0
  - @k2b/ui@0.84.0
  - @k2b/ssr@0.26.4
  - @k2b/stdlib@0.45.0

## 0.91.0

### Minor Changes

- 8cfac9f: Notebooks: formulas in tables can name cells as in a spreadsheet, for example `B4`, `D2:D5`, `E` or `E:E`, beside the titles of columns. The addresses follow their cells when you insert, delete or move rows and columns, and a renamed column keeps its formulas. `=` and `<>` compare, `^` is a power, and a decimal comma works outside the parentheses of a function. New functions: PRODUCT, IFS, ROUNDUP, ROUNDDOWN, DATEADD, YEAR, MONTH, DAY, WEEKDAY and WEEK. Existing formulas calculate as before. Undo and redo of table changes lead back to exactly the text from before, in notes and in mail drafts.
- 2c7ea47: A document that is made again while people look at it no longer sends them back to its first page. An application gives every version of a file the same `stateOf`, a new optional property of `LightboxItem`. The `Lightbox` and the small viewer then keep the shown version, with its page, place, scale and rotation, until the newer one is drawn. The Markdown to PDF tool uses it: people can read, zoom and keep the large preview open while they create the PDF again. If that fails, the preview shows the error with **Try again** in place of the old PDF. A new optional callback of the `Lightbox`, `onShown`, tells which item it shows now.

### Patch Changes

- 7e75f24: OAuth programs need the scope `read` or `admin` to read administration. This covers every administration page and API, also for people who manage a group, and for WebSockets and event streams. Without one of these scopes, the administrator role has no effect on other pages and APIs either; for example, `GET /api/me` then omits the role `admin`. A program with `write` alone still changes administration. The browser, the mobile app, API keys, `cld`, and programs that already have `read` or `admin` work as before. The ID token, `/oauth/userinfo`, and `groups` do not change.
- 7e75f24: Cloud keeps the content of its own mail that gives access to an account only until that mail is sent. This covers email sign-in links and codes, password resets, and the welcome mail with a temporary FreeIPA password. The send log, `cld admin outgoing-mail log show --content`, and the admin API show the entry and the reason, and never the text, also while the mail waits. The content is removed when the mail is sent, fails for good, or is cancelled. Of the mail server's answers, the entry of such a mail keeps the status codes. The update also removes the text, HTML, and headers of such mail from the send log, logs how many entries it found, and keeps the entries. Upgrade Core before the other applications. All other mail keeps its content until content retention, as before.
- Updated dependencies [5f6076d]
- Updated dependencies [28844dd]
- Updated dependencies [8cfac9f]
- Updated dependencies [2bee526]
- Updated dependencies [bbfa32a]
- Updated dependencies [9a83476]
- Updated dependencies [3826391]
- Updated dependencies [b790e64]
- Updated dependencies [b790e64]
- Updated dependencies [e0d5e5a]
- Updated dependencies [63599a4]
- Updated dependencies [01fdb45]
- Updated dependencies [2c7ea47]
- Updated dependencies [ed82091]
- Updated dependencies [ae804f9]
- Updated dependencies [52e274c]
- Updated dependencies [041b3f8]
- Updated dependencies [5b2e77c]
  - @k2b/ui@0.83.0
  - @k2b/editor@0.23.0
  - @k2b/stdlib@0.44.0
  - @k2b/ssr@0.26.3

## 0.90.4

### Patch Changes

- e17ff7e: The whole top line of the search window on the Tools website is now the text field, as in the global search. The arrow keys move the marked tool, Enter opens it, and the found words are highlighted. The window shows tools with the words in their name first. On the website and in the Tools application, a search still finds a tool after a small typing mistake, and no longer lists tools that merely contain the typed letters somewhere.
  
  For applications, `@k2b/ui/v2` offers this head as `SearchHead` and marks the results of such a field with `List results`. `fuzzySearch` in `@k2b/stdlib` searches things with a name and a text word by word.
- e3752ee: Logs, traces, failed jobs, and the console now name the code, the table, and the constraint of a database error, and no longer the values of the row. A PostgreSQL message that can quote a value is replaced by the name of its condition, such as `invalid_text_representation`. Applications pass the error itself to `logger()`; `errorText(error)` and `errorStack(error)` from `@k2b/cloud/services` return the same as text, and `databaseFailure(error)` adds only database errors to a log entry. Failure texts that people read stay as they were. The trace of a failed Sync pump also keeps its text, which can quote a value. Container output can still hold values, because the runtime prints some errors by itself, such as one that ends a streamed answer in development mode.
- 5f7cafd: An app that starts while NATS does not answer waits up to two minutes and tries again, instead of ending after a few seconds. It reports ready only after it is registered, and logs each failed attempt once. If the wait was in vain, one line says what it waited for.
- 169bf1e: Segmented controls, such as Day, Week and Month in a calendar, now look the same in all of Cloud: a quiet grey track with the chosen value raised in white, as high as the button and the field beside it, and 44 px high on a touch screen. A value that is too long ends with "…" and shows its full text in a tooltip.
  
  Three choices whose words did not fit on a phone are now lists you open: how long a public link in Files stays valid, whether a search in Mail has to match all filters or any, and the kind of a section on a public page in Venue.
- 0dd9f6c: A new mini game waits on the maintenance page, on the page of an app that takes long to restart, and on the generic "not found" and error pages. A small robot drives through the mountains on three lanes, with the keyboard, the mouse, or a finger. It finds things on the road that help for a while, among them a pocket watch, an umbrella, a snowball, a horn, and a magic hat. It replaces the old game. Nothing of it loads before someone starts it, so these pages open as fast as before. If the update finishes during a round, the page says so and waits until the person is done.
- 8ed0256: Cloud's shared stylesheet is now built directly from `packages/cloud/src/styles/global.css`. The file `styles.css` at the top of the repository, which only pointed there, is gone. Cloud looks the same as before. If you build Cloud from the repository with a Dockerfile of your own, remove the line that copies `styles.css`, and copy `tests/fixtures/*/package.json` instead of `fixtures/*/package.json`.
- Updated dependencies [e17ff7e]
- Updated dependencies [36d0fb8]
- Updated dependencies [636641e]
- Updated dependencies [73055e1]
- Updated dependencies [169bf1e]
- Updated dependencies [0dd9f6c]
- Updated dependencies [dceb3fc]
- Updated dependencies [1b7841f]
- Updated dependencies [87c666f]
- Updated dependencies [36d0fb8]
- Updated dependencies [987da27]
- Updated dependencies [6c6d4fe]
- Updated dependencies [3c31973]
  - @k2b/ui@0.82.0
  - @k2b/stdlib@0.43.0
  - @k2b/editor@0.22.8

## 0.90.3

### Patch Changes

- ab91a73: Mail: when you leave a conversation during the first save of a new reply and come back before that save ends, Mail waits for it and shows the reply. Before, the reply box stayed closed, as if you had never written it.
  
  Mail: when a shared draft is saved, the log now says where each change of its text came from: typing, undo, the page, a sync after a reconnect, or the server. A change that emptied the text stands out. The log holds lengths only, never the text. For applications, `createSharedTextProvider` has the new option `updateSource`.
- Updated dependencies [c121692]
- Updated dependencies [8a985de]
  - @k2b/ui@0.81.1
  - @k2b/editor@0.22.7

## 0.90.2

### Patch Changes

- 15d19b3: When a mailbox's Code uses a personal reminder, the refusal now says that reminders are only for people, and the Code page no longer offers **Give access** for it. Acknowledging a draft consolidation is refused the same way.
- Updated dependencies [9904d3f]
- Updated dependencies [7baa48d]
- Updated dependencies [641b12f]
- Updated dependencies [f542799]
- Updated dependencies [39262bc]
- Updated dependencies [d0a55b7]
- Updated dependencies [25337f7]
  - @k2b/ui@0.81.0
  - @k2b/editor@0.22.6

## 0.90.1

### Patch Changes

- b90ddb1: The production build of an application compresses its static files on all cores at once. On four cores, an application with many islands builds in less than half the time. The files stay the same.
- 3cb5adc: Update the bundled libraries, among them Hono, DOMPurify, sanitize-html and Papa Parse.
- 9017041: A dialog never saves another date than its field shows. When a typed date or time is none, such as 31.11.2026, the button saves nothing, the field says why and takes the focus. Before, the earlier date was stored, or none, so an API key could end up without an expiry. This affects API keys, account expiry, new and edited people, shifts and opening hours, due dates in Spaces, records in Grids, metrics tokens, alarms, the export of the file history and the choice of older mail for a Code. The example in the message is written as the field writes a date. An emptied field still means no date. In `@k2b/ui`, `createTypedFields` asks all date and time fields before a button outside a form saves, and a `DatePicker` or `DateRangePicker` with refused text now stops a native form.
- 3cb5adc: Every app can build its missing database indexes in the background again. Before, only the first app that built an index could take the shared lock, and the others kept running with slower queries.
- Updated dependencies [788f86c]
- Updated dependencies [b90ddb1]
- Updated dependencies [0643347]
- Updated dependencies [c023f1d]
- Updated dependencies [3930ec7]
- Updated dependencies [0db463e]
- Updated dependencies [3cb5adc]
- Updated dependencies [0643347]
- Updated dependencies [8b64855]
- Updated dependencies [9017041]
- Updated dependencies [0643347]
- Updated dependencies [7d1a39b]
- Updated dependencies [c023f1d]
  - @k2b/ui@0.80.0
  - @k2b/ssr@0.26.2
  - @k2b/editor@0.22.5

## 0.90.0

### Minor Changes

- 3c288ec: `audit.browse` reads a page of the audit log from a cursor and stops its counts at 50,000 entries, so its cost does not grow with the log. `audit.list` keeps its numbered pages and exact total.
- ed835c8: `appStatusProviders()` from `@k2b/cloud/capabilities/server` returns the running apps that report app status, without reading the capability catalog.
- 7513e1a: `mail.send` and `mail.enqueue` accept `acceptWithinMs`, which limits the whole call until the mail is accepted, including checks, attachment uploads, and waits for database locks. The call never starts a commit after the limit, so a mail reported as not accepted is not accepted later either. Every error of both calls now says in `error.acceptance` whether nothing was recorded (`not_accepted`) or the outcome is open (`unknown`) and a retry with the same `key` settles it. Error codes and `signal` are unchanged.

### Patch Changes

- 9402ad3: The README says what the package is for, and its quick start uses the current API.
- ed835c8: `cld admin apps migration status --strict` can succeed again: Core accepts each app's signed key probe, and the Code runner no longer counts as a missing app. For an app without a live instance, the text output says what to do.
- a532831: An application that stops closes its open live connections first, so browsers reconnect to a running replica at once. Before, a restart waited up to 30 seconds for open tabs, and a container with a shorter stop time was killed before it had cleaned up. Requests that already run still finish.
- 571f727: The build and preload scripts look for an application in `apps/cloud/services/<APP_ID>` when `APP_DIR` is not set. Projects outside the Cloud repository set `APP_DIR`, as before.
- 9402ad3: The package now contains its license text.
- 6aa2723: Formulas in Markdown tables read numbers with a decimal comma, thousands separators, a currency before the number and a typographic minus. `89,40` counts as 89.4, no longer as 89. Where a cell cannot be read as one certain number, such as `10-20`, the formula shows an error that names the cell instead of a wrong result.
- ed835c8: Applications can compile the published sources with TypeScript 7.1.
- Updated dependencies [86a17b5]
- Updated dependencies [1c5ea41]
- Updated dependencies [2e0bf9e]
- Updated dependencies [9402ad3]
- Updated dependencies [19aed53]
- Updated dependencies [19aed53]
- Updated dependencies [cb9d1f5]
- Updated dependencies [9402ad3]
- Updated dependencies [19aed53]
- Updated dependencies [86a17b5]
- Updated dependencies [6aa2723]
- Updated dependencies [8edd745]
- Updated dependencies [cb9d1f5]
- Updated dependencies [571f727]
- Updated dependencies [571f727]
  - @k2b/ui@0.79.0
  - @k2b/ssr@0.26.1
  - @k2b/stdlib@0.42.1
  - @k2b/editor@0.22.4

## 0.89.1

### Patch Changes

- d7eb3b7: Empty and failed places say in one sentence what is the matter and offer at most one underlined action. The titles above these sentences are gone.
- Updated dependencies [d7eb3b7]
- Updated dependencies [6aa9649]
  - @k2b/ui@0.78.0
  - @k2b/editor@0.22.3

## [0.89.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.88.0...npm-cloud-v0.89.0) (2026-12-24)


### Features

* **spaces:** read and change a task on one edge, and show every empty place with its motif ([#6555](https://github.com/k2b-dev/cloud/issues/6555)) ([1b61927](https://github.com/k2b-dev/cloud/commit/1b6192765b477166ba65428ac6546b86598d5295))


### Bug Fixes

* **apps:** show a file in place with the same small viewer everywhere ([#6593](https://github.com/k2b-dev/cloud/issues/6593)) ([173b9d6](https://github.com/k2b-dev/cloud/commit/173b9d60c5d7c2fab4ffc5a5fd7fb01e4bfd35b1))
* **files:** the trash fits the phone, recent files lead somewhere, and storages and apps go by their names ([#6584](https://github.com/k2b-dev/cloud/issues/6584)) ([89d54ae](https://github.com/k2b-dev/cloud/commit/89d54ae474371eb4bf38cb35c9c409efec7b96f2))
* **notebooks:** show a note in Book at the same place as in Edit ([#6586](https://github.com/k2b-dev/cloud/issues/6586)) ([1b0b2c3](https://github.com/k2b-dev/cloud/commit/1b0b2c32ed306bd37fbd74b1fc35165c1695d813))
* **spaces:** keep event and task details compact and editable in place ([#6589](https://github.com/k2b-dev/cloud/issues/6589)) ([e5cc438](https://github.com/k2b-dev/cloud/commit/e5cc43896d3b68f3ff3d1570bc3f788444b51983))
* **ui:** group long action menus by task ([#6590](https://github.com/k2b-dev/cloud/issues/6590)) ([b04bc31](https://github.com/k2b-dev/cloud/commit/b04bc31d2b53b7a93ae629ddd486d28e0bc6214f))
* **ui:** show every delete in red, ask before it with one look, and center an empty search ([#6582](https://github.com/k2b-dev/cloud/issues/6582)) ([21705f1](https://github.com/k2b-dev/cloud/commit/21705f170d5e007b9aea7defd992a33ba4c0247b))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.76.0 to 0.77.0
    * @k2b/editor bumped from 0.22.1 to 0.22.2

## [0.88.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.87.0...npm-cloud-v0.88.0) (2026-12-23)


### Features

* **ai:** answer app forms in chat, search and dashboard tiles and approve inside the conversation ([#6524](https://github.com/k2b-dev/cloud/issues/6524)) ([6ce840e](https://github.com/k2b-dev/cloud/commit/6ce840edaa6d4e6b2c7ad8f7850967ac7e460529))
* **apps:** show empty places with a motif, one bar in notebooks, and names and replies that stay in view ([#6563](https://github.com/k2b-dev/cloud/issues/6563)) ([87ab479](https://github.com/k2b-dev/cloud/commit/87ab47922884d7632702a1d9b6bb11311899d789))
* **files:** keep the files of local accounts in object storage ([#6525](https://github.com/k2b-dev/cloud/issues/6525)) ([ba31699](https://github.com/k2b-dev/cloud/commit/ba31699c12069d6a80ea4b5c6eb4c9d29d723da4))
* **mail:** reply to, forward and archive a message from the global search ([#6539](https://github.com/k2b-dev/cloud/issues/6539)) ([6d4ee87](https://github.com/k2b-dev/cloud/commit/6d4ee87709c2fe90633abf057387445b284a521d))
* **ui:** show empty places, questions, icon hints and histories the same way in every app ([#6558](https://github.com/k2b-dev/cloud/issues/6558)) ([0551251](https://github.com/k2b-dev/cloud/commit/05512514139f0ef7b0989faa5c0ef8ed1ac0179b))
* **ui:** show every empty and failed place with a motif ([#6540](https://github.com/k2b-dev/cloud/issues/6540)) ([da1027b](https://github.com/k2b-dev/cloud/commit/da1027b4ac15127287207e5052c6f4b3e77c4904))
* **ui:** show the chapters of a long chat as compact marks that scroll on their own ([#6534](https://github.com/k2b-dev/cloud/issues/6534)) ([12a3c31](https://github.com/k2b-dev/cloud/commit/12a3c310c499a8a0c692852af70033f70307da6b))


### Bug Fixes

* **files:** empty and failed places say one sentence and rows show no raw parts ([#6575](https://github.com/k2b-dev/cloud/issues/6575)) ([b9a90f3](https://github.com/k2b-dev/cloud/commit/b9a90f3146e6942fb5809664a502481a105e1eb3))
* **files:** previews open wherever the storage has its own address ([#6537](https://github.com/k2b-dev/cloud/issues/6537)) ([0bf3fc7](https://github.com/k2b-dev/cloud/commit/0bf3fc7014eaf6c6ee14d9e86b28066b76b84a93))
* **spaces:** keep night events, chosen days and lost connections right on a second look ([#6553](https://github.com/k2b-dev/cloud/issues/6553)) ([d33bd28](https://github.com/k2b-dev/cloud/commit/d33bd28565aa885b0f31fef5ecf0d9d909aa822b))
* **ui:** show every file in the approved flat viewer ([#6532](https://github.com/k2b-dev/cloud/issues/6532)) ([75e4be0](https://github.com/k2b-dev/cloud/commit/75e4be07afbcf41ca9de6b62257a25d8e867851e))


### Performance Improvements

* **cloud:** start pasted and confirmed searches as soon as the query is ready ([#6521](https://github.com/k2b-dev/cloud/issues/6521)) ([3427307](https://github.com/k2b-dev/cloud/commit/34273079866770f924f2d88ffe5319170fd0a92a))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.75.0 to 0.76.0
    * @k2b/editor bumped from 0.22.0 to 0.22.1

## [0.87.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.86.0...npm-cloud-v0.87.0) (2026-12-22)


### ⚠ BREAKING CHANGES

* **cloud:** bind resource operations to permission contexts ([#6482](https://github.com/k2b-dev/cloud/issues/6482))

### Features

* **assistant:** keep Skills, their count and editor in sync across settings ([#6479](https://github.com/k2b-dev/cloud/issues/6479)) ([6863fb2](https://github.com/k2b-dev/cloud/commit/6863fb24caba1009c1f5b754d94f3caa30e6677c))
* **cloud:** bind resource operations to permission contexts ([#6482](https://github.com/k2b-dev/cloud/issues/6482)) ([a425bed](https://github.com/k2b-dev/cloud/commit/a425bed0c0ff1adf58dfbc68d5e043b48ee25a95))
* **cloud:** keep opening a search result and its actions in the footer ([#6478](https://github.com/k2b-dev/cloud/issues/6478)) ([4f6561b](https://github.com/k2b-dev/cloud/commit/4f6561bea02b399ad0d437bd320f6ea76f23e395))
* **cloud:** keep work in context across apps and preserve Mail and Grids data ([#6500](https://github.com/k2b-dev/cloud/issues/6500)) ([2454358](https://github.com/k2b-dev/cloud/commit/245435829a3e1b2087ce0eee3f2ec10fba763a02))
* **code:** open interactive pages inside Grids bases ([#6483](https://github.com/k2b-dev/cloud/issues/6483)) ([1d4c7c2](https://github.com/k2b-dev/cloud/commit/1d4c7c29722c8108b4b3bd750ab1a1711222a0eb))
* **notebooks:** write in sections and preview linked notes in Edit and Book ([#6493](https://github.com/k2b-dev/cloud/issues/6493)) ([5b088e2](https://github.com/k2b-dev/cloud/commit/5b088e240ba1f8a414b750573ec5450ba8fbdebc))
* **settings:** save resource settings and access together ([#6484](https://github.com/k2b-dev/cloud/issues/6484)) ([b5c6082](https://github.com/k2b-dev/cloud/commit/b5c6082991e12929c328ffcb59f8d5fcf716266e))
* **ssr:** ask before Back or Forward drops unsaved input and keep the history intact ([#6505](https://github.com/k2b-dev/cloud/issues/6505)) ([1aa6e8a](https://github.com/k2b-dev/cloud/commit/1aa6e8a7f55f3432909dd06eea54026e18b1d82f))
* **ssr:** respect native link and form targets across navigation ([#6515](https://github.com/k2b-dev/cloud/issues/6515)) ([45df212](https://github.com/k2b-dev/cloud/commit/45df21224868b7dfd5dfa7db80a89050f0579d71))
* **ui:** keep tables, tiles and activity in sync across collection views ([#6499](https://github.com/k2b-dev/cloud/issues/6499)) ([2c7c074](https://github.com/k2b-dev/cloud/commit/2c7c0747b8b1554e9ee73ce28d69c062ef906561))


### Bug Fixes

* **cloud:** keep a phone menu filter when opening a result ([#6509](https://github.com/k2b-dev/cloud/issues/6509)) ([544b727](https://github.com/k2b-dev/cloud/commit/544b7278f14188f44ef1139f6c91556da335f3ee))
* **cloud:** retire outage notices when the app returns or its shell closes ([#6475](https://github.com/k2b-dev/cloud/issues/6475)) ([e04cd44](https://github.com/k2b-dev/cloud/commit/e04cd44d3ec3a5670b0636260862e25d8e9bbfd4))
* **contacts:** manage address book access from the shared admin table ([#6511](https://github.com/k2b-dev/cloud/issues/6511)) ([638fdc7](https://github.com/k2b-dev/cloud/commit/638fdc73adb92368fc4071ffc07ebf5b792e6d64))
* **files:** offer templates only from the current search ([#6510](https://github.com/k2b-dev/cloud/issues/6510)) ([c5dd8d8](https://github.com/k2b-dev/cloud/commit/c5dd8d83f3367f8190e782dfd585ca3304fa078e))
* **settings:** keep mailbox tabs and access roles in view ([#6489](https://github.com/k2b-dev/cloud/issues/6489)) ([4523521](https://github.com/k2b-dev/cloud/commit/4523521ed263da6f913f7242077de859d8507a7b))


### Performance Improvements

* **cloud:** open Spaces lists and Chat with less work ([#6502](https://github.com/k2b-dev/cloud/issues/6502)) ([ce8c4a3](https://github.com/k2b-dev/cloud/commit/ce8c4a325ac3995f407a281bf8e106518d53efb2))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ssr bumped from 0.25.0 to 0.26.0
    * @k2b/ui bumped from 0.74.0 to 0.75.0
    * @k2b/stdlib bumped from 0.41.2 to 0.42.0
    * @k2b/editor bumped from 0.21.0 to 0.22.0

## [0.86.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.85.1...npm-cloud-v0.86.0) (2026-12-16)


### Features

* **ai:** preserve usage and prevent repeated tool effects with Nessi 2 ([#6459](https://github.com/k2b-dev/cloud/issues/6459)) ([1751ed5](https://github.com/k2b-dev/cloud/commit/1751ed5929eae4448aa817f9a524f33582361335))
* **cloud:** streamline Code reviews and navigation and add an event calendar and HTML controls ([#6467](https://github.com/k2b-dev/cloud/issues/6467)) ([b82e155](https://github.com/k2b-dev/cloud/commit/b82e155c944053629a5ab4d3dc9d926a7d9aef94))
* **code:** send a file from a private page to an approved processor ([#6469](https://github.com/k2b-dev/cloud/issues/6469)) ([e71b2d7](https://github.com/k2b-dev/cloud/commit/e71b2d7cb839915699db6897d0084618e0c0d467))


### Bug Fixes

* **cloud:** make the Code entry usable in standalone installations ([#6474](https://github.com/k2b-dev/cloud/issues/6474)) ([cc82a05](https://github.com/k2b-dev/cloud/commit/cc82a0526a1e1de6db0f75fc6b2bb31da35d6cf6))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ssr bumped from 0.24.1 to 0.25.0
    * @k2b/ui bumped from 0.73.1 to 0.74.0
    * @k2b/editor bumped from 0.20.1 to 0.21.0

## [0.85.1](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.85.0...npm-cloud-v0.85.1) (2026-12-13)


### Bug Fixes

* **ui:** name the file dropzone by its text and ignore content under a rolled head ([#6448](https://github.com/k2b-dev/cloud/issues/6448)) ([01d1886](https://github.com/k2b-dev/cloud/commit/01d1886a05d2893e73811f36c689aee59ce7d3a0))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.73.0 to 0.73.1
    * @k2b/stdlib bumped from 0.41.1 to 0.41.2
    * @k2b/editor bumped from 0.20.0 to 0.20.1

## [0.85.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.84.0...npm-cloud-v0.85.0) (2026-12-12)


### Features

* **cloud:** page through AI memories with an offset ([#6342](https://github.com/k2b-dev/cloud/issues/6342)) ([7377d7e](https://github.com/k2b-dev/cloud/commit/7377d7e86c965ac4730e30979c05e4a2b3317343))


### Bug Fixes

* **cloud:** honor application scopes and enforce preview permissions ([#6449](https://github.com/k2b-dev/cloud/issues/6449)) ([5159e63](https://github.com/k2b-dev/cloud/commit/5159e63b275ed3d99d7434cad222efd05da35fd2))
* **ui:** remove extra lines below table groups and final rows ([#6298](https://github.com/k2b-dev/cloud/issues/6298)) ([5ce4448](https://github.com/k2b-dev/cloud/commit/5ce44480934ab1d1e1fc8efc4e1ba7f06b048d70))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.72.0 to 0.73.0
    * @k2b/stdlib bumped from 0.41.0 to 0.41.1
    * @k2b/editor bumped from 0.19.2 to 0.20.0

## [0.84.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.83.0...npm-cloud-v0.84.0) (2026-12-12)


### Features

* **cloud:** check resource permissions once per request with typed proofs ([#6307](https://github.com/k2b-dev/cloud/issues/6307)) ([01e11bf](https://github.com/k2b-dev/cloud/commit/01e11bf8b1142256fcff87587ffb6647b10a67aa))
* **cloud:** let a permission context honour the application's own credential scopes ([#6310](https://github.com/k2b-dev/cloud/issues/6310)) ([f91b407](https://github.com/k2b-dev/cloud/commit/f91b407eda09434db14b5e3bbcd1c00b2c18dbe9))
* **cloud:** resolve entry-established permission minimums ([#6268](https://github.com/k2b-dev/cloud/issues/6268)) ([b0e4d11](https://github.com/k2b-dev/cloud/commit/b0e4d11d0ee366c3d5ee96f18bb909c084eb84af))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.71.0 to 0.72.0
    * @k2b/stdlib bumped from 0.40.0 to 0.41.0
    * @k2b/editor bumped from 0.19.1 to 0.19.2

## [0.83.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.82.0...npm-cloud-v0.83.0) (2026-12-11)


### Features

* **cloud:** a group's members and a Code's version history draw only the rows in view ([#6228](https://github.com/k2b-dev/cloud/issues/6228)) ([edfc68a](https://github.com/k2b-dev/cloud/commit/edfc68a0d6dc3aaa72c1fa5886094b1800280e79))
* **cloud:** resolve resource permissions once at entry ([#6262](https://github.com/k2b-dev/cloud/issues/6262)) ([113f25a](https://github.com/k2b-dev/cloud/commit/113f25a03f53b7dfaabf8b58a2460841a8a58d8f))
* **grids:** complete confirmed destruction across retained content ([#6256](https://github.com/k2b-dev/cloud/issues/6256)) ([b4660ba](https://github.com/k2b-dev/cloud/commit/b4660ba06dfeddfc42d151dd931b99cb7f048a81))
* **ui:** the v2 layout check flags an app wrapper that breaks the spacing between v2 parts ([#6230](https://github.com/k2b-dev/cloud/issues/6230)) ([bf8d641](https://github.com/k2b-dev/cloud/commit/bf8d641ca6154ba3fc9b7d1a561f932b72745d5b))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.70.0 to 0.71.0
    * @k2b/editor bumped from 0.19.0 to 0.19.1

## [0.82.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.81.0...npm-cloud-v0.82.0) (2026-12-09)


### ⚠ BREAKING CHANGES

* **grids:** the old Grids is switched off without a data migration; export old bases, forms, documents, apps and workflows before upgrading. Code made with the Grids preview must be linked to its base again.

### Features

* **assistant:** a Project's chats and Code load on at their end and draw only the rows in view ([#6158](https://github.com/k2b-dev/cloud/issues/6158)) ([94e8de5](https://github.com/k2b-dev/cloud/commit/94e8de572a4adf28d331a4d07561bb63b1f7d898))
* **assistant:** Gustav's Code list shows Code of places you manage with runs and failures ([#5773](https://github.com/k2b-dev/cloud/issues/5773)) ([08b02c2](https://github.com/k2b-dev/cloud/commit/08b02c26cbd391d2fc76aa7673957c2e7b1237b0))
* **assistant:** open and send real Mail drafts from Gustav's results ([#5864](https://github.com/k2b-dev/cloud/issues/5864)) ([338beb5](https://github.com/k2b-dev/cloud/commit/338beb544249443ba935edd4b9b20ec5d6a2e9cb))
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
* **core:** include waiting versions and pages in the managed Code overview ([#5797](https://github.com/k2b-dev/cloud/issues/5797)) ([b9d471d](https://github.com/k2b-dev/cloud/commit/b9d471dd090ee8b0c6635fe03c5d65964d47179d))
* **core:** preserve group display names ([#5828](https://github.com/k2b-dev/cloud/issues/5828)) ([175a005](https://github.com/k2b-dev/cloud/commit/175a005bc731f5c0718ac9a7bfc078521c8e9452))
* **core:** provide authorized Code overview reads ([#5730](https://github.com/k2b-dev/cloud/issues/5730)) ([9865fe7](https://github.com/k2b-dev/cloud/commit/9865fe7a21cde81aa217234fbff13f30e9d9d214))
* **core:** show provenance for each Code right ([#5847](https://github.com/k2b-dev/cloud/issues/5847)) ([da77709](https://github.com/k2b-dev/cloud/commit/da77709cc3be4165880667bfc242a05cd68d5b80))
* **core:** storage tests name their cause and need bucket listing; model costs show when partial ([#5815](https://github.com/k2b-dev/cloud/issues/5815)) ([8d865e4](https://github.com/k2b-dev/cloud/commit/8d865e444ed18fc8849ea99603ac36d10412441c))
* **core:** the Code overview shows today's AI cost against the Code's daily allowance ([#5988](https://github.com/k2b-dev/cloud/issues/5988)) ([cb3c429](https://github.com/k2b-dev/cloud/commit/cb3c429a5f3e98329f390194e52e221276c3665c))
* **filesv2:** browser uploads reach S3 storage through the session protocol ([#6085](https://github.com/k2b-dev/cloud/issues/6085)) ([b869cb2](https://github.com/k2b-dev/cloud/commit/b869cb25c171f6e49d7f93e6c521d50ab15a5890))
* **filesv2:** Files keeps a tree and revisions for S3 storage behind tests ([#6081](https://github.com/k2b-dev/cloud/issues/6081)) ([cc4612d](https://github.com/k2b-dev/cloud/commit/cc4612db66b5cc11686e9fc2bcc5730c680a38dd))
* **grids:** a v2 base's Code has its own page, Automationen, in the sidebar's group Seiten ([#5866](https://github.com/k2b-dev/cloud/issues/5866)) ([f507b07](https://github.com/k2b-dev/cloud/commit/f507b0709f7f03af09c8756a81813283a8ab1f30))
* **grids:** a v2 base's settings say what it holds and keeps, and list who has access ([#5690](https://github.com/k2b-dev/cloud/issues/5690)) ([582e129](https://github.com/k2b-dev/cloud/commit/582e129804e216dbee865535c908530a26ce66d6))
* **grids:** add DATEV export to receipt templates ([#5918](https://github.com/k2b-dev/cloud/issues/5918)) ([a76d009](https://github.com/k2b-dev/cloud/commit/a76d009187d2be23808ea144a606eeb97ea55d19))
* **grids:** add inventory lending and return Code ([#5889](https://github.com/k2b-dev/cloud/issues/5889)) ([d4d5fd5](https://github.com/k2b-dev/cloud/commit/d4d5fd545a47a64c22243579af6008110ac23c22))
* **grids:** add personal bookings to appointment templates ([#5922](https://github.com/k2b-dev/cloud/issues/5922)) ([6c27026](https://github.com/k2b-dev/cloud/commit/6c270267149ad99501bc00bbbe74ad3d89465c0a))
* **grids:** Grids drops the v2 names from its tables, API, capabilities, events and CLI ([#6109](https://github.com/k2b-dev/cloud/issues/6109)) ([8d0203f](https://github.com/k2b-dev/cloud/commit/8d0203fe509b30f31d9af854b03e74d7faa93c5a))
* **grids:** Grids is the new Grids; the old Grids and its Code are switched off ([#6014](https://github.com/k2b-dev/cloud/issues/6014)) ([3e2c88d](https://github.com/k2b-dev/cloud/commit/3e2c88d9087922d53bf2d38c091b80bd848e0dde))
* **grids:** install invoice preparation Code with templates ([#5876](https://github.com/k2b-dev/cloud/issues/5876)) ([f5fc208](https://github.com/k2b-dev/cloud/commit/f5fc208fc06d39de8ce28a42bce57c8619c3aaeb))
* **grids:** list overdue invoices with their dunning status ([#5945](https://github.com/k2b-dev/cloud/issues/5945)) ([05f95b5](https://github.com/k2b-dev/cloud/commit/05f95b54dd2237d6224a03f401164ef26e8a6af1))
* **grids:** support invoice preparation through Code ([#5831](https://github.com/k2b-dev/cloud/issues/5831)) ([1765416](https://github.com/k2b-dev/cloud/commit/1765416d8184f43014cb2e0eae939ded00f3b882))
* **search:** enrich recently opened app resources ([#5843](https://github.com/k2b-dev/cloud/issues/5843)) ([cbe4e46](https://github.com/k2b-dev/cloud/commit/cbe4e46635c7976cb538b4830f55120e13ce04f4))
* **ui:** a notice is a band from line to line, and a note stands calm grey ([#6082](https://github.com/k2b-dev/cloud/issues/6082)) ([86c0c72](https://github.com/k2b-dev/cloud/commit/86c0c7216ce0901ca87b74b7ea625997b44e4d26))
* **ui:** Button variant "ai", a plum deed of the assistant beside the page's one primary action ([#5778](https://github.com/k2b-dev/cloud/issues/5778)) ([eab0594](https://github.com/k2b-dev/cloud/commit/eab059419d27aa42b7214c3e2bbc3de526d3de98))
* **ui:** the assistant's plum button shows its verb alone ([#5893](https://github.com/k2b-dev/cloud/issues/5893)) ([f9d78cf](https://github.com/k2b-dev/cloud/commit/f9d78cfab6561222c82396390ff5aaf5d179b9e6))
* **ui:** the phone layout reaches up to 1024 px and the tablet shell goes ([#6216](https://github.com/k2b-dev/cloud/issues/6216)) ([f455ad2](https://github.com/k2b-dev/cloud/commit/f455ad289c2ee7c6cfa34a4c5548ac0ad03ccdaf))


### Bug Fixes

* **accounts:** distinguish groups with matching membership labels ([#5882](https://github.com/k2b-dev/cloud/issues/5882)) ([e6d67d7](https://github.com/k2b-dev/cloud/commit/e6d67d7062c6fed064ca6132e378d94931aaf9d8))
* **accounts:** resolve and order groups by their display labels ([#5871](https://github.com/k2b-dev/cloud/issues/5871)) ([060856a](https://github.com/k2b-dev/cloud/commit/060856a91dfe3cfeef9ed014983d7d1c871fe290))
* **apps:** Assistant and Contacts searches read %, _ and \ as text ([#6035](https://github.com/k2b-dev/cloud/issues/6035)) ([d2eba09](https://github.com/k2b-dev/cloud/commit/d2eba0926b09ed095df3794e9487a3dc3a95ced2))
* **assistant:** the Gustav v2 test shell keeps Layout's order, so its phone pictures show one bar as the real shell does ([#5729](https://github.com/k2b-dev/cloud/issues/5729)) ([f9a826e](https://github.com/k2b-dev/cloud/commit/f9a826e5897d556293ead7557f613edc6afbb169))
* **chat:** Chat loads the capability manifest schemas only with the first catalog ([#6180](https://github.com/k2b-dev/cloud/issues/6180)) ([81cd721](https://github.com/k2b-dev/cloud/commit/81cd721588949b6a95d42e7c20cee365718fa661))
* **cloud:** a Code test's import of its generated module says when it stalls ([#6102](https://github.com/k2b-dev/cloud/issues/6102)) ([1554a6f](https://github.com/k2b-dev/cloud/commit/1554a6f674ff1fcd0af434b74e11d37e69031083))
* **cloud:** a v2 focus page's content stands in the v2 scope ([#5784](https://github.com/k2b-dev/cloud/issues/5784)) ([29bdcff](https://github.com/k2b-dev/cloud/commit/29bdcffe731b3bc65e5fe3398c3606e073865d33))
* **cloud:** clarify access conditions on Code routes ([#5919](https://github.com/k2b-dev/cloud/issues/5919)) ([6f45e81](https://github.com/k2b-dev/cloud/commit/6f45e81d296a2c5351ce6fe1f69b0e233ac42a05))
* **cloud:** live channels hear an ended session at once ([#6207](https://github.com/k2b-dev/cloud/issues/6207)) ([208f286](https://github.com/k2b-dev/cloud/commit/208f2866fa106d95c3c89d8b6294364528f5d61c))
* **cloud:** live.create counts a read its query replaced as covered ([#5990](https://github.com/k2b-dev/cloud/issues/5990)) ([769a9b3](https://github.com/k2b-dev/cloud/commit/769a9b3ea22334bd02c504ec07900dc93f48719f))
* **cloud:** own deferred access and launchpad props ([#5830](https://github.com/k2b-dev/cloud/issues/5830)) ([eaf6ea7](https://github.com/k2b-dev/cloud/commit/eaf6ea79aa800a8e45b16e9fda9c347afd0e6bde))
* **cloud:** read access policies inside the caller's transaction ([#5960](https://github.com/k2b-dev/cloud/issues/5960)) ([dea9c4f](https://github.com/k2b-dev/cloud/commit/dea9c4f0aaa75ea8649be27a4e2da30f8877b093))
* **cloud:** read the recent-session policy inside its transaction ([#5958](https://github.com/k2b-dev/cloud/issues/5958)) ([f2af494](https://github.com/k2b-dev/cloud/commit/f2af4945f00e5cb033dc23e346b763920ba418e1))
* **cloud:** service account, machine group and signing key changes reach live channels at once ([#6211](https://github.com/k2b-dev/cloud/issues/6211)) ([5dcc5b3](https://github.com/k2b-dev/cloud/commit/5dcc5b363339eb8c5c7f437ff9b4c78d40528068))
* **cloud:** tests that run the real Code checker use a measured default timeout ([#6156](https://github.com/k2b-dev/cloud/issues/6156)) ([8f17a3c](https://github.com/k2b-dev/cloud/commit/8f17a3c0e3097bbf645b801c4d23725e841a2191))
* **cloud:** the Code page's automation trigger stays on one line ([#5905](https://github.com/k2b-dev/cloud/issues/5905)) ([cd595c3](https://github.com/k2b-dev/cloud/commit/cd595c31c218e094a82c1260c09dbb0d29dc1310))
* **cloud:** wait for Code Launch harness readiness ([#5810](https://github.com/k2b-dev/cloud/issues/5810)) ([e097e70](https://github.com/k2b-dev/cloud/commit/e097e70effadee0f4d082e9e263b9da8ca16fb02))
* **code:** route URLs on the Code overview follow the page-link rule ([#5733](https://github.com/k2b-dev/cloud/issues/5733)) ([3d09c9b](https://github.com/k2b-dev/cloud/commit/3d09c9b3e9d82f662a59fbcfdc3770c77024831f))
* **grids:** name invoice pages in their installation language ([#5912](https://github.com/k2b-dev/cloud/issues/5912)) ([00f0996](https://github.com/k2b-dev/cloud/commit/00f0996a9a68fcf35f6db0ddea8e3f80a6c7c53c))
* **grids:** serve the configured borrower page ([#5924](https://github.com/k2b-dev/cloud/issues/5924)) ([9b13b1d](https://github.com/k2b-dev/cloud/commit/9b13b1dadd4add70948bdfe6c18e37b24477c028))
* **mail:** Give access proposes View for changing or deleting a comment ([#6003](https://github.com/k2b-dev/cloud/issues/6003)) ([7411052](https://github.com/k2b-dev/cloud/commit/7411052a034eea3455dbe6325780cfcc71227274))
* **ui:** a ghost button that starts a value stands with its words on the text edge ([#5706](https://github.com/k2b-dev/cloud/issues/5706)) ([f08134f](https://github.com/k2b-dev/cloud/commit/f08134f20cfd13bbf00bd7d24654de03884117ff))
* **ui:** a keyboard shortcut is one quiet chip on its label's baseline ([#6019](https://github.com/k2b-dev/cloud/issues/6019)) ([d7f26c0](https://github.com/k2b-dev/cloud/commit/d7f26c0a36fd3c6378092cd3e293e818c9ae2067))
* **ui:** keep the quick filter in reach when the head's row gives way ([#5921](https://github.com/k2b-dev/cloud/issues/5921)) ([dc2f3a7](https://github.com/k2b-dev/cloud/commit/dc2f3a7cfa5e5311c28c45cdbefd416c2a9853b9))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.69.0 to 0.70.0
    * @k2b/stdlib bumped from 0.39.0 to 0.40.0
    * @k2b/editor bumped from 0.18.0 to 0.19.0

## [0.81.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.80.0...npm-cloud-v0.81.0) (2026-12-05)


### Features

* **cloud:** allow platform-pinned stdlib in Code ([#5606](https://github.com/k2b-dev/cloud/issues/5606)) ([76f7d57](https://github.com/k2b-dev/cloud/commit/76f7d5713007556d14296fe528fa200145db8503))
* **cloud:** fixtures press context shortcuts through browser/testing ([#5552](https://github.com/k2b-dev/cloud/issues/5552)) ([114d3f7](https://github.com/k2b-dev/cloud/commit/114d3f73380154ad112a329b5f63bd1d07f9e519))
* **cloud:** generate FileRefs from text through Core ([#5616](https://github.com/k2b-dev/cloud/issues/5616)) ([95d2f79](https://github.com/k2b-dev/cloud/commit/95d2f79556c52023bfef4b73f8c347edac5c3b06))
* **cloud:** let index builds share one lock across tables, so Mail starts without waiting for them ([#5541](https://github.com/k2b-dev/cloud/issues/5541)) ([b4c4616](https://github.com/k2b-dev/cloud/commit/b4c461668fd20b7e8ff0d7eebb9c7e7226d06e79))
* **cloud:** list Code pages for an owner resource ([#5594](https://github.com/k2b-dev/cloud/issues/5594)) ([533dc21](https://github.com/k2b-dev/cloud/commit/533dc21a0d58b998968b859871815b63e81617c5))
* **grids:** a v2 base answers read-only SQL over read views of its tables ([#5663](https://github.com/k2b-dev/cloud/issues/5663)) ([f7c859f](https://github.com/k2b-dev/cloud/commit/f7c859fa1f833718cefc18e46e4cc6be4b81cca6))
* **grids:** enable FTS protection and finish committed erasures ([#5523](https://github.com/k2b-dev/cloud/issues/5523)) ([54c0ba9](https://github.com/k2b-dev/cloud/commit/54c0ba9d7586b44324a9f2c82e1cfedbfa9e1967))
* **stdlib:** isComposingKey keeps Enter from submitting during an input method's composition ([#5536](https://github.com/k2b-dev/cloud/issues/5536)) ([f5a9981](https://github.com/k2b-dev/cloud/commit/f5a99812bd6339b90f76f127bd76741bfcf30f40))
* **ui:** an Inline can wrap, so the people picker keeps its add button inside a narrow field ([#5550](https://github.com/k2b-dev/cloud/issues/5550)) ([dcdaa14](https://github.com/k2b-dev/cloud/commit/dcdaa148ce5df968bac1f30a1ac628006d01ddf8))
* **ui:** on the phone, a page's one "…" stands in the shell's bar and opens the head's own menu ([#5638](https://github.com/k2b-dev/cloud/issues/5638)) ([dc0edc7](https://github.com/k2b-dev/cloud/commit/dc0edc7bc2b5b86086eb2da2e1c1529bfdb80a4f))
* **ui:** popups register their custom properties in the page head, so WebKit restyles a page once after its islands mount ([#5677](https://github.com/k2b-dev/cloud/issues/5677)) ([4a2f2c6](https://github.com/k2b-dev/cloud/commit/4a2f2c676d81668e9bf000f3b83aa1f78179d64c))
* **ui:** toasts, floating bars and the search dialog sit on whole pixels, and the layout measurement reports boxes that do not ([#5611](https://github.com/k2b-dev/cloud/issues/5611)) ([ed973bf](https://github.com/k2b-dev/cloud/commit/ed973bff127d3613a82189680b5a35e7e8242be7))
* **ui:** v2 shortcuts show as keycaps, also at a menu entry's end ([#4220](https://github.com/k2b-dev/cloud/issues/4220)) ([058baf6](https://github.com/k2b-dev/cloud/commit/058baf689e3763fd05c692359b9c9231bd699d3c))
* **ui:** v2 VisuallyHidden holds words for assistive technology only ([#5535](https://github.com/k2b-dev/cloud/issues/5535)) ([35b18e5](https://github.com/k2b-dev/cloud/commit/35b18e54025e3c1a40325ece42654da7167d0ed2))


### Bug Fixes

* **cloud:** a link between a v1 and a v2 page loads the document instead of swapping ([#5585](https://github.com/k2b-dev/cloud/issues/5585)) ([a1f0870](https://github.com/k2b-dev/cloud/commit/a1f0870e559ee7aa361b53372a7e67201aa21844))
* **cloud:** a page without notification permission no longer asks the push service on load ([#5631](https://github.com/k2b-dev/cloud/issues/5631)) ([9aab511](https://github.com/k2b-dev/cloud/commit/9aab511e3acbf10db5fca7ec2a775accf3370c42))
* **cloud:** await fallback reports in page-swap tests ([#5630](https://github.com/k2b-dev/cloud/issues/5630)) ([c14f045](https://github.com/k2b-dev/cloud/commit/c14f045d2a760d205d1b8b24514321e6339632bd))
* **cloud:** report the phase of a timed-out Code check ([#5639](https://github.com/k2b-dev/cloud/issues/5639)) ([f36a570](https://github.com/k2b-dev/cloud/commit/f36a570a3345f46d3968654e649254f69b2d69bb))
* **cloud:** retry transient background index failures ([#5528](https://github.com/k2b-dev/cloud/issues/5528)) ([30116f1](https://github.com/k2b-dev/cloud/commit/30116f173095f3a8ca0cfdf65e6ee8f3b659bce3))
* **cloud:** SQL measurements wait for earlier log writes and count their own ([#5586](https://github.com/k2b-dev/cloud/issues/5586)) ([42dffae](https://github.com/k2b-dev/cloud/commit/42dffae064b076e4ddd01ab1f8434a07c23e184d))
* **cloud:** the approval card makes no memo outside an owner when a press answers or opens the proposal ([#5587](https://github.com/k2b-dev/cloud/issues/5587)) ([afc3d3a](https://github.com/k2b-dev/cloud/commit/afc3d3a9f3688521d2e481adae2dd091c266013e))
* **ui:** a hosted workspace hands its menu button and search to the host's bar exactly where that bar shows ([#5617](https://github.com/k2b-dev/cloud/issues/5617)) ([5ea8dc2](https://github.com/k2b-dev/cloud/commit/5ea8dc256b217919e8b45286df727fc600ad558d))
* **ui:** every app's browser test fails on a memo made outside an owner ([#5480](https://github.com/k2b-dev/cloud/issues/5480)) ([8db0574](https://github.com/k2b-dev/cloud/commit/8db0574a8af85fb19fd56a170829d6c38a3d162b))


### Performance Improvements

* **cloud:** stylesheets ship without vendor copies of :is() rules that never apply ([#5648](https://github.com/k2b-dev/cloud/issues/5648)) ([71ca354](https://github.com/k2b-dev/cloud/commit/71ca354a8b1fc6829a71281f74b9283481b650ff))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ssr bumped from 0.24.0 to 0.24.1
    * @k2b/ui bumped from 0.68.0 to 0.69.0
    * @k2b/stdlib bumped from 0.38.0 to 0.39.0
    * @k2b/editor bumped from 0.17.0 to 0.18.0

## [0.80.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.79.0...npm-cloud-v0.80.0) (2026-12-04)


### Features

* **ai:** the learning activity pages by cursor, so new runs never shift its pages ([#5397](https://github.com/k2b-dev/cloud/issues/5397)) ([f9a7b95](https://github.com/k2b-dev/cloud/commit/f9a7b952bb0507b7a74c88236028427c27045cdc))
* **assistant:** a Skill's editor is a view of Gustav's settings, as the approved mockup shows it ([#5391](https://github.com/k2b-dev/cloud/issues/5391)) ([3abb88a](https://github.com/k2b-dev/cloud/commit/3abb88aba6be6391f46119469749286f947fe04e))
* **assistant:** Gustav's side panel uses the v2 frame of the page ([#4322](https://github.com/k2b-dev/cloud/issues/4322)) ([44b6011](https://github.com/k2b-dev/cloud/commit/44b60114a39dafb6e59b7e204f4dda3658f3884e))
* **assistant:** Gustav's Skills tab and learning activity on v2 ([#5361](https://github.com/k2b-dev/cloud/issues/5361)) ([d577368](https://github.com/k2b-dev/cloud/commit/d5773684e3788f7a6d54cff05c5ad15723a3106e))
* **assistant:** recover local calls across client restarts ([#5226](https://github.com/k2b-dev/cloud/issues/5226)) ([dd4e968](https://github.com/k2b-dev/cloud/commit/dd4e96837db5af4890cc4980a813539efe21b1ff))
* **assistant:** the dialogs of a message's actions open as v2 dialogs on Gustav's v2 frames ([#5299](https://github.com/k2b-dev/cloud/issues/5299)) ([f3e33ee](https://github.com/k2b-dev/cloud/commit/f3e33eeea760a22c070e87c8d34f21e7888b5091))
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
* **gateway:** prevent silent upstream request replay ([#5187](https://github.com/k2b-dev/cloud/issues/5187)) ([ee44b20](https://github.com/k2b-dev/cloud/commit/ee44b20d698b09739dbe2e8cb49a0a2d6febd8a4))
* **grids:** an unconfirmed form send survives a reload ([#5204](https://github.com/k2b-dev/cloud/issues/5204)) ([94196e7](https://github.com/k2b-dev/cloud/commit/94196e7f0136aa16d447f97319a3906fb1d84585))
* **mail:** Mail administration runs on UI v2 ([#4324](https://github.com/k2b-dev/cloud/issues/4324)) ([4363c69](https://github.com/k2b-dev/cloud/commit/4363c6945ffc89c3ba9a2b69371404744b9946ac))
* **notebooks:** the recent notes tile is a capability query whose answer is a view ([#5203](https://github.com/k2b-dev/cloud/issues/5203)) ([b4a17e3](https://github.com/k2b-dev/cloud/commit/b4a17e3970e03eab8bd01a68c4a54ddd7574b91e))
* **sync:** recover scheduler cleanup failures with Sync 7.2.0 ([#5179](https://github.com/k2b-dev/cloud/issues/5179)) ([338fd85](https://github.com/k2b-dev/cloud/commit/338fd85d2812a8b37f88f12a58aa93a838554d13))
* **sync:** renewed registrations stay visible on Sync 7.3, and invalid schedules show up instead of hiding ([#5377](https://github.com/k2b-dev/cloud/issues/5377)) ([4b01d68](https://github.com/k2b-dev/cloud/commit/4b01d681df3910ee7270f2e3d5baf59d83d38590))
* **ui:** a dialog hands the focus to its first field once content that loads after opening is there ([#5372](https://github.com/k2b-dev/cloud/issues/5372)) ([593c909](https://github.com/k2b-dev/cloud/commit/593c909f2b782e9543b0e02084cbb1b18d663ff5))
* **ui:** a workspace outside a shell has its own phone navigation ([#5158](https://github.com/k2b-dev/cloud/issues/5158)) ([a0d7612](https://github.com/k2b-dev/cloud/commit/a0d76121ae2c05184275b55315b06d0e36182b68))
* **ui:** on the phone a head that scrolls away goes whole, its way back carries its deeds, and what the phone does without drops away ([#5418](https://github.com/k2b-dev/cloud/issues/5418)) ([718293d](https://github.com/k2b-dev/cloud/commit/718293df3034fe4b3c79d4bb71fe8aef519c4d0a))
* **ui:** Onest and Geist Mono are the fonts of @k2b/ui and Cloud ([#5225](https://github.com/k2b-dev/cloud/issues/5225)) ([1aff6a5](https://github.com/k2b-dev/cloud/commit/1aff6a53561fcb34286d2573a47a29312453990d))
* **ui:** the v2 sidebar is compact, and narrows to a rail of symbols where its app opts in ([#5104](https://github.com/k2b-dev/cloud/issues/5104)) ([f78ee01](https://github.com/k2b-dev/cloud/commit/f78ee01b8d86121be0c4e21740db66ad842504fd))
* **ui:** v2 exports the phone signal, so apps stop copying the 768 px query ([#5484](https://github.com/k2b-dev/cloud/issues/5484)) ([88231ea](https://github.com/k2b-dev/cloud/commit/88231eabd877cb4b3c6bfa8ce737aa92c69268c9))


### Bug Fixes

* **ai:** bound live membership updates by reachable groups ([#5231](https://github.com/k2b-dev/cloud/issues/5231)) ([83549e2](https://github.com/k2b-dev/cloud/commit/83549e2295b2309f132027bf65f4e634a94a63d2))
* **cloud:** a GET request reads the AI configuration once, however many parts ask ([#4484](https://github.com/k2b-dev/cloud/issues/4484)) ([8d22ff4](https://github.com/k2b-dev/cloud/commit/8d22ff4a0f6b1af2c5940c0469463a0afc638951))
* **cloud:** close sockets promptly on terminal document errors ([#5327](https://github.com/k2b-dev/cloud/issues/5327)) ([7ce849d](https://github.com/k2b-dev/cloud/commit/7ce849dd47bd548cfaa654b63757cc267405effc))
* **cloud:** give launcher browser scenarios independent deadlines ([#5512](https://github.com/k2b-dev/cloud/issues/5512)) ([5c2af03](https://github.com/k2b-dev/cloud/commit/5c2af0311da89532e0938743a41a03f70e46d202))
* **cloud:** initialize unit fixtures without test infrastructure ([#5139](https://github.com/k2b-dev/cloud/issues/5139)) ([6963a73](https://github.com/k2b-dev/cloud/commit/6963a73f90ae3e3d9e3b32a2b725b806bae71126))
* **cloud:** limit the sign-in links an administrator sends ([#5318](https://github.com/k2b-dev/cloud/issues/5318)) ([ba8da07](https://github.com/k2b-dev/cloud/commit/ba8da07fc3b911533f3b7dbf1cfccd8f83393f10))
* **cloud:** prepare shared text mutexes during readiness ([#5441](https://github.com/k2b-dev/cloud/issues/5441)) ([347ccf6](https://github.com/k2b-dev/cloud/commit/347ccf6c29000f96d5bf73c71d0d30faafadf7fa))
* **cloud:** reuse checker compiler preparation before bundling ([#5284](https://github.com/k2b-dev/cloud/issues/5284)) ([5475d5d](https://github.com/k2b-dev/cloud/commit/5475d5d99ce089f8f8ba8e51fe7e4ce56a7a7cad))
* **cloud:** the access dialog shows how to add a person, group or agent ([#5271](https://github.com/k2b-dev/cloud/issues/5271)) ([bbda859](https://github.com/k2b-dev/cloud/commit/bbda859ff4fefb8cb02f4f72e229d7dc0b9cd861))
* **core:** credential methods follow the reserved account policy ([#5341](https://github.com/k2b-dev/cloud/issues/5341)) ([de769e6](https://github.com/k2b-dev/cloud/commit/de769e65cd9fd66572659cefcae4b98e67bb345e))
* **core:** emergency admin sign-in and expiry follow its reserved policy ([#5335](https://github.com/k2b-dev/cloud/issues/5335)) ([0d11c04](https://github.com/k2b-dev/cloud/commit/0d11c048eade3df41b1d51a495eef09622713056))
* **core:** honor FreeIPA group mutation results ([#5224](https://github.com/k2b-dev/cloud/issues/5224)) ([c3b4a3f](https://github.com/k2b-dev/cloud/commit/c3b4a3f1ff22045d42d23cf3d131031da820772f))
* **core:** personal access follows the reserved account policy ([#5355](https://github.com/k2b-dev/cloud/issues/5355)) ([3486e90](https://github.com/k2b-dev/cloud/commit/3486e906621a82dee9351fa54f33eac937ef77e7))
* **core:** prevent concurrent group nesting cycles ([#5219](https://github.com/k2b-dev/cloud/issues/5219)) ([602fce9](https://github.com/k2b-dev/cloud/commit/602fce9b6006100c17378a5de269a062be2772d1))
* **core:** read FreeIPA account projections consistently ([#5220](https://github.com/k2b-dev/cloud/issues/5220)) ([2fed560](https://github.com/k2b-dev/cloud/commit/2fed56057521b5bc2a8300460ba38738aeffeb2b))
* **core:** status, documents and quiet signs stand out from the visitor wash ([#5177](https://github.com/k2b-dev/cloud/issues/5177)) ([e5c8883](https://github.com/k2b-dev/cloud/commit/e5c8883e663450dcafb431e4d1bbd8110576fffa))
* **ipa-hosts:** honor host group mutation results ([#5230](https://github.com/k2b-dev/cloud/issues/5230)) ([28acc8b](https://github.com/k2b-dev/cloud/commit/28acc8b80526106f4a67656a73192600e9a49db3))
* **ui:** an approval card is as high as its content, and its receipt is compact at once ([#5183](https://github.com/k2b-dev/cloud/issues/5183)) ([b4aa9b3](https://github.com/k2b-dev/cloud/commit/b4aa9b3c2876dda390e0fe94e041de6daafc6ad7))
* **ui:** figures are tabular only where they line up in a column ([#5502](https://github.com/k2b-dev/cloud/issues/5502)) ([7550396](https://github.com/k2b-dev/cloud/commit/7550396a79de597f7383123681787fc873915472))


### Performance Improvements

* **cloud:** avoid repeated group paths in recipient lookups ([#5239](https://github.com/k2b-dev/cloud/issues/5239)) ([df3d66c](https://github.com/k2b-dev/cloud/commit/df3d66c913efbbfa037b1b9c34357dbccd1c8cf2))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.67.0 to 0.68.0
    * @k2b/stdlib bumped from 0.37.0 to 0.38.0
    * @k2b/editor bumped from 0.16.0 to 0.17.0

## [0.79.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.78.0...npm-cloud-v0.79.0) (2026-12-02)


### ⚠ BREAKING CHANGES

* **cloud:** Applications must remove `help` from `defineApp()` and `app.start()`, remove `defineHelp()` and Help reader imports, and remove `Layout.help` props before rebuilding. Help APIs and Assistant/MCP Help tools are removed.
* **code:** Code pages are HTML returned with the SDK's `html` tag and shown in a sandboxed frame. `c.page`, the TSX page blocks, `jsx` and the JSON page tree are removed. A Code version that still uses them fails `cld code check`, and its active pages answer 503 until the Code is rebuilt with `html` and resubmitted. Page scripts run only on routes with `{ scripts: true }` and the `page_scripts` policy row. Operations: see *Code pages are HTML* in upgrade-to-code.

### Features

* **access:** one v2 rights editor for every app, grouped by kind with levels that say what they allow ([#4820](https://github.com/k2b-dev/cloud/issues/4820)) ([1c78c66](https://github.com/k2b-dev/cloud/commit/1c78c662f79baebf780d949ea76f5da75492c81f))
* **accounts:** Accounts runs on UI v2 in fewer, clearer pages ([#4182](https://github.com/k2b-dev/cloud/issues/4182)) ([9307b28](https://github.com/k2b-dev/cloud/commit/9307b281ccba50e87a6ef1a43381619cab1d03f6))
* **accounts:** one account list for people and agents with kind, status and duplicate email filters ([#4188](https://github.com/k2b-dev/cloud/issues/4188)) ([eb80658](https://github.com/k2b-dev/cloud/commit/eb8065880999669810ae8c0b6f2f3366f2559f48))
* **admin:** the Spaces and Weather administrations run on UI v2 ([#4839](https://github.com/k2b-dev/cloud/issues/4839)) ([c3e3a91](https://github.com/k2b-dev/cloud/commit/c3e3a91ee5eb2c60d06018d723694b1f8ad3eb35))
* **assistant:** "Über dich": a person tells Gustav how to address them, what they do and how to answer ([#4783](https://github.com/k2b-dev/cloud/issues/4783)) ([395176d](https://github.com/k2b-dev/cloud/commit/395176db65e9f91e0876917444f208ec13fcd4f4))
* **assistant:** Gustav shows his views and questions with the shared capability blocks ([#4791](https://github.com/k2b-dev/cloud/issues/4791)) ([f30897c](https://github.com/k2b-dev/cloud/commit/f30897cb222372d6f49559e53c332f740101cd69))
* **assistant:** Gustav's Code shows all Code projects and opens each as a project with overview, runs and files ([#4897](https://github.com/k2b-dev/cloud/issues/4897)) ([efaf3e8](https://github.com/k2b-dev/cloud/commit/efaf3e859a7d3e55a9c6e8196a69e3c32da8c761))
* **assistant:** the Assistant runs on UI v2 ([#4280](https://github.com/k2b-dev/cloud/issues/4280)) ([8e65cfc](https://github.com/k2b-dev/cloud/commit/8e65cfcacef4c6222cf14c2d611cdc7aec61605c))
* **assistant:** the chat's side panel with tabs, from the approved mockup ([#4812](https://github.com/k2b-dev/cloud/issues/4812)) ([bfe89a2](https://github.com/k2b-dev/cloud/commit/bfe89a26b370dcfaaf89353c01d9e5a9cf08318c))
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
* **dashboard:** the start page runs on UI v2 with the Board and shows each widget's day, figure and history ([#4658](https://github.com/k2b-dev/cloud/issues/4658)) ([784d607](https://github.com/k2b-dev/cloud/commit/784d6073b542287aacc931e8a8dbd29811a41fdc))
* **files:** a shared file's preview lies on the visitor page like paper ([#5091](https://github.com/k2b-dev/cloud/issues/5091)) ([205b677](https://github.com/k2b-dev/cloud/commit/205b67772b948df1b373ad754aef6caea1ef29e5))
* **filesv2:** a share's visitor page shows one file with its preview, a folder with its photos, in the Empfang frame ([#4886](https://github.com/k2b-dev/cloud/issues/4886)) ([333bfcc](https://github.com/k2b-dev/cloud/commit/333bfcc342fb51d05268f9ccc7a6e3e2b825a09d))
* **filesv2:** share links, upload inboxes and their password page are v2 visitor pages ([#4854](https://github.com/k2b-dev/cloud/issues/4854)) ([6f6ccdf](https://github.com/k2b-dev/cloud/commit/6f6ccdf3b8e3103db728ea434514edf27d71ac2f))
* **gateway-ops:** jobs, workflow runs, deliveries and dead letters are one runs list ([#4205](https://github.com/k2b-dev/cloud/issues/4205)) ([232ca02](https://github.com/k2b-dev/cloud/commit/232ca02455c1f4f12c97d9fb67b04790db914648))
* **grids:** Grids v2 base pages: first start, base home and base settings ([#4933](https://github.com/k2b-dev/cloud/issues/4933)) ([2e1070f](https://github.com/k2b-dev/cloud/commit/2e1070f1b04a0fdeb263f9a4e82d9dbae4fb16c9))
* **grids:** Grids v2 tables, fields and the base home have an API that speaks the screens' model ([#4950](https://github.com/k2b-dev/cloud/issues/4950)) ([e18bd06](https://github.com/k2b-dev/cloud/commit/e18bd062491dfb40c6b946bb883f5667315974d9))
* **grids:** publish v2 record and restore events ([#4976](https://github.com/k2b-dev/cloud/issues/4976)) ([be23671](https://github.com/k2b-dev/cloud/commit/be23671fcc73a6624ee9c4e01d39872634e1c108))
* **grids:** schema changes keep stored records valid, with preview, backup and one transaction ([#4926](https://github.com/k2b-dev/cloud/issues/4926)) ([e1e996b](https://github.com/k2b-dev/cloud/commit/e1e996b1c2332624e417b9b439c167da2d21cf9d))
* **grids:** the bases overview and base home run on UI v2 ([#4196](https://github.com/k2b-dev/cloud/issues/4196)) ([e5a225b](https://github.com/k2b-dev/cloud/commit/e5a225badd1700fa4eb94b9338ccfc3b4694a667))
* **grids:** workflow run stats carry a bounded time series ([#4347](https://github.com/k2b-dev/cloud/issues/4347)) ([3fc6db2](https://github.com/k2b-dev/cloud/commit/3fc6db25d8a02b9d147c18f3af91fd12b10e9b10))
* **ipa-hosts:** Hosts run on UI v2 ([#4247](https://github.com/k2b-dev/cloud/issues/4247)) ([243a4bc](https://github.com/k2b-dev/cloud/commit/243a4bc3eb6d524d139544a655a97671737e0a67))
* **notebooks:** the notebooks administration runs on UI v2, ported from its mockup ([#4729](https://github.com/k2b-dev/cloud/issues/4729)) ([0ee04af](https://github.com/k2b-dev/cloud/commit/0ee04af28926e589647e88092b1308496222c4a9))
* **oauth:** an authorization's consent and error stand in the Empfang frame, as the approved mockup draws them ([#4891](https://github.com/k2b-dev/cloud/issues/4891)) ([baf06ca](https://github.com/k2b-dev/cloud/commit/baf06ca148af28bced5a1a24db8b363ff8d02541))
* **oauth:** OAuth admin and visitor pages render on UI v2 with their forms unchanged ([#4260](https://github.com/k2b-dev/cloud/issues/4260)) ([2efea65](https://github.com/k2b-dev/cloud/commit/2efea65efebff88111a440a43c29b3230da69695))
* **proxy-auth:** Proxy Auth runs on UI v2 ([#4246](https://github.com/k2b-dev/cloud/issues/4246)) ([1048509](https://github.com/k2b-dev/cloud/commit/10485091dc54ab096d845d54f4311df717223ba5))
* **pulse:** pulse runs on UI v2 ([#4198](https://github.com/k2b-dev/cloud/issues/4198)) ([275b712](https://github.com/k2b-dev/cloud/commit/275b7125de0a39dcb2d608d5cb28b87eb0745c80))
* **ssr:** a pressed link starts its page request before the click, without skipping the server's check ([#4806](https://github.com/k2b-dev/cloud/issues/4806)) ([1a28183](https://github.com/k2b-dev/cloud/commit/1a28183354bb844362675b59b5948ad600da4555))
* **ssr:** island props travel in a comment instead of an escaped attribute ([#4510](https://github.com/k2b-dev/cloud/issues/4510)) ([8b24085](https://github.com/k2b-dev/cloud/commit/8b240854cfb5ab2d21175f753cb23768111dcba0))
* **ssr:** refreshCurrentPath() updates a swappable page in place without losing work, and loaded islands swap a frame sooner ([#4813](https://github.com/k2b-dev/cloud/issues/4813)) ([a134771](https://github.com/k2b-dev/cloud/commit/a1347718d579b99b26b00cf7dc4bb50ba4747a80))
* **ui:** a Markdown web link shows the host it leads to ([#4792](https://github.com/k2b-dev/cloud/issues/4792)) ([76176f2](https://github.com/k2b-dev/cloud/commit/76176f2f2d384b0e7d293fe8db262ac6d0917849))
* **ui:** a nav entry can explain itself in a quiet line under its name ([#5069](https://github.com/k2b-dev/cloud/issues/5069)) ([a0f0b61](https://github.com/k2b-dev/cloud/commit/a0f0b611f8ea6e9052a009fad8391a136a8c640b))
* **ui:** a v2 action can carry further choices, as a menu button and as a submenu of the bar's "…" ([#4603](https://github.com/k2b-dev/cloud/issues/4603)) ([7da3e46](https://github.com/k2b-dev/cloud/commit/7da3e46981253a85ae06df8586067da2f8b7eb5f))
* **ui:** a v2 nav holds a search, a main action and an app's own list, which is the phone's page ([#4443](https://github.com/k2b-dev/cloud/issues/4443)) ([d9714e7](https://github.com/k2b-dev/cloud/commit/d9714e7dcd9cddaef0434766f3bb448a95d322b2))
* **ui:** a v2 pane prints alone, at its full length and without its controls ([#4617](https://github.com/k2b-dev/cloud/issues/4617)) ([68d3f87](https://github.com/k2b-dev/cloud/commit/68d3f87b9e0bd955ccefe5885b8b47a9a240cb1a))
* **ui:** a v2 RangeBar shows a range on a shared scale, and a v2 icon takes a data colour ([#4442](https://github.com/k2b-dev/cloud/issues/4442)) ([f34ea3d](https://github.com/k2b-dev/cloud/commit/f34ea3dcfef792aea291ae35f7bbc644cfd58589))
* **ui:** a v2 workspace holds the page as a whole across its list and detail in its top ([#4864](https://github.com/k2b-dev/cloud/issues/4864)) ([7813983](https://github.com/k2b-dev/cloud/commit/7813983e08e4778e21623d82d0a56c3b9cc4118b))
* **ui:** people's faces spread over eleven hues that stay readable and apart, also for colour-blind people ([#4530](https://github.com/k2b-dev/cloud/issues/4530)) ([6a644ae](https://github.com/k2b-dev/cloud/commit/6a644ae24f39c75110c11526d7e71cf34cde9532))
* **ui:** the v2 frame renders on the server and only its controls load script ([#4230](https://github.com/k2b-dev/cloud/issues/4230)) ([9d5282c](https://github.com/k2b-dev/cloud/commit/9d5282c909229d328af375bb75bffcbbe4336ba9))
* **ui:** v2 navigation and tables show trees ([#4187](https://github.com/k2b-dev/cloud/issues/4187)) ([4fca75e](https://github.com/k2b-dev/cloud/commit/4fca75ebda3681c9170b37b31edbddd00938512c))
* **ui:** v2 rows part with a quiet line, and the open row takes the tint of the app it belongs to ([#4355](https://github.com/k2b-dev/cloud/issues/4355)) ([0190356](https://github.com/k2b-dev/cloud/commit/01903569451c0088cba04fe66356fe20beb3c502))
* **venue:** the guest pages stand in the Empfang frame with the venue's own face ([#4873](https://github.com/k2b-dev/cloud/issues/4873)) ([640439d](https://github.com/k2b-dev/cloud/commit/640439d1184cf6776298e516752463fcb6ec4865))
* **venue:** venue runs on UI v2 ([#4199](https://github.com/k2b-dev/cloud/issues/4199)) ([1b2b82c](https://github.com/k2b-dev/cloud/commit/1b2b82cbb4333f0d63305a19a79dc6f1974caa78))
* **weather:** weather runs on UI v2 ([#4179](https://github.com/k2b-dev/cloud/issues/4179)) ([4b89441](https://github.com/k2b-dev/cloud/commit/4b894410c73fe340308c8341ce65dc9f71a690f9))


### Bug Fixes

* **ai:** Gustav names what Code writes into a chat "Code" and the alarm budget "Wecker und Code" ([#4781](https://github.com/k2b-dev/cloud/issues/4781)) ([4ede2bc](https://github.com/k2b-dev/cloud/commit/4ede2bc37eda318c103cb8806d5ab73e81c91442))
* **chat:** avoid pool starvation during permission checks ([#5128](https://github.com/k2b-dev/cloud/issues/5128)) ([c2cbdff](https://github.com/k2b-dev/cloud/commit/c2cbdffe53f28c5d78e231e1156d9c84607df3dd))
* **ci:** unit shards balance by fresh measured times, and the slowest suites split ([#4404](https://github.com/k2b-dev/cloud/issues/4404)) ([723464e](https://github.com/k2b-dev/cloud/commit/723464eb40fde2c9b94247f5296973995f181268))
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
* **deps:** keep rsql namespace operations consistent with 1.2.1 ([#4972](https://github.com/k2b-dev/cloud/issues/4972)) ([833f772](https://github.com/k2b-dev/cloud/commit/833f7727d3fa262f742f8a3ca14be92bef85ca42))
* **test:** island payload pins read the props where @k2b/ssr writes them, and a zero on a page with islands fails ([#4653](https://github.com/k2b-dev/cloud/issues/4653)) ([6ea0a83](https://github.com/k2b-dev/cloud/commit/6ea0a83fe3168159f3ecb1485a6dd07dfe2cd1ec))
* **test:** session origin posts wait for the page they navigate to before the next read ([#4469](https://github.com/k2b-dev/cloud/issues/4469)) ([7a7a454](https://github.com/k2b-dev/cloud/commit/7a7a4548f6f238bd68cce3c91225ab6f75283dd4))
* **ui:** a v2 dialog opened from a modal dialog takes input, so app settings can edit access ([#4890](https://github.com/k2b-dev/cloud/issues/4890)) ([d826777](https://github.com/k2b-dev/cloud/commit/d826777d9fc8f5538437b10ff289631f79ab2431))
* **ui:** a v2 nav without a tree and a menu without a panel load none of their code ([#4449](https://github.com/k2b-dev/cloud/issues/4449)) ([89e179c](https://github.com/k2b-dev/cloud/commit/89e179c886739502b065adbcdc954fee1faca9b9))
* **ui:** no accent stripe at the start of a box; every quote keeps a 2 px neutral rule ([#4771](https://github.com/k2b-dev/cloud/issues/4771)) ([7c70c32](https://github.com/k2b-dev/cloud/commit/7c70c32f02a60219a99feb243f673f87685fb0bf))
* **ui:** the island error fallback loads only its own modules, not the button, marks and states of every app ([#4333](https://github.com/k2b-dev/cloud/issues/4333)) ([35ee1f6](https://github.com/k2b-dev/cloud/commit/35ee1f6e3ded87a8590a9348c77dbebd584527ce))
* **weather:** one person saves at most 100 places, and a place page asks their forecasts a few at a time ([#4550](https://github.com/k2b-dev/cloud/issues/4550)) ([36f7abb](https://github.com/k2b-dev/cloud/commit/36f7abb84fe93c09bb1fcc36de7b6bd8a23c543c))
* **workflows:** verify ready indexes without planner assumptions ([#4917](https://github.com/k2b-dev/cloud/issues/4917)) ([01a4025](https://github.com/k2b-dev/cloud/commit/01a40253343da56707e449bc2d2c2ca93a6ce3f5))


### Performance Improvements

* **cloud:** a long v2 navigation weighs on a page by its first 40 entries, and on an island only once its menu opens ([#4387](https://github.com/k2b-dev/cloud/issues/4387)) ([31f50f1](https://github.com/k2b-dev/cloud/commit/31f50f167cf838047fc91d5badc0cdf2b50e9ee0))
* **cloud:** an island takes only what it uses from @k2b/cloud, also through the islands barrel ([#4441](https://github.com/k2b-dev/cloud/issues/4441)) ([1e3788d](https://github.com/k2b-dev/cloud/commit/1e3788d30480d94ab67be430f5ced72d3f61f643))
* **core:** logs by source and recent workflow runs read through indexes of their own ([#4481](https://github.com/k2b-dev/cloud/issues/4481)) ([f2eaf02](https://github.com/k2b-dev/cloud/commit/f2eaf02ecd65514752ad84622fbee2cecbdaed77))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ssr bumped from 0.23.2 to 0.24.0
    * @k2b/ui bumped from 0.66.0 to 0.67.0
    * @k2b/stdlib bumped from 0.36.1 to 0.37.0
    * @k2b/editor bumped from 0.15.1 to 0.16.0

## [0.78.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.77.0...npm-cloud-v0.78.0) (2026-11-24)


### Features

* **accounts:** administrators see which groups contain which ([#4063](https://github.com/k2b-dev/cloud/issues/4063)) ([dc30f9e](https://github.com/k2b-dev/cloud/commit/dc30f9eb2655839f6344e9bcc8d946e73c9d637a))
* **accounts:** agents, API keys, and service accounts keep their own names ([#4055](https://github.com/k2b-dev/cloud/issues/4055)) ([f9b3ba4](https://github.com/k2b-dev/cloud/commit/f9b3ba46302e5fb44f2824b089e475251ab0c6bb))
* **cloud:** on the phone an open v2 detail's way back stands in the phone bar ([#4087](https://github.com/k2b-dev/cloud/issues/4087)) ([e5d4320](https://github.com/k2b-dev/cloud/commit/e5d4320b67646a6c2289816f3755d979b34bdbd0))
* **cloud:** pages can opt into the v2 root and app accent ([#4078](https://github.com/k2b-dev/cloud/issues/4078)) ([c55b217](https://github.com/k2b-dev/cloud/commit/c55b217084513ac051309af2e226326470f7bbde))
* **ui:** @k2b/ui/v2 brings the v2 tokens, styles and layout rules ([#4052](https://github.com/k2b-dev/cloud/issues/4052)) ([39c7f34](https://github.com/k2b-dev/cloud/commit/39c7f34f137535faccaa89a5cde3c7b7f545f781))


### Bug Fixes

* **cloud:** the BlockTree picture-state test stays within its time in WebKit ([#4089](https://github.com/k2b-dev/cloud/issues/4089)) ([ec42121](https://github.com/k2b-dev/cloud/commit/ec4212135da54fddd3c43972ac4fea8d7987757f))
* **deps:** raise seroval, the MCP SDK, body-parser and undici past their high advisories ([#4098](https://github.com/k2b-dev/cloud/issues/4098)) ([2fe5d7f](https://github.com/k2b-dev/cloud/commit/2fe5d7f07911ebd414c262c82a60485aa0320059))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ssr bumped from 0.23.1 to 0.23.2
    * @k2b/ui bumped from 0.65.0 to 0.66.0
    * @k2b/editor bumped from 0.15.0 to 0.15.1

## [0.77.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.76.0...npm-cloud-v0.77.0) (2026-11-23)


### ⚠ BREAKING CHANGES

* **ui:** @k2b/ui removes TaskRow, DropdownSubmenu, PanelDialogError, the @k2b/ui/layout-check entry and the submenu, PanelDialog error and progress path current options of the flat build; applications use the 0.63 building blocks again.
* **ui:** @k2b/ui removes the flat build's Area, FactGroup, FieldGrid, FileName, FloatingPill, RowGroup and StatusRow components, the PlaceholderTone type and the flat options of DataTable, Placeholder, Section, AppWorkspace, Breadcrumbs, NoticeCard and StatusBadge; applications use the 0.63 building blocks again.

### Bug Fixes

* **apps:** Files, Grids, Weather, Contacts, Notebooks, FAQ and Gustav return to their look from before the flat build ([#4013](https://github.com/k2b-dev/cloud/issues/4013)) ([a51c840](https://github.com/k2b-dev/cloud/commit/a51c840ff17b05f27777ef3f374077523e292291))
* **cloud:** an app page loads the shared stylesheet after the app's own again ([#4044](https://github.com/k2b-dev/cloud/issues/4044)) ([b4a433a](https://github.com/k2b-dev/cloud/commit/b4a433afc39c81686c3327d61226efef2277a867))
* **ui:** dialogs, menus, sheets and tokens return to their look from before the flat build ([#4027](https://github.com/k2b-dev/cloud/issues/4027)) ([a97740d](https://github.com/k2b-dev/cloud/commit/a97740dcdf4dd851c71fa8f25f2166a0f5f708c4))
* **ui:** the app shell, tables and fields return to their look from before the flat build ([#4026](https://github.com/k2b-dev/cloud/issues/4026)) ([64d11cb](https://github.com/k2b-dev/cloud/commit/64d11cbd672de0713c4a03df4d60e86ac8942a93))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.64.0 to 0.65.0
    * @k2b/stdlib bumped from 0.36.0 to 0.36.1
    * @k2b/editor bumped from 0.14.0 to 0.15.0

## [0.76.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.75.0...npm-cloud-v0.76.0) (2026-11-22)


### ⚠ BREAKING CHANGES

* **pulse:** Pulse drops dashboards and the overview; Sources keeps fired alerts and the store state ([#3936](https://github.com/k2b-dev/cloud/issues/3936))

### Features

* **assistant:** Gustav asks for a secret as a card in the conversation, also for an automation ([#3871](https://github.com/k2b-dev/cloud/issues/3871)) ([f0efaae](https://github.com/k2b-dev/cloud/commit/f0efaae61ed93ef80bd92144692262fa3c88cb81))
* **assistant:** Gustav asks for a secret in the conversation, also for an automation ([#3791](https://github.com/k2b-dev/cloud/issues/3791)) ([96b1f45](https://github.com/k2b-dev/cloud/commit/96b1f45a171da1dc5cab215a84b58469c9f118ec))
* **assistant:** Gustav is flat – cards in the reading column and a docked "In this chat" column with a grip ([#3930](https://github.com/k2b-dev/cloud/issues/3930)) ([aa21c44](https://github.com/k2b-dev/cloud/commit/aa21c44bb3cbda93af30e9e8645fb37dace35449))
* **pulse:** Pulse drops dashboards and the overview; Sources keeps fired alerts and the store state ([#3936](https://github.com/k2b-dev/cloud/issues/3936)) ([183937f](https://github.com/k2b-dev/cloud/commit/183937fe7fdb627905f2771f4aeaaa07257c37e0))
* **pulse:** Pulse serves data that Code pages show only to people who may read it ([#3910](https://github.com/k2b-dev/cloud/issues/3910)) ([e1b301d](https://github.com/k2b-dev/cloud/commit/e1b301df433551d15d3dc3c974c2d1b7ad66fa0d))
* **ui:** Cloud flach foundation – tokens, radius roles, and checks ([#3895](https://github.com/k2b-dev/cloud/issues/3895)) ([8053203](https://github.com/k2b-dev/cloud/commit/805320338d803eca667523bf5657afd256b6fb74))
* **ui:** drag and drop that never jumps – dimmed card in place, target line, drop overlay, keyboard and touch ([#3904](https://github.com/k2b-dev/cloud/issues/3904)) ([31f5b8b](https://github.com/k2b-dev/cloud/commit/31f5b8bcdf197ba0c0c7c7c300d8afb53818fa2f))
* **ui:** flat app shell with hairlines, grips, a status row, and tabs or a path in the head ([#3909](https://github.com/k2b-dev/cloud/issues/3909)) ([23ec84e](https://github.com/k2b-dev/cloud/commit/23ec84e6b26fedea9aade60f56b3155cb95501fb))
* **ui:** flat overlays – dialog B, sheet, menus with submenus, toast ([#3898](https://github.com/k2b-dev/cloud/issues/3898)) ([594ec25](https://github.com/k2b-dev/cloud/commit/594ec25b4a3ef7f95f456c571c13f2d4ceb350d7))
* **ui:** flat tables, fields, sections, areas and alert cells ([#3902](https://github.com/k2b-dev/cloud/issues/3902)) ([7dcd200](https://github.com/k2b-dev/cloud/commit/7dcd200ec7f9bca06024daa01a45eb2ba3f3cca9))


### Bug Fixes

* **cloud:** a Cloud variant keeps its value when an app's own utility comes later ([#3970](https://github.com/k2b-dev/cloud/issues/3970)) ([8025e1e](https://github.com/k2b-dev/cloud/commit/8025e1ecea6e4001aad559294d294f598cabb513))
* **cloud:** an app's own stylesheet loads after the shared one, so its utilities win ([#3928](https://github.com/k2b-dev/cloud/issues/3928)) ([1cc7b4f](https://github.com/k2b-dev/cloud/commit/1cc7b4f6746119558a8fef18ed61f49be31d8bda))
* **cloud:** apps typecheck with @k2b/ssr again ([#3914](https://github.com/k2b-dev/cloud/issues/3914)) ([aceefa8](https://github.com/k2b-dev/cloud/commit/aceefa87710535ad22a6bb3eb6ffd6497f706e87)), closes [#3912](https://github.com/k2b-dev/cloud/issues/3912)
* **cloud:** capability manifests share repeated schemas, so Core keeps 41 KiB below its limit ([#3915](https://github.com/k2b-dev/cloud/issues/3915)) ([422fd59](https://github.com/k2b-dev/cloud/commit/422fd593c3e83c42cd6f8ebae13f0ae2bc2bbc43))
* **cloud:** older apps that return a presentation keep working ([#3919](https://github.com/k2b-dev/cloud/issues/3919)) ([35e4918](https://github.com/k2b-dev/cloud/commit/35e4918d94bd4bd0f27831216a70e3a6b4668822))
* **cloud:** public pages keep their language after loading ([#3913](https://github.com/k2b-dev/cloud/issues/3913)) ([cd55f7d](https://github.com/k2b-dev/cloud/commit/cd55f7db46c493399f1c200c4a7fdb67ee908f3d))
* **test:** a browser launch gets its own budget instead of failing inside a hook's 5 s default ([#3874](https://github.com/k2b-dev/cloud/issues/3874)) ([09aeea8](https://github.com/k2b-dev/cloud/commit/09aeea8facc180a2576808d94c61bf7560bf9f02))
* **ui:** Escape closes a dialog from the moment it opens; no hint opens on the browser's first focus ([#3922](https://github.com/k2b-dev/cloud/issues/3922)) ([3feb32e](https://github.com/k2b-dev/cloud/commit/3feb32ecba16f28045f39d5ca0ff27e44908c085))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ssr bumped from 0.23.0 to 0.23.1
    * @k2b/ui bumped from 0.63.0 to 0.64.0
    * @k2b/editor bumped from 0.13.0 to 0.14.0

## [0.75.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.74.1...npm-cloud-v0.75.0) (2026-11-21)


### ⚠ BREAKING CHANGES

* **code:** Studio apps, Mail rules and automatic replies, and routines in their old form are removed. Export Mail rules and routines before the upgrade; Gustav rebuilds them as Code. See "Upgrade to Code": https://github.com/k2b-dev/cloud/blob/main/docs-site/docs/en/operations/upgrade-to-code.md

### Features

* **cloud:** accept stdlib service error statuses ([#3806](https://github.com/k2b-dev/cloud/issues/3806)) ([09a9c2f](https://github.com/k2b-dev/cloud/commit/09a9c2f9a234516a353dea616d36c1613e04f98a))
* **cloud:** apps can color only their icon with appearance.iconColor ([#3811](https://github.com/k2b-dev/cloud/issues/3811)) ([3b9753c](https://github.com/k2b-dev/cloud/commit/3b9753cba2c1f502f0e1389e82c4c58c1f499ac0))
* **code:** Gustav writes and runs Code for people, mailboxes and other apps ([#3010](https://github.com/k2b-dev/cloud/issues/3010)) ([d3ec882](https://github.com/k2b-dev/cloud/commit/d3ec88209d488af76a4db6e19db21be7cf2c5b5e))
* **ssr:** load islands with only the page language's catalogs ([#3813](https://github.com/k2b-dev/cloud/issues/3813)) ([e39e932](https://github.com/k2b-dev/cloud/commit/e39e932c555d1db7e734cc932a52fe3a75ca7bc2))


### Bug Fixes

* **ai:** app sessions act only on turns they may start ([8f96896](https://github.com/k2b-dev/cloud/commit/8f968960ad363b02e475b4d738cdd999ad6aa5b4))
* **cloud:** a shared text reconnect refused after the sign-in expired asks to sign in ([#3857](https://github.com/k2b-dev/cloud/issues/3857)) ([f7eb8a6](https://github.com/k2b-dev/cloud/commit/f7eb8a6f41cbca7ef7ff2f504aeea1541c002062))
* **cloud:** an expired sign-in on a shared text socket asks to sign in again ([#3853](https://github.com/k2b-dev/cloud/issues/3853)) ([7da4132](https://github.com/k2b-dev/cloud/commit/7da4132354d1f7f22198830437ea25fe86b1c1ec))
* **cloud:** the privacy screen covers every pixel evenly ([#3858](https://github.com/k2b-dev/cloud/issues/3858)) ([8f96896](https://github.com/k2b-dev/cloud/commit/8f968960ad363b02e475b4d738cdd999ad6aa5b4))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ssr bumped from 0.22.0 to 0.23.0
    * @k2b/ui bumped from 0.62.0 to 0.63.0
    * @k2b/editor bumped from 0.12.2 to 0.13.0

## [0.74.1](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.74.0...npm-cloud-v0.74.1) (2026-11-19)


### Bug Fixes

* **cloud:** live connections keep their periodic access check ([831d686](https://github.com/k2b-dev/cloud/commit/831d686ff815cce5781132352e6afc2c8fe4cfb5))
* **cloud:** the privacy screen also covers windows and toasts ([#3733](https://github.com/k2b-dev/cloud/issues/3733)) ([831d686](https://github.com/k2b-dev/cloud/commit/831d686ff815cce5781132352e6afc2c8fe4cfb5))
* **mail:** complete draft close across snapshot pruning ([#3759](https://github.com/k2b-dev/cloud/issues/3759)) ([628ee66](https://github.com/k2b-dev/cloud/commit/628ee666b12ae397faa671801196cdfb8e5492b5)), closes [#3757](https://github.com/k2b-dev/cloud/issues/3757)
* **mail:** stop knocking on unreachable mail servers and report them honestly ([#3740](https://github.com/k2b-dev/cloud/issues/3740)) ([2db2916](https://github.com/k2b-dev/cloud/commit/2db29162ff4b1f0edc2ad21549f9a77c61999fab))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.61.0 to 0.62.0
    * @k2b/editor bumped from 0.12.1 to 0.12.2

## [0.74.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.73.0...npm-cloud-v0.74.0) (2026-11-19)


### Features

* **ai:** queued messages show who wrote them and can be sent now without starting new effects ([#3513](https://github.com/k2b-dev/cloud/issues/3513)) ([e871331](https://github.com/k2b-dev/cloud/commit/e87133108df6cb3ea8edd370b1068d273f57b13a))
* **ai:** stopped chats keep queued messages waiting ([#3658](https://github.com/k2b-dev/cloud/issues/3658)) ([97b5f89](https://github.com/k2b-dev/cloud/commit/97b5f89ed49377ddf57011b6a49efbeb9517e8a2))
* **assistant:** queued messages wait in one row above the field, with a list and Send now ([#3684](https://github.com/k2b-dev/cloud/issues/3684)) ([a5920d8](https://github.com/k2b-dev/cloud/commit/a5920d8f26829614a34426fc05a121b062553662))
* **cloud:** report live subscription connectivity independently ([#3699](https://github.com/k2b-dev/cloud/issues/3699)) ([2cdd998](https://github.com/k2b-dev/cloud/commit/2cdd99812f072e9979bb1ae43fd28afaaf5c28ea))
* **ui:** inputs use thin edges with a soft focus ring ([#3681](https://github.com/k2b-dev/cloud/issues/3681)) ([3c08671](https://github.com/k2b-dev/cloud/commit/3c0867140751e9aeb63e7c8c361a2c4cf78aeb53))


### Bug Fixes

* **cloud:** finish panel setup when its frame has no document root ([#3701](https://github.com/k2b-dev/cloud/issues/3701)) ([c8475d5](https://github.com/k2b-dev/cloud/commit/c8475d5123f8ea6678c1b6724689cce220751339))
* **cloud:** recover stalled shared draft connections ([#3670](https://github.com/k2b-dev/cloud/issues/3670)) ([55fa7da](https://github.com/k2b-dev/cloud/commit/55fa7da5a59c0cc040932dee78680bca58705525))
* **mail:** preserve draft snapshot coverage across pruning ([#3696](https://github.com/k2b-dev/cloud/issues/3696)) ([23d02b7](https://github.com/k2b-dev/cloud/commit/23d02b77feef066131a9f3f06b10b1972c3a053c))
* **mail:** reduce date formatting work when changing folders ([#3672](https://github.com/k2b-dev/cloud/issues/3672)) ([c1a9b3e](https://github.com/k2b-dev/cloud/commit/c1a9b3e62d276c9aa2eeaa029627f2fb017fef87))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.60.0 to 0.61.0
    * @k2b/editor bumped from 0.12.0 to 0.12.1

## [0.73.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.72.0...npm-cloud-v0.73.0) (2026-11-17)


### Features

* **ai:** return thinking steps without model content ([#3618](https://github.com/k2b-dev/cloud/issues/3618)) ([81233f1](https://github.com/k2b-dev/cloud/commit/81233f140076a3e72eb77be96666f9d2a579830a))
* **cloud:** a waiting game on the maintenance page and the generic 404 and error pages ([#3528](https://github.com/k2b-dev/cloud/issues/3528)) ([bca7ff7](https://github.com/k2b-dev/cloud/commit/bca7ff77e9a7d87df21dd71e69c93cb7d2a4aec2))
* **cloud:** apps can swap pages in named areas only ([#3457](https://github.com/k2b-dev/cloud/issues/3457)) ([d6769bd](https://github.com/k2b-dev/cloud/commit/d6769bde92c38f5a64ae4991ea294525cc994d69))
* **cloud:** conflicts read the sentence they were given, on @k2b/stdlib 0.33.0 ([#3576](https://github.com/k2b-dev/cloud/issues/3576)) ([84b3ed1](https://github.com/k2b-dev/cloud/commit/84b3ed115927be23e0bc703ec9d8d384ea48db20))
* **cloud:** discussion places return a page that agents can follow, and the platform rejects one that does not ([#3522](https://github.com/k2b-dev/cloud/issues/3522)) ([807d749](https://github.com/k2b-dev/cloud/commit/807d749cc60ac73294cd9c6e89e039c204769f7f))
* **cloud:** Gustav's steps are one-line rows on one grid, with their details behind an ⓘ ([#3559](https://github.com/k2b-dev/cloud/issues/3559)) ([d0b8e2c](https://github.com/k2b-dev/cloud/commit/d0b8e2c28bb8da78473bc8bff94a236791538fe8))
* **cloud:** Gustav's thinking line changes its word with time, one word at a time ([#3477](https://github.com/k2b-dev/cloud/issues/3477)) ([38f6371](https://github.com/k2b-dev/cloud/commit/38f637186d009f63561167cf6c77c396feddb3cb))
* **cloud:** maintenance stage Ruhe pauses every platform worker and resumes it, with per-app quiet status ([#3519](https://github.com/k2b-dev/cloud/issues/3519)) ([cb2a26c](https://github.com/k2b-dev/cloud/commit/cb2a26cd7df9a7e69420e2146e419ab65b98b92c))
* **cloud:** open pages keep their input and say why during maintenance or an app restart ([#3525](https://github.com/k2b-dev/cloud/issues/3525)) ([1f0df28](https://github.com/k2b-dev/cloud/commit/1f0df28202a0131a90501b40dfb608e60d90f604))
* **cloud:** the phone header's app menu shows a dot while any app has news ([#3557](https://github.com/k2b-dev/cloud/issues/3557)) ([1a732d0](https://github.com/k2b-dev/cloud/commit/1a732d0537a45e4b69c9fff5a8eb891f3f136638))
* **core:** administrators start, move and end maintenance mode in the admin settings ([#3508](https://github.com/k2b-dev/cloud/issues/3508)) ([88431af](https://github.com/k2b-dev/cloud/commit/88431afa3499f5b5250637cfaba1aa09c7ae2209))
* **files:** folders and files offer discussions beside the page ([#3487](https://github.com/k2b-dev/cloud/issues/3487)) ([ec9e324](https://github.com/k2b-dev/cloud/commit/ec9e324ec7caf72c5c10c50923900bbfeaf9d8d8))
* **gateway:** a calm maintenance page and stable 503 answers while the Cloud or one app is away, switched with cld ([#3501](https://github.com/k2b-dev/cloud/issues/3501)) ([2973442](https://github.com/k2b-dev/cloud/commit/297344273d2f5413c3f9199b93d5fd8df99113ef))
* **gateway:** administrators pass the maintenance page with a personal link from cld ([#3503](https://github.com/k2b-dev/cloud/issues/3503)) ([b4ee80c](https://github.com/k2b-dev/cloud/commit/b4ee80cecca94a6eb6d7b5ea8c014cb6d0bf6f97))
* **ssr:** page swaps fall back safely with a reported reason, give up after a deadline, and protect unsaved input ([#3460](https://github.com/k2b-dev/cloud/issues/3460)) ([268ca18](https://github.com/k2b-dev/cloud/commit/268ca184154d4a76a82673f44a6a7a3b9624d8f0))


### Bug Fixes

* **ai:** a suggested next message is never a word such as null and has at least six characters ([#3563](https://github.com/k2b-dev/cloud/issues/3563)) ([da3511a](https://github.com/k2b-dev/cloud/commit/da3511a5838206e4b1dbc6746859332a730b714a))
* **ai:** earlier Gustav turns name an app as the catalog does today ([#3562](https://github.com/k2b-dev/cloud/issues/3562)) ([b3bb66c](https://github.com/k2b-dev/cloud/commit/b3bb66cbda9cd6eabd6ff53b0441d454a675d4fe))
* **assistant:** accept ZIP file attachments ([#3456](https://github.com/k2b-dev/cloud/issues/3456)) ([fbe6915](https://github.com/k2b-dev/cloud/commit/fbe691515011db73117bc17f7b02e8dc60570015))
* **assistant:** To the newest message stands clear of Waiting for you, and Gustav's thinking words change again ([#3543](https://github.com/k2b-dev/cloud/issues/3543)) ([3526194](https://github.com/k2b-dev/cloud/commit/352619436e7aa45039837fa30a0e396042cc3c3a))
* **assistant:** web reading checks addresses and refuses API redirects ([#3464](https://github.com/k2b-dev/cloud/issues/3464)) ([a5e9b4d](https://github.com/k2b-dev/cloud/commit/a5e9b4df1d4d1358f8d0aba2936674590824eb93))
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
* **ssr:** keep text typed before an island renders, so the first chat message is sent; name untitled chats in the caller's language ([#3544](https://github.com/k2b-dev/cloud/issues/3544)) ([38ec07f](https://github.com/k2b-dev/cloud/commit/38ec07f502642dbc42d973a2deb434789bb4cb02))
* **test:** the shared-workstation test waits for the warning's focus instead of reading it once ([#3579](https://github.com/k2b-dev/cloud/issues/3579)) ([f86d593](https://github.com/k2b-dev/cloud/commit/f86d5938b85f63a3cdd974b45422cd0402d9c75b)), closes [#3577](https://github.com/k2b-dev/cloud/issues/3577)


### Performance Improvements

* **ui:** the people list, rich select and phone help load their sheet only on phones ([#3551](https://github.com/k2b-dev/cloud/issues/3551)) ([d95523e](https://github.com/k2b-dev/cloud/commit/d95523e1783085b4e0762b5d504a51a685e2b595))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ssr bumped from 0.21.3 to 0.22.0
    * @k2b/ui bumped from 0.59.0 to 0.60.0
    * @k2b/editor bumped from 0.11.6 to 0.12.0

## [0.72.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.71.0...npm-cloud-v0.72.0) (2026-11-15)


### Features

* **assistant:** Gustav shows how full its context is and keeps fixed blue out ([#3374](https://github.com/k2b-dev/cloud/issues/3374)) ([cd62e14](https://github.com/k2b-dev/cloud/commit/cd62e144f9cc1f5e8cc4f7726d3033c874bc9c07))
* **assistant:** things of a chat open as tabs beside it, remembered per chat, and web pages open as a reading view ([#3389](https://github.com/k2b-dev/cloud/issues/3389)) ([402edce](https://github.com/k2b-dev/cloud/commit/402edce8b928509ed4d7a57a450bd6415e780c0a))
* **assistant:** Waiting for you is one calm row with kinds and a full list, and the task plan follows Gustav's work ([#3378](https://github.com/k2b-dev/cloud/issues/3378)) ([9652e30](https://github.com/k2b-dev/cloud/commit/9652e30416ba28f1e7cd4e7a6147796a9cdac96d))
* **cloud:** a finished app Query says in Gustav's step list what it did ([#3420](https://github.com/k2b-dev/cloud/issues/3420)) ([45f389b](https://github.com/k2b-dev/cloud/commit/45f389b728e0b153153d994fc4148722fb5a32f2))
* **cloud:** a stopped answer says so calmly with Answer again, errors say what stays, and Gustav reads in one 764 px column ([#3383](https://github.com/k2b-dev/cloud/issues/3383)) ([0d5ce02](https://github.com/k2b-dev/cloud/commit/0d5ce0217891bda463155a6287ef3b94c808a35e))
* **cloud:** apps can take the AI colour as primary ([#2818](https://github.com/k2b-dev/cloud/issues/2818)) ([3eba73b](https://github.com/k2b-dev/cloud/commit/3eba73b87cda508860890b7beec4b70aea994064))
* **cloud:** Gustav cites its sources with numbered chips and lists them under the answer ([#3359](https://github.com/k2b-dev/cloud/issues/3359)) ([fe8a475](https://github.com/k2b-dev/cloud/commit/fe8a475ad6e212ce322f7d9e9057dcb346d31678))
* **cloud:** Gustav's work line says what it did with app tiles and opens its steps in words ([#3371](https://github.com/k2b-dev/cloud/issues/3371)) ([b79088e](https://github.com/k2b-dev/cloud/commit/b79088ee8cf8a9c5207a71d3bb3bce27b5b5b69f))
* **cloud:** text between steps stays at its step as a note that opens in place ([#3384](https://github.com/k2b-dev/cloud/issues/3384)) ([ac8ee21](https://github.com/k2b-dev/cloud/commit/ac8ee21add1645edbc1974d5e8eb0eec2252be47))
* **ui:** a chat message shows its images as previews and its files as tiles with name and size ([#3388](https://github.com/k2b-dev/cloud/issues/3388)) ([f354d81](https://github.com/k2b-dev/cloud/commit/f354d81ce40fc9743fc73a17c8fee978b42d83f9))
* **ui:** one thin scrollbar without a track everywhere, without layout shift ([#3335](https://github.com/k2b-dev/cloud/issues/3335)) ([978d464](https://github.com/k2b-dev/cloud/commit/978d4647375fd575e714a2f0c1633decabc95cf4))
* **ui:** sheets with a handle move by transform, and apps use the approved toast and sheet variants ([#3360](https://github.com/k2b-dev/cloud/issues/3360)) ([70a7f4c](https://github.com/k2b-dev/cloud/commit/70a7f4ce7cdf793cd4307b7db9dd6b7b75572dee))


### Bug Fixes

* **assistant:** Gustav's composer rests on load, shows the suggestion mark small below and names a missing model legibly ([#3430](https://github.com/k2b-dev/cloud/issues/3430)) ([eb8fc06](https://github.com/k2b-dev/cloud/commit/eb8fc0624acd30e694e3f45088b1be67c77d99c7))
* **cloud:** Gustav's citations, work line, Waiting for you row and image hint match the v12 tour ([#3431](https://github.com/k2b-dev/cloud/issues/3431)) ([ce93db8](https://github.com/k2b-dev/cloud/commit/ce93db88abcbc7f08c87a1a3c2fd9790d92ceeb9))
* **cloud:** keep link retention checks stable across hourly ticks ([#3376](https://github.com/k2b-dev/cloud/issues/3376)) ([ed661db](https://github.com/k2b-dev/cloud/commit/ed661dba192d3f6074f4f1c0781fc955af4f670e)), closes [#3375](https://github.com/k2b-dev/cloud/issues/3375)
* **cloud:** keep live reconnects open while access checks catch up ([#3354](https://github.com/k2b-dev/cloud/issues/3354)) ([1adbe28](https://github.com/k2b-dev/cloud/commit/1adbe2807e1445dc8873bdde7c133a1fc6841f47)), closes [#3300](https://github.com/k2b-dev/cloud/issues/3300) [#3353](https://github.com/k2b-dev/cloud/issues/3353)
* **cloud:** preserve Unicode patterns in schema roundtrips ([#3445](https://github.com/k2b-dev/cloud/issues/3445)) ([f552627](https://github.com/k2b-dev/cloud/commit/f55262773cd183628c816318b29fd3796bbea819)), closes [#3426](https://github.com/k2b-dev/cloud/issues/3426)
* **cloud:** the AI chat shows text between steps in three lines and leaves no empty space when a status is replaced ([#3344](https://github.com/k2b-dev/cloud/issues/3344)) ([0350973](https://github.com/k2b-dev/cloud/commit/0350973d7fc4fb4feb9fa9871e5a0b3821ebccdc))
* **ui:** a ScrollArea keeps its width in Safari when it starts to scroll ([#3398](https://github.com/k2b-dev/cloud/issues/3398)) ([a5b2281](https://github.com/k2b-dev/cloud/commit/a5b22813199160fc04aceb8a0f06ebefaf917a2a))
* **ui:** a toast's single message reads calmly instead of bold ([#3347](https://github.com/k2b-dev/cloud/issues/3347)) ([fc48720](https://github.com/k2b-dev/cloud/commit/fc48720f8ef026d0555894ce2eebf1102d3ddfaa))
* **ui:** an image attachment without its preview shows its sign in quiet ink ([#3416](https://github.com/k2b-dev/cloud/issues/3416)) ([49b2672](https://github.com/k2b-dev/cloud/commit/49b2672ca75d3fb342821730a318a43538bf4c8a))
* **ui:** collapsible section headings and text actions hover in a darker blue without a fill ([#3334](https://github.com/k2b-dev/cloud/issues/3334)) ([85d65c9](https://github.com/k2b-dev/cloud/commit/85d65c93f1f1ab6141a2c3018e413470bea880ff))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ssr bumped from 0.21.2 to 0.21.3
    * @k2b/ui bumped from 0.58.0 to 0.59.0
    * @k2b/editor bumped from 0.11.5 to 0.11.6

## [0.71.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.70.0...npm-cloud-v0.71.0) (2026-11-14)


### Features

* **mail:** warn before sending a message without a subject ([#3296](https://github.com/k2b-dev/cloud/issues/3296)) ([9d04e85](https://github.com/k2b-dev/cloud/commit/9d04e8536652f4984de538a46f6482d5751d9987))


### Bug Fixes

* **cloud:** late shared-text publishes no longer change another document's room state ([#3298](https://github.com/k2b-dev/cloud/issues/3298)) ([a68d610](https://github.com/k2b-dev/cloud/commit/a68d6103cac3deae64e094cda97fee9f0cc2190c))
* **mail:** expand shared draft lifecycle capacity and warn before exhaustion ([#3295](https://github.com/k2b-dev/cloud/issues/3295)) ([e36d304](https://github.com/k2b-dev/cloud/commit/e36d3042f0848a3f1a1dec5e356dac94d5132e65))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.57.1 to 0.58.0
    * @k2b/editor bumped from 0.11.4 to 0.11.5

## [0.70.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.69.0...npm-cloud-v0.70.0) (2026-11-13)


### Features

* **cloud:** opt AI conversation streams into event-driven access checks ([#3280](https://github.com/k2b-dev/cloud/issues/3280)) ([77235a8](https://github.com/k2b-dev/cloud/commit/77235a8f14db8bd70c7e9d909daa40574e05abd2))
* **cloud:** opt covered live channels into event-driven access checks ([#3279](https://github.com/k2b-dev/cloud/issues/3279)) ([4d52065](https://github.com/k2b-dev/cloud/commit/4d52065eb81151fe27127fd5963edc951c608f1f))


### Bug Fixes

* **cloud:** locked accounts no longer receive notifications or queued mail and no longer count as readers ([4d52065](https://github.com/k2b-dev/cloud/commit/4d52065eb81151fe27127fd5963edc951c608f1f))
* **cloud:** the FreeIPA sync matches accounts by their directory identity instead of their e-mail address ([4d52065](https://github.com/k2b-dev/cloud/commit/4d52065eb81151fe27127fd5963edc951c608f1f))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.57.0 to 0.57.1
    * @k2b/editor bumped from 0.11.3 to 0.11.4

## [0.69.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.68.0...npm-cloud-v0.69.0) (2026-11-13)


### Features

* **cloud:** shared text rooms for collaborative documents ([#3235](https://github.com/k2b-dev/cloud/issues/3235)) ([f2fea74](https://github.com/k2b-dev/cloud/commit/f2fea7422198e6f622304df6dd239214ca2147ed))
* **mail:** collaborative drafts on the shared text room with zero SQL per edit ([#3258](https://github.com/k2b-dev/cloud/issues/3258)) ([ca45d88](https://github.com/k2b-dev/cloud/commit/ca45d883ef89790a79da1a0d63b36bca98ddfcf7))


### Bug Fixes

* **cloud:** session end reaches open live connections on every path ([#3273](https://github.com/k2b-dev/cloud/issues/3273)) ([7f2afa9](https://github.com/k2b-dev/cloud/commit/7f2afa940c989b19f881c36aaec5dae2ae8306ed))

## [0.68.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.67.0...npm-cloud-v0.68.0) (2026-11-13)


### Features

* **cloud:** the app bar matches the sidebar and shows each app in its colour ([#3211](https://github.com/k2b-dev/cloud/issues/3211)) ([254f50f](https://github.com/k2b-dev/cloud/commit/254f50f966f582b6eb053775c63fbf042c87883c))


### Bug Fixes

* **cloud:** opening or loading a Cloud page lifts the privacy screen ([#3222](https://github.com/k2b-dev/cloud/issues/3222)) ([7429ccd](https://github.com/k2b-dev/cloud/commit/7429ccda995510012be44910fa3c62accba5f2d7))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.56.0 to 0.57.0
    * @k2b/editor bumped from 0.11.2 to 0.11.3

## [0.67.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.66.0...npm-cloud-v0.67.0) (2026-11-12)


### Features

* **cloud:** the platform SQL pool size is configurable and URL pool options no longer reach Postgres ([#3148](https://github.com/k2b-dev/cloud/issues/3148)) ([b4ae997](https://github.com/k2b-dev/cloud/commit/b4ae997ff0e9fa6ea078fb95fcbccc32ed5a06c2))
* **files:** a selection pill offers what fits, and PDFs merge in place ([#3158](https://github.com/k2b-dev/cloud/issues/3158)) ([f8a16ad](https://github.com/k2b-dev/cloud/commit/f8a16adc0a4658b54af8ceea355ecd61ebbfe54b))
* **files:** every file shows its preview in the list, grid and details ([#3155](https://github.com/k2b-dev/cloud/issues/3155)) ([b215752](https://github.com/k2b-dev/cloud/commit/b215752455b8b40ae43d547e92ba824a05e1ac0e))


### Bug Fixes

* **assistant:** a new chat keeps its open command list while its draft is saved ([#3163](https://github.com/k2b-dev/cloud/issues/3163)) ([6edb27b](https://github.com/k2b-dev/cloud/commit/6edb27bd4498954dd01d9ff29bb73b18df53157b)), closes [#2233](https://github.com/k2b-dev/cloud/issues/2233)
* **build:** budget installable icon rendering by CPU work ([#3190](https://github.com/k2b-dev/cloud/issues/3190)) ([622c9ca](https://github.com/k2b-dev/cloud/commit/622c9ca9f6e5b8031e13c68ae8fd40feb8965134)), closes [#3184](https://github.com/k2b-dev/cloud/issues/3184)
* **cloud:** an account that FreeIPA locks can no longer sign in or use its sessions, API keys or tokens until FreeIPA unlocks it ([b6291dd](https://github.com/k2b-dev/cloud/commit/b6291dd95091a65b5b22d2075ec13721d59cfdca))
* **cloud:** restore FreeIPA sign-in after unlocking ([#3219](https://github.com/k2b-dev/cloud/issues/3219)) ([ede688d](https://github.com/k2b-dev/cloud/commit/ede688d77eff1dbf4a477120c6a8912f28111e5e))
* **cloud:** SSH key changes need a confirmed browser sign-in, and API keys can no longer extend the account ([b6291dd](https://github.com/k2b-dev/cloud/commit/b6291dd95091a65b5b22d2075ec13721d59cfdca))
* **cloud:** the privacy screen covers the whole screen, app bar included ([#3188](https://github.com/k2b-dev/cloud/issues/3188)) ([dff2cc9](https://github.com/k2b-dev/cloud/commit/dff2cc9fc0d17cbe01afcf9d36e00f059b92ef57))
* **core:** GeoIP upload status reads the stored size and description again ([#3169](https://github.com/k2b-dev/cloud/issues/3169)) ([b95a6db](https://github.com/k2b-dev/cloud/commit/b95a6dbb7733e50ffcd507d3ab6a4ad732765240))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ssr bumped from 0.21.1 to 0.21.2
    * @k2b/ui bumped from 0.55.0 to 0.56.0
    * @k2b/editor bumped from 0.11.1 to 0.11.2

## [0.66.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.65.0...npm-cloud-v0.66.0) (2026-11-11)


### Features

* **cloud:** a privacy screen blurs content after two idle minutes ([#3138](https://github.com/k2b-dev/cloud/issues/3138)) ([cedd5d5](https://github.com/k2b-dev/cloud/commit/cedd5d5c1f944e8f0dbeba56751b840f3fbaeb97))
* **cloud:** assistant maps carry a note, source and links per place ([#3142](https://github.com/k2b-dev/cloud/issues/3142)) ([84e3c48](https://github.com/k2b-dev/cloud/commit/84e3c481533b5c8a7a5f6147749c26f502b6ef60))
* **cloud:** chat maps open in the map dialog with their route tools ([#3145](https://github.com/k2b-dev/cloud/issues/3145)) ([6c8348e](https://github.com/k2b-dev/cloud/commit/6c8348e36dda3bf32a777100ab57a0b6c5e1ca00))
* **cloud:** the file chooser remembers where you were, previews files, and searches subfolders ([#3131](https://github.com/k2b-dev/cloud/issues/3131)) ([217df5b](https://github.com/k2b-dev/cloud/commit/217df5bfacf0f6005396e9635d0ad2e652d267cb))
* **core:** a shared workstation signs people out after they stop working ([#3133](https://github.com/k2b-dev/cloud/issues/3133)) ([84c4994](https://github.com/k2b-dev/cloud/commit/84c49943bbb74efce2a0be072f1ee930903afd49))
* **ui:** a map opens as a small map app in a dialog ([#3139](https://github.com/k2b-dev/cloud/issues/3139)) ([86c351e](https://github.com/k2b-dev/cloud/commit/86c351ee337a0b7706d5d24f81e963ec046fa749))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.54.0 to 0.55.0
    * @k2b/editor bumped from 0.11.0 to 0.11.1

## [0.65.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.64.0...npm-cloud-v0.65.0) (2026-11-10)


### Features

* **cloud:** apps store files in additional buckets the admin connects ([#3126](https://github.com/k2b-dev/cloud/issues/3126)) ([cec2624](https://github.com/k2b-dev/cloud/commit/cec2624f4185823e59648ce1dcf7dbc56b285bea))
* **cloud:** the app bar editor saves each change in one ordered list ([#3073](https://github.com/k2b-dev/cloud/issues/3073)) ([487da82](https://github.com/k2b-dev/cloud/commit/487da823121c68c27e6bf1bf94d0b00f45938d85))
* **cloud:** the app bar shows names beside icons on wide screens ([#3061](https://github.com/k2b-dev/cloud/issues/3061)) ([24f518d](https://github.com/k2b-dev/cloud/commit/24f518d1c21183416bd572f167f9ef8d7b9ea9e9))
* **mail:** shared drafts keep every edit until a snapshot covers it ([#3008](https://github.com/k2b-dev/cloud/issues/3008)) ([a26d37a](https://github.com/k2b-dev/cloud/commit/a26d37aa3afd1eb893fabc1f1204c47dae10a8d3))
* **ui:** balance flows carry each month's closing into the next ([#2824](https://github.com/k2b-dev/cloud/issues/2824)) ([3b4452e](https://github.com/k2b-dev/cloud/commit/3b4452e2551f40a8ea1705e76838cbde446c5b14))
* **ui:** notice cards carry an icon and a call to action ([#3115](https://github.com/k2b-dev/cloud/issues/3115)) ([d3c60bd](https://github.com/k2b-dev/cloud/commit/d3c60bde3dfeafa249785019b733ab95f39652b3))
* **ui:** settings and admin pages stay flat; only charts, dashboard frames, and key figures lift ([#3034](https://github.com/k2b-dev/cloud/issues/3034)) ([dfa954d](https://github.com/k2b-dev/cloud/commit/dfa954d8ae2d7c81f1537a7d132a6d133e09b6f0))
* **ui:** the workspace head shows no separate title row while the sidebar is an overlay ([#3119](https://github.com/k2b-dev/cloud/issues/3119)) ([b1600b7](https://github.com/k2b-dev/cloud/commit/b1600b7be9e5109f951e511bd4b64cea1615faa8))


### Bug Fixes

* **ai:** reasoning models use their reported output limit when no context window is known ([#3107](https://github.com/k2b-dev/cloud/issues/3107)) ([ede53d5](https://github.com/k2b-dev/cloud/commit/ede53d55821f66904e8a228aacceb457fc9dc228))
* **cloud:** pinned items open the app launcher as ordinary first tiles ([#3059](https://github.com/k2b-dev/cloud/issues/3059)) ([ef23139](https://github.com/k2b-dev/cloud/commit/ef231399dc8aced6e0d13c70c514dbc47ad726aa))
* **cloud:** shared editing reconnects when the server is busy instead of stopping with "Connection closed" ([#3044](https://github.com/k2b-dev/cloud/issues/3044)) ([ea9192d](https://github.com/k2b-dev/cloud/commit/ea9192d14ee33d2f2b36c30aa9e774bd4ded521e))
* **mail:** drafts retain every edit through closing and reconnects ([#3081](https://github.com/k2b-dev/cloud/issues/3081)) ([70d4c4f](https://github.com/k2b-dev/cloud/commit/70d4c4f05ddc8215e784ab9245743d5352704cf5))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.53.0 to 0.54.0
    * @k2b/editor bumped from 0.10.0 to 0.11.0

## [0.64.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.63.0...npm-cloud-v0.64.0) (2026-11-09)


### Features

* **cloud:** moving the search shows a dashed drop place and a release chip ([#2977](https://github.com/k2b-dev/cloud/issues/2977)) ([63754a8](https://github.com/k2b-dev/cloud/commit/63754a8ca35e9d28a82e5ec1db40af4092890699))
* **cloud:** support topic backpressure with Sync 7.1 ([#2996](https://github.com/k2b-dev/cloud/issues/2996)) ([9e7d26c](https://github.com/k2b-dev/cloud/commit/9e7d26cc26d21a6db311bde36a32d62b3d5c0a28))
* **cloud:** tables in chat answers take the framed view-table look ([#2984](https://github.com/k2b-dev/cloud/issues/2984)) ([42d52b8](https://github.com/k2b-dev/cloud/commit/42d52b841c5495f456813828036be44d9dca8a79))
* **cloud:** the search preview is a flat column, not a grey box ([#2992](https://github.com/k2b-dev/cloud/issues/2992)) ([6f6ab4c](https://github.com/k2b-dev/cloud/commit/6f6ab4c6a7ff8388775d639f8a29685d6f1292c2))
* **cloud:** the signed-out header shows help, language, appearance, and sign-in at every width ([#2929](https://github.com/k2b-dev/cloud/issues/2929)) ([df06c4a](https://github.com/k2b-dev/cloud/commit/df06c4a299f91ea332dcc4f75d2b1167da3019e8))
* **ui:** dot matrix bars for nested counts ([#2743](https://github.com/k2b-dev/cloud/issues/2743)) ([4afc36a](https://github.com/k2b-dev/cloud/commit/4afc36aed51747b16f6f472057dd83282255bd70))
* **ui:** lines show forecasts, thresholds and today ([#2776](https://github.com/k2b-dev/cloud/issues/2776)) ([0a1b8c1](https://github.com/k2b-dev/cloud/commit/0a1b8c16df200c220abc88f6dda35a65b3b7e3b3))
* **ui:** one Section for every topic, with Field rows, named tones, and a restricted marker ([#2962](https://github.com/k2b-dev/cloud/issues/2962)) ([1444360](https://github.com/k2b-dev/cloud/commit/1444360ab4f46cbc933f32943db566f581ccaf87))
* **ui:** sankey charts ([#2772](https://github.com/k2b-dev/cloud/issues/2772)) ([088d8d7](https://github.com/k2b-dev/cloud/commit/088d8d72bfb61c0fe8c29142055964d51c1820fe))
* **ui:** shadows follow one layer model in every app ([#2973](https://github.com/k2b-dev/cloud/issues/2973)) ([c32ab68](https://github.com/k2b-dev/cloud/commit/c32ab6810b6414a02be40fb651ad968ee0d78997))
* **ui:** the feat/code sign joins the icon set as ti-feat-code ([#2943](https://github.com/k2b-dev/cloud/issues/2943)) ([3d3aacc](https://github.com/k2b-dev/cloud/commit/3d3aaccce857091e3f18d0677230aa96b629acde))


### Bug Fixes

* **ai:** budget reasoning output and explain truncated answers ([#2970](https://github.com/k2b-dev/cloud/issues/2970)) ([56ccaff](https://github.com/k2b-dev/cloud/commit/56ccaff6d28a930310ee86d816222c10138c745f)), closes [#2968](https://github.com/k2b-dev/cloud/issues/2968)
* **ai:** older services keep reading the AI catalog after 0.71 ([#3032](https://github.com/k2b-dev/cloud/issues/3032)) ([6a481f1](https://github.com/k2b-dev/cloud/commit/6a481f16da9c3ffdda0fa0d882cd5b5f23309063))
* **ui:** bar rows draw negative values again ([#2964](https://github.com/k2b-dev/cloud/issues/2964)) ([db822b5](https://github.com/k2b-dev/cloud/commit/db822b54bcc7ed94a5cbad4e859ebdbdf5c694c3))
* **ui:** browser tests that measure around a hover use hoverInPlace ([#3020](https://github.com/k2b-dev/cloud/issues/3020)) ([7b5cf3c](https://github.com/k2b-dev/cloud/commit/7b5cf3ce897e2ffbedbfc5320475bb7fb2af2308))
* **ui:** calendar heatmaps fill their panel ([#2794](https://github.com/k2b-dev/cloud/issues/2794)) ([757cf86](https://github.com/k2b-dev/cloud/commit/757cf86ea07a1cd4022f5a9b7be32ee4cfbab3ae))
* **ui:** fit distribution labels and make remainders explicit ([#2784](https://github.com/k2b-dev/cloud/issues/2784)) ([7f2b4b2](https://github.com/k2b-dev/cloud/commit/7f2b4b2f033533df57d871c53d36ff1200ee04ee))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.52.0 to 0.53.0
    * @k2b/editor bumped from 0.9.0 to 0.10.0

## [0.63.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.62.0...npm-cloud-v0.63.0) (2026-11-08)


### Features

* **assistant:** the chart tool describes every chart kind with an example ([#2916](https://github.com/k2b-dev/cloud/issues/2916)) ([c6953b8](https://github.com/k2b-dev/cloud/commit/c6953b83ca082a47a768a2fd0e938f910452bbf9))
* **ui:** funnels and ranked bar lists ([#2736](https://github.com/k2b-dev/cloud/issues/2736)) ([b2875ae](https://github.com/k2b-dev/cloud/commit/b2875ae2d34782a6bd013d598133570ef1457600))
* **ui:** named bubbles with averages and radar charts ([#2779](https://github.com/k2b-dev/cloud/issues/2779)) ([334f441](https://github.com/k2b-dev/cloud/commit/334f4417ca4be015c9650b26a723f2c43ce15e90))
* **ui:** treemaps and pareto charts ([#2777](https://github.com/k2b-dev/cloud/issues/2777)) ([6fefdbf](https://github.com/k2b-dev/cloud/commit/6fefdbf3f5f428d2f6aebc1464ff7190b127e1f4))


### Bug Fixes

* **cloud:** description panels sort and search tables by what they show, keep table heights, money tones and a named empty figure ([#2896](https://github.com/k2b-dev/cloud/issues/2896)) ([7b81f1c](https://github.com/k2b-dev/cloud/commit/7b81f1c347459a6335ac7aae9bfd5f5c16fecf43))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ssr bumped from 0.21.0 to 0.21.1
    * @k2b/ui bumped from 0.51.0 to 0.52.0
    * @k2b/editor bumped from 0.8.0 to 0.9.0

## [0.62.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.61.0...npm-cloud-v0.62.0) (2026-11-08)


### ⚠ BREAKING CHANGES

* **tools:** Cloud no longer serves speedtest transfer data, JavaScript or Python measurement scripts. Download the shared Node/Bun CLI from the standalone speedtest server; see its operator guide.

### Features

* **automation:** export Mail rules and routine definitions ([#2816](https://github.com/k2b-dev/cloud/issues/2816)) ([d64f84d](https://github.com/k2b-dev/cloud/commit/d64f84d67ba7efb6fd220af5e83dbe6dac64ceeb))
* **cloud:** Assistant suggests the next message when it helps ([#2796](https://github.com/k2b-dev/cloud/issues/2796)) ([8c09060](https://github.com/k2b-dev/cloud/commit/8c0906044b7a3f55aa4a1fde4bb6aa101084101f))
* **cloud:** Chat and Notebooks share one chart description owned by @k2b/ui ([#2778](https://github.com/k2b-dev/cloud/issues/2778)) ([05299cb](https://github.com/k2b-dev/cloud/commit/05299cb9d7451df2c91e712407614a267435b589))
* **cloud:** the model trigger shows its level ([#2837](https://github.com/k2b-dev/cloud/issues/2837)) ([b11c3f6](https://github.com/k2b-dev/cloud/commit/b11c3f6c41167bb788bfb6b93a3a7ad86db100a4))
* **pulse:** SQL dashboards share portable chart descriptions ([#2781](https://github.com/k2b-dev/cloud/issues/2781)) ([0733391](https://github.com/k2b-dev/cloud/commit/07333918ae621a81bc7f0be787cf6bc07e6291cd))
* **tools:** add bounded PDF page operations ([#2881](https://github.com/k2b-dev/cloud/issues/2881)) ([17879ae](https://github.com/k2b-dev/cloud/commit/17879aebbf8ea817974b3aeda39021d0ef834791))
* **tools:** move speedtests to the shared standalone engine ([#2834](https://github.com/k2b-dev/cloud/issues/2834)) ([fc5b1e2](https://github.com/k2b-dev/cloud/commit/fc5b1e2836f75da65477e6a4ca3f400288271274))
* **ui:** dashboard panels as one shared component family ([#2813](https://github.com/k2b-dev/cloud/issues/2813)) ([1f0f47a](https://github.com/k2b-dev/cloud/commit/1f0f47a07a4639470a107873f2a93c99a09ea00b))
* **ui:** one glass surface for layers over pictures and maps ([#2870](https://github.com/k2b-dev/cloud/issues/2870)) ([d31c85d](https://github.com/k2b-dev/cloud/commit/d31c85d542b4aa25f48545ece445f802af672a13))
* **ui:** stacked, grouped, compared and horizontal bars ([#2729](https://github.com/k2b-dev/cloud/issues/2729)) ([cbfea20](https://github.com/k2b-dev/cloud/commit/cbfea2061617aa5f24bef50aefd01f41d7d316e3))
* **ui:** waterfall charts ([#2758](https://github.com/k2b-dev/cloud/issues/2758)) ([3b05ef2](https://github.com/k2b-dev/cloud/commit/3b05ef22952c7cb3b883f1d688ada671344db2c2))


### Bug Fixes

* **cloud:** background runs never use remembered approvals ([#2858](https://github.com/k2b-dev/cloud/issues/2858)) ([d588867](https://github.com/k2b-dev/cloud/commit/d588867971ef011028470878734236644143f43e))
* **cloud:** Chat loads chart drawing on first use ([#2791](https://github.com/k2b-dev/cloud/issues/2791)) ([da1b8f5](https://github.com/k2b-dev/cloud/commit/da1b8f5b7e1c1cc6b408e0650a37dc6c82d979ee))
* **cloud:** localize chart points and keep schema assertions internal ([#2783](https://github.com/k2b-dev/cloud/issues/2783)) ([b2e4a1a](https://github.com/k2b-dev/cloud/commit/b2e4a1a6a396b733dbb5778abecf210febf54228))
* **filesv2:** append entries with quiet load-more actions ([#2829](https://github.com/k2b-dev/cloud/issues/2829)) ([851797f](https://github.com/k2b-dev/cloud/commit/851797f888b8492813d4c84493c6df8dd903740c))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.50.0 to 0.51.0
    * @k2b/editor bumped from 0.7.0 to 0.8.0

## [0.61.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.60.0...npm-cloud-v0.61.0) (2026-11-07)


### Features

* **access:** resolve batch permissions in the caller transaction ([#2742](https://github.com/k2b-dev/cloud/issues/2742)) ([7da2090](https://github.com/k2b-dev/cloud/commit/7da20908c0394daad5222afc0a352c1b26332c56))
* **cloud:** publish help and skills only when content changes ([#2475](https://github.com/k2b-dev/cloud/issues/2475)) ([ba07d4a](https://github.com/k2b-dev/cloud/commit/ba07d4a80c5815ef7e61a2ebe6d0e0d85d124fed))
* **events:** deliver resource events to mandate-bound workloads ([#2728](https://github.com/k2b-dev/cloud/issues/2728)) ([f9afc45](https://github.com/k2b-dev/cloud/commit/f9afc454b17761fd609e8534d50f74cd324bd2ab)), closes [#2725](https://github.com/k2b-dev/cloud/issues/2725)
* **events:** install the platform outbox in app test databases ([#2741](https://github.com/k2b-dev/cloud/issues/2741)) ([40f9f26](https://github.com/k2b-dev/cloud/commit/40f9f26102a67890a7db4d8d20d304802944b9e2))
* **ui:** AI surfaces use plum instead of cyan ([#2727](https://github.com/k2b-dev/cloud/issues/2727)) ([d623e33](https://github.com/k2b-dev/cloud/commit/d623e3326f0768a50048a34acb3e2fb6a299b61d))
* **ui:** calendar heatmaps ([#2774](https://github.com/k2b-dev/cloud/issues/2774)) ([1687e8e](https://github.com/k2b-dev/cloud/commit/1687e8e343693ae14fc4735f41f5b8b1a4ce2e05))
* **ui:** charts draw with the @k2b/ui core instead of stdlib ([#2734](https://github.com/k2b-dev/cloud/issues/2734)) ([f40d118](https://github.com/k2b-dev/cloud/commit/f40d1181d95b98e368c93b367f4d5d137c03242e))
* **ui:** stacked and 100 % area charts ([#2763](https://github.com/k2b-dev/cloud/issues/2763)) ([2a1cb51](https://github.com/k2b-dev/cloud/commit/2a1cb5152262132dcb542ad475cb5239144097f2))
* **ui:** tables search, group and type their columns ([#2765](https://github.com/k2b-dev/cloud/issues/2765)) ([9028f93](https://github.com/k2b-dev/cloud/commit/9028f9304abf12e40601cf552ea5edeb72cba79a))


### Bug Fixes

* **cloud:** Chat loads its table tools on first use ([#2789](https://github.com/k2b-dev/cloud/issues/2789)) ([a986780](https://github.com/k2b-dev/cloud/commit/a9867802da6df41b53c35a3f3c1abe36a7ea9f45))
* **cloud:** Core opens its bundled location databases on a read-only root filesystem ([#2720](https://github.com/k2b-dev/cloud/issues/2720)) ([2806f45](https://github.com/k2b-dev/cloud/commit/2806f4545f2e923c920baa657b0cf70aa506894f))
* **cloud:** keep mixed color-mix() colors in standalone apps' compiled CSS ([#772](https://github.com/k2b-dev/cloud/issues/772)) ([5dffdf9](https://github.com/k2b-dev/cloud/commit/5dffdf91c598dd0fd24faadcc0155997f575ce93))
* **observability:** bound history reads and cancel abandoned queries ([#2428](https://github.com/k2b-dev/cloud/issues/2428)) ([e131766](https://github.com/k2b-dev/cloud/commit/e1317661865d689cc57ec297d28e1bcab9621cc0))
* **observability:** drain log and telemetry retention in bounded batches ([#2427](https://github.com/k2b-dev/cloud/issues/2427)) ([4af9b44](https://github.com/k2b-dev/cloud/commit/4af9b44c83743e25dfe5279947a33c41441e7f47))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.49.0 to 0.50.0
    * @k2b/editor bumped from 0.6.5 to 0.7.0

## [0.60.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.59.0...npm-cloud-v0.60.0) (2026-11-06)


### Features

* **cloud:** allow anonymous internal geo autocomplete with global limits ([#2693](https://github.com/k2b-dev/cloud/issues/2693)) ([1b79561](https://github.com/k2b-dev/cloud/commit/1b79561a0d0055dcc3944813e0e0f59b439a0bb8))
* **cloud:** the phone web shell opens the panel full height with a draggable handle and drops the bottom dock ([#2678](https://github.com/k2b-dev/cloud/issues/2678)) ([aa0aecc](https://github.com/k2b-dev/cloud/commit/aa0aecc68f4c1eb9ba5aca35fe5e689064c77906))


### Bug Fixes

* **accounts:** reactivate returning FreeIPA guests without changing file ownership ([#2689](https://github.com/k2b-dev/cloud/issues/2689)) ([09c19c5](https://github.com/k2b-dev/cloud/commit/09c19c5ea1c389f2bb03c78aee9decd4787ace5d))
* **cloud:** the access dialog marks you in every app and the public link warns and copies as in the mockup ([#2696](https://github.com/k2b-dev/cloud/issues/2696)) ([07b86b1](https://github.com/k2b-dev/cloud/commit/07b86b147996216b59a1edf676409e6025585f5e))
* **cloud:** the access dialog shows every state of the approved mockup and Remove is red ([#2681](https://github.com/k2b-dev/cloud/issues/2681)) ([9b92493](https://github.com/k2b-dev/cloud/commit/9b92493a958e8ca727d25a4e314b0b1a4b667f58))
* **ui:** detail pages drop the back row beside a sidebar that marks their ancestor ([#2710](https://github.com/k2b-dev/cloud/issues/2710)) ([3e34b52](https://github.com/k2b-dev/cloud/commit/3e34b524c7480df735a207f95cc1789797a7d641))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.48.0 to 0.49.0
    * @k2b/editor bumped from 0.6.4 to 0.6.5

## [0.59.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.58.0...npm-cloud-v0.59.0) (2026-11-05)


### Features

* **ai:** AI providers run on Nessi 1.1, and read-only Queries run in parallel ([#2600](https://github.com/k2b-dev/cloud/issues/2600)) ([4e178b4](https://github.com/k2b-dev/cloud/commit/4e178b46fd30735825e5e7ccc413462a04bf7fe0))
* **cloud:** apps decide with typed answers from a decision model ([#2611](https://github.com/k2b-dev/cloud/issues/2611)) ([b294bcb](https://github.com/k2b-dev/cloud/commit/b294bcbafbc12e01c5f25acd0eec8de48ed11980))
* **cloud:** Cloud app parts can keep a fixed place in the tab bar ([#2642](https://github.com/k2b-dev/cloud/issues/2642)) ([d056cfd](https://github.com/k2b-dev/cloud/commit/d056cfd02d4d4a42342f71c0a74a3076eba0788c))
* **cloud:** Cloud app parts get offline-safe questions, their own name when refused, and full-screen pages ([#2644](https://github.com/k2b-dev/cloud/issues/2644)) ([09d7971](https://github.com/k2b-dev/cloud/commit/09d7971bb6489fe854f110c7ca77bad43a03932e))
* **cloud:** each Cloud app part shows its app colour ([#2646](https://github.com/k2b-dev/cloud/issues/2646)) ([b4759d2](https://github.com/k2b-dev/cloud/commit/b4759d2eb3eece4a90043c74251766df81102d74))
* **cloud:** let staff send visits to registered app devices ([#2667](https://github.com/k2b-dev/cloud/issues/2667)) ([04fc702](https://github.com/k2b-dev/cloud/commit/04fc70271bf6370f451ccf2dee8ffadf6700c300))


### Bug Fixes

* **cloud:** allow app keys for resource principal reads ([#2676](https://github.com/k2b-dev/cloud/issues/2676)) ([dbf7a07](https://github.com/k2b-dev/cloud/commit/dbf7a079e516d1c287c92b19ca598c7d9e4a5e92)), closes [#2377](https://github.com/k2b-dev/cloud/issues/2377)
* **cloud:** shared UI shows one responsive variant next to any app stylesheet ([#2664](https://github.com/k2b-dev/cloud/issues/2664)) ([c11fd5b](https://github.com/k2b-dev/cloud/commit/c11fd5bcb4c4e0cf50f7f4aad8a8c89594f667d4))
* **cloud:** the access dialog keeps full level words and marks on a phone ([#2669](https://github.com/k2b-dev/cloud/issues/2669)) ([27e121a](https://github.com/k2b-dev/cloud/commit/27e121a7d24997f7748b8a62c5cd0709dac1d78f))


### Performance Improvements

* **cloud:** a browser loads KaTeX only for content with math ([#2651](https://github.com/k2b-dev/cloud/issues/2651)) ([6e906bb](https://github.com/k2b-dev/cloud/commit/6e906bb954872c58086655350f3084561cab634b))
* **cloud:** file providers load when a person chooses files ([#2640](https://github.com/k2b-dev/cloud/issues/2640)) ([61480b8](https://github.com/k2b-dev/cloud/commit/61480b86c7032fba33a1ac1a30fd0cd5b645edde))
* **cloud:** the icon font is versioned and kept on the device ([#2641](https://github.com/k2b-dev/cloud/issues/2641)) ([779de0a](https://github.com/k2b-dev/cloud/commit/779de0a9ceec05f2536c9ecf3382ab0eaef3dde4))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.47.0 to 0.48.0
    * @k2b/editor bumped from 0.6.3 to 0.6.4

## [0.58.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.57.0...npm-cloud-v0.58.0) (2026-11-05)


### ⚠ BREAKING CHANGES

* **cloud:** all signed-in people means people, not agents ([#2542](https://github.com/k2b-dev/cloud/issues/2542))

### Features

* **assistant:** editors open a Cloud chat with its recent history ([#2587](https://github.com/k2b-dev/cloud/issues/2587)) ([13bbe76](https://github.com/k2b-dev/cloud/commit/13bbe766157915e57d76488dde2ece0c1bc9d078))
* **cloud:** access settings sum up who has access, as in the approved mockup ([#2634](https://github.com/k2b-dev/cloud/issues/2634)) ([937460e](https://github.com/k2b-dev/cloud/commit/937460efabfb76ab4c06101b11e26dbd400b6305))
* **cloud:** AI providers can be marked as without data-protection commitment and stay out of every person-facing use ([#2571](https://github.com/k2b-dev/cloud/issues/2571)) ([5012943](https://github.com/k2b-dev/cloud/commit/50129433211ac88319c8ff5c12503c71cde0414b))
* **cloud:** all signed-in people means people, not agents ([#2542](https://github.com/k2b-dev/cloud/issues/2542)) ([d00e869](https://github.com/k2b-dev/cloud/commit/d00e86915b76e3e795e146b8a0e806e94929ddfe))
* **cloud:** the access dialog closes with its owner's signal ([#2556](https://github.com/k2b-dev/cloud/issues/2556)) ([3ed73d0](https://github.com/k2b-dev/cloud/commit/3ed73d089d1945d59b9f52d226cad59a0a38ec7d))
* **cloud:** the resource picker finds mails by sender and date and lists every match ([#2598](https://github.com/k2b-dev/cloud/issues/2598)) ([a507e08](https://github.com/k2b-dev/cloud/commit/a507e086bb484166390caf7dc30520ac970131d0))
* **grids:** base, app and admin access are edited in the shared access dialog ([#2569](https://github.com/k2b-dev/cloud/issues/2569)) ([c104fbf](https://github.com/k2b-dev/cloud/commit/c104fbf97340cc9dd44e5bfb5c280b19876b4fdb))
* **mail:** the conversation details follow the shared convention ([#2614](https://github.com/k2b-dev/cloud/issues/2614)) ([76ec6d3](https://github.com/k2b-dev/cloud/commit/76ec6d333e0b2e25141a71f8a1c226550a38bfb9))
* **pwa:** keep verified release assets on the device ([#2629](https://github.com/k2b-dev/cloud/issues/2629)) ([0dba927](https://github.com/k2b-dev/cloud/commit/0dba927d90111f7ec15e51c5158ebb788b37a75e))
* **ui:** detail sections carry link commands, loading states, and access rows ([#2603](https://github.com/k2b-dev/cloud/issues/2603)) ([f8e3586](https://github.com/k2b-dev/cloud/commit/f8e3586ddf48eb76a4bb664f51974fb3ab2f3fae))


### Bug Fixes

* **accounts:** automatic app keys no longer flood the key list and audit ([#2534](https://github.com/k2b-dev/cloud/issues/2534)) ([5633d69](https://github.com/k2b-dev/cloud/commit/5633d69cedee25eed3784682d11e20224fc5772c))
* **assistant:** an editor turn ends as it ended, also after a Stop, offline, or an expired sign-in ([#2550](https://github.com/k2b-dev/cloud/issues/2550)) ([ce1e995](https://github.com/k2b-dev/cloud/commit/ce1e995b106f735a1142295482b4e65d784c466e))
* **assistant:** local reads and attachments send the checked file, not a later one ([6bf790b](https://github.com/k2b-dev/cloud/commit/6bf790b7ba89ec97e6307865a40993fa43918e24))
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
* **deps:** AI tools keep provider credentials on their origin and enforce tool schemas ([#2586](https://github.com/k2b-dev/cloud/issues/2586)) ([187eb45](https://github.com/k2b-dev/cloud/commit/187eb457267abe66cfc6e80cd7cd8437b3af54b2))


### Performance Improvements

* **cloud:** unblock first paint with smaller CSS and deferred icons ([#2626](https://github.com/k2b-dev/cloud/issues/2626)) ([ec35e33](https://github.com/k2b-dev/cloud/commit/ec35e3312b08be904a07f5410c57481139df602f))
* **ui:** keep Cloud app counter islands small ([#2622](https://github.com/k2b-dev/cloud/issues/2622)) ([9709b1a](https://github.com/k2b-dev/cloud/commit/9709b1ac0fb657c712907364383acd3c191539df))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.46.0 to 0.47.0
    * @k2b/editor bumped from 0.6.2 to 0.6.3

## [0.57.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.56.0...npm-cloud-v0.57.0) (2026-11-03)


### Features

* **accounts:** pages, filters and actions change without a document load ([#2535](https://github.com/k2b-dev/cloud/issues/2535)) ([7753c4b](https://github.com/k2b-dev/cloud/commit/7753c4b15804139486bfd58a01bb6d28e8186283))
* **cloud:** app PWAs can register a shared device and hand it over without QR codes ([#2496](https://github.com/k2b-dev/cloud/issues/2496)) ([7f87e13](https://github.com/k2b-dev/cloud/commit/7f87e1362e3d3069fa7b1cfa6c5e32ed5d8713b1))
* **cloud:** new agent API keys act exactly as their agent ([#2533](https://github.com/k2b-dev/cloud/issues/2533)) ([b1d113b](https://github.com/k2b-dev/cloud/commit/b1d113b6c38ca3183117d4a519083e31769f09d5))
* **cloud:** one access dialog collects changes and shows what changes before saving ([#2543](https://github.com/k2b-dev/cloud/issues/2543)) ([f88a68d](https://github.com/k2b-dev/cloud/commit/f88a68dcab732a6cb640b2d4a4c568330cb87dce))
* **cloud:** the file chooser is a compact file dialog ([#2481](https://github.com/k2b-dev/cloud/issues/2481)) ([f771fd0](https://github.com/k2b-dev/cloud/commit/f771fd01eecfe54ac0e67931237e3274f4891fb7))
* **cloud:** the profile menu hides the sidebar and the panel button matches search and help ([#2486](https://github.com/k2b-dev/cloud/issues/2486)) ([ed36267](https://github.com/k2b-dev/cloud/commit/ed36267bc4862090cfb5321b67efecfd40bd47e8))
* **notebooks:** the detail panel shows who is here and who has access ([#2499](https://github.com/k2b-dev/cloud/issues/2499)) ([5c4b65e](https://github.com/k2b-dev/cloud/commit/5c4b65e1d40fc02fcf1e5fe9382a6963c9988522))


### Bug Fixes

* **accounts:** the requests badge counts instead of reading request rows ([#2532](https://github.com/k2b-dev/cloud/issues/2532)) ([afbc7a6](https://github.com/k2b-dev/cloud/commit/afbc7a6dd97e5e9b69f8be88dd50210c7c73dcdd))
* **cloud:** secret settings stay encrypted in the shared cache and short-lived sign-in links are stored by hash ([9ca76e8](https://github.com/k2b-dev/cloud/commit/9ca76e8145b4323f77d07041a1fc189299f816df))
* **grids:** avoid idle workflow polling and queue growth ([#2476](https://github.com/k2b-dev/cloud/issues/2476)) ([ee0ead8](https://github.com/k2b-dev/cloud/commit/ee0ead814e61a93de553552533cc8ed196956456))
* **ui:** the shell no longer restyles the whole page when a node changes ([#2495](https://github.com/k2b-dev/cloud/issues/2495)) ([6bb2c9c](https://github.com/k2b-dev/cloud/commit/6bb2c9c40a572ccdb3e567f2b3d4c654e38b70b6))


### Performance Improvements

* **cloud:** guard startup-only Postgres application names ([#2484](https://github.com/k2b-dev/cloud/issues/2484)) ([9ca76e8](https://github.com/k2b-dev/cloud/commit/9ca76e8145b4323f77d07041a1fc189299f816df))
* **cloud:** recover idle workflow workers every thirty seconds ([#2485](https://github.com/k2b-dev/cloud/issues/2485)) ([c327a3b](https://github.com/k2b-dev/cloud/commit/c327a3b2d88d514b0cb0fd2022942e60fb776409))
* **cloud:** search and widgets resolve the person once per request ([#2530](https://github.com/k2b-dev/cloud/issues/2530)) ([48f1e59](https://github.com/k2b-dev/cloud/commit/48f1e5952d92946c5dc5c286017b7f5616d122a8))
* **gateway:** persist app metadata only when it changes ([#2483](https://github.com/k2b-dev/cloud/issues/2483)) ([c0a6e4f](https://github.com/k2b-dev/cloud/commit/c0a6e4fe38f1d503b714a20249ac074a029a0c5a))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ssr bumped from 0.20.2 to 0.21.0
    * @k2b/ui bumped from 0.45.0 to 0.46.0
    * @k2b/editor bumped from 0.6.1 to 0.6.2

## [0.56.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.55.0...npm-cloud-v0.56.0) (2026-11-02)


### Features

* **cloud:** admin bar groups setup and operations and leads to People ([#2453](https://github.com/k2b-dev/cloud/issues/2453)) ([a1f2ea3](https://github.com/k2b-dev/cloud/commit/a1f2ea3e99b2b8c9ef39368c0900dabfd55952d8))
* **cloud:** retain background traces only for problems ([#2468](https://github.com/k2b-dev/cloud/issues/2468)) ([653500b](https://github.com/k2b-dev/cloud/commit/653500bba31a366058ec34ac5ec1620856796cce))
* **core:** admin settings put name, field and source in one row ([#2452](https://github.com/k2b-dev/cloud/issues/2452)) ([4dc2462](https://github.com/k2b-dev/cloud/commit/4dc246227e42f0e7ea97bb9db23715545afbd58a))
* **ui:** fields share one 2 px edge in every state ([#2458](https://github.com/k2b-dev/cloud/issues/2458)) ([534685c](https://github.com/k2b-dev/cloud/commit/534685cd33d221bc1dbae36890655283c8d1f78f))
* **ui:** tables show a grey head, row and column lines, and a selected row as a fill ([#2469](https://github.com/k2b-dev/cloud/issues/2469)) ([1f93886](https://github.com/k2b-dev/cloud/commit/1f93886348abb971c33ebcc3790f929face038a1))


### Bug Fixes

* **assistant:** a new chat no longer reports a draft conflict, and real conflicts show one localized notice ([#2450](https://github.com/k2b-dev/cloud/issues/2450)) ([f4a968f](https://github.com/k2b-dev/cloud/commit/f4a968f7ff8ae7b81ded36b9cab3f27421f908e4))


### Performance Improvements

* **cloud:** read registry and capabilities from observed views ([#2467](https://github.com/k2b-dev/cloud/issues/2467)) ([0515f6e](https://github.com/k2b-dev/cloud/commit/0515f6ea6b5d1363692c605a6097d69c704cae45))
* **cloud:** wake background delivery across instances ([#2466](https://github.com/k2b-dev/cloud/issues/2466)) ([f9798f3](https://github.com/k2b-dev/cloud/commit/f9798f3e8b502e24fe75286f5e2d93ab5a97294c))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.44.0 to 0.45.0
    * @k2b/editor bumped from 0.6.0 to 0.6.1

## [0.55.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.54.0...npm-cloud-v0.55.0) (2026-11-02)


### Features

* **platform:** run on Bun 1.4.4 and Alpine 3.24 so isolated test runs stop segfaulting ([f551aa6](https://github.com/k2b-dev/cloud/commit/f551aa683f43dbf51c709973292649c18e729292))


### Bug Fixes

* **cloud:** keep registry reads local and preserve app discovery ([#2446](https://github.com/k2b-dev/cloud/issues/2446)) ([2f61f5a](https://github.com/k2b-dev/cloud/commit/2f61f5a75efc1b4577ff6281f55e0d087e5a3dfa))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.43.0 to 0.44.0
    * @k2b/editor bumped from 0.5.1 to 0.6.0

## [0.54.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.53.0...npm-cloud-v0.54.0) (2026-11-02)


### Features

* **cloud:** omit successful idle background lifecycle spans ([#2436](https://github.com/k2b-dev/cloud/issues/2436)) ([edd815a](https://github.com/k2b-dev/cloud/commit/edd815a2315f86f24d29d085430bfbb7bf146c78))
* **geoip:** let applications look up a country from an IP address ([#2376](https://github.com/k2b-dev/cloud/issues/2376)) ([9030858](https://github.com/k2b-dev/cloud/commit/9030858f884cadd7bfa970dfc462523c9b5bd3c2))
* **pulse:** build dashboards from reviewed SQL panels ([#1718](https://github.com/k2b-dev/cloud/issues/1718)) ([60368f0](https://github.com/k2b-dev/cloud/commit/60368f01cd3d441eb4b1e60decbc98179c7a308b))


### Bug Fixes

* **cli:** admin settings tests print their result instead of saved ([#2397](https://github.com/k2b-dev/cloud/issues/2397)) ([2f9ea4a](https://github.com/k2b-dev/cloud/commit/2f9ea4ac3bc83cc9ce70ab6d7883168d989df3ee))
* **cloud:** one slow application no longer delays or breaks a page ([#2434](https://github.com/k2b-dev/cloud/issues/2434)) ([1fc908e](https://github.com/k2b-dev/cloud/commit/1fc908e0e3944c23545aa9e1f1bbc0c9098bdcc2))
* **core:** a fresh boot no longer deadlocks on browser-notification setup ([#2393](https://github.com/k2b-dev/cloud/issues/2393)) ([fc47d68](https://github.com/k2b-dev/cloud/commit/fc47d686cdd0715af2fc388577a683d4d32dd700))
* **identity:** full-access machine keys name their scopes and work ([#2396](https://github.com/k2b-dev/cloud/issues/2396)) ([07f13e5](https://github.com/k2b-dev/cloud/commit/07f13e5cef415002cd363715f5ee22db77b3447b))
* **settings:** include platform keys in the default admin catalog ([#2426](https://github.com/k2b-dev/cloud/issues/2426)) ([ef96b11](https://github.com/k2b-dev/cloud/commit/ef96b11b3c924546a544a6cf5d333d1cbfe88097))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.42.0 to 0.43.0
    * @k2b/editor bumped from 0.5.0 to 0.5.1

## [0.53.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.52.0...npm-cloud-v0.53.0) (2026-11-01)


### Features

* **cloud:** live dictation endpoint with per-person minute limits ([#2297](https://github.com/k2b-dev/cloud/issues/2297)) ([8ae7d18](https://github.com/k2b-dev/cloud/commit/8ae7d18489f2b00279c233ec68b044ac0e5c2408))


### Bug Fixes

* **cloud:** app PWAs can be created before platform start ([#2357](https://github.com/k2b-dev/cloud/issues/2357)) ([85bd224](https://github.com/k2b-dev/cloud/commit/85bd224470b35ebf61543f17d3a39b414d454160))
* **core:** a key generation WebKit refuses no longer blocks creating an app key ([#2354](https://github.com/k2b-dev/cloud/issues/2354)) ([f4e0184](https://github.com/k2b-dev/cloud/commit/f4e018467efa7fcd7163a7b0960c4354301b88aa))
* **mail:** the contact directory accepts every app the admin may use ([#2374](https://github.com/k2b-dev/cloud/issues/2374)) ([ae0225c](https://github.com/k2b-dev/cloud/commit/ae0225c6092a0c2fed9a9597f8616232f6c76d75))
* **test:** no unit shard runs into its time limit ([#2381](https://github.com/k2b-dev/cloud/issues/2381)) ([3ec64b1](https://github.com/k2b-dev/cloud/commit/3ec64b120f330318e8239bd625a8172ae391e99e))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.41.0 to 0.42.0
    * @k2b/editor bumped from 0.4.0 to 0.5.0

## [0.52.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.51.0...npm-cloud-v0.52.0) (2026-11-01)


### Features

* **cloud:** migrate deployments to app key files with checked upgrade steps ([#2268](https://github.com/k2b-dev/cloud/issues/2268)) ([52c1438](https://github.com/k2b-dev/cloud/commit/52c1438cc02a7746099d672631f513cf12b4ce42))
* **cloud:** require migration evidence before retiring app credentials ([#2266](https://github.com/k2b-dev/cloud/issues/2266)) ([b1ba1da](https://github.com/k2b-dev/cloud/commit/b1ba1dad5319622cecb6b6308446543328f30bc0))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.40.0 to 0.41.0
    * @k2b/editor bumped from 0.3.1 to 0.4.0

## [0.51.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.50.0...npm-cloud-v0.51.0) (2026-11-01)


### Features

* **assistant:** skills load their core tools and simple requests finish in fewer rounds ([#2275](https://github.com/k2b-dev/cloud/issues/2275)) ([f290d51](https://github.com/k2b-dev/cloud/commit/f290d519ab7cc8c1ce605bb8ca41b299bd8ce6f7))
* **cli:** administer Cloud with a normal admin login ([#2251](https://github.com/k2b-dev/cloud/issues/2251)) ([c79a019](https://github.com/k2b-dev/cloud/commit/c79a0197c606dabfdab4d12143a34b7d5a2d836b))
* **cloud:** apps use only the platform database and cache clients ([#2260](https://github.com/k2b-dev/cloud/issues/2260)) ([ff7901d](https://github.com/k2b-dev/cloud/commit/ff7901d741ded39c87c413f5b4d63898baa031b8))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.39.0 to 0.40.0
    * @k2b/editor bumped from 0.3.0 to 0.3.1

## [0.50.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.49.0...npm-cloud-v0.50.0) (2026-10-31)


### Features

* **core:** the Apps page says when Core refused an app's start and how to recover ([#2230](https://github.com/k2b-dev/cloud/issues/2230)) ([f9eef29](https://github.com/k2b-dev/cloud/commit/f9eef29a112d46569b833a9de580b5d052466075))


### Bug Fixes

* **notebooks:** show CLI edits live in open notes ([#2227](https://github.com/k2b-dev/cloud/issues/2227)) ([9ce093c](https://github.com/k2b-dev/cloud/commit/9ce093ced8e2d2d8f381ee71d85a7b167f410872))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.38.1 to 0.39.0
    * @k2b/editor bumped from 0.2.0 to 0.3.0

## [0.49.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.48.0...npm-cloud-v0.49.0) (2026-10-31)


### Features

* **capabilities:** call platform capabilities as the app ([#2214](https://github.com/k2b-dev/cloud/issues/2214)) ([de4a979](https://github.com/k2b-dev/cloud/commit/de4a979ca1125d1c314b00479f12fa3aef218b49)), closes [#2213](https://github.com/k2b-dev/cloud/issues/2213)
* **identity:** admins see why an app start was refused ([#2224](https://github.com/k2b-dev/cloud/issues/2224)) ([94e7df1](https://github.com/k2b-dev/cloud/commit/94e7df121f9672f40213bd6f32d94cfac833feb3))
* **identity:** apps sign background and OAuth calls with their key ([#2191](https://github.com/k2b-dev/cloud/issues/2191)) ([d0da761](https://github.com/k2b-dev/cloud/commit/d0da76197d3cb17ec0156547ac9abc60d8b203bc))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.38.0 to 0.38.1
    * @k2b/editor bumped from 0.1.1 to 0.2.0

## [0.48.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.47.0...npm-cloud-v0.48.0) (2026-10-31)


### Features

* **apps:** a shared App status contract with Gateway Ops as first provider ([#2196](https://github.com/k2b-dev/cloud/issues/2196)) ([1be3c7c](https://github.com/k2b-dev/cloud/commit/1be3c7cfd5d16dd3954f3a4ce0f998ce5eeb42df))
* **cloud:** apps create single-use links and derive their own signing keys ([#2195](https://github.com/k2b-dev/cloud/issues/2195)) ([6a059bf](https://github.com/k2b-dev/cloud/commit/6a059bf67b591fcf6ab29c13fe10bdc672ea07ca))
* **cloud:** apps fetch connections from Core with their key ([#2175](https://github.com/k2b-dev/cloud/issues/2175)) ([7ee2791](https://github.com/k2b-dev/cloud/commit/7ee2791f2ed31eeccd2d832abc94857199363bb3))
* **cloud:** apps serve a public site on domains an administrator assigns ([#2198](https://github.com/k2b-dev/cloud/issues/2198)) ([0a28d4e](https://github.com/k2b-dev/cloud/commit/0a28d4e8a00829bbdb8ceb7a37646335cec7116d))
* **cloud:** batch app administration facts ([#2192](https://github.com/k2b-dev/cloud/issues/2192)) ([a68c505](https://github.com/k2b-dev/cloud/commit/a68c505196115dd3d61c6c38bf1c0cfe71d5449a))
* **cloud:** read service connections from the startup snapshot ([#2173](https://github.com/k2b-dev/cloud/issues/2173)) ([d756671](https://github.com/k2b-dev/cloud/commit/d756671833b42b01f5c3b1fdaaa05c1cf1da945d))
* **core:** one Apps page in Administration ([#2197](https://github.com/k2b-dev/cloud/issues/2197)) ([97bfd2b](https://github.com/k2b-dev/cloud/commit/97bfd2be3e218edd6b53f9f73a860511a400d6bb))
* **gateway:** app domains reach the app's public site, and unknown hosts are rejected ([#2193](https://github.com/k2b-dev/cloud/issues/2193)) ([d675cf3](https://github.com/k2b-dev/cloud/commit/d675cf30fdbf060cf366f21c6534036ca71a3ed0))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.37.0 to 0.38.0
    * @k2b/editor bumped from 0.1.0 to 0.1.1

## [0.47.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.46.0...npm-cloud-v0.47.0) (2026-10-30)


### Features

* **chat:** Assistant and MCP take part in item discussions ([#2138](https://github.com/k2b-dev/cloud/issues/2138)) ([20d6804](https://github.com/k2b-dev/cloud/commit/20d6804bf3afab12ceb0599b09f22d8df8dd8601))
* **chat:** discussions come from any app that offers them ([#2119](https://github.com/k2b-dev/cloud/issues/2119)) ([f499372](https://github.com/k2b-dev/cloud/commit/f49937218dfce6cfa4a5d2b9d279160bb9a383e6))
* **chat:** discussions on items notify like other chats ([#2137](https://github.com/k2b-dev/cloud/issues/2137)) ([7dc3506](https://github.com/k2b-dev/cloud/commit/7dc35060f23ff276309b3a94af3fbdc497985b42))
* **cloud:** initialize native clients before loading applications ([#2172](https://github.com/k2b-dev/cloud/issues/2172)) ([bf2041c](https://github.com/k2b-dev/cloud/commit/bf2041c0330bd320c8ea45c90edc65c83a0e89f9))
* **cloud:** manage network lists and AI limits as admin settings ([#2174](https://github.com/k2b-dev/cloud/issues/2174)) ([70c27f5](https://github.com/k2b-dev/cloud/commit/70c27f50ab9d742269368c97125b47cd1f1d8be5))
* **cloud:** read secret environment values from *_FILE files ([#2128](https://github.com/k2b-dev/cloud/issues/2128)) ([6df1a66](https://github.com/k2b-dev/cloud/commit/6df1a6662660125306c7777183391184bba4c03f))
* **core:** register Ed25519 keys per app ([#2157](https://github.com/k2b-dev/cloud/issues/2157)) ([477ade7](https://github.com/k2b-dev/cloud/commit/477ade7132b1b70c3132935c301e6de605ffcb83))
* **discussions:** Spaces and Notebooks offer their items for discussions ([#2113](https://github.com/k2b-dev/cloud/issues/2113)) ([c3f7dca](https://github.com/k2b-dev/cloud/commit/c3f7dca2b751ed311de4565479aa11b9d4396734))
* **editor:** move formulas, charts and tables into @k2b/editor; @k2b/cloud keeps its exports ([#2146](https://github.com/k2b-dev/cloud/issues/2146)) ([85d5b6c](https://github.com/k2b-dev/cloud/commit/85d5b6cf35ef05a5bd36b2d0bb2310f659fcd058))
* **gateway-ops:** configure NATS diagnostics access in Administration ([#2161](https://github.com/k2b-dev/cloud/issues/2161)) ([ba718c2](https://github.com/k2b-dev/cloud/commit/ba718c29eb163b07158cba55d17b5f12a5dea68a))
* **identity:** Core provides app workload credentials automatically ([#2112](https://github.com/k2b-dev/cloud/issues/2112)) ([d907f48](https://github.com/k2b-dev/cloud/commit/d907f48882427f004e7f124edf16ee2b29a32935))


### Bug Fixes

* **gateway-ops:** ask for NATS diagnostics access again after the servers change ([#2177](https://github.com/k2b-dev/cloud/issues/2177)) ([ed2b731](https://github.com/k2b-dev/cloud/commit/ed2b731038c0cd8255d9aba7a8dcf6d324df2104))
* **ui:** a click on an option in RichSelect, Combobox or Cloud search lands even when the data is rebuilt during the press ([#2164](https://github.com/k2b-dev/cloud/issues/2164)) ([6f9fdc9](https://github.com/k2b-dev/cloud/commit/6f9fdc9d517334828ecde02499846ae45b5d33da))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ssr bumped from 0.20.1 to 0.20.2
    * @k2b/ui bumped from 0.36.0 to 0.37.0

## [0.46.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.45.0...npm-cloud-v0.46.0) (2026-10-30)


### Features

* **accounts:** grant machines separate group management rights ([#1843](https://github.com/k2b-dev/cloud/issues/1843)) ([63cbcdd](https://github.com/k2b-dev/cloud/commit/63cbcdde9fd6a00d60ed9191b830910e34cf8806))
* **chat:** notification settings and unread marks in Chat ([#2077](https://github.com/k2b-dev/cloud/issues/2077)) ([5a6aca9](https://github.com/k2b-dev/cloud/commit/5a6aca99752a1da767075e8facaeee56e7e7ef9a))
* **cloud:** resource types name their container and let apps check readers ([#2111](https://github.com/k2b-dev/cloud/issues/2111)) ([0e24a6b](https://github.com/k2b-dev/cloud/commit/0e24a6b2d6945975796491def162c1b119cf6367))
* **cloud:** save and edit maps across Assistant, Contacts and Notebooks ([#1848](https://github.com/k2b-dev/cloud/issues/1848)) ([0831cd2](https://github.com/k2b-dev/cloud/commit/0831cd22824819e86c06df16b37a34ccb5cf2616))


### Bug Fixes

* **admin:** resize the administration sidebar and columns like any app ([#2106](https://github.com/k2b-dev/cloud/issues/2106)) ([a1e434b](https://github.com/k2b-dev/cloud/commit/a1e434beaff4a993838373563a95621127697565))
* **ui:** keep the same space inside both edges of every workspace column ([#2107](https://github.com/k2b-dev/cloud/issues/2107)) ([e71ac10](https://github.com/k2b-dev/cloud/commit/e71ac1020f6d36b65242fb540ebbaab0b2eef2e8))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.35.0 to 0.36.0

## [0.45.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.44.0...npm-cloud-v0.45.0) (2026-10-29)


### Features

* **accounts:** include agents in local group membership ([#1834](https://github.com/k2b-dev/cloud/issues/1834)) ([d7720d0](https://github.com/k2b-dev/cloud/commit/d7720d0fa61071c89e8c319c2d1fc1010d4f2d68)), closes [#1723](https://github.com/k2b-dev/cloud/issues/1723)
* **accounts:** keep personal Linux groups out of exports ([#1949](https://github.com/k2b-dev/cloud/issues/1949)) ([36268f4](https://github.com/k2b-dev/cloud/commit/36268f4a0bde3bb46435c7114634b1c5f13e4436))
* **ai:** preserve caller identity in Project and Skill access ([eb4fc71](https://github.com/k2b-dev/cloud/commit/eb4fc71e94e51c54a78f4bc1c995d541b0646e66))
* **cloud:** give every agent a robot and a page to change its picture ([#1855](https://github.com/k2b-dev/cloud/issues/1855)) ([3612533](https://github.com/k2b-dev/cloud/commit/361253360abe327d645ce3afdffe36b36b9b7d4d))
* **core:** show Administration › Sign-in & security as one area ([#2040](https://github.com/k2b-dev/cloud/issues/2040)) ([91ff763](https://github.com/k2b-dev/cloud/commit/91ff7634b8b4d26a205f224be891a043c3c69bd3))
* **grids:** run workflows under revocable machine mandates ([#1851](https://github.com/k2b-dev/cloud/issues/1851)) ([7878ff4](https://github.com/k2b-dev/cloud/commit/7878ff490703d63ba7ecfb0383fe455c1c2f976e))
* **notebooks:** edit tables directly with the shared text editor ([#1737](https://github.com/k2b-dev/cloud/issues/1737)) ([11ee4f6](https://github.com/k2b-dev/cloud/commit/11ee4f65f176cc2a3646c18a0846dca29e3b7d40)), closes [#1762](https://github.com/k2b-dev/cloud/issues/1762)


### Bug Fixes

* **test:** every browser test page answers the shell's capability catalog read ([#2080](https://github.com/k2b-dev/cloud/issues/2080)) ([0fd10db](https://github.com/k2b-dev/cloud/commit/0fd10db4d1ddd0489b84061ae8a09d65151d814f))
* **workflows:** keep expression matching linear on long input ([eb4fc71](https://github.com/k2b-dev/cloud/commit/eb4fc71e94e51c54a78f4bc1c995d541b0646e66))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.34.0 to 0.35.0

## [0.44.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.43.0...npm-cloud-v0.44.0) (2026-10-29)


### ⚠ BREAKING CHANGES

* **cloud:** AI model profiles are replaced by providers, models, variants and the model classes fast, balanced, thorough and maximum. The upgrade drops profiles, provider keys and headers, model access grants, model-specific budget rules, project default models, each person's last model and the settings ai.default_model_id, ai.background_model_id, ai.workflow_model_id, ai.vision_model_id and ai.audio_model_id. Operators recreate providers and models and assign at least the balanced class. `runAiStructured` takes `model: { class } | { id }` instead of `requestedModelId`; `AiTaskRequestSchema` takes `model` instead of `modelProfileId`; workflow AI steps and project defaults take a class or a variant ID. See "Upgrading to model classes".

### Features

* **access:** include agents in sharing controls by default ([#1732](https://github.com/k2b-dev/cloud/issues/1732)) ([03dcb3e](https://github.com/k2b-dev/cloud/commit/03dcb3ed80a88c9cf08144cac3164c9fda5d9ea1)), closes [#1720](https://github.com/k2b-dev/cloud/issues/1720) [#1872](https://github.com/k2b-dev/cloud/issues/1872) [#1873](https://github.com/k2b-dev/cloud/issues/1873) [#1875](https://github.com/k2b-dev/cloud/issues/1875) [#1884](https://github.com/k2b-dev/cloud/issues/1884) [#1886](https://github.com/k2b-dev/cloud/issues/1886) [#1889](https://github.com/k2b-dev/cloud/issues/1889)
* **accounts:** administrators pair the Cloud app for a person, who confirms on the device ([#1881](https://github.com/k2b-dev/cloud/issues/1881)) ([de11a60](https://github.com/k2b-dev/cloud/commit/de11a60edac7a3ab654acf06ed50e38002fd2659)), closes [#1103](https://github.com/k2b-dev/cloud/issues/1103)
* **app-pwa:** demonstrate scanned visits and document signing ([#1863](https://github.com/k2b-dev/cloud/issues/1863)) ([dd87dd0](https://github.com/k2b-dev/cloud/commit/dd87dd0adf908cdbf7919d6ff892148721be38e0))
* **assistant:** run Studio apps with explicit machine rights ([#1840](https://github.com/k2b-dev/cloud/issues/1840)) ([bc686e7](https://github.com/k2b-dev/cloud/commit/bc686e7571eaf4822c34de65d010df67fc423e18))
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
* **mail:** compare numbers in automations and read text length, attachments, bulk mail and message count ([#1959](https://github.com/k2b-dev/cloud/issues/1959)) ([0b108ce](https://github.com/k2b-dev/cloud/commit/0b108ce4b7983de3a62797326fa085a39d2e9f79))
* **mail:** copy a mail's Cloud ID from every menu and open the menu by right-click ([#1989](https://github.com/k2b-dev/cloud/issues/1989)) ([fbfabb9](https://github.com/k2b-dev/cloud/commit/fbfabb9be2004ba6836e63c394d50228cde20a39))
* **mail:** dry run automations on the last mails without AI ([#1971](https://github.com/k2b-dev/cloud/issues/1971)) ([39fd929](https://github.com/k2b-dev/cloud/commit/39fd9298462ddc924ba2ec8a69c93c06490a9c15))
* **mail:** summarize long conversations once per burst, with a visible origin and a daily AI limit ([#1986](https://github.com/k2b-dev/cloud/issues/1986)) ([3c0c129](https://github.com/k2b-dev/cloud/commit/3c0c129d08be93afe5d14a93888607069a74b864))
* **notebooks:** a new comment shows as a quiet row in the page's chat, linking to the passage ([#1970](https://github.com/k2b-dev/cloud/issues/1970)) ([7fa1184](https://github.com/k2b-dev/cloud/commit/7fa118438f7e8794f576df3ba84e9ebc2b799f3d))
* **notebooks:** comment on a passage, with replies, suggestions and status, for people, agents and cld ([aa8ad7c](https://github.com/k2b-dev/cloud/commit/aa8ad7c0aaf2065b411e81917f774cef9796040f))
* **pwa:** Chat in the Cloud app, and Start, sidebar and tabs say what waits in each part ([#1882](https://github.com/k2b-dev/cloud/issues/1882)) ([e7d520a](https://github.com/k2b-dev/cloud/commit/e7d520af86e32e6662a926af1f4a4ecd982cc92b)), closes [#1104](https://github.com/k2b-dev/cloud/issues/1104)
* **pwa:** say device and Cloud app, and guide the installation on the iPad ([#1803](https://github.com/k2b-dev/cloud/issues/1803)) ([409c859](https://github.com/k2b-dev/cloud/commit/409c859ec292f1aaad9362817b7da6e265f3fb8a)), closes [#1104](https://github.com/k2b-dev/cloud/issues/1104)
* **spaces/notebooks:** report created and completed items and created and changed notebooks and notes as app events ([#2022](https://github.com/k2b-dev/cloud/issues/2022)) ([638ff3f](https://github.com/k2b-dev/cloud/commit/638ff3fb2b12a948754a3249afdeb34888e8b01d))
* **spaces:** details panels in every app follow one outline ([#2021](https://github.com/k2b-dev/cloud/issues/2021)) ([473bbfd](https://github.com/k2b-dev/cloud/commit/473bbfdf192c7135ad33fd0f1f7cfaf931f1acd4))
* **ui:** label every category and show values and axis titles in charts ([#1941](https://github.com/k2b-dev/cloud/issues/1941)) ([b1035d4](https://github.com/k2b-dev/cloud/commit/b1035d4fc22981baf1ee8b8c993e5a1782cba17b))
* **ui:** one color per person for avatars, cursors and comments ([#1960](https://github.com/k2b-dev/cloud/issues/1960)) ([82860d4](https://github.com/k2b-dev/cloud/commit/82860d4be9157b5723cdd60e9e6678216e0387b0))


### Bug Fixes

* **accounts:** call the Accounts app "Zugänge" in German ([#1888](https://github.com/k2b-dev/cloud/issues/1888)) ([c0e0bd8](https://github.com/k2b-dev/cloud/commit/c0e0bd8d489cffc6e02bcc242c1eb8eff66ce896))
* **accounts:** open the last page instead of an empty group for a page past the end ([#2037](https://github.com/k2b-dev/cloud/issues/2037)) ([f6970b3](https://github.com/k2b-dev/cloud/commit/f6970b3929be5203973e8613182fbbdaff29cb81))
* **ai:** recover tool discovery from a wrong app hint ([#1887](https://github.com/k2b-dev/cloud/issues/1887)) ([1d66edd](https://github.com/k2b-dev/cloud/commit/1d66edd56c173e949a8cf7bee62894b88ea9ca32))
* **apps:** keep app colors distinct from the AI accent ([#1939](https://github.com/k2b-dev/cloud/issues/1939)) ([95378d4](https://github.com/k2b-dev/cloud/commit/95378d439fc1c7fd33133ef201d5de3a457d7c94))
* **cloud-login:** say "all set" when nothing needs confirming ([#1915](https://github.com/k2b-dev/cloud/issues/1915)) ([e5dd51f](https://github.com/k2b-dev/cloud/commit/e5dd51f2182e46cfa3c07827b10e618a668c72b9))
* **cloud:** server edits to shared text change only the changed passages ([#1964](https://github.com/k2b-dev/cloud/issues/1964)) ([d55dc45](https://github.com/k2b-dev/cloud/commit/d55dc45e629f6680908291ef3deafef3b81b9a5f))
* **core:** preserve sign-in method during identity confirmation ([#1849](https://github.com/k2b-dev/cloud/issues/1849)) ([fbec698](https://github.com/k2b-dev/cloud/commit/fbec698fa88cb01308ba5e3d0e68539c8f47cefc))
* **mail:** keep inference bounded and recoverable ([#1950](https://github.com/k2b-dev/cloud/issues/1950)) ([0383691](https://github.com/k2b-dev/cloud/commit/03836917dd545c299b726c80c17318dda0017158)), closes [#1942](https://github.com/k2b-dev/cloud/issues/1942) [#1943](https://github.com/k2b-dev/cloud/issues/1943) [#1944](https://github.com/k2b-dev/cloud/issues/1944) [#1945](https://github.com/k2b-dev/cloud/issues/1945) [#1946](https://github.com/k2b-dev/cloud/issues/1946)
* **mandates:** check background Actions consistently against the live capability policy ([aa8ad7c](https://github.com/k2b-dev/cloud/commit/aa8ad7c0aaf2065b411e81917f774cef9796040f))
* **pulse:** show Pulse in the app menu instead of the rail by default ([#1910](https://github.com/k2b-dev/cloud/issues/1910)) ([7af9198](https://github.com/k2b-dev/cloud/commit/7af91988d04554f38e12bf782b06c89ca67aa0d1))
* **test:** clone migrated databases for integration setup ([#2023](https://github.com/k2b-dev/cloud/issues/2023)) ([5e8c724](https://github.com/k2b-dev/cloud/commit/5e8c724c8983fb3018d2ebde2193cec6b48fe065))
* **ui:** QR scanner offers to restart a camera picture that does not start and keeps its frame centred ([#2049](https://github.com/k2b-dev/cloud/issues/2049)) ([24c28f3](https://github.com/k2b-dev/cloud/commit/24c28f365e26e0e22432ab177c0f2494bef77968))


### Performance Improvements

* **mail:** reduce repeated work when switching mailboxes ([#1912](https://github.com/k2b-dev/cloud/issues/1912)) ([7687ae0](https://github.com/k2b-dev/cloud/commit/7687ae092febe14415f4804a205e66a7e4393b89))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.33.0 to 0.34.0

## [0.43.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.42.0...npm-cloud-v0.43.0) (2026-10-27)


### Features

* **accounts:** share exact directory entries with machine accounts ([#1832](https://github.com/k2b-dev/cloud/issues/1832)) ([e733ec2](https://github.com/k2b-dev/cloud/commit/e733ec27eec85c4c67745e1fb8b2f4a50d501848))
* **ai:** support models-only keys for machine accounts ([#1826](https://github.com/k2b-dev/cloud/issues/1826)) ([301b4c6](https://github.com/k2b-dev/cloud/commit/301b4c6534965e46b5ee47ae80601e69ea41f2df))
* **app-pwa:** pair devices and authorize customer visits ([#1862](https://github.com/k2b-dev/cloud/issues/1862)) ([4b68a01](https://github.com/k2b-dev/cloud/commit/4b68a012a8c3155c99ba3e35e11f945b1ddd636d))
* **apps:** declare access rules for every built-in application ([#1852](https://github.com/k2b-dev/cloud/issues/1852)) ([4cf7b8e](https://github.com/k2b-dev/cloud/commit/4cf7b8eca70615fccc6f10ccbd7e0f2782804ab0))
* **capabilities:** preserve caller authority in nested Queries ([#1940](https://github.com/k2b-dev/cloud/issues/1940)) ([a228d05](https://github.com/k2b-dev/cloud/commit/a228d05d15c2157c5cce75f555415799091d0995))
* **chat:** changes to Space items and notes show as quiet rows ([#1903](https://github.com/k2b-dev/cloud/issues/1903)) ([ee1c216](https://github.com/k2b-dev/cloud/commit/ee1c2164ad7aaaf36b3162215dbb7badc1dfbed5))
* **cloud-login:** suggest pairing names and protect enrollment ([#1831](https://github.com/k2b-dev/cloud/issues/1831)) ([5322433](https://github.com/k2b-dev/cloud/commit/5322433f40bf3f5b7d3cb6acccb0daaaca3b494f))
* **cloud:** let apps offer calendars and show them all in one Spaces calendar ([#1955](https://github.com/k2b-dev/cloud/issues/1955)) ([00c8503](https://github.com/k2b-dev/cloud/commit/00c85034c22cce71a7cc84dcbc0de6bf1b492093))
* **cloud:** store and serve built avatars, robots for every agent ([#1853](https://github.com/k2b-dev/cloud/issues/1853)) ([190da4c](https://github.com/k2b-dev/cloud/commit/190da4c493743aaddedba2dd894c7c9867bd5aad))
* **cloud:** support independently installable application surfaces ([#1850](https://github.com/k2b-dev/cloud/issues/1850)) ([ea77ecc](https://github.com/k2b-dev/cloud/commit/ea77ecc43c8ac62416fadc32956920de2ca52045))
* **core:** reserve routing costs from distance estimates ([#1766](https://github.com/k2b-dev/cloud/issues/1766)) ([5087cdd](https://github.com/k2b-dev/cloud/commit/5087cdd8dcdee10ea06ac34a93a441591dda67f1))
* **pwa:** the Cloud app restarts at its last place, keeps drafts and picks up new releases at a safe moment ([#1880](https://github.com/k2b-dev/cloud/issues/1880)) ([00e7630](https://github.com/k2b-dev/cloud/commit/00e7630b5c4791c7016bce7797c983a12f5ab6f7)), closes [#1104](https://github.com/k2b-dev/cloud/issues/1104)
* **pwa:** the Cloud app uses iPad and monitor widths, and Spaces opens a task beside the list ([#1802](https://github.com/k2b-dev/cloud/issues/1802)) ([c1026c1](https://github.com/k2b-dev/cloud/commit/c1026c1452a9cfef0545657d24be447b59e1d3e9)), closes [#1104](https://github.com/k2b-dev/cloud/issues/1104)


### Bug Fixes

* **accounts:** keep personal Linux groups out of membership views ([#1932](https://github.com/k2b-dev/cloud/issues/1932)) ([e620388](https://github.com/k2b-dev/cloud/commit/e620388686e60977c365657318d699628309c311)), closes [#1934](https://github.com/k2b-dev/cloud/issues/1934) [#1846](https://github.com/k2b-dev/cloud/issues/1846)
* **accounts:** retire personal groups when their account is deleted ([19a6d61](https://github.com/k2b-dev/cloud/commit/19a6d612ddcdca2e0e0393ba8aa36b98392f1108))
* **ai:** record provider errors as fixed codes in runs and traces ([19a6d61](https://github.com/k2b-dev/cloud/commit/19a6d612ddcdca2e0e0393ba8aa36b98392f1108))
* **auth:** check the OAuth scope of every administrative change ([19a6d61](https://github.com/k2b-dev/cloud/commit/19a6d612ddcdca2e0e0393ba8aa36b98392f1108))
* **ci:** split integration tests into shards so each finishes within its budget ([#1938](https://github.com/k2b-dev/cloud/issues/1938)) ([9b5d96a](https://github.com/k2b-dev/cloud/commit/9b5d96adcb94d817931646bd2896c9834d37c20f))
* **sync:** keep valid leases when a follower answers a stale read ([19a6d61](https://github.com/k2b-dev/cloud/commit/19a6d612ddcdca2e0e0393ba8aa36b98392f1108))
* **test:** include the personal group table in test schemas ([#1951](https://github.com/k2b-dev/cloud/issues/1951)) ([e538e0e](https://github.com/k2b-dev/cloud/commit/e538e0e00acf111899b5b9d7ec26947f25efc936))
* **test:** isolate route tests and correct integration fixtures ([#1924](https://github.com/k2b-dev/cloud/issues/1924)) ([9b688e7](https://github.com/k2b-dev/cloud/commit/9b688e75a40da547f09cc03d2fab474458aef692))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ssr bumped from 0.20.0 to 0.20.1
    * @k2b/ui bumped from 0.32.0 to 0.33.0

## [0.42.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.41.0...npm-cloud-v0.42.0) (2026-10-23)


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
* **mail:** allow audited reads of approved application mail content ([#1674](https://github.com/k2b-dev/cloud/issues/1674)) ([262ebcd](https://github.com/k2b-dev/cloud/commit/262ebcdb6ccdc204383cc212ac80428cfd778fce))
* **mail:** bind sending to complete reviewed content ([#1686](https://github.com/k2b-dev/cloud/issues/1686)) ([7369248](https://github.com/k2b-dev/cloud/commit/73692489356a889a73bbbec42f48dc066e1364bf))
* **notebooks:** print external HTTPS images in PDFs ([#1648](https://github.com/k2b-dev/cloud/issues/1648)) ([a6d5966](https://github.com/k2b-dev/cloud/commit/a6d5966f4b030407af8c3e49085795f9a751b4e5))
* **pulse:** ask Pulse in SQL from the console, the CLI and the Assistant ([#1662](https://github.com/k2b-dev/cloud/issues/1662)) ([a74c42c](https://github.com/k2b-dev/cloud/commit/a74c42cc0cb09acc9bf828aba8f99f4cc8278d6d))
* **pulse:** give every Pulse base its own ClickHouse database, read access, limits, retention and internal targets ([#1535](https://github.com/k2b-dev/cloud/issues/1535)) ([9734d0c](https://github.com/k2b-dev/cloud/commit/9734d0c96525f0a7e0bbb25899d06402ec96ed97))
* **pulse:** store Pulse measurements in ClickHouse and drop all old Pulse data ([#1583](https://github.com/k2b-dev/cloud/issues/1583)) ([4693604](https://github.com/k2b-dev/cloud/commit/469360445d2cad6c440402dcda865cf50940dae2))
* **runtime:** drain requests before dependencies and share service budgets ([#1736](https://github.com/k2b-dev/cloud/issues/1736)) ([9f66052](https://github.com/k2b-dev/cloud/commit/9f66052b46f8265772ad18b80f958c74585193d5)), closes [#1748](https://github.com/k2b-dev/cloud/issues/1748)
* **settings:** preserve unreadable values in administrative editors ([#1738](https://github.com/k2b-dev/cloud/issues/1738)) ([5231c2f](https://github.com/k2b-dev/cloud/commit/5231c2f8b8c2991013b5dbc28888d0d86d3be1ef))
* **ui:** keep workspace controls reachable across layouts ([#1661](https://github.com/k2b-dev/cloud/issues/1661)) ([9a53dff](https://github.com/k2b-dev/cloud/commit/9a53dff2d06dd60749e15b08dc5056570652b0ca))


### Bug Fixes

* **cloud:** allow safe additive capability input unions ([#1666](https://github.com/k2b-dev/cloud/issues/1666)) ([70075ae](https://github.com/k2b-dev/cloud/commit/70075aed9e4d01f31b8b4eb71a21edc146a2c32b))
* **cloud:** keep settings validation work linear ([#1730](https://github.com/k2b-dev/cloud/issues/1730)) ([180856b](https://github.com/k2b-dev/cloud/commit/180856bcd7c6478e244469cbe90e52129b4cbd0b))
* **cloud:** release unread badge error responses ([#1660](https://github.com/k2b-dev/cloud/issues/1660)) ([56ca88f](https://github.com/k2b-dev/cloud/commit/56ca88f957f75e3597bc8efef1c317eebb0f3b35))
* **deps:** remove vulnerable runtime and build dependency copies ([#1682](https://github.com/k2b-dev/cloud/issues/1682)) ([fba8cb9](https://github.com/k2b-dev/cloud/commit/fba8cb99b44b4684f74ff00a91e6e61237e17c9c))
* **notifications:** retry registration for Bun schema errors ([#1683](https://github.com/k2b-dev/cloud/issues/1683)) ([2983a42](https://github.com/k2b-dev/cloud/commit/2983a42c1a544bdb840765954f4ef1fca7d50e57))
* **ui:** round card corners on Core Administration and every app when the sidebar is hidden ([#1644](https://github.com/k2b-dev/cloud/issues/1644)) ([e44abea](https://github.com/k2b-dev/cloud/commit/e44abeaf066dfa4404aaa56f3a6e7dbaf68ce36c))
* **ui:** show a consistent resize shadow on every resizable edge ([#1652](https://github.com/k2b-dev/cloud/issues/1652)) ([8f99273](https://github.com/k2b-dev/cloud/commit/8f9927348d0466d5e09088c5fb93498c966aa8a4))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ssr bumped from 0.19.0 to 0.20.0
    * @k2b/ui bumped from 0.31.0 to 0.32.0

## [0.41.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.40.0...npm-cloud-v0.41.0) (2026-10-20)


### ⚠ BREAKING CHANGES

* **cloud:** The Help panel reader `LayoutHelpPanel` and its `LayoutHelpPanelProps` now come from `@k2b/cloud/ssr` and render in a server page, not inside an island. `@k2b/cloud/ssr/islands` no longer exports `Layout.HelpPanel`, `LayoutHelpPanel` or `LayoutHelpPanelProps`, and there is no alias. Applications that get Help in the panel through the automatic registration need no change.

### Features

* **assistant:** show 'Wartet auf dich' above the composer and a dot on chats with an open question ([#1579](https://github.com/k2b-dev/cloud/issues/1579)) ([b16523b](https://github.com/k2b-dev/cloud/commit/b16523b8877df50c6dc5a8eda22ad7a1072c6d30))
* **cloud:** Help in the panel draws its start and articles on the server and loads only small islands ([#1639](https://github.com/k2b-dev/cloud/issues/1639)) ([01d11e6](https://github.com/k2b-dev/cloud/commit/01d11e6f9cabfac64b5fa2e988e117574df3b209))
* **cloud:** keep an app routed while one of its replicas stops ([#1631](https://github.com/k2b-dev/cloud/issues/1631)) ([b4bae47](https://github.com/k2b-dev/cloud/commit/b4bae47c5bd029a0536452b2941f37ce03c88caf))
* **cloud:** run an app's startup setup on one replica at a time ([#1620](https://github.com/k2b-dev/cloud/issues/1620)) ([a5ffac9](https://github.com/k2b-dev/cloud/commit/a5ffac96e9aeb3b25d9e5f680a7f34c066f32262))
* **cloud:** word Assistant questions the same way in cld, notifications, Cloud Login and for Cloud tools ([#1612](https://github.com/k2b-dev/cloud/issues/1612)) ([3d4a857](https://github.com/k2b-dev/cloud/commit/3d4a8578462248edaf8ef85686ef5bf26a4a3fe2))
* **core:** end other sign-ins when a person changes their password ([4375a88](https://github.com/k2b-dev/cloud/commit/4375a883cd927c9017bd36fa2d9cddc2defbdcd7))


### Bug Fixes

* **cloud:** a Help article named in the address travels once in the page props ([#1606](https://github.com/k2b-dev/cloud/issues/1606)) ([9db1ad1](https://github.com/k2b-dev/cloud/commit/9db1ad12aedd543962151e678e5e74a0199dbf87))
* **cloud:** a mail draft question no longer says the mail is sent ([#1640](https://github.com/k2b-dev/cloud/issues/1640)) ([0266608](https://github.com/k2b-dev/cloud/commit/02666083b4e371ab147559ebe918e4f33ccc0473))
* **cloud:** keep a question valid for every mail recipient name ([#1636](https://github.com/k2b-dev/cloud/issues/1636)) ([843caa1](https://github.com/k2b-dev/cloud/commit/843caa15f1381608213c0cf0832eff9dec5e3b71))
* **cloud:** PDF tables keep short columns such as 'Nr.' on one line in every template ([#1627](https://github.com/k2b-dev/cloud/issues/1627)) ([9795e33](https://github.com/k2b-dev/cloud/commit/9795e33177c2cd10ab041e430f8c24048c4f6a6e))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ssr bumped from 0.18.0 to 0.19.0
    * @k2b/ui bumped from 0.30.0 to 0.31.0

## [0.40.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.39.0...npm-cloud-v0.40.0) (2026-10-20)


### ⚠ BREAKING CHANGES

* **cloud:** OAuth access tokens, API keys and Cloud app sessions can no longer create API keys or passkeys, and cld account api-keys create now sends you to the browser. A new OAuth sign-in that stays signed in (cld login, MCP clients and other apps asking for offline access) needs a browser sign-in from the last 10 minutes or an approval in Cloud Login, and cld login shows a consent page in the browser.

### Features

* **ai:** check the app's review before a routine changes anything ([#1507](https://github.com/k2b-dev/cloud/issues/1507)) ([6cdf19c](https://github.com/k2b-dev/cloud/commit/6cdf19c77da7ce81c74cdd77a462bdfcb7a891c9))
* **assistant:** show recently sent references first in the slash menu ([#1531](https://github.com/k2b-dev/cloud/issues/1531)) ([5082c87](https://github.com/k2b-dev/cloud/commit/5082c870415bb020e3d7db161aa342dcda119c28))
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
* **ssr:** mount islands in inserted content, and on removal dispose them and close open dialogs ([#1570](https://github.com/k2b-dev/cloud/issues/1570)) ([1c176dd](https://github.com/k2b-dev/cloud/commit/1c176dd731b4854629e5bd39bf7737f32c04e8fe)), closes [#1560](https://github.com/k2b-dev/cloud/issues/1560)
* **ui:** a minimal table, empty and error states without a box, and a one-time hint for moved paths ([#1508](https://github.com/k2b-dev/cloud/issues/1508)) ([c757e0d](https://github.com/k2b-dev/cloud/commit/c757e0d3c32e576eb9f3da8d9aa4ae07a7a0411d))
* **ui:** app and shell chrome follow the app host beside the panel, and watchAppHostWidth for scripts ([#1482](https://github.com/k2b-dev/cloud/issues/1482)) ([8208c75](https://github.com/k2b-dev/cloud/commit/8208c759021307bf6e202d9460985e6c35c98582))
* **ui:** darker secondary text and the C Kontrast type scale ([#1415](https://github.com/k2b-dev/cloud/issues/1415)) ([0e14415](https://github.com/k2b-dev/cloud/commit/0e14415e10d8f0d1051ff8702b9e4b57aefbb5ea))
* **ui:** navigation labels that do not fit fade out instead of ending in an ellipsis ([#1480](https://github.com/k2b-dev/cloud/issues/1480)) ([7b0b36b](https://github.com/k2b-dev/cloud/commit/7b0b36b958d289f5592579d0ca070e3a0ba08b53))
* **ui:** one white workspace surface, and a detail that keeps Main's minimum and waits behind Details ([#1468](https://github.com/k2b-dev/cloud/issues/1468)) ([e497a3d](https://github.com/k2b-dev/cloud/commit/e497a3d0c72e6613ece7904aedd35609d7a1ec8b))
* **ui:** selected rows and navigation carry the app color ([#1429](https://github.com/k2b-dev/cloud/issues/1429)) ([6bcb69c](https://github.com/k2b-dev/cloud/commit/6bcb69c5069116e46a1442ee8c7ea5e528e5ee86))
* **ui:** views as tabs and filters as chips in one head row that wraps by the workspace's width, with the platform rule 'objects left, views in the head' ([#1493](https://github.com/k2b-dev/cloud/issues/1493)) ([24f6273](https://github.com/k2b-dev/cloud/commit/24f627300b4edda049db22fb300740d762344966))


### Bug Fixes

* **ai:** tell background runs that Code Mode is available ([#1366](https://github.com/k2b-dev/cloud/issues/1366)) ([db393e4](https://github.com/k2b-dev/cloud/commit/db393e4672c17e2409446799aab96bff16d110c8))
* **cloud:** Cloud and Core icons sit in the shared soft chip, with no decorative app tints ([#1536](https://github.com/k2b-dev/cloud/issues/1536)) ([e05960e](https://github.com/k2b-dev/cloud/commit/e05960e6b7c3112adb7b2f82c9c17925be9cd8a8))
* **cloud:** depend on @k2b/stdlib 0.30.0 ([#1500](https://github.com/k2b-dev/cloud/issues/1500)) ([2342456](https://github.com/k2b-dev/cloud/commit/2342456df0ae93fa79393a722f5586f39a9042a4))
* **cloud:** dialogs opened from an app keep that app's selection color ([#1518](https://github.com/k2b-dev/cloud/issues/1518)) ([0b8238d](https://github.com/k2b-dev/cloud/commit/0b8238d88563d3d4d0e03659e7499727495aee5d)), closes [#1458](https://github.com/k2b-dev/cloud/issues/1458)
* **cloud:** mix the selected navigation fill over the white sidebar it sits on ([#1512](https://github.com/k2b-dev/cloud/issues/1512)) ([a45fb98](https://github.com/k2b-dev/cloud/commit/a45fb98f0527483c77fef99f3e11916d995598bc))
* **cloud:** move Cloud and Core selection and secondary text onto the shared tokens ([#1526](https://github.com/k2b-dev/cloud/issues/1526)) ([0c1c54a](https://github.com/k2b-dev/cloud/commit/0c1c54aabc64ad34edb3380146b235294a5aaf65))
* **cloud:** pair or remove a Cloud Login device only with approval from a paired device ([401cbf6](https://github.com/k2b-dev/cloud/commit/401cbf6fd2469cb963a66f074598da615f075fe7))
* **oauth:** end command-line and app sign-ins when Cloud signs a person out everywhere ([7513c61](https://github.com/k2b-dev/cloud/commit/7513c61b7e7216782d16f26f4dcf70ca873bbf88))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ssr bumped from 0.17.0 to 0.18.0
    * @k2b/ui bumped from 0.29.0 to 0.30.0

## [0.39.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.38.0...npm-cloud-v0.39.0) (2026-10-18)


### Features

* **ai:** say which routine stopped and why ([#1448](https://github.com/k2b-dev/cloud/issues/1448)) ([da8fc05](https://github.com/k2b-dev/cloud/commit/da8fc0511451965593d7e530e6c4569cdb764a50))
* **assistant:** call Assistant tasks routines ([#1416](https://github.com/k2b-dev/cloud/issues/1416)) ([f651e11](https://github.com/k2b-dev/cloud/commit/f651e11821e6f452a4f1246664892bd9eb1bc01a))
* **cloud:** a panel beside every app that any app can offer with `panel` in defineApp ([#1439](https://github.com/k2b-dev/cloud/issues/1439)) ([53bf2e7](https://github.com/k2b-dev/cloud/commit/53bf2e77757ac8d3211ee4d54f312fb90d3665c1))
* **cloud:** approve terminal sign-ins in Cloud Login, with client, rights and lifetime ([#1395](https://github.com/k2b-dev/cloud/issues/1395)) ([1dcf324](https://github.com/k2b-dev/cloud/commit/1dcf324abb4952c6e9137f232a8e4b049e278dea))
* **cloud:** insert notes, contacts, tasks and other Cloud content from the slash menu ([#1370](https://github.com/k2b-dev/cloud/issues/1370)) ([d2514a7](https://github.com/k2b-dev/cloud/commit/d2514a7133277868624074cbbdf66812ed80a912))
* **cloud:** prepare images for PDFs in an isolated worker ([#1407](https://github.com/k2b-dev/cloud/issues/1407)) ([244f067](https://github.com/k2b-dev/cloud/commit/244f0673cd95035f2da50c687b6f42ab526647e0))
* **cloud:** show stored settings that cannot be read as unreadable and refuse to write over them ([#1303](https://github.com/k2b-dev/cloud/issues/1303)) ([#1422](https://github.com/k2b-dev/cloud/issues/1422)) ([3745c92](https://github.com/k2b-dev/cloud/commit/3745c92b8ef69516aade682def91dd3ff3cc3448))
* **cloud:** soft shell on iPad and phone: rail in an app-gradient container and the app as a card (I5), a soft card on the gradient and a floating bottom bar (P5) ([#1419](https://github.com/k2b-dev/cloud/issues/1419)) ([99e9e3e](https://github.com/k2b-dev/cloud/commit/99e9e3e626967cf08ff4020bbe09b53d2f07b79a))
* **notebooks:** print attached images in note PDFs ([#1455](https://github.com/k2b-dev/cloud/issues/1455)) ([86da2f9](https://github.com/k2b-dev/cloud/commit/86da2f902f1313e0d14291e79b436a672499ea75))
* **spaces:** let service accounts be assignees so an agent that claims a task is responsible like a person ([#1384](https://github.com/k2b-dev/cloud/issues/1384)) ([c3199d1](https://github.com/k2b-dev/cloud/commit/c3199d15a96ee54007a00a9d81c0d75d5d9a6751)), closes [#1269](https://github.com/k2b-dev/cloud/issues/1269)
* **ui:** app and file-type icons sit in a soft chip of their color ([#1451](https://github.com/k2b-dev/cloud/issues/1451)) ([4589907](https://github.com/k2b-dev/cloud/commit/45899070079ba3e5321d51c2b5956c7fe208f510))
* **ui:** every Chart shows tooltips by default ([#1357](https://github.com/k2b-dev/cloud/issues/1357)) ([a2605a0](https://github.com/k2b-dev/cloud/commit/a2605a065473f9824463fc45cbe8129c9ff2e9b2))
* **ui:** lay out workspaces by the width their host gives them and let a detail that does not fit wait ([#1380](https://github.com/k2b-dev/cloud/issues/1380)) ([a57ba45](https://github.com/k2b-dev/cloud/commit/a57ba45bac687e335b96d134e0ea2c848c33cd85))
* **ui:** show an overview's objects as chips on iPad and phone instead of the grey block, with an All sheet and a phone title menu ([#1441](https://github.com/k2b-dev/cloud/issues/1441)) ([6643a73](https://github.com/k2b-dev/cloud/commit/6643a73dbc14a864d1658a6ea6871254814529d1))
* **ui:** stat trends name and format their values in tooltips ([#1420](https://github.com/k2b-dev/cloud/issues/1420)) ([7f42bb3](https://github.com/k2b-dev/cloud/commit/7f42bb35afadaf701bbf3c31617f2431dafae050))


### Bug Fixes

* **access:** keep keyboard focus and open member lists when access settings refresh after a change ([#1346](https://github.com/k2b-dev/cloud/issues/1346)) ([da4353b](https://github.com/k2b-dev/cloud/commit/da4353bef18a5cac5ff8ec058dfd6224c6c35f9d))
* **ai:** audit remembered approvals and their revocation ([#1378](https://github.com/k2b-dev/cloud/issues/1378)) ([1771214](https://github.com/k2b-dev/cloud/commit/1771214a2921186a3ec4b127e8e9319a92578b2b))
* **cloud:** keep app-colored text readable and give each app its selection fills ([#1398](https://github.com/k2b-dev/cloud/issues/1398)) ([c486eb9](https://github.com/k2b-dev/cloud/commit/c486eb93a1f463ae2c525e92f65cd784aedae489))
* stop WebKit's network process from crashing on Back in browser tests ([#1431](https://github.com/k2b-dev/cloud/issues/1431)) ([#1447](https://github.com/k2b-dev/cloud/issues/1447)) ([4c5d68d](https://github.com/k2b-dev/cloud/commit/4c5d68d9e8a18fb960970e7cbf80815da29c9ff8))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.28.0 to 0.29.0

## [0.38.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.37.0...npm-cloud-v0.38.0) (2026-10-17)


### Features

* **ai:** delete finished scheduled task runs and their transcripts after 90 days ([#1347](https://github.com/k2b-dev/cloud/issues/1347)) ([9e5c53d](https://github.com/k2b-dev/cloud/commit/9e5c53d10d134a75d9596ff340f0dcaab460a268))
* **ai:** let charts name and format the value their tooltips show ([#1300](https://github.com/k2b-dev/cloud/issues/1300)) ([6047e6f](https://github.com/k2b-dev/cloud/commit/6047e6f309773dbe4e4197cca44dbe2aa9c76af3))
* **ai:** save a readable Markdown copy next to each web page fetch_file downloads ([#1286](https://github.com/k2b-dev/cloud/issues/1286)) ([7c9ca08](https://github.com/k2b-dev/cloud/commit/7c9ca08195edd3bde25f302e0a8c96139f88d6d8))
* **assistant:** Studio charts show tooltips by default ([#1329](https://github.com/k2b-dev/cloud/issues/1329)) ([6cbfff0](https://github.com/k2b-dev/cloud/commit/6cbfff0ba065b9d21dfc941c6c8417b9927eaffb))
* **cloud:** pass the caller's context to file providers so they can offer only matching files ([#1302](https://github.com/k2b-dev/cloud/issues/1302)) ([4ec47b8](https://github.com/k2b-dev/cloud/commit/4ec47b8b7e69dc47342bfc6662a3d3e518c0a6ee))
* **cloud:** send administrator-chosen outbound endpoints through the network guard ([#1325](https://github.com/k2b-dev/cloud/issues/1325)) ([97928d0](https://github.com/k2b-dev/cloud/commit/97928d05fe32a5475adeb3a8ecf33859a1b5130a))
* **cloud:** start app Help with tasks, then Get started, Look up, Solve problems and shortcuts ([#1345](https://github.com/k2b-dev/cloud/issues/1345)) ([5a93645](https://github.com/k2b-dev/cloud/commit/5a93645dbf76772c3fcb309a99ae11ac873a9484))
* **cloud:** write Help with task kinds, needs, next steps, key caps and details ([#1324](https://github.com/k2b-dev/cloud/issues/1324)) ([48560d3](https://github.com/k2b-dev/cloud/commit/48560d3c861dd4f0d61c03899a583b2928a4379f))
* **notebooks:** a calm note side panel with one action row, clear sections and translated activity ([#1339](https://github.com/k2b-dev/cloud/issues/1339)) ([c1682b4](https://github.com/k2b-dev/cloud/commit/c1682b4bbc0b3e7dd9fe4791697e992f3ec2cc71))
* **notebooks:** draw charts from a note's own tables, lists and data blocks with :::chart ([#1322](https://github.com/k2b-dev/cloud/issues/1322)) ([9ecc090](https://github.com/k2b-dev/cloud/commit/9ecc090bdf095a42a5c86fe457d1e6cd6a9f54df))
* **ui:** draw an avatar's status ring inside the avatar so panels never cut it off ([#1320](https://github.com/k2b-dev/cloud/issues/1320)) ([0d675c0](https://github.com/k2b-dev/cloud/commit/0d675c066d7df8dbcee592a2448deef7bcf26aa5))
* **ui:** know whether a person uses touch, a trackpad or a keyboard without moving anything ([#1291](https://github.com/k2b-dev/cloud/issues/1291)) ([558cb3f](https://github.com/k2b-dev/cloud/commit/558cb3fefaceb22d70c3316aece6658e31b51252))
* **ui:** print page content without the app chrome, starting with Notebooks ([#1321](https://github.com/k2b-dev/cloud/issues/1321)) ([e1b2b21](https://github.com/k2b-dev/cloud/commit/e1b2b2188d08c9426af13261969a6db12ed03485)), closes [#1281](https://github.com/k2b-dev/cloud/issues/1281)
* **ui:** show the slash menu as a sheet above the phone keyboard ([#1336](https://github.com/k2b-dev/cloud/issues/1336)) ([3b4dff1](https://github.com/k2b-dev/cloud/commit/3b4dff10ef1db29409d54a38091510cb5c6dd46e))
* **workflows:** cap workflow event payloads at 16 MiB and expire them after 30 days ([#1327](https://github.com/k2b-dev/cloud/issues/1327)) ([51d1da7](https://github.com/k2b-dev/cloud/commit/51d1da756cc8c1259a38576de12ec9f0fe09d274))


### Bug Fixes

* **cloud:** never overwrite a settings row that this app cannot decrypt ([#1295](https://github.com/k2b-dev/cloud/issues/1295)) ([#1304](https://github.com/k2b-dev/cloud/issues/1304)) ([6fe064e](https://github.com/k2b-dev/cloud/commit/6fe064e227b8283d7dd0a0ec9e3b3d90c566c0b4))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.27.0 to 0.28.0

## [0.37.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.36.0...npm-cloud-v0.37.0) (2026-10-16)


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


### Bug Fixes

* **ai:** open Cloud resource links in Assistant answers even when the model drops the leading slash ([#1262](https://github.com/k2b-dev/cloud/issues/1262)) ([5de9eb6](https://github.com/k2b-dev/cloud/commit/5de9eb6c5f80cd340b4159505624dfe451cab15a))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ssr bumped from 0.16.0 to 0.17.0
    * @k2b/ui bumped from 0.26.0 to 0.27.0

## [0.36.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.35.0...npm-cloud-v0.36.0) (2026-10-16)


### Features

* **pulse:** scrape only public metrics endpoints unless the operator allows internal targets ([#1218](https://github.com/k2b-dev/cloud/issues/1218)) ([9bdeaaf](https://github.com/k2b-dev/cloud/commit/9bdeaaf281855a8237617b9900c4f01cc22846e8))


### Bug Fixes

* **spaces:** keep the space settings open when a person is added ([#1222](https://github.com/k2b-dev/cloud/issues/1222)) ([3de096b](https://github.com/k2b-dev/cloud/commit/3de096badaa71c54d0f7ca5ef3acf6668f2c003c))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.25.0 to 0.26.0

## [0.35.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.34.0...npm-cloud-v0.35.0) (2026-10-15)


### Features

* **cloud:** keep the webhook tester and other person-chosen requests away from internal addresses ([#1192](https://github.com/k2b-dev/cloud/issues/1192)) ([7efd4e7](https://github.com/k2b-dev/cloud/commit/7efd4e7e64d8e66cb9322bc0a0cadaebab36afc1))


### Bug Fixes

* **ai:** describe capability inputs to every model provider in a shape it accepts (Closes [#1149](https://github.com/k2b-dev/cloud/issues/1149)) ([#1203](https://github.com/k2b-dev/cloud/issues/1203)) ([7cdd720](https://github.com/k2b-dev/cloud/commit/7cdd720962eaf43388bcaca1bed88500330479c7))

## [0.34.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.33.0...npm-cloud-v0.34.0) (2026-10-15)


### Features

* **cli:** print a permalink for every resource in cld JSON output ([#1153](https://github.com/k2b-dev/cloud/issues/1153)) ([f3f60e3](https://github.com/k2b-dev/cloud/commit/f3f60e35d0f9f72f8f6d5ed1950ab0776ec3ffa4))
* **cloud:** let widgets declare a few settings and get them per board entry ([#1094](https://github.com/k2b-dev/cloud/issues/1094)) ([e9273f1](https://github.com/k2b-dev/cloud/commit/e9273f16988e457e9959e33c94dfa55fcca2c520))
* **cloud:** switch appearance with one button that cycles Automatic, Light, Dark ([#1131](https://github.com/k2b-dev/cloud/issues/1131)) ([aefeb09](https://github.com/k2b-dev/cloud/commit/aefeb0955897b6f5b85515aa51e5e538e260bd87))
* **core:** pair the phone app by scanning a QR code on every device ([#1127](https://github.com/k2b-dev/cloud/issues/1127)) ([eb44239](https://github.com/k2b-dev/cloud/commit/eb442393cdfaa52a64f0e5aaeffe1f2d5c7a63a8)), closes [#1102](https://github.com/k2b-dev/cloud/issues/1102)
* **dashboard:** adjust a widget's settings on the board, place a widget with settings more than once, and move widgets without dragging ([#1133](https://github.com/k2b-dev/cloud/issues/1133)) ([d756c22](https://github.com/k2b-dev/cloud/commit/d756c223b5981a9247c3e5bea8831423f0aaf0e0))
* **ssr:** mount island props without eval so pages run under a CSP without unsafe-eval ([#1106](https://github.com/k2b-dev/cloud/issues/1106)) ([06b0b42](https://github.com/k2b-dev/cloud/commit/06b0b4280a1dfa858ee4ee4be5b6922106659d72)), closes [#1080](https://github.com/k2b-dev/cloud/issues/1080)
* **ui:** add key caps, label chips, a table of contents, and callout icons ([#1134](https://github.com/k2b-dev/cloud/issues/1134)) ([ae8c68c](https://github.com/k2b-dev/cloud/commit/ae8c68c546bc188add1df26f15c4b1e553a8f777))


### Bug Fixes

* **cloud:** an approval no longer runs after its device was removed or the person signed out everywhere ([#1136](https://github.com/k2b-dev/cloud/issues/1136)) ([d1ac47c](https://github.com/k2b-dev/cloud/commit/d1ac47c8eadad60347ac7b24378c30536c19199f))
* **cloud:** keep Help in its app and stop the search jump ([#1109](https://github.com/k2b-dev/cloud/issues/1109)) ([771b89c](https://github.com/k2b-dev/cloud/commit/771b89cc7cd44405e2b826400f4ed16e2231bc51))
* **ui:** keep hover and focus from moving or lifting elements ([#1162](https://github.com/k2b-dev/cloud/issues/1162)) ([2778d49](https://github.com/k2b-dev/cloud/commit/2778d4931a85d408a549b53479ffd073254c0f42))
* **ui:** keep the rounded app card on wide screens for flat workspaces too ([#1135](https://github.com/k2b-dev/cloud/issues/1135)) ([480faf5](https://github.com/k2b-dev/cloud/commit/480faf515983a00cd44e84c8a03f336881756124)), closes [#1088](https://github.com/k2b-dev/cloud/issues/1088)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ssr bumped from 0.15.1 to 0.16.0
    * @k2b/ui bumped from 0.24.0 to 0.25.0

## [0.33.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.32.0...npm-cloud-v0.33.0) (2026-10-13)


### Features

* **cloud:** follow the system light or dark appearance automatically ([#1048](https://github.com/k2b-dev/cloud/issues/1048)) ([fa6a391](https://github.com/k2b-dev/cloud/commit/fa6a391d1a6e02c090f4ee811d0e00651f2fd1f1))
* **mail:** let one automation mark mail read and move it, and exclude senders or text ([#1042](https://github.com/k2b-dev/cloud/issues/1042)) ([e6a3ded](https://github.com/k2b-dev/cloud/commit/e6a3dede32a6a702be6c8fb2da0de3b4de545a8f))
* **ui:** let the app area reach the window edge in the installed iPad app ([#1067](https://github.com/k2b-dev/cloud/issues/1067)) ([5d6493e](https://github.com/k2b-dev/cloud/commit/5d6493eb92a39fed8e6349e0587c0ce073bc7d71)), closes [#1049](https://github.com/k2b-dev/cloud/issues/1049)
* **ui:** one sidebar switcher for the current notebook, space, mailbox or base in every app ([#1059](https://github.com/k2b-dev/cloud/issues/1059)) ([9783993](https://github.com/k2b-dev/cloud/commit/9783993ffd04b327fc242c38a009a49a874a05e1)), closes [#1047](https://github.com/k2b-dev/cloud/issues/1047)


### Bug Fixes

* **ai:** find relevant memories for long messages too ([#1068](https://github.com/k2b-dev/cloud/issues/1068)) ([4a654ad](https://github.com/k2b-dev/cloud/commit/4a654ad605d74ce018a9b85bbe7ca11b0795abb3))
* **ai:** learn only about the person, skip sensitive data, keep project knowledge in projects, and use memories only when they matter ([#1062](https://github.com/k2b-dev/cloud/issues/1062)) ([e739ca3](https://github.com/k2b-dev/cloud/commit/e739ca38fec1a8f9dac44303b26eca2abd003357))
* **assistant:** build requested apps as Studio apps, quickly, instead of visualizations ([#1074](https://github.com/k2b-dev/cloud/issues/1074)) ([25409be](https://github.com/k2b-dev/cloud/commit/25409bef7810c7bea419c98fdf3f57ca0c6ad006)), closes [#1051](https://github.com/k2b-dev/cloud/issues/1051)
* **cloud:** keep outbox claims bounded when the outbox statistics are from an empty table ([#1070](https://github.com/k2b-dev/cloud/issues/1070)) ([2bc7772](https://github.com/k2b-dev/cloud/commit/2bc77727718a1b7e3c993e3a4f8c416cf4007ce6)), closes [#1046](https://github.com/k2b-dev/cloud/issues/1046)
* **ui:** sidebar switcher keeps app colors on phones, never covers or jumps around its trigger, and keeps one head height ([#1075](https://github.com/k2b-dev/cloud/issues/1075)) ([6eaef4b](https://github.com/k2b-dev/cloud/commit/6eaef4b7d46d1f94a38934eecd7b69011c7b2ad0))


### Performance Improvements

* **cloud:** render the app shell with at most four islands ([#1033](https://github.com/k2b-dev/cloud/issues/1033)) ([759266b](https://github.com/k2b-dev/cloud/commit/759266bc70bf702871832013dc3cfdaf98afff94))
* **cloud:** stop loading dayjs and big.js on pages that do not use them ([#1065](https://github.com/k2b-dev/cloud/issues/1065)) ([84fcc0b](https://github.com/k2b-dev/cloud/commit/84fcc0bb258aeb22f0e9152800c8c7411d82e65e))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ssr bumped from 0.15.0 to 0.15.1
    * @k2b/ui bumped from 0.23.0 to 0.24.0

## [0.32.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.31.0...npm-cloud-v0.32.0) (2026-10-12)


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
* **chat:** deliver live updates and recover after reconnects and gaps ([#1029](https://github.com/k2b-dev/cloud/issues/1029)) ([953aad1](https://github.com/k2b-dev/cloud/commit/953aad1bb7368f9acd6f2123e2b5d918a3923c38))
* **cloud-login:** approve Cloud actions from the Cloud Login app ([#973](https://github.com/k2b-dev/cloud/issues/973)) ([73eab63](https://github.com/k2b-dev/cloud/commit/73eab63fa6bafe4a840ed28adcf071f778d7c6ae))
* **cloud:** approve pending actions inside Cloud, in the owning app and in the Assistant ([#963](https://github.com/k2b-dev/cloud/issues/963)) ([cf15171](https://github.com/k2b-dev/cloud/commit/cf151710d46bceb04f21059f46179f63f1831c6f))
* **cloud:** keep Zod out of the mailbox first load and add a validator-free isCommandPath ([#1009](https://github.com/k2b-dev/cloud/issues/1009)) ([0843aec](https://github.com/k2b-dev/cloud/commit/0843aec9ec819891661e25d6d58d2d286757790e))
* **mail:** keep quotes and code blocks in sent Markdown mail ([#1022](https://github.com/k2b-dev/cloud/issues/1022)) ([ac68216](https://github.com/k2b-dev/cloud/commit/ac6821637c67bfbb6617c685cc2232d08d90a0b5))
* **ui:** give the detail panel the full height and drop page titles the sidebar already shows ([#1003](https://github.com/k2b-dev/cloud/issues/1003)) ([081daf9](https://github.com/k2b-dev/cloud/commit/081daf9c4497590c181648ac5d3f13de7cde5038))


### Bug Fixes

* **ai:** let the model repair a malformed tool call instead of ending the turn silently ([#968](https://github.com/k2b-dev/cloud/issues/968)) ([6e28096](https://github.com/k2b-dev/cloud/commit/6e28096c5985aca6f0319e45f906f8cac0c6d834)), closes [#833](https://github.com/k2b-dev/cloud/issues/833)
* **ai:** stop chat compaction when the model provider stalls ([#993](https://github.com/k2b-dev/cloud/issues/993)) ([7b938cd](https://github.com/k2b-dev/cloud/commit/7b938cdfe0c7bb51e58c62dbee599d6f6afbc368)), closes [#960](https://github.com/k2b-dev/cloud/issues/960) [#961](https://github.com/k2b-dev/cloud/issues/961)
* **cloud:** mark required flags in cld help and document Mail template variables ([#951](https://github.com/k2b-dev/cloud/issues/951)) ([c69438b](https://github.com/k2b-dev/cloud/commit/c69438b9c9df8e3e29849689bfb9afa7f4a1b11f))
* **cloud:** update the MCP SDK past its OAuth credential advisory ([#988](https://github.com/k2b-dev/cloud/issues/988)) ([c019fc5](https://github.com/k2b-dev/cloud/commit/c019fc50835773159c23ff7e59d1dc44344a3401))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.22.0 to 0.23.0

## [0.31.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.30.0...npm-cloud-v0.31.0) (2026-10-11)


### Features

* **ai:** ask once per website and per chat instead of for every request ([#861](https://github.com/k2b-dev/cloud/issues/861)) ([52fe800](https://github.com/k2b-dev/cloud/commit/52fe8003e1109c69b8f5e1c863da17145ae844a6))
* **ai:** write Studio source as top-level text so providers cannot cut files to their first line ([#940](https://github.com/k2b-dev/cloud/issues/940)) ([9557a82](https://github.com/k2b-dev/cloud/commit/9557a8244f2d5817f00f0418e6659f0f5fda3be9)), closes [#884](https://github.com/k2b-dev/cloud/issues/884)
* **assistant:** make cld assistant a comfortable line-based agent with permissions and more slash commands ([#938](https://github.com/k2b-dev/cloud/issues/938)) ([29b475d](https://github.com/k2b-dev/cloud/commit/29b475d6fbdcd1646cac063d634f24a24fb48a1b))
* **cli:** let plugins declare short module aliases and command shortcuts ([#947](https://github.com/k2b-dev/cloud/issues/947)) ([75b2ce2](https://github.com/k2b-dev/cloud/commit/75b2ce2bf9621efca926b269a95a3b1bad957e11))
* **cloud:** record every pending approval as one platform request with scope, binding and expiry ([#943](https://github.com/k2b-dev/cloud/issues/943)) ([e5d874c](https://github.com/k2b-dev/cloud/commit/e5d874c003144fd02116bbf2908f919e10915843))
* **cloud:** use the whole window on tablets and laptops, and show the way up to the pages above ([#908](https://github.com/k2b-dev/cloud/issues/908)) ([677cf5d](https://github.com/k2b-dev/cloud/commit/677cf5dbde0dd7f66f2f91a7826f3aad9ae6ea52))
* **dashboard:** one board of widgets in three sizes that people can arrange themselves ([#885](https://github.com/k2b-dev/cloud/issues/885)) ([0ff5872](https://github.com/k2b-dev/cloud/commit/0ff5872d5f558b41b27dfa43b50e7d3da6f4b67e))
* **mail:** keep phone links, let mailbox CSS win, and report what email removes from a message ([#946](https://github.com/k2b-dev/cloud/issues/946)) ([82132c0](https://github.com/k2b-dev/cloud/commit/82132c09bd1c95335973ac393a1de6f86ba78c25))
* **notebooks:** one sidebar instead of the Navigator and simple modes ([#916](https://github.com/k2b-dev/cloud/issues/916)) ([42df3f6](https://github.com/k2b-dev/cloud/commit/42df3f610df8daad48a0edaaec9984a6e7aa7cc0))
* **ui:** float the workspace detail panel instead of docking it ([#934](https://github.com/k2b-dev/cloud/issues/934)) ([cf25e0b](https://github.com/k2b-dev/cloud/commit/cf25e0b06f009dda6a8c51321bdfd7ce31e9147f))
* **ui:** keep drags from selecting page text on iPad ([#902](https://github.com/k2b-dev/cloud/issues/902)) ([d65a827](https://github.com/k2b-dev/cloud/commit/d65a827d24a8a7fa10589d07be52e8dc561a1ea4))


### Bug Fixes

* **ai:** align the expanded work flush left and fold repeated steps into one row ([#928](https://github.com/k2b-dev/cloud/issues/928)) ([ffa193b](https://github.com/k2b-dev/cloud/commit/ffa193be5202be3ae74908df3aa3897f701f929a))
* **ai:** show the status text of a running turn quietly so it does not look like the answer ([#933](https://github.com/k2b-dev/cloud/issues/933)) ([b0832f1](https://github.com/k2b-dev/cloud/commit/b0832f1c74ce8c8379167742ba86dc3dd25c5a77))
* **cloud:** keep Cloud pages within the window when vh is taller ([#880](https://github.com/k2b-dev/cloud/issues/880)) ([5fbe2dc](https://github.com/k2b-dev/cloud/commit/5fbe2dc414c38c48ea7ee7808b03fadf2199b036))
* **cloud:** keep pop-out windows and public displays within the window when vh is taller ([#948](https://github.com/k2b-dev/cloud/issues/948)) ([8670aa2](https://github.com/k2b-dev/cloud/commit/8670aa252abc81f67b8fe64720722d12637b0266)), closes [#881](https://github.com/k2b-dev/cloud/issues/881)
* **cloud:** only follow the way up to a URL on this origin ([#927](https://github.com/k2b-dev/cloud/issues/927)) ([8777efa](https://github.com/k2b-dev/cloud/commit/8777efa72de194e6958d16a514449280c43d4f59))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.21.0 to 0.22.0

## [0.30.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.29.1...npm-cloud-v0.30.0) (2026-10-10)


### ⚠ BREAKING CHANGES

* **mail:** let conversations have several assignees and grant access to assigned conversations only ([#830](https://github.com/k2b-dev/cloud/issues/830))

### Features

* **ai:** show charts directly in the chat without building an app ([#847](https://github.com/k2b-dev/cloud/issues/847)) ([18a129d](https://github.com/k2b-dev/cloud/commit/18a129dcb05d9ed4043a7a416b2c6cca727997c6))
* **capabilities:** let apps word their own approval and receipt sentences ([#846](https://github.com/k2b-dev/cloud/issues/846)) ([cc5a4d6](https://github.com/k2b-dev/cloud/commit/cc5a4d69d03f42f10ebd67b3b91ab0bd83c7386b)), closes [#811](https://github.com/k2b-dev/cloud/issues/811)
* **cloud:** let apps ship their own Assistant skills ([#840](https://github.com/k2b-dev/cloud/issues/840)) ([d0b1ac6](https://github.com/k2b-dev/cloud/commit/d0b1ac6db6d3199b072684704f84dc0a74d6a506))
* **cloud:** show Help only to people who may open the app ([#827](https://github.com/k2b-dev/cloud/issues/827)) ([cce4f28](https://github.com/k2b-dev/cloud/commit/cce4f280fc39e5b90647bccebef4ac2dbbde90dd))
* **dashboard:** stream widgets in as they load instead of failing the whole board ([#831](https://github.com/k2b-dev/cloud/issues/831)) ([e7ff2ce](https://github.com/k2b-dev/cloud/commit/e7ff2ce2c13a4a6e2e49fc4c2ef7b9a236ca78b9))
* **mail:** let conversations have several assignees and grant access to assigned conversations only ([#830](https://github.com/k2b-dev/cloud/issues/830)) ([631c73a](https://github.com/k2b-dev/cloud/commit/631c73a05bf8eafe74b0af61920237657678193a))


### Bug Fixes

* **ai:** keep code runs from failing while they wait for an approval ([#832](https://github.com/k2b-dev/cloud/issues/832)) ([cbdaa0f](https://github.com/k2b-dev/cloud/commit/cbdaa0fee308e890fd940b242d8d2ce6c78bc2f2))


### Performance Improvements

* keep Zod, KaTeX, Liquid and on-demand dialogs out of the shell and Mail first load ([#851](https://github.com/k2b-dev/cloud/issues/851)) ([90d919a](https://github.com/k2b-dev/cloud/commit/90d919ac1ab8ca65c8b99d0e7617824c73ce9e69))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.20.0 to 0.21.0

## [0.29.1](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.29.0...npm-cloud-v0.29.1) (2026-10-09)


### Bug Fixes

* **cloud:** document the Postgres outbox and public HTTPS fetch, and end an outbox batch with its claim ([#787](https://github.com/k2b-dev/cloud/issues/787)) ([d613448](https://github.com/k2b-dev/cloud/commit/d6134480ce7f2ce3f3fe1cd488a30896d76f3899))
* **scripts:** run one heavy check or test run per machine with bounded type checkers ([#791](https://github.com/k2b-dev/cloud/issues/791)) ([bbc4932](https://github.com/k2b-dev/cloud/commit/bbc493290e9088dbbf2c3f14b4ea141a6609eca5))
* **ui:** keep short table columns readable next to long ones ([#785](https://github.com/k2b-dev/cloud/issues/785)) ([4f12a78](https://github.com/k2b-dev/cloud/commit/4f12a7807795dc66e68e38d834bb7be4e8ed2967))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.19.0 to 0.20.0

## [0.29.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.28.0...npm-cloud-v0.29.0) (2026-10-09)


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
* save attachments into Files from Mail and other apps ([#765](https://github.com/k2b-dev/cloud/issues/765)) ([a6d9ae9](https://github.com/k2b-dev/cloud/commit/a6d9ae939a94886750904160ab904524b1e79d45))
* **spaces:** add task and event templates ([#764](https://github.com/k2b-dev/cloud/issues/764)) ([8c98ecd](https://github.com/k2b-dev/cloud/commit/8c98ecd44e17bf517554caad1c74eb9051d2b076))
* **spaces:** say which tasks are overdue in task lists ([#774](https://github.com/k2b-dev/cloud/issues/774)) ([9dcfb7e](https://github.com/k2b-dev/cloud/commit/9dcfb7e2040d1206ea634ffe4e0287811a8362b3))


### Bug Fixes

* **ai:** keep Assistant turns working when an older CLI offers retired client tools ([#760](https://github.com/k2b-dev/cloud/issues/760)) ([f9598e7](https://github.com/k2b-dev/cloud/commit/f9598e74585ef1c358bb5fb64fe426ef7283f6f9))
* **ai:** keep scheduled runs inside their grants instead of failing on a tool they may not use ([#776](https://github.com/k2b-dev/cloud/issues/776)) ([5b1f50e](https://github.com/k2b-dev/cloud/commit/5b1f50eae763bc74165dbb06812632530e1fcc28))
* **ai:** offer audio transcription only when it can run and say why when it cannot ([#748](https://github.com/k2b-dev/cloud/issues/748)) ([f63fc3f](https://github.com/k2b-dev/cloud/commit/f63fc3fcb10cd45b546437ac89a41e7f0effcba1))
* **ai:** stop learning from archived chats ([#743](https://github.com/k2b-dev/cloud/issues/743)) ([28e8ba1](https://github.com/k2b-dev/cloud/commit/28e8ba134d1a8795c9fab2a0e1cf32cca43f543b))
* **assistant:** keep CLI replies readable and chat titles as given ([#761](https://github.com/k2b-dev/cloud/issues/761)) ([c20e88c](https://github.com/k2b-dev/cloud/commit/c20e88c9e4ffe0dc9de60a3e45301a518913c58e))
* **gateway:** keep proxied requests on the app's own origin ([#777](https://github.com/k2b-dev/cloud/issues/777)) ([01ab1b4](https://github.com/k2b-dev/cloud/commit/01ab1b463db5f86e31e0571ddc5033b9e7e083e0))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.18.0 to 0.19.0

## [0.28.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.27.0...npm-cloud-v0.28.0) (2026-10-08)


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
* **notifications:** deliver email through the default sender profile ([#725](https://github.com/k2b-dev/cloud/issues/725)) ([ab9f999](https://github.com/k2b-dev/cloud/commit/ab9f999aad1437b42ce685fe41a37bcde54ccf04))
* **ui:** calm reference pills and quiet links in every Markdown view ([#733](https://github.com/k2b-dev/cloud/issues/733)) ([4b00e92](https://github.com/k2b-dev/cloud/commit/4b00e92e52a9a54e28b4020732e96fe830d46be9))
* **ui:** drop files anywhere on the page, not into a thin strip ([#718](https://github.com/k2b-dev/cloud/issues/718)) ([732e64a](https://github.com/k2b-dev/cloud/commit/732e64a49cacf2fcd2608200a18da6815cba2a75))


### Bug Fixes

* **core:** keep Core boot migrations from failing when replicas race on a new schema ([#732](https://github.com/k2b-dev/cloud/issues/732)) ([6c07b51](https://github.com/k2b-dev/cloud/commit/6c07b516fbdb9008f63baed4588c7831943e568b))
* **spaces:** confirm saved blockers and say how many people a task really has ([#736](https://github.com/k2b-dev/cloud/issues/736)) ([c481d05](https://github.com/k2b-dev/cloud/commit/c481d05e2143629b0e46c3693c1358a57b4a564f))
* **ui:** give table lines and hover highlights one consistent width ([#722](https://github.com/k2b-dev/cloud/issues/722)) ([e9bd63e](https://github.com/k2b-dev/cloud/commit/e9bd63e84a6208cdca8e2f0b947a720823da142e))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.17.0 to 0.18.0

## [0.27.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.26.0...npm-cloud-v0.27.0) (2026-10-07)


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


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.16.0 to 0.17.0

## [0.26.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.25.0...npm-cloud-v0.26.0) (2026-10-07)


### ⚠ BREAKING CHANGES

* **ai:** fold finished work into one summary line ([#692](https://github.com/k2b-dev/cloud/issues/692))

### Features

* **access:** show who a group grant actually reaches in the access editor ([#697](https://github.com/k2b-dev/cloud/issues/697)) ([4d0e8b1](https://github.com/k2b-dev/cloud/commit/4d0e8b1a84e67ba5f103881edea9d6bf35682ff3)), closes [#688](https://github.com/k2b-dev/cloud/issues/688)
* **ai:** fold finished work into one summary line ([#692](https://github.com/k2b-dev/cloud/issues/692)) ([b4cd708](https://github.com/k2b-dev/cloud/commit/b4cd708d85581db60c51ebd7a863ea77c32cefca))
* **ai:** retry transient model provider errors ([#687](https://github.com/k2b-dev/cloud/issues/687)) ([5228701](https://github.com/k2b-dev/cloud/commit/5228701e5affb38fe22e6a166dc973ba244c3a48))


### Bug Fixes

* **ai:** show capabilities and approvals in the reader's language ([#682](https://github.com/k2b-dev/cloud/issues/682)) ([2c70089](https://github.com/k2b-dev/cloud/commit/2c700894d34f4b0ef5608931433f41a749dc9a10))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.15.0 to 0.16.0

## [0.25.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.24.0...npm-cloud-v0.25.0) (2026-10-06)


### Features

* **access:** keep at least one manager and show people by name in Grids access ([#677](https://github.com/k2b-dev/cloud/issues/677)) ([6a4aa5c](https://github.com/k2b-dev/cloud/commit/6a4aa5ca207341363af43438269e6bdd04f37b76))
* **browser:** attach files from Cloud apps through one source chooser ([#672](https://github.com/k2b-dev/cloud/issues/672)) ([be21047](https://github.com/k2b-dev/cloud/commit/be21047cabbe011445242a62636fac25fcb3b33f))


### Bug Fixes

* **i18n:** name the admin area Administration in German ([#670](https://github.com/k2b-dev/cloud/issues/670)) ([31d3f56](https://github.com/k2b-dev/cloud/commit/31d3f569b3a8928250a1476e3d3e060ab81c67a6))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.14.0 to 0.15.0

## [0.24.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.23.0...npm-cloud-v0.24.0) (2026-10-06)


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
* **live:** resync returning subscriptions after access changes they missed ([#666](https://github.com/k2b-dev/cloud/issues/666)) ([7850a18](https://github.com/k2b-dev/cloud/commit/7850a183a1a374bde9e8a48b66b4bbe1a3aa6316))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.13.0 to 0.14.0

## [0.23.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.22.0...npm-cloud-v0.23.0) (2026-10-05)


### Features

* **cloud:** keep live updates quiet when a background tab returns ([#570](https://github.com/k2b-dev/cloud/issues/570)) ([#583](https://github.com/k2b-dev/cloud/issues/583)) ([b075650](https://github.com/k2b-dev/cloud/commit/b0756506e8b42d13e0d50b6138ddf8d2d772d56c))
* **cloud:** let applications add pages to the mobile app ([#609](https://github.com/k2b-dev/cloud/issues/609)) ([bd64ddb](https://github.com/k2b-dev/cloud/commit/bd64ddb620b4597df336b4410019d4392e819461))
* **cloud:** pair phones with long-lived app sessions ([#602](https://github.com/k2b-dev/cloud/issues/602)) ([cdea338](https://github.com/k2b-dev/cloud/commit/cdea3389f00c73d247ab431f919ccb2a19fbdb83))
* **events:** write live updates in the domain transaction through one platform outbox ([#599](https://github.com/k2b-dev/cloud/issues/599)) ([864f459](https://github.com/k2b-dev/cloud/commit/864f459465f7c39a0af21b053fa7a6504af987c2))
* **live:** serve live channels over one socket per app and check access at delivery ([#610](https://github.com/k2b-dev/cloud/issues/610)) ([2a77a14](https://github.com/k2b-dev/cloud/commit/2a77a14583f407e02887497b50e755eb60ededab))
* **pwa:** add the installable mobile app ([#605](https://github.com/k2b-dev/cloud/issues/605)) ([27e42cc](https://github.com/k2b-dev/cloud/commit/27e42cc1eccaf4b1943645fcb7cf34855507bc22))


### Bug Fixes

* **ai:** stop the turn stream when access ends and report errors instead of retrying forever ([#606](https://github.com/k2b-dev/cloud/issues/606)) ([b6f6fb5](https://github.com/k2b-dev/cloud/commit/b6f6fb57ea3974e3ef4d0df0b910b4b63789202e))
* **events:** keep live updates flowing under load and behind one busy key ([#620](https://github.com/k2b-dev/cloud/issues/620)) ([a6a15bf](https://github.com/k2b-dev/cloud/commit/a6a15bf3e7ac37ffc514b63768c94fa53ef9d034))
* give every detail panel section the same flat frame, comments included ([#592](https://github.com/k2b-dev/cloud/issues/592)) ([42e81a6](https://github.com/k2b-dev/cloud/commit/42e81a6a6d9ff36d01fda71b73ac23b5a423795c))
* **live:** stop live engine timers before Sync shuts down ([#637](https://github.com/k2b-dev/cloud/issues/637)) ([390c15a](https://github.com/k2b-dev/cloud/commit/390c15ae92a781a21f82d94ee018fd2a2dc07a44))
* **mail:** share one live connection per tab for the mailbox, composer and dialogs ([#630](https://github.com/k2b-dev/cloud/issues/630)) ([da155cf](https://github.com/k2b-dev/cloud/commit/da155cf1d00cc564c343bc24a59540ff95b69bf3))
* **pwa:** open app pages on the first tap and check off tasks instantly ([#622](https://github.com/k2b-dev/cloud/issues/622)) ([0c063eb](https://github.com/k2b-dev/cloud/commit/0c063ebcd856cfd4991a2830d0fc940bd4cdf9ec))
* **ui:** keep icons the same width while the icon font loads ([#581](https://github.com/k2b-dev/cloud/issues/581)) ([cb58bbc](https://github.com/k2b-dev/cloud/commit/cb58bbc157f8f838c442d4c06036701358ff27f5))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.12.0 to 0.13.0

## [0.22.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.21.1...npm-cloud-v0.22.0) (2026-10-03)


### Features

* **ui:** calmer Markdown tables, quotes and code ([#561](https://github.com/k2b-dev/cloud/issues/561)) ([666ebae](https://github.com/k2b-dev/cloud/commit/666ebae2669bcc2054ed964dab64231464ab54e5))
* **ui:** group dialog sections without frames ([#558](https://github.com/k2b-dev/cloud/issues/558)) ([e6ec679](https://github.com/k2b-dev/cloud/commit/e6ec67959355bbca8c296b1cd64d76714dc9a402))
* **ui:** show toasts as one calm line ([#536](https://github.com/k2b-dev/cloud/issues/536)) ([8b3b358](https://github.com/k2b-dev/cloud/commit/8b3b358ee3c627e5b58cd037d7cee3bbb8c5f692))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.11.0 to 0.12.0

## [0.21.1](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.21.0...npm-cloud-v0.21.1) (2026-10-01)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.10.0 to 0.11.0

## [0.21.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.20.0...npm-cloud-v0.21.0) (2026-10-01)


### ⚠ BREAKING CHANGES

* **assistant:** the exported browser-safe type `AiChatQuotaSnapshot` and `GET /api/ai/quotas` (and `getAiChatQuotas()`) no longer carry money: `unit`, `limit`, `used`, `input`, `output`, and `estimated` are gone. Each balance is now `{ scope, unlimited, usedPercent, resetsAt }`. `usedPercent` is a whole number from 0 to 100, reaches 100 only when the allowance is used up, and is `null` when the allowance is unlimited or cannot be measured. Administrators still configure allowances in money in the admin settings, and the administrator endpoints keep amounts.

### Features

* **assistant:** show chat usage as a quiet ring without money ([#486](https://github.com/k2b-dev/cloud/issues/486)) ([27f6b77](https://github.com/k2b-dev/cloud/commit/27f6b7721c44d5328387c5cdfa99b1473f22a84a))
* **cloud:** show sign-in and other simple pages without a card on phones ([#481](https://github.com/k2b-dev/cloud/issues/481)) ([d6a805e](https://github.com/k2b-dev/cloud/commit/d6a805e462f968a1c472ef0289fee3d74f8c8a2c))
* **ui:** keep focus rings visible inside clipping containers ([#484](https://github.com/k2b-dev/cloud/issues/484)) ([b5051f9](https://github.com/k2b-dev/cloud/commit/b5051f99cd6238c12cd7f99aac1e25803a488b8a))


### Bug Fixes

* **cloud:** keep focus rings whole on flat standalone cards on phones ([#498](https://github.com/k2b-dev/cloud/issues/498)) ([ecd61ee](https://github.com/k2b-dev/cloud/commit/ecd61ee52cd56e0015949f7334b76128af449697))
* **cloud:** keep starting until NATS and JetStream answer instead of staying unhealthy ([#482](https://github.com/k2b-dev/cloud/issues/482)) ([d3c8cdc](https://github.com/k2b-dev/cloud/commit/d3c8cdc61c4d1914756724cdfb91c3f40e7e1ec5))
* **cloud:** preload the Latin Plex faces so pages keep their first-frame layout ([#483](https://github.com/k2b-dev/cloud/issues/483)) ([82bbf3f](https://github.com/k2b-dev/cloud/commit/82bbf3fa65bcc00178b400f2f28ebba5b5e28823))
* **cloud:** show each service account's kind the same way in access editors, pickers, and cost limits ([#488](https://github.com/k2b-dev/cloud/issues/488)) ([89f9db9](https://github.com/k2b-dev/cloud/commit/89f9db99f7091d9b1001e27d24197538308f3cc4))
* keep phone footers on finger-sized targets with a compact language and theme control ([#510](https://github.com/k2b-dev/cloud/issues/510)) ([2a2f564](https://github.com/k2b-dev/cloud/commit/2a2f564fd3ae0bfc5f0f928ec3bcf36dbcd23a4f))
* **ui:** give icon-only controls a tooltip with their label ([#497](https://github.com/k2b-dev/cloud/issues/497)) ([f3119bc](https://github.com/k2b-dev/cloud/commit/f3119bc687158c0209699273e77798ab08b53664))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.9.1 to 0.10.0

## [0.20.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.19.0...npm-cloud-v0.20.0) (2026-09-30)


### ⚠ BREAKING CHANGES

* **files:** remove the legacy Files app ([#465](https://github.com/k2b-dev/cloud/issues/465))

### Features

* **cloud:** document the real validation error in every OpenAPI route ([#459](https://github.com/k2b-dev/cloud/issues/459)) ([d2a080d](https://github.com/k2b-dev/cloud/commit/d2a080db520577bad87bf77a375fa25cd489058e))
* **cloud:** end public minimal pages with legal links and labeled language and theme settings ([#446](https://github.com/k2b-dev/cloud/issues/446)) ([163cc8f](https://github.com/k2b-dev/cloud/commit/163cc8fd9e64228eb385f2088f40ac50af2f63f2))
* **cloud:** move to @k2b/sync 7 and bound dead-letter storage for topics ([#467](https://github.com/k2b-dev/cloud/issues/467)) ([e4c2397](https://github.com/k2b-dev/cloud/commit/e4c2397897e3eac6dfd81afabeae98b4319d399b))
* **cloud:** reserve small JetStream budgets for Sync jobs and queues by default ([#449](https://github.com/k2b-dev/cloud/issues/449)) ([8304632](https://github.com/k2b-dev/cloud/commit/830463293e3361b808d3daab6bf5f4b6db30938f)), closes [#362](https://github.com/k2b-dev/cloud/issues/362)
* **cloud:** set the Gotenberg URL from GOTENBERG_URL ([#456](https://github.com/k2b-dev/cloud/issues/456)) ([e49fadc](https://github.com/k2b-dev/cloud/commit/e49fadcbbb27fb7d00058f12678ce0f79843d7c6))
* **files:** remove the legacy Files app ([#465](https://github.com/k2b-dev/cloud/issues/465)) ([f6a6a2f](https://github.com/k2b-dev/cloud/commit/f6a6a2fb41337044611e83d7b0de478d56159de3))
* **notebooks:** render info boxes and other note blocks in PDF exports ([#444](https://github.com/k2b-dev/cloud/issues/444)) ([2602a44](https://github.com/k2b-dev/cloud/commit/2602a44b4ad437718a746b208113e980af191eb9))


### Bug Fixes

* **cloud:** form ligatures in report PDFs ([#452](https://github.com/k2b-dev/cloud/issues/452)) ([d88e867](https://github.com/k2b-dev/cloud/commit/d88e867a30fe92a002e2adb5b506c4ec956a5019))
* **cloud:** pick the first supported language from the browser ([#450](https://github.com/k2b-dev/cloud/issues/450)) ([51a18da](https://github.com/k2b-dev/cloud/commit/51a18da275968482d7968500731035e85459b9a2))
* **cloud:** stop app pages from coming back stale from the browser cache ([#442](https://github.com/k2b-dev/cloud/issues/442)) ([5669879](https://github.com/k2b-dev/cloud/commit/566987982580284f1a56d966287861e7ebe7d74f))
* **deps:** move to @k2b/stdlib 0.27.0 and show dates in each locale's order ([#472](https://github.com/k2b-dev/cloud/issues/472)) ([163ace1](https://github.com/k2b-dev/cloud/commit/163ace136dd89d587a700d579df9a42502d71f60))
* **deps:** move to marked 18 ([#474](https://github.com/k2b-dev/cloud/issues/474)) ([5dd1d3a](https://github.com/k2b-dev/cloud/commit/5dd1d3aca52b03744fc0059fc5619a32e9972143)), closes [#463](https://github.com/k2b-dev/cloud/issues/463)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.9.0 to 0.9.1

## [0.19.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.18.0...npm-cloud-v0.19.0) (2026-09-29)


### Features

* **cloud:** give rendered PDFs their document title instead of a random file name ([#431](https://github.com/k2b-dev/cloud/issues/431)) ([325ce15](https://github.com/k2b-dev/cloud/commit/325ce1543eedda32b66eec36e2c43a98867c7255))


### Bug Fixes

* **cloud:** keep Tailwind utilities above the property fallback layer in older browsers ([#426](https://github.com/k2b-dev/cloud/issues/426)) ([6729676](https://github.com/k2b-dev/cloud/commit/672967631f061eaee49ca8f87379801568ece666))
* **mail:** insert template placeholders as plain text and send links without brackets ([#394](https://github.com/k2b-dev/cloud/issues/394)) ([61145ab](https://github.com/k2b-dev/cloud/commit/61145abf68fe2c8fce5b927ae2a38562dc70e508))
* **notebooks:** keep phone menu folds and settings categories usable on narrow screens ([#416](https://github.com/k2b-dev/cloud/issues/416)) ([4bedff0](https://github.com/k2b-dev/cloud/commit/4bedff059361d3f711e60d94a4f4fad5ef85da29))
* **ui:** keep phone header and settings close touch targets finger-sized without overlap ([#424](https://github.com/k2b-dev/cloud/issues/424)) ([9024d79](https://github.com/k2b-dev/cloud/commit/9024d7948687182472381dd1063301a975ae02a3))
* **ui:** keep phone tap areas clear of neighbouring controls and give the header Home link a finger-sized target ([#433](https://github.com/k2b-dev/cloud/issues/433)) ([b0be346](https://github.com/k2b-dev/cloud/commit/b0be34624d7840f0f4e87a4691958b9a47b899d5))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.8.0 to 0.9.0

## [0.18.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.17.0...npm-cloud-v0.18.0) (2026-09-28)


### Features

* **accounts:** allow local accounts without email when enabled ([#371](https://github.com/k2b-dev/cloud/issues/371)) ([9b46e69](https://github.com/k2b-dev/cloud/commit/9b46e6964d558eeee8af77e132707cf5cfc79400))
* **accounts:** let admins revoke a user's paired sign-in devices ([#369](https://github.com/k2b-dev/cloud/issues/369)) ([a0ac811](https://github.com/k2b-dev/cloud/commit/a0ac8115b555172b042051a63abb27170344867b))
* **assistant:** turn HTML with CSS into PDF ([#367](https://github.com/k2b-dev/cloud/issues/367)) ([f3467ea](https://github.com/k2b-dev/cloud/commit/f3467eadb0649f6f28b6e0f36599195626eed994))
* **cloud:** render every HTML-to-PDF path offline ([#354](https://github.com/k2b-dev/cloud/issues/354)) ([5c2f159](https://github.com/k2b-dev/cloud/commit/5c2f159439b3b3c8a8d69651d051e1043c388597))
* **pwa-auth:** show which account each connected Cloud signs in ([#358](https://github.com/k2b-dev/cloud/issues/358)) ([a123878](https://github.com/k2b-dev/cloud/commit/a123878ce8b1cde33130bce98dc758a897a78603))


### Bug Fixes

* **cloud:** use the flat app background on phones in dark mode ([#376](https://github.com/k2b-dev/cloud/issues/376)) ([b8c465f](https://github.com/k2b-dev/cloud/commit/b8c465f7d7309d97412dd9c9cfb97658d090f1e0))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.7.0 to 0.8.0

## [0.17.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.16.1...npm-cloud-v0.17.0) (2026-09-27)


### Features

* **assistant:** delete chat files from the Files list ([#347](https://github.com/k2b-dev/cloud/issues/347)) ([5246601](https://github.com/k2b-dev/cloud/commit/52466014b27cc5405041ecfe4a8c01fe9709483a))


### Bug Fixes

* **cloud:** keep lone reasoning rows at the full chat column width ([#340](https://github.com/k2b-dev/cloud/issues/340)) ([cc85a41](https://github.com/k2b-dev/cloud/commit/cc85a41f9670f51656eaab2bdcfb63a4ae13c07e))
* **test:** delete the Sync namespaces integration tests leave on the broker ([#328](https://github.com/k2b-dev/cloud/issues/328)) ([42709f2](https://github.com/k2b-dev/cloud/commit/42709f232cd8bd1489b32f5db40f09781b370edd))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.6.3 to 0.7.0

## [0.16.1](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.16.0...npm-cloud-v0.16.1) (2026-09-27)


### Bug Fixes

* **cloud:** keep mixed token colors in compiled stylesheets ([#319](https://github.com/k2b-dev/cloud/issues/319)) ([9b9e937](https://github.com/k2b-dev/cloud/commit/9b9e937fcb10cc8cff9be794e42f851d1993ec28)), closes [#315](https://github.com/k2b-dev/cloud/issues/315)
* **cloud:** keep the PDF decoder within its memory limit on many-core hosts ([#318](https://github.com/k2b-dev/cloud/issues/318)) ([94cb4ff](https://github.com/k2b-dev/cloud/commit/94cb4ffd73f1f12f2a8e9d06a3174fa12bf004f6)), closes [#314](https://github.com/k2b-dev/cloud/issues/314)
* **cloud:** show agent and standalone service-account grants in access list tables ([#306](https://github.com/k2b-dev/cloud/issues/306)) ([4114ccf](https://github.com/k2b-dev/cloud/commit/4114ccf921215a56be2545c86a54b7ca3e4a1c36)), closes [#295](https://github.com/k2b-dev/cloud/issues/295)
* **cloud:** stop page content from shifting when the scrollbar appears ([#309](https://github.com/k2b-dev/cloud/issues/309)) ([aef9539](https://github.com/k2b-dev/cloud/commit/aef9539bb169a87693f24d98a7783df116d4c80e)), closes [#287](https://github.com/k2b-dev/cloud/issues/287)

## [0.16.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.15.0...npm-cloud-v0.16.0) (2026-09-26)


### ⚠ BREAKING CHANGES

* **cli:** write the cloud-cli agent skill with every installed module's references ([#265](https://github.com/k2b-dev/cloud/issues/265))
* **cli:** serve every first-party module as a plugin of its application ([#261](https://github.com/k2b-dev/cloud/issues/261))

### Features

* **cli:** serve every first-party module as a plugin of its application ([#261](https://github.com/k2b-dev/cloud/issues/261)) ([40a9690](https://github.com/k2b-dev/cloud/commit/40a9690ce5843a08bbc60e5117fb967be9e51396))
* **cli:** write the cloud-cli agent skill with every installed module's references ([#265](https://github.com/k2b-dev/cloud/issues/265)) ([f02142d](https://github.com/k2b-dev/cloud/commit/f02142d56db75451401e304bf9e96e0bdbd336ea))
* **cloud:** serve each app's cld plugin and skill references from the app ([#253](https://github.com/k2b-dev/cloud/issues/253)) ([c89ffa0](https://github.com/k2b-dev/cloud/commit/c89ffa0d4dd6406d9d0246844ff307a0f31c6e54))
* **core:** merge the account overview into the profile page ([#260](https://github.com/k2b-dev/cloud/issues/260)) ([8eb4540](https://github.com/k2b-dev/cloud/commit/8eb45401efc55ff470fa8e51e1ef9488adb39988))


### Bug Fixes

* **core:** polish account pages and settings source labels ([#259](https://github.com/k2b-dev/cloud/issues/259)) ([c73dbf8](https://github.com/k2b-dev/cloud/commit/c73dbf80b3bd345b8aa5036ef0f5d99f3fc51d5a))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.6.2 to 0.6.3

## [0.15.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.14.0...npm-cloud-v0.15.0) (2026-09-26)


### Features

* **cli:** share the command convention and address parsing for app CLIs ([#244](https://github.com/k2b-dev/cloud/issues/244)) ([3567c29](https://github.com/k2b-dev/cloud/commit/3567c29be73fd11522cde91516b0da119366ea51))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.6.1 to 0.6.2

## [0.14.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.13.0...npm-cloud-v0.14.0) (2026-09-25)


### Features

* **cloud:** send sign-in push hints to paired devices ([#232](https://github.com/k2b-dev/cloud/issues/232)) ([7227cff](https://github.com/k2b-dev/cloud/commit/7227cff17d30bb31ed7ae8bedfc327e934aa27dc))
* **notebooks:** show callout blocks with colour only ([#226](https://github.com/k2b-dev/cloud/issues/226)) ([e75336d](https://github.com/k2b-dev/cloud/commit/e75336dc59f29d0b9f80a3b2bd58ae9039132ea1))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.6.0 to 0.6.1

## [0.13.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.12.0...npm-cloud-v0.13.0) (2026-09-24)


### Features

* **accounts:** capitalise group names for display in German ([#202](https://github.com/k2b-dev/cloud/issues/202)) ([08b34e9](https://github.com/k2b-dev/cloud/commit/08b34e9a5d7e57da8d406a88b1c85644ba7cb0b1))
* **accounts:** hide personal Linux groups from group lists and pickers by default ([#197](https://github.com/k2b-dev/cloud/issues/197)) ([1e640c4](https://github.com/k2b-dev/cloud/commit/1e640c453cdb83bb87f8f405cb93b843f71ac475))


### Bug Fixes

* **cloud:** bound automatic page reloads so live errors cannot loop ([#221](https://github.com/k2b-dev/cloud/issues/221)) ([cd513d8](https://github.com/k2b-dev/cloud/commit/cd513d8f4220612a966ffc5517d4e4e05dd944b5))
* **core:** delete passkeys reliably and explain failures ([#203](https://github.com/k2b-dev/cloud/issues/203)) ([b72e51f](https://github.com/k2b-dev/cloud/commit/b72e51f6c3ec1b2004be0509c400f1787abe13d6))
* **core:** finish app sign-in immediately without flashing the form ([#191](https://github.com/k2b-dev/cloud/issues/191)) ([074825d](https://github.com/k2b-dev/cloud/commit/074825df64a25681787b848be83b668dd37c044b))
* **ui:** align entity search results left with the action on the right ([#192](https://github.com/k2b-dev/cloud/issues/192)) ([8f34e22](https://github.com/k2b-dev/cloud/commit/8f34e22db573839de5831992d8f9a5d6e00a9ed1))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.5.1 to 0.6.0

## [0.12.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.11.1...npm-cloud-v0.12.0) (2026-09-23)


### Features

* **notebooks:** render diagrams with mermaid 12 ([#181](https://github.com/k2b-dev/cloud/issues/181)) ([5a41b0a](https://github.com/k2b-dev/cloud/commit/5a41b0a47537bae93daa3ddd26aa04c5014462db))


### Bug Fixes

* **cloud:** recover stalled live connections when a tab or network returns ([#184](https://github.com/k2b-dev/cloud/issues/184)) ([230c402](https://github.com/k2b-dev/cloud/commit/230c4026cf11cd353127664e1157b872c3f1cccb))
* page notifications, bases and telemetry with a stable order ([#182](https://github.com/k2b-dev/cloud/issues/182)) ([b04cffb](https://github.com/k2b-dev/cloud/commit/b04cffb535b244562ff5f29d6e5e044d7219852d))

## [0.11.1](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.11.0...npm-cloud-v0.11.1) (2026-09-23)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.5.0 to 0.5.1

## [0.11.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.10.2...npm-cloud-v0.11.0) (2026-09-23)


### Features

* **notebooks:** share one Yjs log across notes so JetStream reservations stay constant ([#168](https://github.com/k2b-dev/cloud/issues/168)) ([977d1d2](https://github.com/k2b-dev/cloud/commit/977d1d2d0b91b53caa408f9f4d61db0876f06f05))

## [0.10.2](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.10.1...npm-cloud-v0.10.2) (2026-09-23)


### Bug Fixes

* **ai:** explain which setting blocks removing a model profile ([#139](https://github.com/k2b-dev/cloud/issues/139)) ([45aafcd](https://github.com/k2b-dev/cloud/commit/45aafcd930bdab910bfba1904c9a988c0dd68ce1))

## [0.10.1](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.10.0...npm-cloud-v0.10.1) (2026-09-22)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.4.2 to 0.5.0

## [0.10.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.9.1...npm-cloud-v0.10.0) (2026-09-22)


### Features

* **ai:** show hosted reasoning streams and keep per-call timings and errors ([#122](https://github.com/k2b-dev/cloud/issues/122)) ([f6d781f](https://github.com/k2b-dev/cloud/commit/f6d781fadcad4c2ef426a3ece2d280c0a9c9abc4))
* **assistant:** write ODS workbooks in code mode ([#113](https://github.com/k2b-dev/cloud/issues/113)) ([163e285](https://github.com/k2b-dev/cloud/commit/163e28514ffe103741ce5e0c404e16034a48580b)), closes [#112](https://github.com/k2b-dev/cloud/issues/112)
* **grids:** return download links for every generated document ([#114](https://github.com/k2b-dev/cloud/issues/114)) ([5e3cbe2](https://github.com/k2b-dev/cloud/commit/5e3cbe22cefdc5f14d2c10623fc60c057f2b6a73))


### Bug Fixes

* **ai:** resolve Unicode-equivalent file names consistently ([#121](https://github.com/k2b-dev/cloud/issues/121)) ([70a0d78](https://github.com/k2b-dev/cloud/commit/70a0d78c548cb2db8212eef2605b93302ed7e207)), closes [#119](https://github.com/k2b-dev/cloud/issues/119)

## [0.9.1](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.9.0...npm-cloud-v0.9.1) (2026-09-22)


### Bug Fixes

* **accounts:** keep user deletion from failing after the row is gone ([#111](https://github.com/k2b-dev/cloud/issues/111)) ([a6b67d7](https://github.com/k2b-dev/cloud/commit/a6b67d77db0c25a535fced0e616cb50db6d61b05)), closes [#107](https://github.com/k2b-dev/cloud/issues/107)
* **cloud:** give the mobile launchpad the full sheet when an app has no menu ([#106](https://github.com/k2b-dev/cloud/issues/106)) ([c58af23](https://github.com/k2b-dev/cloud/commit/c58af233e73f3ee1fe355b9b94c0b54b35742109)), closes [#101](https://github.com/k2b-dev/cloud/issues/101)
* **filesv2:** resolve bundled document templates and name the failing step ([#104](https://github.com/k2b-dev/cloud/issues/104)) ([18bd9fd](https://github.com/k2b-dev/cloud/commit/18bd9fdeb38df023286ed8ccc67b54576fb2eb48)), closes [#100](https://github.com/k2b-dev/cloud/issues/100)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.4.1 to 0.4.2

## [0.9.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.8.0...npm-cloud-v0.9.0) (2026-09-22)


### Features

* **cloud:** ship server-side application assets with the bundle ([#73](https://github.com/k2b-dev/cloud/issues/73)) ([52f818c](https://github.com/k2b-dev/cloud/commit/52f818cb4a627e55ee77e140493391357c6fd15e)), closes [#66](https://github.com/k2b-dev/cloud/issues/66)
* **core:** request sign-in links with the username ([#64](https://github.com/k2b-dev/cloud/issues/64)) ([e487187](https://github.com/k2b-dev/cloud/commit/e487187acc14f5fc57ebcada1f7fb85c236bcce2)), closes [#62](https://github.com/k2b-dev/cloud/issues/62)


### Bug Fixes

* **cloud:** make revoke-during-verification API key test deterministic ([#58](https://github.com/k2b-dev/cloud/issues/58)) ([5caf896](https://github.com/k2b-dev/cloud/commit/5caf896ea3dbe3ca98bf97ebe4908c1516bbf6af))
* **mail:** keep the workspace route relative across SSR hydration ([#90](https://github.com/k2b-dev/cloud/issues/90)) ([ccbd143](https://github.com/k2b-dev/cloud/commit/ccbd143df212065180c1c860f7e4cbe006cbfe54)), closes [#86](https://github.com/k2b-dev/cloud/issues/86)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.4.0 to 0.4.1

## [0.8.0](https://github.com/k2b-dev/cloud/compare/npm-cloud-v0.7.0...npm-cloud-v0.8.0) (2026-09-21)


### Features

* adopt a release train with gated CI and one configuration model ([7fa46ac](https://github.com/k2b-dev/cloud/commit/7fa46ac88f7af9fe5c58152beae2bda5180fcd55))
* **assistant:** run scheduled code with task-scoped grants ([#33](https://github.com/k2b-dev/cloud/issues/33)) ([391572e](https://github.com/k2b-dev/cloud/commit/391572e5c62341f735bea12bc9f099758531691b)), closes [#15](https://github.com/k2b-dev/cloud/issues/15)
* **filesv2:** download private files from resource references ([35e3d7f](https://github.com/k2b-dev/cloud/commit/35e3d7f834d2ddbc27bcaecc2d3f2d80038b4489))
* **grids:** download document folders and expose authenticated file links ([#23](https://github.com/k2b-dev/cloud/issues/23)) ([fb2725a](https://github.com/k2b-dev/cloud/commit/fb2725afb463f42224f8f616d9684873641d8837))


### Bug Fixes

* **ai:** rank fuzzy name matches above description hits in skill search ([#35](https://github.com/k2b-dev/cloud/issues/35)) ([92b620f](https://github.com/k2b-dev/cloud/commit/92b620f375afbf842d14a8993a5fd969511e8d74)), closes [#34](https://github.com/k2b-dev/cloud/issues/34)
* **cloud:** re-enable the request-cache outage test ([#24](https://github.com/k2b-dev/cloud/issues/24)) ([03d6b49](https://github.com/k2b-dev/cloud/commit/03d6b49963680708d29508850f91c798c44ea7ea)), closes [#9](https://github.com/k2b-dev/cloud/issues/9)
* **core:** answer 401 for an invalid emergency recovery token ([#30](https://github.com/k2b-dev/cloud/issues/30)) ([40d45fd](https://github.com/k2b-dev/cloud/commit/40d45fdc2c1072009e5103710f0ab42a35d897c4)), closes [#4](https://github.com/k2b-dev/cloud/issues/4)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.3.0 to 0.4.0
