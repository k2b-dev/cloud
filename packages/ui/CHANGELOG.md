# Changelog

## 0.86.0

### Minor Changes

- d4380fa: In a dialog that collects changes, such as the one for access, the line with **Discard** and **Save** is low: 44 px instead of 76 px, and 52 px on phones and touch screens. Its buttons still react on 44 px there. The access dialog shows **Close** in the same line while nothing is open, so its foot keeps its height at the first change. After a failed save, the line grows over the end of the content. The buttons and what you read stay where they are, and the field you are writing in is never covered.
  
  In `@k2b/ui/v2`, an `UnsavedBar` that is the `foot` of a `Dialog`, or stands directly in it, gets this line without a change. Inside an element of your own there, such as a `<div>`, the bar looks and works as before. Two options are new. `idle` says what stands in the line while nothing is open, such as a **Close** button, so the first change moves nothing. For that, the words of `saveLabel` have to fit beside the number, for example "Save", "Preview" or "Review changes": longer words take a second row. `onShow` turns the number and its words into one button that shows what changes. In a dialog, Escape belongs to the dialog and not to the bar, so ask in `onOpenChange` before open changes are lost. A bar on a page and dialogs with ordinary buttons look and work as before, with one correction: Escape closes a dialog or a menu that is open above a page and no longer discards the change on the page at the same time.
- 435209a: The color picker has a color wheel, the code, and RGB with a switch to HSL. In browsers that support it, a button picks a color from the screen. The picker loads on its own, so a page does not get heavier at its start.
  
  - A code that is no color stays in its field with the reason below it. It used to go back to the last color without a word.
  - A drag, or an arrow key that is held down, is one change to save. Escape during either brings the old color back.
  - Where a row of colors stands in a form, the code is now in the picker and no longer beside the row. The palette button at the end of the row opens it.
  - With "no color", the wheel starts at blue instead of black.
  - The words of some colored tags are darker, or lighter on a dark page, so they can be read on every color.
  - On a phone, the picker opens as a sheet.
- 435209a: In `@k2b/ui/v2`, `ColorInput` has new options. Without them it returns the same values as before.
  
  - `opacity`: the picker sets the opacity too. Below 100 %, the value is `#rrggbbaa`.
  - `gradient` and `onGradientChange`: the color may be a gradient of two colors with a direction (`ColorGradient`, `{ to, angle }`). `value` stays the first color.
  - `button="dot"` or `button="ring"`: the color as one round button. A short word can stand beside it as its content.
  - `boxTones(color, gradient)` is new. It returns the background and the title color of a box in a chosen color, for light and dark pages, with a contrast of at least 4.5 to 1.

### Patch Changes

- 47791c0: A note, a mail and every other text editor load about 4 KB less code before you can write. Code that nothing used is left out, and in a shared mail the cursors of other people load right after the text: they appear by themselves a moment later. If they cannot load, you go on writing and they come with the next try. Somebody else can add a cell to a short table row while you compose a word there. That word is no longer lost: it goes into the cell if it is empty, and otherwise you get it back.
- da328c6: Long lists and long tables on a phone scroll faster in Chrome and Edge. Since the last release, the browser worked on every row in view again at each step, and not only on the rows that came in. Nothing looks different.
- 7839beb: A mistake in an email template no longer stops sign-in links, password resets, and other emails. Cloud refuses a template with a placeholder that its email does not know, on the page, through the API, and with `cld`, and names the wrong placeholder and the allowed ones. When a template stored earlier cannot be filled, Cloud sends the text it ships with, and the settings page shows what is wrong with it. The same applies to the global instructions of the AI: instructions that cannot be filled are left out instead of reaching the model unfilled.
  
  The reminder about an expiring account names the kind of account in words, and the links and the sentence at the end of an email are in the language of its subject. The link suggestion of `TemplateEditor` inserts an address that the template knows.
  
  For applications: a setting of the kind `template` with `templateVars` refuses a placeholder that `templateVars` does not name, so list every one. `renderTemplateSetting` fills such a setting and falls back to its default. A part that one value does not have, such as the second word of a name, stays empty. Use `renderLiquidTemplate` with `lenient: true` to fill other templates the same way. The entry of a setting can carry `templateProblem`.
- d838be1: A long table does less work while it scrolls, most of all in Safari. At each step the browser styles only the rows that come into view, where it used to style every row in view again. A row with two actions, or with a "…" that is always in sight, puts less into the page than before, and opening the menu of one row no longer touches the other rows. Nothing looks different.

## 0.85.0

### Minor Changes

- 06147c2: The table host of the text editor accepts `isUndoing`, and the provider of a shared text has it. It is true only while an undo
  or a redo of this person changes the text. With it, Tab, Enter and the arrow keys go on in the table after an undo that takes
  the chosen cell away. Without it, the editor can choose no cell then: the next word comes back to copy, and no text is lost.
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
- a1601fa: In a panel (`Popover`), or its sheet on the phone, the color picker and the icon picker no longer open a second window above it. The picker takes the place of the content, and an arrow or Escape leads back to it. An application sets nothing for this.
- 06147c2: The table host of the text editor accepts `withoutUndo`, and `@k2b/editor/collab` exports `withoutUndoStep` for it. With
  it, a word whose cell somebody else moved while you typed stays in one piece when you undo the next word.
- 29d515b: The white field of a switch such as "Day | Week | Month" now glides to the new choice instead of jumping there. This holds for `SegmentedControl` of `@k2b/ui` and `@k2b/ui/v2` and for every place drawn like it. A control an application draws itself from the `--k2-seg-*` tokens does the same with `ref={segmentedGlide}` from `@k2b/ui`. With reduced motion the field stands at the new value at once.
- 45f2703: In `@k2b/ui/v2`, one option of `Choice` can be locked and say why. `unavailable: "Created outside the application."` dims the option and shows the reason under its words. Nobody can choose it by pointer, touch, or keyboard, and the other options stay open. If the chosen option gets locked, it stays chosen and `onChange` is not called, but a form does not send it. An option with a reason is a `ChoiceDetailedOption`, and the types refuse it together with `inline`. A choice without a locked option behaves as before.
- aa45680: A table column can now be shown only below a width of its pane, with `below`, the counterpart of `from`. So a table shows one column "Amount" where it has little room, and "We receive" and "We pay" in its place where it has more. The browser switches between them with CSS alone, already in the first picture from the server.
  
  With the same number in `below` and `from`, exactly one of the two forms shows at every width. In the column menu, a column that gives way to others at this width says "When space is tight".
- 896a498: The month calendar `Calendar` of `@k2b/ui/v2` shows an event of a day without a time: give it a date as `start` and `allDay: false`, and it shows neither a time nor "All day". The names of the weekdays stay in view while you scroll. On a narrow phone the month, the arrows, "Today" and one button with a symbol and a short name stand in one row, and the symbol of an entry stands beside its first line.
- 06147c2: Tables in the text editor work like a spreadsheet: one click selects a cell and typing replaces its content, and a
  second click, Enter or F2 opens it. Several cells can be selected, copied, pasted and emptied together. Text that you
  type next to a table stays text. When text cannot go into its cell, it comes back to copy, and you can go on writing
  meanwhile.
- aaa11b2: The head of a group in a table can show sums right below the figures they belong to. `group(row)` takes `sums`, a finished text or element for each column by its `id`. Each sum follows its column when people drag a line, scroll sideways or change the order, and goes where the column is hidden. The one text at the end (`meta`) shows where no sum does, such as on the phone.
  
  A group name that is cut now shows in full on hover, and when the keyboard is on the arrow that folds the group or on the link in the name. A heading that neither folds nor links takes no focus, so there it shows on hover alone.
- 43d2b45: People choose an icon in the same picker in every application. It suggests 338 icons, and German and English words find
  them in both languages. The search also finds every other icon of the font by its English name, and "All icons" opens the
  whole list in the same window. Notes use this picker beside their emojis, with the icons a person used last above the
  suggestions. When a person replaces the symbol of a note, the note shows the new one at once.
  
  `IconInput` accepts `recent`. `IconPicker` is the picker without a field, for a panel of an application's own.
  `isIconName` from `@k2b/ui/icon-names` tells a server whether an icon exists, without a component or a style.
  
  A double click or double tap on an `IconInput` or a `ColorInput` inside a `Popover` opens its picker, and the second press
  no longer lands on what comes in its place.

### Patch Changes

- e9ed094: On a phone with Safari, the content of a sheet no longer jumps on the way back from a color or icon picker when the on-screen keyboard goes at the same moment.
- d6e8c5b: After **Back** from a record, a long list or table stands where you left it, also near its end: the record you opened is at the same height as before. This holds when the link you opened had the focus, as after a click in most browsers or after Enter. The list also keeps its place when a window or a column gets wider and rows that took two lines take one again. In Chromium, the rows also stay where they are when something above a list without a filter bar grows or shrinks, and when a narrow window that scrolls as a whole gets wide again. None of this holds yet near the end of a list when something in the pane above it, such as tiles or a text, takes more lines in the narrow page.
- f640eac: Nothing changes for a person using Cloud or the components. The arrow keys of the emoji picker and the shortened lines of a remembered note are calculated in files without components, so their tests no longer load one.
- a1601fa: The name shown on a color no longer takes the first Escape. The press goes to the panel or dialog around the color at once.
- 529f0c9: A person who types a name quickly and presses Enter no longer gets an entry of the earlier search. While a `Combobox` or a `Lookup` still shows the matches for the earlier text, Enter chooses none of them and searches for the typed text at once, and the next Enter chooses, as in a `Select` with a search. A `Combobox` that accepts any text takes the typed text. After a choice in a `Combobox` the old suggestions are gone, and the arrow down searches for the chosen name. The same holds when the text goes back to its last value, or when the application sets another one while nobody types. In a `Lookup` the arrow down goes into the list as soon as the matches are there. A press on a row still chooses this row. Screen readers hear that the list is loading from the first letter on.
- 20c54e7: When somebody moves a row or a column of a table while you type in it, your text now stays whole in its cell, also after several moves in a row, with a slow connection, and when you take the text back at that moment. A row that you add right after you moved a column has each word below the right title. Before, the editor could stop and ask you to reopen the note or the draft.
- c555ac1: Tabs in a page's head fold into "More" also when the head has nothing at its end. Before, on a window from 1024 px on, the tabs narrowed instead, and tabs before the open one could disappear without being in "More". This applies to a `Bar` whose start holds `Tabs` and that has no `end` and no filter bar. A button or an empty `end` added only to work around this can go. Also with an end, a tab no longer drops out of sight at single window widths, or beside a title, a button or a text in the start of a `Bar`.
- 3175a0a: In the details of a file, the first fact, such as the day of the last change in Files, is now as small as the other facts, so the name of the file stays the most prominent text.
- 476f13f: A page opens again when the line under a record's name (`RecordHead meta`) or the name of a group of rows holds nothing at
  first, such as an empty `Inline` or a closed `Show`. Before, the browser expected an element there that the server had not
  sent, and nothing on the page reacted.
- a847e10: The choice and picker panel tests run in a test part of their own; the package itself does not change.
- efa672b: A large table under a `RecordHead` can share its column with other content, such as a search field or a notice. It stands directly below that content, its column head and the row of the current group stay in view, and the scrolled rows stay where they are when content above them comes or goes. In a low window, such as a phone on its side, the head gives way so that the rows can still be read.
- 7cf2ce0: The Assistant loads less code before a chat works: about 450 KB less on its page, 60 KB less in the panel and 30 KB less on the phone. A Code project, the settings, the list of Code and a Project load their code by themselves once the chat works. When you open one by its address, you see the same picture as before, and what you type and set in it before its code arrives stays. Applications can load a whole view the same way with `onDemandView` and `takeOverDrawing`. The server now draws the rows of `VirtualTableBody` with their keys, and a v2 switch shows its new position before the code of the page is there.
- 83bd4ad: A text that cannot be read as Markdown is shown as it was written.
- 6250e75: On a page whose columns come alive one by one, the line between two columns moves its column again, with the mouse, by touch and with the keys. The column keeps the width you gave it while it loads, when it is drawn again and after a reload. A line with nothing to move no longer shows a grip and is no stop for the Tab key.
  
  On the phone and in a narrow window, a column that you open from the "…" menu of a bar stays open until you close it. Before, it closed at once. Afterwards the focus is back on the "…" menu, or on the button if the bar has room for it again.
  
  A panel above its button keeps its lower edge exactly where it is while its height changes.
- fc2a1ec: Names stay readable in narrow lists: a row's button goes below the text when the name would get less than 160 px. Tabs under a scrolling head have the head's colour, the arrow of a tree stands in the middle of its row, and the sort and group buttons of a list are as wide as the value they show.
- b4cc9fd: In dark mode a dialog has a visible edge, so you see where it ends and the page begins, also with a second dialog over it. On a phone the edge runs along the top of the sheet. With high contrast colours every dialog has one outline.
- f52bcc7: On a phone, a head with a compact record name is as tall without a button as with one, so the content below starts at the same height.
- f35f043: On the phone, a page with tables no longer jumps when it comes alive. After a reload or a step back, the page stands at the row where you left it, and a row that had the focus keeps it.
- d25606d: Update Core first, then your applications: an application of your own that still uses Cloud 0.102.0 now shows the whole reason of a failed save and keeps every selection action within reach.
- 38e6697: In Administration, the questions for a new AI provider, for who may use a model, for an announcement or a banner and for the senders of an app now say what each choice does before you make it. The provider and the announcement show it with a picture. Nothing moves while you choose, type or get an error, and an error stands at its field and keeps your input. A `Disclosure` in a `Field.Swap` starts where the fields do. In a `Field` with a hint, what an `ImageInput` says about a file it cannot read takes the place of the hint, so nothing below it moves. A refused step always shows its reason in view, also on a phone. An extra header with a name or value the server would refuse, or one more than the 32 a provider may have, is marked at its row before a provider is created. A wrong value of a model, a variant or a provider stands at its field in the language of the page, and a change someone else saved first comes into view. The end of an announcement that lies before its start is marked at its field, and the API answers 400 and names the field where it answered 500. An ID of a provider or model that is taken answers 400 with the code `id_taken`. An address of a provider that is not complete answers 400 where it answered 500, and access of a model for someone who no longer exists answers 400 with the code `access_invalid`. `aiRequestHeaderIssues` and `aiExtraBodyIssues` in `@k2b/cloud/shared` name what is wrong with a header or an extra parameter. `connectionMessages` in `@k2b/cloud/browser` holds the words of a lost connection.
- f6faeab: A page goes on behind the bar of unsaved changes to the bottom of its column, as behind the other floating bars, instead of ending above it over an empty strip. The field you are in stays above the bar, in a long text the line you write in, and scrolled to the end the last field stands above it.
- f4e4fc5: The settings of Pulse, Venue and a skill show who has access in the same rows as Grids: picture, name, kind and level. Agents, groups and everyone who is signed in now look different from people. A person with several entries stands there once, with the strongest level, and the number above the list counts the rows. The rows of a `List` with `flush` directly in a `Section` now stand in line with the title of the section instead of at the border of the pane.
- 6a444fb: Scripts with these libraries start in Safari 15.4 and later. Before, one expression that Safari before 16.4 cannot read stopped the whole script, so buttons, menus and dialogs did nothing. Menus, dialogs, calendars and charts also no longer call what these versions lack. In `@k2b/ui`, three parts still need Safari 16.4 until the next change: the text editor, views that render Markdown, and the custom elements of `dist/elements.js`.
- 3ded604: An error under a field breaks a long word, such as a web address, instead of running over the edge of a narrow field.
- c2a87bd: In Safari, a toolbar before a table has its lower line again as soon as something else comes after it, also when the toolbar stands in an island.
- 21b26c6: Lists do what you expect in five places. On the phone, a tap on a button or a link in a row that a tap chooses now goes to that button or link, and every other place of the row still chooses it, also in a list in a panel or a dialog. The second line of a row uses the whole width when nothing stands at its end. A search line with an empty end reaches the edge of the table below it. A tab that has the keyboard's focus shows the same ring as a button. A name and the link beside it stand on one line.
- Updated dependencies [970eee9]
- Updated dependencies [f35f043]
- Updated dependencies [6a444fb]
  - @k2b/ssr@0.26.5
  - @k2b/stdlib@0.45.1

## 0.84.0

### Minor Changes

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
- c89b3a3: On the phone, the main action of a selection now says what it does in words instead of showing only its symbol. The bar of a selection also stays at the bottom of the screen where a second column moves below a long list, so you can act on the chosen entries and clear the selection without scrolling to the end of the list.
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
- 06a58e4: In `@k2b/ui/v2`, the search and the filters of a list stand directly above its table. While they are empty they scroll away with the rows. With a word or a filter in them, or while somebody uses them, they stay in view under the head. The column headings always stay in view. `Pane` does this by itself for every `FilterBar` with a `search` in its `status`.
  
  `Pane` has the new property `above` for what stands between the head and the search, such as `Pending` and a `Notice`. It scrolls away with the rows. Move these parts from the content of the pane to `above`:
  
  ```tsx
  <Pane
    label="Orders"
    head={<Bar start={<Tabs label="Views" items={views} />} />}
    above={<Pending label="To do" items={tasks} />}
    status={<FilterBar query={query} state={state()} onChange={change} search={<Input type="search" label="Search orders" />} />}
  >
    <Table label="Orders" rows={rows()} columns={columns} />
  </Pane>
  ```
  
  `VirtualList` has the new property `head` for the line with column names that an app draws above its own rows. It stays in view, and the heads of groups stand below it.
  
  A table with `virtual` in such a pane no longer scrolls by itself. It scrolls with the pane.
- a96db0e: The dialogs for a new API key, for connecting a tool, for a new or changed person, and for extending an account say what each choice does before you make it. Extending an account shows the new last day first, and nothing moves while you choose, type or get an error. Three choice cards stand in one line where they have the room, `Dialog` can name the field that takes the focus first, and a `Button` that names a changing day keeps its width with `evenDigits`.
- 91c0596: `TimeCalendar` in `@k2b/ui/v2` is a new calendar for planning. People zoom from a day with its hours over weeks and months to a year without losing the day they look at, and roll on without an end. A list shows what comes next, and on a phone a small month stands above the events of the chosen day.
  
  - An application turns on what people may change with a callback for each: create, move, stretch, copy and check off. A change shows at once, and goes back with a reason when the server refuses it. Moving and stretching offer Undo.
  - When a dialog, a menu or a panel of the page closes and nothing else has the focus, it goes back to the event where it stands now. After a right click on a free day or hour it goes back there.
  - Swiping between weeks runs smoother in a page with a lot around the calendar.
  - Days that are still loading or did not load say so instead of looking free.
  - `onCommandsChange` hands the page the commands of the calendar with their keys, such as Today, Go to and New event.
- b70d23e: In `@k2b/ui/v2`, an option of `Choice` can show what people compare. `end: { text, meta }` puts an amount and a quiet line at the end of the option. Where one option has no room for it, it stands below the words in every option. `meta` also takes `{ icon, strong, text }` for something people should notice, such as another address, and now shows in a column of points or boxes too, not only on `cards`. An option with one of the two is a `ChoiceDetailedOption`, and the types refuse it together with `inline`. `ChoiceOption` and `ChoiceProps` keep what they took.
- 6bfb981: A chat you press opens also when the list sorts itself between press and release, for example because your last message has just gone out. Before, such a press did nothing. The list now stays as it is while you press a chat, and sorts itself right after. For your own lists, `afterPress` from `@k2b/ui` says when a press is over.
- de902f4: A table cell with two texts, such as a person and their team, now shows both in one line as soon as the table is 80 px wider than its columns. Its rows are then 40 px high instead of 52 px, or 44 px with a mark, so more rows fit on the screen. In a narrower table the second text stands under the first, as before. All rows change together. If a text is cut, point at it to read both in full. In a column of numbers the second text stands before the number.
  
  In the list of workflows under Operations, the last run has a column of its own.
  
  If you build an application, you change nothing. `{ lines: [first, second] }` stays as it is. Check cells that put more than two facts into it, and give the third fact a column of its own. Tables that wrap text, declare no width, show a tree or select whole rows keep their form.
- aba1de6: Sharing a folder, uploading files whose names are already there, and creating a Space ask with picture cards that say what each choice does. The question about existing files says how many there are, and **All** replaces only those: a file that someone else adds meanwhile is asked about again. A file is not possible where a folder has its name, and a folder not where a file has its name: the question does not count such files as new, and the upload says why, where some were left out without a word before. The dates of a template in a Space are cards as well. **New space** stays open when the window becomes narrow, where it disappeared before. Nothing moves while a person chooses, types, or gets an error, and an error stands at its field. **Share as upload inbox** is now a choice in **Share publicly**. In `@k2b/ui/v2`, a multi-line `Input` with `still` keeps its height and scrolls inside, and a card of `Choice` or a `TileButton` whose sentence can change keeps the room of the other one with `reserve`.
- 241677b: An application can show a file in the viewer without a print command: set `print: false` on a `LightboxItem`. It only removes the command. A person who can see a file can still save or print it, so it does not replace a permission check.
- 627bc11: In a table with groups you now see at a glance where a group starts: the head of a group stands on a light gray with a line under it, its name in regular weight, and the column heads stand on a darker gray, also with groups. Amounts in a table and in its phone form have no badge: an arrow and the figure in the color of the direction, ending on the same edge as the other numbers of their column. Outside tables, amounts look as before. Applications change nothing.
- 7d43b33: "New chat" shows with two pictures who sees a chat and who finds a channel, before you choose. A channel has one right for everyone who joins and starts with reading. The buttons and fields keep their place while you type, switch between chat and channel or get an error, and only the names you choose can add a line. An error says at its field what is wrong and keeps what you entered. In `@k2b/ui/v2`, `Button` keeps its width with `reserve` when its words change, and `Field.Swap` lets a list scroll in the room of the other versions with `scroll`. A `Select` in a `Field.Row` keeps its height beside a taller field.
- 43bcdbb: Six everyday dialogs ask their question with cards that say what each choice does. In Chat it is the one for notifications, in Mail the invitation to an event, in Contacts the check for duplicates. In Venues they are the dialogs for taking a shift and for the public page, and on the home page the one for a shortcut. Nothing moves while a person chooses, types, or gets an error. The list of shifts to take shows only shifts with a free place, so its two filters are gone. Duplicates come one pair after the other, and the dialog says what the other entry hands over. If an answer gets lost while Mail makes a new event or attaches its invitation, trying again no longer makes a second one, also after the person corrected the event, or cancelled and opened the dialog again. After "Cancel" the mail reads its draft again, says so while it takes no input, and shows an invitation that was attached without an answer. If the event was made with its first words, the dialog shows them before it attaches the invitation. The two requests behind this now tell a used idempotency key (`IDEMPOTENCY_CONFLICT`, `IDEMPOTENCY_IN_PROGRESS`, `IDEMPOTENCY_UNCERTAIN`) apart from a draft that changed (`CONFLICT`); the status stays 409. Where an app gave no answer, the dialogs say that it is not certain whether the change was saved, until they learn that it was. The check for duplicates says "Contacts merged" only when the entry that stays shows it, not when somebody else deleted one of the two. Merging two contacts keeps more: where both have the same address, number, website or bank account, the entry that stays now gets the details it lacks from the other one, such as a label, a recipient, a BIC or a note. If one contact has the same entry twice with different details, such as one number as office and as fax, both stay. Two phone entries count as the same only if nothing but their spaces, hyphens, slashes, dots, brackets or capital letters differ, so "0800 FLOWERS" and "0800 TAXI" or a number with a note both stay. Two links that differ in the capital letters of their path both stay, too. This also applies to merges over the API. A refused sign-up in Venues answers with a stable code when the shift has ended, is full or is already taken by the person, or when the venue takes no times of their own; status and message stay the same. In `@k2b/ui/v2`, three choice cards stand in one line where they have the room, and a `Dialog` accepts `dismissible="buttons"`: only its close button and its buttons close it. A two-line `Row` accepts `actionBeside`: its action stays beside the text on the phone instead of going below it.
- 104673b: The calendar of a Space starts at the top of the page. The filter and the colors are two icons in its head, left of "Today". They open the same choices as before, and their names say how many filters are set and what colors the entries. A line stands above the calendar only while a filter is set or tasks are overdue. On a phone, too, it shows each filter and the number of entries. When a page stays open over midnight, the calendar now knows within a minute which tasks have become overdue.
  
  `FilterBar` in `@k2b/ui/v2` has a new form, `statements="only"`. It shows only the filters that are set, for a page that offers its filters elsewhere. Its `onOpenChange` says when one of them is being changed. `choiceWords` names the chosen values in the same words, such as "Open, Paid or 3 more", for the menu of such a page.
  
  When you tick an entry in a submenu of a `Menu`, the entry keeps the focus, so the arrow keys go on from there. An entry with a submenu keeps its name readable: a long value beside it is cut first.
- c87060b: The bars that float at the bottom of a list or a form are a small white pill with one blue number. The main action has blue words, the other actions of a selection show their symbol with a tooltip, and the toolbar of a note has round ends. The changes of an `UnsavedBar` take an optional `failure`, the reason of a save the page made itself; no application needs a change.
- 9113a8e: The headings of a table now stay in view while its rows scroll, wherever the table stands on the page: in a section, below tiles and notices, in a column beside another one, or in elements of an application. Before, they scrolled away as soon as anything stood around the table. The heading of the current group stays directly below them. A table that is wider than its place scrolls sideways, and its headings stay too.
  
  If you build an application, you need to change nothing. An element of yours with `overflow: hidden` around a table still takes the headings along. Use `overflow: clip` there.
- 682dbfc: The details of a file in the viewer can start with a heading and end with a foot. In Files, the day of the last change is now the heading, with the weekday and time below it, and the folder stands at the lower edge of the panel. A long folder path gives way at its start, so the last folder stays readable, and its tooltip has the whole path. In `Lightbox`, a fact takes `place: "heading"` or `place: "foot"`; a fact without it is a row as before.
- bd53784: The file viewer has one panel on the right for everything about a file. The small pages of a PDF moved there from the left, and the delimiter and encoding of a CSV file moved there from above the table. The panel also lists the sheets of a workbook with their number of rows, shows a CSV file as text, and says for every file its kind, size, and pages, pixels, or rows and columns. In Files it also says when and by whom a file was changed, and its folder. The "Details" button in the head and the key `i` open and close it. The choice holds for all files until the viewer closes. On a phone the same content comes from below. In `Lightbox`, an item takes `facts` for more lines of your own, and `initialPages` now sets whether the panel is open at first.
  
  On a phone, a swipe down closes the sheets of `@k2b/ui/v2` again in current versions of Chrome.
  
  A file whose name or folder has a "#" or a "?", such as "Offer #12.pdf", is now recognized by its ending everywhere `@k2b/ui` shows files.
- b72efbc: `> [!recipe] Pancakes` is a box now, whatever the word is, as on GitHub and in Obsidian. This also means that a quote that starts with `> [!NOTE]` shows as a box in every application that shows Markdown: Notebooks, Spaces, Chat, Mail, the Assistant, announcements, and your own applications. `note`, `info`, `success`, `warning`, and `danger` look as they do today, `tip`, `important`, and `caution` have an icon and a color of their own, and every other word is gray with a bookmark and shows its name. The older form `:::note` stays readable and looks the same, and no stored text changes. Words that you quote or forward in Mail stay a quotation, also when they start with `[!word]`. For applications, `scanMarkdownInfoBlock()` returns the `word` of such a quote, `renderMarkdownInfoBlock()` takes it, and `findMarkdownInfoBlocks()` finds every box of a document.
- a43fe5f: The calendar over all Spaces starts at the top of the page. The button "Calendars" and the row with the next event are gone. A filter icon in the head of the calendar, left of "Today", opens the same choice of calendars. It says how many are chosen, and carries the mark of a filter while the choice differs from the default. When you remove the last calendar, the head and the open menu stay, so you can choose another one at once. The menu also says which calendar is not complete.
  
  `TimeCalendar` in `@k2b/ui/v2` has two new options: `headControls` is a place in its head for a control of the page, and `instead` stands in place of the days while there is nothing to show. `Menu` has two as well: `marked` for a choice that differs from the usual one, and `onOpenChange`.
- 1f01fe1: Every table now looks the same, with groups, with a long list, with your own columns and on the phone. Lines between rows and columns are easy to see on every ground, also beside a chosen or an open row. The row under the pointer goes one step stronger as a whole and keeps its colour. The name of a row is underlined only where a click opens the row. In a narrow window a table with groups no longer leaves an empty column at its right edge. In a long table with groups, the Home key no longer leaves the first row hidden under the headings.
  
  The table itself sets the first column, the name of a row, in medium weight (500), in every table and also where a click opens nothing. The first line of the `phone` rows has the same weight. If your application wraps the name in strong text, such as `<Text weight="strong">`, that name now stands out more than the names in other tables. Take the strong text out of the first column and out of the `phone` rows. Strong text in other columns stays as you chose it.
  
  A table row may therefore have three text styles: its name, a quiet second line and the other cells. The `k2b-ui` skill says so now, and its mockup check no longer warns about such a row.
- 907c782: A column of the shared `Table` can hold actions that fill their whole cell: one or two in words, or one to three symbols. The table shows the running action, its result with "Undo" and a failure with its reason. A hurried double click acts once and never opens the row. The "…" of a row fills its cell.

### Patch Changes

- d838fcb: A quote inside a box that starts with `> [!word]` shows each of its letters once, also when its last line has no `>`. The search for boxes reads each line of a quote once.
- 8e33e09: The package test scripts run the v2 island and recipe tests in two parts. Nothing changes for people who use the package.
- 5108618: In `@k2b/ui/v2`, a form sends the option of a `Choice` that shows as chosen, also after a page changed the options and the value at once and kept some of the option objects. Before, the form could send nothing, and a required choice stopped it although an option was chosen.
- e153c58: Puts the "+" below a resting mouse exactly in its place once another view of the new calendar for v2 has come in. It could stay one pixel beside it until the mouse moved. Nothing exports the calendar yet, so nothing changes for an application.
- abf645b: Repairs the small windows, the menu and the keys of the new calendar for v2.
- 91c0596: A page with columns that people can resize scrolls more smoothly: a grip measures its place again only when something scrolls that holds it, not whenever anything on the page does.
- 2d22d0e: The hours of a day or a week in the new calendar stay exactly where you rolled them when the calendar gets another height, for example when the line "2 overdue" appears above the calendar of a Space. Until now they could jump by one pixel. The same holds for the year where it rolls freely. This affects `TimeCalendar` in `@k2b/ui/v2`.
- e153c58: Keeps the hours of the new calendar for v2 in sight beside a week with more whole-day events, and lets it go on loading after a second pointer was on its slider. A gentle swipe back counts, the focus stays in the picture after "today", and "Undo" never asks for a place that was refused. Nothing exports the calendar yet, so nothing changes for an application.
- ba1d42c: The package test scripts run the v2 tests of table rows, and those of cell actions and of the search above a table, in two parts of their own. Nothing changes for people who use the package.
- 58bd4a4: The "…" menu of a table row is always visible, also on a touch screen wide enough for the table, and gets darker under the pointer. Phone rows work as before.
- 1196de9: A `FilterBar` with `statements="below"` keeps its quick filter in the search line below 768 px, such as on a phone or in
  a list beside an open record. Before, only a grouping button stayed. The search field gets shorter first, then the words
  of the quick filter are cut with "…". On a touchscreen it is 44 px high.
- ca26c2b: `SelectionToolbar` calculates its position in a file of its own. It behaves as before.
- 2d22d0e: The tests for the headings of a table run in a part of their own; nothing changes in the published package.
- 2b95837: On list pages, the selection bar keeps its full color while more rows lie below, the search field of the filter line has 16 px text on a phone, and digits in group headers of tables are evenly spaced.
- 87b0e40: Typing in a long note is quicker. A key in the text or in a table cell no longer draws the tables again, and the page is laid out less often. In Chrome and Edge, a click into a cell shows its caret sooner, because the page no longer styles the whole note again or waits for the toolbar. The menu after `/` opens a little sooner. In Safari, a table no longer keeps a scrollbar that it does not need. Text pasted into code far down in a long note stays as it is, also on a slow computer. When a key ends the row below a table, such as `~~~` or erasing its only letter, the caret stays in the note.
- 3852624: No change for people who use the package: its unit tests run in more parts, so each part ends in time.
- e24b526: Adds the year, the list and the phone to the new calendar for v2.
- eb38b2f: Divides two long browser tests of `@k2b/ui` into two files each. The library itself stays the same.
- 2779264: Adds moving, stretching, copying and drawing events to the new calendar for v2.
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
- 9086a47: Divides one long group of browser tests of `@k2b/ui` into two test commands. The library itself stays the same.
- a3647c2: A double click or double tap in a field that searches while you type now counts as one press. It chooses the person or entry you pressed, or removes the one chip whose cross you pressed. Before, the list changed after the first press, and the second one could choose somebody else. This applies to the searching `Select`, `Picker`, `Combobox` and `TagsInput`, for example "Assigned" in Spaces. The list keeps its rows while you hold the mouse button or a finger on one, and it stays open when an answer moves the row you are about to press. The mouse only shows which row it is on; Enter takes the row with the ring, which typing or the arrow keys marked.
- a6fdf75: Adds creating events and the menus to the new calendar for v2.
- 1839ef5: In Safari, pages no longer stand still for a moment or for seconds when they add or remove many elements one after the other, for example while you type in the SQL console of Grids beside a long list of tables. A few parts of a page that kept an old spacing or line in Safari after something before or behind them came or went now follow at once.
- e4a38d9: Makes dragging in the new calendar for v2 reliable: at its edges, out of the list of a day, and from outside.
- 2cc8020: A click or tap on an entry of a long tree in a sidebar, such as the mailboxes and folders in Mail, now always opens it: the tree no longer scrolls while you press. The arrow keys, Home, End and typing a name show the row of the entry you move to, without jumping to the end of its branch, and closing an entry's menu leaves the tree where it is.
- 447a4de: A dialog takes the height of its content when that content is loaded, also when the status beside its buttons changed before it or at the same moment. Before, such a dialog could stay as low as its loading rows and hide most of the content.
- 1583b75: Draws the new calendar for v2 in smaller parts, so that zooming stays smooth with thousands of events and the month opens without a pause.
- 7b24989: Adds the week and the day with their hours to the new calendar for v2.
- f3aa920: A long `Table` scrolls faster. The rows that stay in view no longer do any work while others come and go.
- e5d4031: Corrects the base of the new calendar for v2: its first picture, its clock and the places an application gives it.
- bf4cfde: The skill `k2b-ui` no longer suggests a large number above a list. It says in one place, "Numbers above a list" in `references/rules.md`, where a count and work that is due go, and when `Figures` is right. The `report` state of the recipe `period-picker` lists the invoices of the period instead of their total. The model pictures of the skill and the descriptions of `Figures` and `StatusRow` in the types follow the rule. `mockup/shoot.mjs` no longer warns about a count on an entry of the navigation.
- acf3f93: A double click or double tap in a `Lookup` now counts as one press, as in the other fields that search while you type. In "Add people" of a chat and in other lists of people and groups, it adds only the person you pressed. Before, the chosen person moved to the top of the list, and the second press could add the next one. Now a choice moves no row: it gets its tick where it stands, and the chosen ones stand first after the next search, except with several values in a touch workspace. The arrow keys go on from the pressed row and never stop at a row that nobody can choose.
- 3acef13: Pages with a text field load less, because the Markdown editor now comes only when a field needs it. This helps most on a phone, for example in Spaces. While the editor is still on its way, you can already write in the field, and your text, the caret, and the focus stay when the toolbar appears. If the editor cannot be loaded, you can still finish and send your text.
- 350a7c9: Enter in a field of the file viewer no longer submits a form around the viewer. In the search of a PDF it only goes to the next match.
- 8df6be8: Repairs how jumps, zooms and small windows of the new calendar for v2 end one another.
- 3c0be2c: `measureV2Layout` from `@k2b/ui/v2/testing` is much faster in WebKit on pages with pseudo-elements. It finds the same problems as before.
- 9a9cca3: `DateInput`, `TimeInput` and `DateTimeInput` stand in a file of their own inside the package, and so does the behavior of `Popover`. A page can now load the date fields when it needs them, instead of with every other control. Nothing changes for code that imports them.
- fa2a269: Keeps the new calendar for v2 on the day that a jump such as "Today" named, also when a busy browser reports the swipe or the turn of the wheel before it late. Nothing exports it yet, so nothing changes for an application.
- 8ce9bca: A link in the head of a group in a `Table` or in `Tiles` keeps the keyboard focus when the next page of rows arrives or
  a count changes. Before, the focus was lost there, and Enter did nothing.
- 8cef303: A small change on a page no longer makes the browser compute the styles of the whole page again. Rules for divided lists, dialog sections, the month of the calendar, the Markdown preview, forms in answers and the phone shell (`MobileShell`) made every element that came or went do that, and the typography classes did it for every class that changed, in every application. These rules now look only at their own place. One limit is left: in a list whose rows have a `+` rule of their own, such as `.row + .row`, a row that comes or goes still styles that list again, because the typography rules for what follows a heading or an `<hr>` count there. `k2b-divided`, `k2b-divided-inline`, `k2b-panel-dialog__section` and `not-prose` keep their names, their markup and their look. One case looks different: inside `.prose`, a custom element of your own that comes directly after a heading or an `<hr>` and has a top margin now keeps that margin, because the rule names only the standard tags, `solid-island` and `solid-client`. If you want no gap there, set `margin-top: 0` on that element.
- c1fe3d3: Long tables scroll faster again, because the browser tries fewer style rules on every row. Nothing looks different.
- 1cdedc4: A `Table` cell no longer goes empty when its row gets or loses a second text or a person while it is on screen.
- 5dda8f8: In the file viewer, two fingers on a trackpad or a touch screen zoom a picture, a PDF or a text around the point under them, now also on a trackpad in Safari. The point stays in place, also at the edge of a page and in a small picture. Over the bars, the panel and the menus of the viewer they no longer zoom the whole browser page, and a long PDF follows the fingers more smoothly.
- 167a033: In Safari, Enter in a menu does what the arrow keys chose. Before, a menu or a list that moved under a mouse at rest could give the choice to the entry under the mouse, so another action ran, such as "Duplicate" in place of an export. Only a mouse that moves changes the choice now, also in `Select` and in lists that scroll with the arrow keys.
- Updated dependencies [2f3f65a]
- Updated dependencies [937b2d7]
  - @k2b/ssr@0.26.4
  - @k2b/stdlib@0.45.0

## 0.83.0

### Minor Changes

- 5f6076d: `Preview` in `@k2b/ui/v2` can show a number of photos on the bottom right of the picture, such as
  `count="6 photos"`. Pass the finished words; assistive technology reads them with `label`. The number
  stands in white on a dark, slightly transparent gray in every app, and `kind` beside it takes the same
  ground while a number shows.
- 8cfac9f: Notebooks: formulas in tables can name cells as in a spreadsheet, for example `B4`, `D2:D5`, `E` or `E:E`, beside the titles of columns. The addresses follow their cells when you insert, delete or move rows and columns, and a renamed column keeps its formulas. `=` and `<>` compare, `^` is a power, and a decimal comma works outside the parentheses of a function. New functions: PRODUCT, IFS, ROUNDUP, ROUNDDOWN, DATEADD, YEAR, MONTH, DAY, WEEKDAY and WEEK. Existing formulas calculate as before. Undo and redo of table changes lead back to exactly the text from before, in notes and in mail drafts.
- 2bee526: **Breaking:** `Pending` shows each kind of work as a calm tile without a visible heading. A tile also works as a shortcut for a filter: pass `current` while its filter is set. The tile then stays highlighted, and its target takes the filter away. New: `loading` holds the space while the first items load, and a narrow section shows three of five or more tiles with "Show more".
  
  Rename `title` to `label`. It now names the section only for screen readers. Remove `level` and `actions`, and put an action into the bar above the list or into the `end` of an item. The color of a `mark` no longer has an effect.
  
  ```tsx
  // Before
  <Pending title="Coming up" level={3} actions={[{ label: "All work", href: "/work" }]} items={items} />
  // After
  <Pending label="Coming up" items={items} />
  ```
- 9a83476: An option of a `Choice` with `cards` and a `TileButton` can show a picture above its words, drawn from the new shapes in `Picture`. The cards stand beside each other when there is room and below each other on a phone. `Field.Swap` keeps the fields that depend on a choice in one place, so a dialog does not change its height. The hidden fields are not part of the form. `Field.Row` keeps two short fields side by side on a phone with `pair`. A `wide` dialog and the sheet on a phone keep a place of two lines for `status`, so no field moves when its words come or go. Cards without a symbol now keep the same distance to the edge as cards with one.
- 2c7ea47: A document that is made again while people look at it no longer sends them back to its first page. An application gives every version of a file the same `stateOf`, a new optional property of `LightboxItem`. The `Lightbox` and the small viewer then keep the shown version, with its page, place, scale and rotation, until the newer one is drawn. The Markdown to PDF tool uses it: people can read, zoom and keep the large preview open while they create the PDF again. If that fails, the preview shows the error with **Try again** in place of the old PDF. A new optional callback of the `Lightbox`, `onShown`, tells which item it shows now.

### Patch Changes

- 28844dd: Adds the weeks and the month to the new calendar for v2. Nothing exports it yet, so nothing changes for an application.
- bbfa32a: The package test scripts run the v2 layout tests in two parts. Nothing changes for people who use the package.
- 3826391: Dragging a selection or an entry to the top or bottom edge of the calendar scrolls it on, also when the drag is quick.
- b790e64: On a touch screen, the buttons of a page head and the button that opens the sidebar react to a finger on an area of 44 px. They look as before.
- b790e64: A long file name or other long word in a notice breaks into a further line. Before, it could run out of the screen on a phone.
- 63599a4: Tiles and single controls such as buttons, chips, tabs or a code input that stand directly in a dialog, in its form or in a popover no longer touch the sides: they keep the same edge as a field. Selects without a field, icon inputs, row editors and lookups no longer stick out or lose that edge there.
- 01fdb45: The slider of the new calendar in `@k2b/ui/v2` takes the shared look of a `SegmentedControl`. Nothing exports it yet, so for applications nothing changes.
- ed82091: An open menu, list of options, or popover now stays on its side of the button while the page around it moves a little. Before, it could jump from above the button to below it at the moment you pressed an entry. The choice was lost, and the menu covered what was below. In Chat, the dialog for a new channel no longer moves while it counts the audience.
- 52e274c: Adds the base of a new calendar for v2: its types, calculations, gestures and head. Nothing exports it yet, so nothing changes for an application.
- 041b3f8: The bar of unsaved changes no longer shows the reason of an earlier save. It goes when a later save succeeds, and also when somebody typed the old value back while the save that then failed was running.
- Updated dependencies [e0d5e5a]
- Updated dependencies [ae804f9]
- Updated dependencies [5b2e77c]
  - @k2b/stdlib@0.44.0
  - @k2b/ssr@0.26.3

## 0.82.0

### Minor Changes

- e17ff7e: The whole top line of the search window on the Tools website is now the text field, as in the global search. The arrow keys move the marked tool, Enter opens it, and the found words are highlighted. The window shows tools with the words in their name first. On the website and in the Tools application, a search still finds a tool after a small typing mistake, and no longer lists tools that merely contain the typed letters somewhere.
  
  For applications, `@k2b/ui/v2` offers this head as `SearchHead` and marks the results of such a field with `List results`. `fuzzySearch` in `@k2b/stdlib` searches things with a name and a text word by word.
- 169bf1e: Segmented controls, such as Day, Week and Month in a calendar, now look the same in all of Cloud: a quiet grey track with the chosen value raised in white, as high as the button and the field beside it, and 44 px high on a touch screen. A value that is too long ends with "…" and shows its full text in a tooltip.
  
  Three choices whose words did not fit on a phone are now lists you open: how long a public link in Files stays valid, whether a search in Mail has to match all filters or any, and the kind of a section on a public page in Venue.

### Patch Changes

- 36d0fb8: On a touch screen the actions and deeds of a `Notice`, and a button that is the only element among its words, now take taps in an area at least 44 px high. A message with such a button under a title or with deeds under it is a little higher there.
- 636641e: A press on a select with search that is still loading its list now opens the list. Before, the list sometimes stayed closed and you had to press again.
- 73055e1: A video in the large view or the video player now plays on where it stopped when its address was renewed. Before, it could stand still while its controls offered Pause. If the browser refuses to play on, the video waits there paused, and one press plays it.
- 0dd9f6c: A new mini game waits on the maintenance page, on the page of an app that takes long to restart, and on the generic "not found" and error pages. A small robot drives through the mountains on three lanes, with the keyboard, the mouse, or a finger. It finds things on the road that help for a while, among them a pocket watch, an umbrella, a snowball, a horn, and a magic hat. It replaces the old game. Nothing of it loads before someone starts it, so these pages open as fast as before. If the update finishes during a round, the page says so and waits until the person is done.
- dceb3fc: The copy button beside a value, and a button at the end of a field of several lines, stand on the first line of the text,
  also on a phone, and have a 44 px touch area that covers no other control.
- 1b7841f: Dialog buttons with long labels now stand below each other instead of being cut off, also in `prompts.*`, with the main action last.
- 87c666f: `Table` and `DataTable` warn once for each column in development when a render replaces the input a person is typing in. The input loses the focus and the text, and Chrome can save a half-typed value. The documentation of both tables names the three causes and shows a cell that keeps its input. Production builds do not contain the check.
- 36d0fb8: A `Slider` with 0 between its `min` and `max` now fills its track from 0 to the thumb, so it looks different from before: at 0 nothing is filled.
- 987da27: A `Slider` with 0 between its `min` and `max` now draws its fill from 0 to the thumb on built pages too, such as every page of Cloud. There, a person would have seen the blue part stuck at the start of the track, away from the handle.
- 6c6d4fe: A tooltip closes in the same moment as its button disappears, for example when you turn a phone or make the window smaller. It no longer stands alone on the page for a moment, and the browser no longer reports an error about it.
- 3c31973: Escape closes only what is on top: what opened last closes first, with up to three things above each other. In a floating window, such as a mail you are writing, the first Escape closes the open menu, picker, or popover, also after a click on its edge or on a disabled entry. The window and its text stay. A window that you opened from a popover closes before that popover. In a dialog, Escape puts back a row that you move with the keyboard, empties a search, or ends a rename, and the dialog stays open with your input. In an unfolded table row or timeline entry, an open list or your own field takes the first Escape, the next one folds the row or the entry, and only then the dialog closes. The focus returns to where it was. Escape that ends the composition of an input method no longer closes a floating window.
- Updated dependencies [e17ff7e]
  - @k2b/stdlib@0.43.0

## 0.81.1

### Patch Changes

- c121692: In a long list, the line under a row with chips or other words below it now stands under them. Before, it ran through the row. A small preview of a picture with transparent parts no longer shows the placeholder symbol through them. In the last row of such a list the symbol no longer sits a little lower than in the other rows.
- 8a985de: In the head of a record, the emphasized amount now stays on one line, also on a phone. The words after it are as small as after other facts, and move below the amount if the two do not fit side by side.

## 0.81.0

### Minor Changes

- 7baa48d: Grids: a date on a record that has only its day or only its time, or text that is no date, now counts as an unsaved change. The bar for unsaved changes shows it, and leaving the page asks first. "Discard" empties the field, and a change that someone else saves no longer removes the text.
  
  `createTypedFields` has `pending`, which says whether a typed date or time field shows text that the page does not hold yet. `Fields` takes a `name`, so that `pending` can speak of one field.

### Patch Changes

- 9904d3f: Long lists and tables scroll faster again. Since 0.99.0 the browser checked at every scroll step whether a marked row follows each neighbor. Marked rows look the same as before.
- 641b12f: A small panel behind a button stays open, with everything you typed, while you answer a question, choose a file, or use a dialog that you opened from it. Escape and a click beside the dialog close only the dialog. Before, the panel closed as soon as the dialog opened, and your input was lost.
- f542799: `Facts`: when a value cannot be copied, the copy button now says so with a "Not copied" message. Before, a press did nothing on a page without `https` or when the browser refused.
- 39262bc: In a form, a color field now ends at the same right edge as the fields above and below it. Before, it stopped at 320 px while the other fields were wider. A transparent color typed into it, such as `rgba(10, 20, 30, 0.4)`, now becomes the same color without transparency, because the picker cannot show or change transparency.
- d0a55b7: A dialog stays open, with everything you typed, while you use what stands above it: a message, a menu, a floating window, a preview, or an open list. Escape closes only what is on top, and the next Escape closes the dialog. Before, a click or Escape there closed the dialog too. A floating window opened from a dialog now stands in front of it.
- 25337f7: Mail: you can go on typing right after "Write large", also while the reply is being saved for the first time. The large window then shows the whole text with the caret behind your last character. Before, these keys were lost, and the space key opened the menu "More" again. On a phone, the open menu "More" of the reply box also keeps the keyboard focus while the draft opens.

## 0.80.0

### Minor Changes

- 0643347: The groups of a `Table` can be plain headings. With `groupsFold={false}` a group's head shows its name, count, summary and action without the arrow, and every row stays in view. By default groups fold as before.
- 0643347: A `Table` with `virtual` can show phone rows higher than 56 px. With `virtual={{ phoneRowHeight: "auto" }}` the lines wrap and each row is as high as its text. A number is the exact height of every row. Loading rows and the place that `restoreKey` keeps follow the choice.
- 9017041: A dialog never saves another date than its field shows. When a typed date or time is none, such as 31.11.2026, the button saves nothing, the field says why and takes the focus. Before, the earlier date was stored, or none, so an API key could end up without an expiry. This affects API keys, account expiry, new and edited people, shifts and opening hours, due dates in Spaces, records in Grids, metrics tokens, alarms, the export of the file history and the choice of older mail for a Code. The example in the message is written as the field writes a date. An emptied field still means no date. In `@k2b/ui`, `createTypedFields` asks all date and time fields before a button outside a form saves, and a `DatePicker` or `DateRangePicker` with refused text now stops a native form.
- 0643347: A disabled action of `SelectionBar` can say why with `reason`, as a `Button` does. The reason shows on hover, focus and touch, screen readers read it, and in the “…” menu it stands under the action.

### Patch Changes

- 788f86c: The README says when to change a v2 part instead of adding a second one.
- b90ddb1: The test scripts in the package manifest are split into smaller parts. Nothing changes in the components.
- c023f1d: The line items of a finalised Grids record keep the same distance to the edge of their column as in a draft. Long names wrap, so the amounts stay in view. In a draft, a name that does not fit ends with "…" until you click it. In `@k2b/ui`, this applies to every `Input` with `variant="subtle"`.
- 3930ec7: The guidance for agents that ships with the package says more about starting frequent actions, assigning people, leaving out actions, search fields and rebuilt screens. It no longer asks for a hint where something moved.
- 0db463e: A click, a tap or Escape in the file chooser or another dialog above a form no longer closes the form and loses what you typed into it.
- 3cb5adc: Update the bundled libraries, among them Hono, DOMPurify, sanitize-html and Papa Parse.
- 8b64855: An open panel, menu, dialog, list or calendar takes the mouse wherever it was opened. In a Spaces list, "Save" in the due date panel of a task saves the date again. Before, the click went through the panel and opened the task underneath. The cause was a row whose hidden actions take no clicks: what opened from them took none either.
- 7d1a39b: Saving no longer drops a date with a time when only its day or only its time is filled in. In Grids, emptying the time and saving deleted the stored date, and a new record was created without it. Now the button saves nothing. The field asks for the missing part and puts the focus there. If both parts are empty, that still means no date. "Discard" in a Grids record also takes back a day without a time and text that is no date. The same rule applies to events in Spaces, free shifts in Venue and date fields on Code pages. Spaces shows a date or time that does not exist at its field. In `@k2b/ui`, `DateTimeInput` with only one part makes `createTypedFields().check()` return `false` and stops a native form.
- Updated dependencies [3cb5adc]
  - @k2b/ssr@0.26.2

## 0.79.0

### Minor Changes

- 86a17b5: `DateInput`, `TimeInput`, `DateTimeInput`, `DatePicker` and `DateRangePicker` tell the page through `onValidityChange` when they refuse typed text, such as `31.11.2026`, before the press on a button acts. A `prompts.form` dialog with a `dateOnly` field stays open until the date is right, and no longer closes with the one from before.
- 2e0bf9e: `Presets` puts quick values below a control. `Select` can open a searched list with the focus (`openOnFocus`), `DateTimeInput` accepts a day without a time (`timeOptional`), and `Choice` can take a single value in a line (`inline`).
- 86a17b5: Long selection lists open with a search at the top: from 8 options on, in forms, dialogs and table cells. The closed field looks as before. In `@k2b/ui`, `search={false}` (v2 `Select`) or `searchable={false}` (`Select` and the select field of `prompts.form`) leaves it out, and `Combobox` says when more entries match than it shows. Its `load` is now asked for one entry more than `limit`. On a touch screen the keyboard comes up when someone taps the search, also in lists that already had one. Enter in the search of a list no longer sends the form around it when nothing matches, also in fields with several values.
- cb9d1f5: A quick value such as "Today" replaces a date that a field refused, also when it is the day from before. In `@k2b/ui`, `DateInput`, `TimeInput` and `DateTimeInput` take a `ref` whose `reset()` does the same for a button of your own. A press in `Presets` does it by itself.

### Patch Changes

- 9402ad3: The README leads to the k2b monorepo, and its links also work on npm.
- 19aed53: On a touch screen, an entry looks as before once you have tapped it. It no longer keeps the colour of a hovering mouse. The focus ring of a path stands whole. The name in the head of a detail can take focus, so a screen reader says what opened. Tabs in the status of a pane start on the text edge, with their words in the middle of the row. A text button or menu as a value of `Facts` stands on the line of its label, its row is as high as the others, and on a touch screen it takes a tap on 44 px. A notice shows its sign once. Long technical values break after signs such as `/` or `.` and not inside a word. Emoji in running text appear in colour.
  
  For application tests: a long `mono` value of `Facts` holds `<wbr>` in its HTML. A test that turns tags into spaces must drop `<wbr>` first.
- 19aed53: The open row and a chosen row of a list or table stand on their tint alone, without a line above or below them. A text button with `flush` starts on the same edge as the value above it.
- cb9d1f5: In a narrow window, a list with a search shows again which entry Enter takes, with the mouse and with the keyboard. A finger on a touch screen still marks nothing.
- 19aed53: A long list that comes back with fewer entries than before, for example after a search on the phone, no longer stays empty. It shows its end.
- 8edd745: Grids keeps what you have entered until it is saved. A record waits for its attachment, keeps unfinished amounts when you remove a line item, and moves to the field that needs a correction. Changing a table's fields shows every value that will be lost, mentions a backup only when Grids makes one, and saves only what it checked. You can now choose what a sum adds up, and name, order, and delete the columns of a list. Closing a dialog no longer hides a table, a query, or an import name that is still being saved. What you type in a line item while the record is being saved stays in that line item. A line item with an empty optional cell can be saved. When you delete a column of a list, Grids now removes its values from every record, and a new field with the name of a deleted one starts empty. In `@k2b/ui`, a quiet `Select` fits into a dense table cell.
- 571f727: Links and source comments point to the new folders of the Cloud repository. The components do not change.
- 571f727: `Steps` no longer makes the browser report a "ResizeObserver loop" error when a new width changes the direction of the steps.
- Updated dependencies [1c5ea41]
- Updated dependencies [9402ad3]
- Updated dependencies [9402ad3]
  - @k2b/ssr@0.26.1
  - @k2b/stdlib@0.42.1

## 0.78.0

### Minor Changes

- d7eb3b7: **Breaking:** `Empty` and the `empty` of a `Table` or `Board` no longer take an `icon`. Choose the motif with `illustration={<Illustration name="filter" />}`, or leave it out for the general one.
- 6aa9649: People, tags and dependencies of a task change right on their value, in a list that opens at once. `@k2b/ui` has the new `Picker` for this.

## [0.77.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.76.0...npm-ui-v0.77.0) (2026-12-24)


### Features

* **apps:** name empty and failed places in Mail, the Assistant, Chat and Notebooks in a title ([#6585](https://github.com/k2b-dev/cloud/issues/6585)) ([8d5aa27](https://github.com/k2b-dev/cloud/commit/8d5aa2703d12e8114be24cf352d1d375e0db9b74))
* **spaces:** read and change a task on one edge, and show every empty place with its motif ([#6555](https://github.com/k2b-dev/cloud/issues/6555)) ([1b61927](https://github.com/k2b-dev/cloud/commit/1b6192765b477166ba65428ac6546b86598d5295))


### Bug Fixes

* **apps:** show a file in place with the same small viewer everywhere ([#6593](https://github.com/k2b-dev/cloud/issues/6593)) ([173b9d6](https://github.com/k2b-dev/cloud/commit/173b9d60c5d7c2fab4ffc5a5fd7fb01e4bfd35b1))
* **files:** the trash fits the phone, recent files lead somewhere, and storages and apps go by their names ([#6584](https://github.com/k2b-dev/cloud/issues/6584)) ([89d54ae](https://github.com/k2b-dev/cloud/commit/89d54ae474371eb4bf38cb35c9c409efec7b96f2))
* **spaces:** keep event and task details compact and editable in place ([#6589](https://github.com/k2b-dev/cloud/issues/6589)) ([e5cc438](https://github.com/k2b-dev/cloud/commit/e5cc43896d3b68f3ff3d1570bc3f788444b51983))
* **ui:** group long action menus by task ([#6590](https://github.com/k2b-dev/cloud/issues/6590)) ([b04bc31](https://github.com/k2b-dev/cloud/commit/b04bc31d2b53b7a93ae629ddd486d28e0bc6214f))
* **ui:** show every delete in red, ask before it with one look, and center an empty search ([#6582](https://github.com/k2b-dev/cloud/issues/6582)) ([21705f1](https://github.com/k2b-dev/cloud/commit/21705f170d5e007b9aea7defd992a33ba4c0247b))
* **ui:** show fields edited in place as plain text ([#6550](https://github.com/k2b-dev/cloud/issues/6550)) ([eff52e3](https://github.com/k2b-dev/cloud/commit/eff52e3a5d132b361331d712d6eda97e4bfa760d))

## [0.76.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.75.0...npm-ui-v0.76.0) (2026-12-23)


### Features

* **ai:** answer app forms in chat, search and dashboard tiles and approve inside the conversation ([#6524](https://github.com/k2b-dev/cloud/issues/6524)) ([6ce840e](https://github.com/k2b-dev/cloud/commit/6ce840edaa6d4e6b2c7ad8f7850967ac7e460529))
* **apps:** show empty places with a motif, one bar in notebooks, and names and replies that stay in view ([#6563](https://github.com/k2b-dev/cloud/issues/6563)) ([87ab479](https://github.com/k2b-dev/cloud/commit/87ab47922884d7632702a1d9b6bb11311899d789))
* **mail:** reply to, forward and archive a message from the global search ([#6539](https://github.com/k2b-dev/cloud/issues/6539)) ([6d4ee87](https://github.com/k2b-dev/cloud/commit/6d4ee87709c2fe90633abf057387445b284a521d))
* **ui:** demonstrate every component and touch workflow in the shared Fibel reader ([#6517](https://github.com/k2b-dev/cloud/issues/6517)) ([809b7e4](https://github.com/k2b-dev/cloud/commit/809b7e43acf7bfa4c91bcdc154ea061ee11270d1))
* **ui:** show empty places, questions, icon hints and histories the same way in every app ([#6558](https://github.com/k2b-dev/cloud/issues/6558)) ([0551251](https://github.com/k2b-dev/cloud/commit/05512514139f0ef7b0989faa5c0ef8ed1ac0179b))
* **ui:** show every empty and failed place with a motif ([#6540](https://github.com/k2b-dev/cloud/issues/6540)) ([da1027b](https://github.com/k2b-dev/cloud/commit/da1027b4ac15127287207e5052c6f4b3e77c4904))
* **ui:** show the chapters of a long chat as compact marks that scroll on their own ([#6534](https://github.com/k2b-dev/cloud/issues/6534)) ([12a3c31](https://github.com/k2b-dev/cloud/commit/12a3c310c499a8a0c692852af70033f70307da6b))


### Bug Fixes

* **assistant:** keep queued messages safe and recover failed settings reads ([#6526](https://github.com/k2b-dev/cloud/issues/6526)) ([e16d694](https://github.com/k2b-dev/cloud/commit/e16d694d8a34a6fa6eb878581b78aeade25d1344))
* **mail:** keep edits, replies and searches on what the person sees ([#6536](https://github.com/k2b-dev/cloud/issues/6536)) ([0f69037](https://github.com/k2b-dev/cloud/commit/0f690375f06d0088ef8580351dd78016603b4b06))
* **spaces:** keep night events, chosen days and lost connections right on a second look ([#6553](https://github.com/k2b-dev/cloud/issues/6553)) ([d33bd28](https://github.com/k2b-dev/cloud/commit/d33bd28565aa885b0f31fef5ecf0d9d909aa822b))
* **ui:** keep one edge around dialog buttons and in detail columns ([#6533](https://github.com/k2b-dev/cloud/issues/6533)) ([0f708c0](https://github.com/k2b-dev/cloud/commit/0f708c059fbfef7d8108b36fda84ab3dfefa7c7b))
* **ui:** put a table row's open and delete in one cell and show the whole column menu ([#6544](https://github.com/k2b-dev/cloud/issues/6544)) ([5b3e607](https://github.com/k2b-dev/cloud/commit/5b3e60796b66957f1c50ae485e75d8eb80bbe0e0))
* **ui:** show every file in the approved flat viewer ([#6532](https://github.com/k2b-dev/cloud/issues/6532)) ([75e4be0](https://github.com/k2b-dev/cloud/commit/75e4be07afbcf41ca9de6b62257a25d8e867851e))

## [0.75.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.74.0...npm-ui-v0.75.0) (2026-12-22)


### Features

* **apps:** search filtered activity, operations and feedback lists in place ([#6486](https://github.com/k2b-dev/cloud/issues/6486)) ([db482e0](https://github.com/k2b-dev/cloud/commit/db482e0d0084805d84cc6738085683e70d46b6db))
* **apps:** search filtered spaces, accounts and notes from the list ([#6481](https://github.com/k2b-dev/cloud/issues/6481)) ([bb3a2d4](https://github.com/k2b-dev/cloud/commit/bb3a2d4e6ae277877fa4b9c1823e2b5e0bb7d378))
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

* **cloud:** keep a phone menu filter when opening a result ([#6509](https://github.com/k2b-dev/cloud/issues/6509)) ([544b727](https://github.com/k2b-dev/cloud/commit/544b7278f14188f44ef1139f6c91556da335f3ee))
* **notebooks:** keep note details in place and recover editor suggestions ([#6490](https://github.com/k2b-dev/cloud/issues/6490)) ([ae0f797](https://github.com/k2b-dev/cloud/commit/ae0f79715330658f5e3827ecf5ce3a224c1d90d8))
* **settings:** keep mailbox tabs and access roles in view ([#6489](https://github.com/k2b-dev/cloud/issues/6489)) ([4523521](https://github.com/k2b-dev/cloud/commit/4523521ed263da6f913f7242077de859d8507a7b))
* **ui:** align the required SSR version with each release ([#6507](https://github.com/k2b-dev/cloud/issues/6507)) ([55db260](https://github.com/k2b-dev/cloud/commit/55db260481f13bff8b2696baed8cb6fb7fcc0b15))
* **ui:** fit two filters in a narrow desktop toolbar ([#6494](https://github.com/k2b-dev/cloud/issues/6494)) ([0aee044](https://github.com/k2b-dev/cloud/commit/0aee044ec6a810e84f2f55ff02b2374dfe6d84d8))
* **ui:** keep the first navigation and filter count visible as lists load ([#6501](https://github.com/k2b-dev/cloud/issues/6501)) ([0b062a4](https://github.com/k2b-dev/cloud/commit/0b062a49be5872deb38310049c7364da3418a9cb))
* **ui:** recognise intentional ellipses on pane back links ([#6503](https://github.com/k2b-dev/cloud/issues/6503)) ([838b4b8](https://github.com/k2b-dev/cloud/commit/838b4b8918498343f9ebf71306d78a704062526d))
* **ui:** separate calendar weeks and agenda days without a closing rule ([#6487](https://github.com/k2b-dev/cloud/issues/6487)) ([7f4c93e](https://github.com/k2b-dev/cloud/commit/7f4c93eee3bfb85d7989a637fd5c77b90abf09a0))
* **ui:** show full choice labels in flush menus and phone filters ([#6495](https://github.com/k2b-dev/cloud/issues/6495)) ([b159435](https://github.com/k2b-dev/cloud/commit/b15943574fb04939acde02c800eda3f0a7dcedf4))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/stdlib bumped from 0.41.2 to 0.42.0
  * devDependencies
    * @k2b/ssr bumped from 0.25.0 to 0.26.0
  * peerDependencies
    * @k2b/ssr bumped from ^0.12.0 || ^0.13.0 || ^0.14.0 || ^0.15.0 || ^0.16.0 || ^0.17.0 || ^0.18.0 || ^0.19.0 || ^0.20.0 || ^0.21.0 || ^0.22.0 || ^0.23.0 || ^0.24.0 || ^0.25.0 to ^0.26.0

## [0.74.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.73.1...npm-ui-v0.74.0) (2026-12-16)


### Features

* **cloud:** streamline Code reviews and navigation and add an event calendar and HTML controls ([#6467](https://github.com/k2b-dev/cloud/issues/6467)) ([b82e155](https://github.com/k2b-dev/cloud/commit/b82e155c944053629a5ab4d3dc9d926a7d9aef94))
* **mail:** keep replies, shared drafts and summary history in the mailbox workspace ([#6470](https://github.com/k2b-dev/cloud/issues/6470)) ([94ad980](https://github.com/k2b-dev/cloud/commit/94ad980a1365b5b51929f3436ee85f79b71aff9a))
* **ui:** place a photo or map beside record facts and show actions on the map ([#6468](https://github.com/k2b-dev/cloud/issues/6468)) ([6264e38](https://github.com/k2b-dev/cloud/commit/6264e3892614345649e3100296c3cb6a089e259d))
* **ui:** show the weekday alongside an editable date ([#6471](https://github.com/k2b-dev/cloud/issues/6471)) ([964fe27](https://github.com/k2b-dev/cloud/commit/964fe27326c0c73c60b16890f4519b9c3a237b29))


### Bug Fixes

* **admin:** give highlighted routes and host links room on both sides ([#6464](https://github.com/k2b-dev/cloud/issues/6464)) ([67ea212](https://github.com/k2b-dev/cloud/commit/67ea212e2b735c94ad522328af0dcb385f132e13))
* **ui:** accept SSR 0.25 alongside earlier supported versions ([#6472](https://github.com/k2b-dev/cloud/issues/6472)) ([59dd5a6](https://github.com/k2b-dev/cloud/commit/59dd5a62d85983cc5a82924f415f3856d23ee0fd))
* **ui:** keep record facts, dialog titles and selected labels readable ([#6457](https://github.com/k2b-dev/cloud/issues/6457)) ([d4dda6d](https://github.com/k2b-dev/cloud/commit/d4dda6d16dd3a96c0844c1ceb43082636bbaaf7d))
* **ui:** show a pointer across clickable v2 controls ([#6463](https://github.com/k2b-dev/cloud/issues/6463)) ([c2601b2](https://github.com/k2b-dev/cloud/commit/c2601b2a49b111f1854fd9a93edaaec8d0573b67))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @k2b/ssr bumped from 0.24.1 to 0.25.0
  * peerDependencies
    * @k2b/ssr bumped from ^0.12.0 || ^0.13.0 || ^0.14.0 || ^0.15.0 || ^0.16.0 || ^0.17.0 || ^0.18.0 || ^0.19.0 || ^0.20.0 || ^0.21.0 || ^0.22.0 || ^0.23.0 || ^0.24.0 || ^0.25.0 to ^0.25.0

## [0.73.1](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.73.0...npm-ui-v0.73.1) (2026-12-13)


### Bug Fixes

* **ui:** centre controls in v2 heads ([#6447](https://github.com/k2b-dev/cloud/issues/6447)) ([6f5de2e](https://github.com/k2b-dev/cloud/commit/6f5de2e1d572fa8f35bf4ef2d86c0d3a82cf69a6))
* **ui:** name the file dropzone by its text and ignore content under a rolled head ([#6448](https://github.com/k2b-dev/cloud/issues/6448)) ([01d1886](https://github.com/k2b-dev/cloud/commit/01d1886a05d2893e73811f36c689aee59ce7d3a0))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/stdlib bumped from 0.41.1 to 0.41.2

## [0.73.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.72.0...npm-ui-v0.73.0) (2026-12-12)


### Features

* **ui:** lighter lines, a muted neutral and calm surfaces in v2 ([#6434](https://github.com/k2b-dev/cloud/issues/6434)) ([e16097b](https://github.com/k2b-dev/cloud/commit/e16097b98a46929df422eecd36b31ef5367005ca))


### Bug Fixes

* **spaces:** keep the phone calendar on the day it shows when the view menu opens ([#6343](https://github.com/k2b-dev/cloud/issues/6343)) ([929e0f8](https://github.com/k2b-dev/cloud/commit/929e0f88d9b0100fd7963eb619ec18a8bb1b373b))
* **ui:** keep stacked panes inside the phone viewport ([#6294](https://github.com/k2b-dev/cloud/issues/6294)) ([9c37791](https://github.com/k2b-dev/cloud/commit/9c3779136828be58a213793bb25582b9550bd33b))
* **ui:** prevent navigation through disabled segment links ([#6296](https://github.com/k2b-dev/cloud/issues/6296)) ([c5a1bcc](https://github.com/k2b-dev/cloud/commit/c5a1bccb2b53c301e979274495b4dcdf9b8e5574))
* **ui:** remove extra lines below table groups and final rows ([#6298](https://github.com/k2b-dev/cloud/issues/6298)) ([5ce4448](https://github.com/k2b-dev/cloud/commit/5ce44480934ab1d1e1fc8efc4e1ba7f06b048d70))
* **ui:** share one line between a filter bar and its table ([#6299](https://github.com/k2b-dev/cloud/issues/6299)) ([424d1d3](https://github.com/k2b-dev/cloud/commit/424d1d3b7c6e60ee23476db31467faddf5f909e2))
* **ui:** show the full keyboard focus ring on table links ([#6297](https://github.com/k2b-dev/cloud/issues/6297)) ([cf40e2f](https://github.com/k2b-dev/cloud/commit/cf40e2fdbac2cf4a13e9a8914981a24ac75af256))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/stdlib bumped from 0.41.0 to 0.41.1

## [0.72.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.71.0...npm-ui-v0.72.0) (2026-12-12)


### Features

* **ui:** let a Nav fold start open ([#6277](https://github.com/k2b-dev/cloud/issues/6277)) ([55fbcd1](https://github.com/k2b-dev/cloud/commit/55fbcd1f19fc5676f7a178076a60795068906784))


### Bug Fixes

* **ui:** browser tests name the setup step that stalled ([#6317](https://github.com/k2b-dev/cloud/issues/6317)) ([df508c1](https://github.com/k2b-dev/cloud/commit/df508c10fecba6bcdd62ecded470f5274a7e83f7))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/stdlib bumped from 0.40.0 to 0.41.0

## [0.71.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.70.0...npm-ui-v0.71.0) (2026-12-11)


### Features

* **cloud:** a group's members and a Code's version history draw only the rows in view ([#6228](https://github.com/k2b-dev/cloud/issues/6228)) ([edfc68a](https://github.com/k2b-dev/cloud/commit/edfc68a0d6dc3aaa72c1fa5886094b1800280e79))
* **ui:** the v2 layout check flags an app wrapper that breaks the spacing between v2 parts ([#6230](https://github.com/k2b-dev/cloud/issues/6230)) ([bf8d641](https://github.com/k2b-dev/cloud/commit/bf8d641ca6154ba3fc9b7d1a561f932b72745d5b))


### Bug Fixes

* **ui:** keep buttons usable when their disabled reason clears ([#6261](https://github.com/k2b-dev/cloud/issues/6261)) ([69f4910](https://github.com/k2b-dev/cloud/commit/69f49107430a0ee333b94bc54286889096817c36))
* **ui:** table text centres on its mark and a head's menu stands after its actions ([#6231](https://github.com/k2b-dev/cloud/issues/6231)) ([4d05800](https://github.com/k2b-dev/cloud/commit/4d058002a0c89ff33323089e0d2c4e8a996c8f7e))

## [0.70.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.69.0...npm-ui-v0.70.0) (2026-12-09)


### ⚠ BREAKING CHANGES

* **grids:** the old Grids is switched off without a data migration; export old bases, forms, documents, apps and workflows before upgrading. Code made with the Grids preview must be linked to its base again.

### Features

* a moved calendar entry offers Undo, and Ctrl+Z presses the newest Undo of a toast ([#6130](https://github.com/k2b-dev/cloud/issues/6130)) ([a8a4520](https://github.com/k2b-dev/cloud/commit/a8a452068369bbc134be04445c27d0fe89a44b6b))
* **accounts:** the request list draws only the rows in view and loads on at its end ([#6164](https://github.com/k2b-dev/cloud/issues/6164)) ([4533e1d](https://github.com/k2b-dev/cloud/commit/4533e1dd37714a5f2415ba05a8e35078e33ddb3d))
* **apps:** use the shared nothing-selected placeholder and Done for nothing to do ([#5892](https://github.com/k2b-dev/cloud/issues/5892)) ([73f1d87](https://github.com/k2b-dev/cloud/commit/73f1d871e8e16511fb864e0ad4361c28b1ac5fc7))
* **assistant:** a Project's chats and Code load on at their end and draw only the rows in view ([#6158](https://github.com/k2b-dev/cloud/issues/6158)) ([94e8de5](https://github.com/k2b-dev/cloud/commit/94e8de572a4adf28d331a4d07561bb63b1f7d898))
* **cloud:** the Code page's version switcher lists each version with when it ran and opens its files ([#5875](https://github.com/k2b-dev/cloud/issues/5875)) ([acfc130](https://github.com/k2b-dev/cloud/commit/acfc130eaef2e01c174b1cc0a095280ef230c1f3))
* **cloud:** the v2 Code page's Rights tab shows what the Code runs as and may do, missing access with a way on, the approval, who sees it and its secrets ([#5744](https://github.com/k2b-dev/cloud/issues/5744)) ([bfbac40](https://github.com/k2b-dev/cloud/commit/bfbac4037d3095a4031fa5188e4861faab03815b))
* **cloud:** the v2 runs tab lists runs by day in pages of 50, with v4's rows, filters and run detail ([#5802](https://github.com/k2b-dev/cloud/issues/5802)) ([7087585](https://github.com/k2b-dev/cloud/commit/70875852ff9d71078f5137d4a6ee0f6baa85c9f9))
* **core:** admin storage shows its last test and retest at the row, and model classes show price and 14-day use ([#5795](https://github.com/k2b-dev/cloud/issues/5795)) ([9fc44bf](https://github.com/k2b-dev/cloud/commit/9fc44bfb91682875aafc1e1a0b68a8e15c60e2bb))
* **core:** the send log, review comments and paired devices draw only the rows in view and load on at their end ([#6097](https://github.com/k2b-dev/cloud/issues/6097)) ([8f04f31](https://github.com/k2b-dev/cloud/commit/8f04f31e6511dcd468c48ca8af50653b584b74df))
* **grids:** a new base comes from an exported file, with a resumable upload and its checks ([#5763](https://github.com/k2b-dev/cloud/issues/5763)) ([91c50bd](https://github.com/k2b-dev/cloud/commit/91c50bd1ae27a0f4c7e90e457dcf7ad167a3ab9c))
* **grids:** a new base starts from a template, with or without its examples ([#5711](https://github.com/k2b-dev/cloud/issues/5711)) ([175fef1](https://github.com/k2b-dev/cloud/commit/175fef19b75ced3c4d62833538feccc81c50f726))
* **grids:** a v2 base's settings say what it holds and keeps, and list who has access ([#5690](https://github.com/k2b-dev/cloud/issues/5690)) ([582e129](https://github.com/k2b-dev/cloud/commit/582e129804e216dbee865535c908530a26ce66d6))
* **grids:** edit uniqueness and overlap rules in a v2 table's rules tab ([#5737](https://github.com/k2b-dev/cloud/issues/5737)) ([57587c9](https://github.com/k2b-dev/cloud/commit/57587c982d8f08c883566e07f5827610fe7207b3))
* **grids:** Grids is the new Grids; the old Grids and its Code are switched off ([#6014](https://github.com/k2b-dev/cloud/issues/6014)) ([3e2c88d](https://github.com/k2b-dev/cloud/commit/3e2c88d9087922d53bf2d38c091b80bd848e0dde))
* **grids:** the SQL console's editor is the console itself, with Ausführen and its menu above it ([#5713](https://github.com/k2b-dev/cloud/issues/5713)) ([c823a4d](https://github.com/k2b-dev/cloud/commit/c823a4d381b332b615c939b4d99bc9d0b6cd925a))
* **grids:** the v2 table loads N more after its last row and keeps only the rows in view ([#5714](https://github.com/k2b-dev/cloud/issues/5714)) ([7c9e30a](https://github.com/k2b-dev/cloud/commit/7c9e30a78df191842b4db292b02b1a7f93d64ae3))
* **mail:** the Assistant's draft panel frames Mail's composer on UI v2 ([#5888](https://github.com/k2b-dev/cloud/issues/5888)) ([88ec3cc](https://github.com/k2b-dev/cloud/commit/88ec3ccb9e603cacf5cc8c510962346870583853))
* **mail:** the phone sheet's Send and the Assistant's draft panel follow the compose mockup's v2 frame ([#5908](https://github.com/k2b-dev/cloud/issues/5908)) ([86ec03c](https://github.com/k2b-dev/cloud/commit/86ec03c318ab163d5c40b85215ffd2c6e3a0e547))
* **notebooks:** versions, backlinks and activity load as they are read ([#6138](https://github.com/k2b-dev/cloud/issues/6138)) ([5e8d919](https://github.com/k2b-dev/cloud/commit/5e8d919080cf14ff2517349d5bfd4031a3601467))
* **spaces:** a calendar entry dragged with Alt is copied, and the original stays ([#6145](https://github.com/k2b-dev/cloud/issues/6145)) ([a10625b](https://github.com/k2b-dev/cloud/commit/a10625bb722d749b395cda31ac5662a86f959eb1))
* **spaces:** failures on the v2 screens offer "Try again" in the page's v2 toast, and a v2 toast with Retry can stay until closed ([#5739](https://github.com/k2b-dev/cloud/issues/5739)) ([093420f](https://github.com/k2b-dev/cloud/commit/093420f738ba00e3473e2621c61a9f206a8654ab))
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

* **assistant:** keep sidebar and project actions within their owners ([#5836](https://github.com/k2b-dev/cloud/issues/5836)) ([a7cb2c4](https://github.com/k2b-dev/cloud/commit/a7cb2c430e3f7f80065b80e3fb048553c867e8d7))
* **ci:** keep grown UI unit suites within their shard budgets ([#5841](https://github.com/k2b-dev/cloud/issues/5841)) ([b73b28f](https://github.com/k2b-dev/cloud/commit/b73b28f371e3e45a1712fe510ded1f99554353d0))
* **cloud:** own deferred access and launchpad props ([#5830](https://github.com/k2b-dev/cloud/issues/5830)) ([eaf6ea7](https://github.com/k2b-dev/cloud/commit/eaf6ea79aa800a8e45b16e9fda9c347afd0e6bde))
* **contacts:** keep favorite selection within the detail owner ([#5834](https://github.com/k2b-dev/cloud/issues/5834)) ([0ad93fa](https://github.com/k2b-dev/cloud/commit/0ad93fa0ac1cced52a7aad35b468c0fc7673e24f))
* **core:** admin lists show state at the row instead of summary lines and echo groups ([#5790](https://github.com/k2b-dev/cloud/issues/5790)) ([787d166](https://github.com/k2b-dev/cloud/commit/787d1665678b9e7899cc32b81e00e5f9d989f94a))
* **core:** admin routes show their window whole and name their figures; forms keep room between fields ([#5822](https://github.com/k2b-dev/cloud/issues/5822)) ([42374dd](https://github.com/k2b-dev/cloud/commit/42374dd32da4392327eebf1d24b22f488c41392b))
* **core:** keep prompts and copied facts within their lifecycle ([#5832](https://github.com/k2b-dev/cloud/issues/5832)) ([b292d36](https://github.com/k2b-dev/cloud/commit/b292d36a50250d91fac43b87dd8d886ffc39091e))
* **files:** keep inspector selection reads within their owner ([#5826](https://github.com/k2b-dev/cloud/issues/5826)) ([d0a3438](https://github.com/k2b-dev/cloud/commit/d0a34384b6336491e6d02a44c08272479855e0ef))
* **grids:** a v2 table's "+ Regel" is the rules page's main action, as "+ Feld" is on the fields page ([#5749](https://github.com/k2b-dev/cloud/issues/5749)) ([55351d6](https://github.com/k2b-dev/cloud/commit/55351d6bb49f3a58ca7ee0243521b9653d1a2bc4))
* **grids:** the v2 screens meet mockup v3 in the switcher, record, rules, settings, and SQL console ([#5768](https://github.com/k2b-dev/cloud/issues/5768)) ([309520f](https://github.com/k2b-dev/cloud/commit/309520fa3467d11fef4e2f8414449adb8b0c3538))
* **mail:** keep composer and mailbox interactions within Solid owners ([#5825](https://github.com/k2b-dev/cloud/issues/5825)) ([ca9ef1d](https://github.com/k2b-dev/cloud/commit/ca9ef1dfc0ed6bf7581cddb344a36302d33e7a1f))
* **notebooks:** own reactive menu and template setup for their lifecycle ([#5829](https://github.com/k2b-dev/cloud/issues/5829)) ([d4f0a14](https://github.com/k2b-dev/cloud/commit/d4f0a140ca13b2545388d136bebe4d15f608a32c))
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


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/stdlib bumped from 0.39.0 to 0.40.0

## [0.69.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.68.0...npm-ui-v0.69.0) (2026-12-05)


### Features

* **grids:** choice options carry a colour from the platform palette ([#5526](https://github.com/k2b-dev/cloud/issues/5526)) ([57b3a4f](https://github.com/k2b-dev/cloud/commit/57b3a4f99b91914135b292c3e5b7c47d4963eb6c))
* **grids:** tiles grouped by a choice stand as a board, and a card moves through the record's own change ([#5644](https://github.com/k2b-dev/cloud/issues/5644)) ([30bfa17](https://github.com/k2b-dev/cloud/commit/30bfa17b6e4db3c0a281ae9a3fd815a564839630))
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
* **cloud:** the approval card makes no memo outside an owner when a press answers or opens the proposal ([#5587](https://github.com/k2b-dev/cloud/issues/5587)) ([afc3d3a](https://github.com/k2b-dev/cloud/commit/afc3d3a9f3688521d2e481adae2dd091c266013e))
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


### Performance Improvements

* **ui:** a v2 list lays its page out once as it goes live, so Mail v2 boots faster ([#5629](https://github.com/k2b-dev/cloud/issues/5629)) ([d3e4f76](https://github.com/k2b-dev/cloud/commit/d3e4f76d6533dcc85dea1cd2e53588a6cb226de4))
* **ui:** floating bars name each scope root by its class ([#5646](https://github.com/k2b-dev/cloud/issues/5646)) ([f4d0682](https://github.com/k2b-dev/cloud/commit/f4d068210171e3238f6d4723843fc58245788861))
* **ui:** head rules name each filter bar part and each start in a :has() argument of its own, which WebKit can key ([#5656](https://github.com/k2b-dev/cloud/issues/5656)) ([04e0ec6](https://github.com/k2b-dev/cloud/commit/04e0ec61d7dd62a1393d1b60672d2000b99efe48))
* **ui:** rules that ask whether a row's own lead holds anything name each part it can hold, which WebKit can key ([#5659](https://github.com/k2b-dev/cloud/issues/5659)) ([4c1ab79](https://github.com/k2b-dev/cloud/commit/4c1ab79a5e58c301e228070a7f1add8e6ac0395a))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/stdlib bumped from 0.38.0 to 0.39.0
  * devDependencies
    * @k2b/ssr bumped from 0.24.0 to 0.24.1
  * peerDependencies
    * @k2b/ssr bumped from ^0.12.0 || ^0.13.0 || ^0.14.0 || ^0.15.0 || ^0.16.0 || ^0.17.0 || ^0.18.0 || ^0.19.0 || ^0.20.0 || ^0.21.0 || ^0.22.0 || ^0.23.0 || ^0.24.0 to ^0.24.1

## [0.68.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.67.0...npm-ui-v0.68.0) (2026-12-04)


### Features

* **assistant:** a Skill's editor is a view of Gustav's settings, as the approved mockup shows it ([#5391](https://github.com/k2b-dev/cloud/issues/5391)) ([3abb88a](https://github.com/k2b-dev/cloud/commit/3abb88aba6be6391f46119469749286f947fe04e))
* **chat:** the chat list is virtual and the side panel loads its own island ([#5440](https://github.com/k2b-dev/cloud/issues/5440)) ([9fe4833](https://github.com/k2b-dev/cloud/commit/9fe4833b349913876778f21657842665d6c0e588))
* **chat:** the panel's heads keep one deed, with a compact name and the thread picker beside it ([#5340](https://github.com/k2b-dev/cloud/issues/5340)) ([c10ceb9](https://github.com/k2b-dev/cloud/commit/c10ceb9f3d7395f71c78f3f85372a8476c8fdd3f))
* **chat:** the side panel runs on UI v2 with one head line and the list's tools in its head ([#5308](https://github.com/k2b-dev/cloud/issues/5308)) ([4de387b](https://github.com/k2b-dev/cloud/commit/4de387b90d114e849a7392aa4770388f53aa2bca))
* **cloud:** AI budgets, a model's access and directory access pick people with the v2 picker ([#5259](https://github.com/k2b-dev/cloud/issues/5259)) ([5d27ac8](https://github.com/k2b-dev/cloud/commit/5d27ac84b603c6a4d1ed23eb7e50cf662858a4c6))
* **cloud:** capability views draw a day, rows of things, a figure, ticks, states and places ([#4786](https://github.com/k2b-dev/cloud/issues/4786)) ([b1f4cce](https://github.com/k2b-dev/cloud/commit/b1f4ccecde2ae7a3e99a60b1e8b3eeec1c979eac))
* **core:** manage people and groups in Core administration ([#5331](https://github.com/k2b-dev/cloud/issues/5331)) ([e356df0](https://github.com/k2b-dev/cloud/commit/e356df04cf5758bf7f69a878f04d36787c006de1))
* **editor:** a Markdown field reads formatted and loads its editor only to edit ([#5392](https://github.com/k2b-dev/cloud/issues/5392)) ([3a194bc](https://github.com/k2b-dev/cloud/commit/3a194bcb2a52f7fac19ae6249d0dd74cecededf2))
* **grids:** public forms, thank-you and dead links stand on the visitor wash with a receipt of what was sent ([#5094](https://github.com/k2b-dev/cloud/issues/5094)) ([dc959b3](https://github.com/k2b-dev/cloud/commit/dc959b3305acf2e8f6cabe36d1df21c3650a7872))
* **mail:** a conversation's More lays its parts side by side under their headings ([#5446](https://github.com/k2b-dev/cloud/issues/5446)) ([b2cde6d](https://github.com/k2b-dev/cloud/commit/b2cde6d9f3168922aa81a33d6bc38c4a1d9e318c))
* **mail:** the reply is a band across the reader that grows with its text ([#5395](https://github.com/k2b-dev/cloud/issues/5395)) ([5f5b41a](https://github.com/k2b-dev/cloud/commit/5f5b41ab7b6c338725d2adb4c10e651db040d235))
* **notebooks:** attaching, dropping, the text style and a device's save failure use v2 building blocks ([#5485](https://github.com/k2b-dev/cloud/issues/5485)) ([c229f39](https://github.com/k2b-dev/cloud/commit/c229f39540bd58f85aa8fdc331ef3917c7da82b7))
* **notebooks:** save as template and the note PDF open as v2 dialogs ([#5272](https://github.com/k2b-dev/cloud/issues/5272)) ([00f6d5f](https://github.com/k2b-dev/cloud/commit/00f6d5f599dcec3738d34c664d8f8b36d5030394))
* **stdlib:** a failed call can be repeated exactly, and a bound button's Retry does ([#5201](https://github.com/k2b-dev/cloud/issues/5201)) ([a2bb44a](https://github.com/k2b-dev/cloud/commit/a2bb44a383f5deb3225b29021c14026a28a2c15a))
* **stdlib:** a mutation can end with its component, and mutation.keyed gives each row its own ([#5260](https://github.com/k2b-dev/cloud/issues/5260)) ([f8a18d0](https://github.com/k2b-dev/cloud/commit/f8a18d0c88d6c69e41bb8b427c4cee260c5523c0))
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


### Bug Fixes

* **ci:** split the grown UI v2 unit suite within its shard budget ([#5509](https://github.com/k2b-dev/cloud/issues/5509)) ([578cd76](https://github.com/k2b-dev/cloud/commit/578cd760d2ada52f5dfe79ac4b930a6423211170))
* **ci:** split the measured virtual-list workload from UI v2 ([#5188](https://github.com/k2b-dev/cloud/issues/5188)) ([f2ff690](https://github.com/k2b-dev/cloud/commit/f2ff6905d78b3033488f3bbecb65c4f2e1561fb2))
* **ci:** the ui v2 suite runs in two parts with measured weights ([#5152](https://github.com/k2b-dev/cloud/issues/5152)) ([13335f9](https://github.com/k2b-dev/cloud/commit/13335f9cef1a2c03840b7d4c001dc0e3e801da89))
* **core:** status, documents and quiet signs stand out from the visitor wash ([#5177](https://github.com/k2b-dev/cloud/issues/5177)) ([e5c8883](https://github.com/k2b-dev/cloud/commit/e5c8883e663450dcafb431e4d1bbd8110576fffa))
* **stdlib:** a mutation running when the page comes back from the back/forward cache ends as aborted ([#5134](https://github.com/k2b-dev/cloud/issues/5134)) ([324cabf](https://github.com/k2b-dev/cloud/commit/324cabfae83aa8f339feef71437d64c8f04c35b6))
* **test:** fail fast when the shared browser is unavailable ([#5246](https://github.com/k2b-dev/cloud/issues/5246)) ([bfb0e77](https://github.com/k2b-dev/cloud/commit/bfb0e77f63ab25074cb0653782ae23e06726788e))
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


### Performance Improvements

* **ui:** a page with a Workspace, a Nav or a Menu carries only the behaviour words it says ([#5351](https://github.com/k2b-dev/cloud/issues/5351)) ([aeecd06](https://github.com/k2b-dev/cloud/commit/aeecd06c54e1e24050fde3ce75c5a06f7e65b754))
* **ui:** the frame entry carries no Solid and no shared catalog, and a rail hands on a focus taken while it loads ([#5317](https://github.com/k2b-dev/cloud/issues/5317)) ([3180d24](https://github.com/k2b-dev/cloud/commit/3180d24d921d961c0f4eeb73db5871ac349fd60b))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/stdlib bumped from 0.37.0 to 0.38.0

## [0.67.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.66.0...npm-ui-v0.67.0) (2026-12-02)


### Features

* **access:** one v2 rights editor for every app, grouped by kind with levels that say what they allow ([#4820](https://github.com/k2b-dev/cloud/issues/4820)) ([1c78c66](https://github.com/k2b-dev/cloud/commit/1c78c662f79baebf780d949ea76f5da75492c81f))
* **assistant:** the chat's side panel with tabs, from the approved mockup ([#4812](https://github.com/k2b-dev/cloud/issues/4812)) ([bfe89a2](https://github.com/k2b-dev/cloud/commit/bfe89a26b370dcfaaf89353c01d9e5a9cf08318c))
* **chat:** v2 chats stand in the nav, and a place's discussions are cards in its stream that open in its place ([#4531](https://github.com/k2b-dev/cloud/issues/4531)) ([4d68a6f](https://github.com/k2b-dev/cloud/commit/4d68a6f8907c4cf13ecc1f88fbb2168ef4d1e52d))
* **cloud:** a page's error outside the shell and the maintenance page carry the Empfang head ([#4893](https://github.com/k2b-dev/cloud/issues/4893)) ([2ac4432](https://github.com/k2b-dev/cloud/commit/2ac44321b3830aa7d8ad6bcad5d04bb7295112d4))
* **cloud:** a v2 principal picker, and the v2 permission editor adds with it ([#4415](https://github.com/k2b-dev/cloud/issues/4415)) ([98a7649](https://github.com/k2b-dev/cloud/commit/98a7649b24a742400370f79f40f30c2b1c9314f5))
* **cloud:** the access dialog opens on UI v2 from v2 pages ([#4207](https://github.com/k2b-dev/cloud/issues/4207)) ([f7bcbd2](https://github.com/k2b-dev/cloud/commit/f7bcbd2208afe53eddc576e5a0d1c56ac52d26c9))
* **cloud:** the global search is the v2 port of its approved mockup, with result actions and recently opened ([#4794](https://github.com/k2b-dev/cloud/issues/4794)) ([d4c973b](https://github.com/k2b-dev/cloud/commit/d4c973be23d3af0a54077bb3dddc7f4b31fcd629))
* **cloud:** the phone bar holds the page's menu beside its search ([#4760](https://github.com/k2b-dev/cloud/issues/4760)) ([ce4e9eb](https://github.com/k2b-dev/cloud/commit/ce4e9eb5c430dce65e3109378c92f2a27fa7973c))
* **cloud:** visitor pages render on UI v2 with MinimalLayout ui v2 ([#4227](https://github.com/k2b-dev/cloud/issues/4227)) ([29e506b](https://github.com/k2b-dev/cloud/commit/29e506b27a83177e0f30642485325920e6e4482c))
* **core:** account pages and pairing run on UI v2 with one account and one activity ([#4173](https://github.com/k2b-dev/cloud/issues/4173)) ([2754b0f](https://github.com/k2b-dev/cloud/commit/2754b0fc702f6595639c6db3fedd1ed1fb0ffc0c))
* **core:** AI and Code administration run on UI v2 ([#4396](https://github.com/k2b-dev/cloud/issues/4396)) ([af8b9d9](https://github.com/k2b-dev/cloud/commit/af8b9d948932d89a0e31eda877326b1a688c0882))
* **core:** error pages show the code large and alone, centred, with two ways out ([#4321](https://github.com/k2b-dev/cloud/issues/4321)) ([f0553c6](https://github.com/k2b-dev/cloud/commit/f0553c6ab61d2974fbde55311628e98806ba1242))
* **dashboard:** the start page runs on UI v2 with the Board and shows each widget's day, figure and history ([#4658](https://github.com/k2b-dev/cloud/issues/4658)) ([784d607](https://github.com/k2b-dev/cloud/commit/784d6073b542287aacc931e8a8dbd29811a41fdc))
* **grids:** a base exports to a file and a new base comes from one, ported from the v2 mockup ([#4840](https://github.com/k2b-dev/cloud/issues/4840)) ([be22cb5](https://github.com/k2b-dev/cloud/commit/be22cb5b7ab4ae7b84f955805274ecd91e496f59))
* **grids:** Grids v2 shows a table view and a record with the compact list editor ([#4853](https://github.com/k2b-dev/cloud/issues/4853)) ([103dd04](https://github.com/k2b-dev/cloud/commit/103dd04247e603f7a1b580f7dfa1012d2e4b1fda))
* **grids:** Grids v2 starts behind a preview switch with the field configuration and the schema change dialog ([#4849](https://github.com/k2b-dev/cloud/issues/4849)) ([4c0dc43](https://github.com/k2b-dev/cloud/commit/4c0dc4362ff44fefc65bbcb9770c6f23e5eff715))
* **grids:** shared documents and public forms are v2 visitor pages ([#4345](https://github.com/k2b-dev/cloud/issues/4345)) ([12dd135](https://github.com/k2b-dev/cloud/commit/12dd13585c161bc3c56b5470acc49adb68c19a60))
* **ipa-hosts:** Hosts run on UI v2 ([#4247](https://github.com/k2b-dev/cloud/issues/4247)) ([243a4bc](https://github.com/k2b-dev/cloud/commit/243a4bc3eb6d524d139544a655a97671737e0a67))
* **mail:** a draft is read in its mailbox, can be taken over as a new message, and composing is proven robust ([#4947](https://github.com/k2b-dev/cloud/issues/4947)) ([3aa8bd1](https://github.com/k2b-dev/cloud/commit/3aa8bd1a47901260ce71d8c5af96a42c55b8c914))
* **mail:** a draft that waits for an approval or is no longer one shows on UI v2 ([#4838](https://github.com/k2b-dev/cloud/issues/4838)) ([0189b74](https://github.com/k2b-dev/cloud/commit/0189b744a3d2dd7fc651b2d917bf5669e2a9ae46))
* **mail:** later and remind me offer times in a submenu and pick any date from a calendar ([#4157](https://github.com/k2b-dev/cloud/issues/4157)) ([84c3397](https://github.com/k2b-dev/cloud/commit/84c3397484c1ebaf3cefeb86a7fb6ff6f2134c91))
* **mail:** New message chooses its mailbox and sender in a dialog over the mailbox on UI v2 ([#4587](https://github.com/k2b-dev/cloud/issues/4587)) ([330b71a](https://github.com/k2b-dev/cloud/commit/330b71a435ee7375d60be4d8c4b3bec2bb5904c3))
* **mail:** the later calendar takes the place of the times and starts at an offered time ([#4249](https://github.com/k2b-dev/cloud/issues/4249)) ([ec5c3a5](https://github.com/k2b-dev/cloud/commit/ec5c3a5a0b16670ad6b8e1cb4f21969e22958618))
* **notebooks:** a note's backlinks come one page at a time with their total ([#4422](https://github.com/k2b-dev/cloud/issues/4422)) ([0475e18](https://github.com/k2b-dev/cloud/commit/0475e1816dc7fe08c0f64180ce4a96e0941be576))
* **notebooks:** the notes list, a note with its details, version history and the Links graph run on UI v2 ([#4204](https://github.com/k2b-dev/cloud/issues/4204)) ([e8cd9e3](https://github.com/k2b-dev/cloud/commit/e8cd9e3c1150f6cfa1f627a9ad449a7b74d86c4f))
* **oauth:** OAuth admin and visitor pages render on UI v2 with their forms unchanged ([#4260](https://github.com/k2b-dev/cloud/issues/4260)) ([2efea65](https://github.com/k2b-dev/cloud/commit/2efea65efebff88111a440a43c29b3230da69695))
* **pulse:** Pulse opens the base used last, the switcher is the way in, and admins follow deletions from the sidebar ([#4542](https://github.com/k2b-dev/cloud/issues/4542)) ([3f3c25c](https://github.com/k2b-dev/cloud/commit/3f3c25cdb3a6c7b93c47454b7e332a0cbac68bff))
* **spaces:** spaces run on UI v2 ([#4197](https://github.com/k2b-dev/cloud/issues/4197)) ([3ad133d](https://github.com/k2b-dev/cloud/commit/3ad133d12950e8927cc123baec7d52c26d16ce2c))
* **ssr:** island props travel in a comment instead of an escaped attribute ([#4510](https://github.com/k2b-dev/cloud/issues/4510)) ([8b24085](https://github.com/k2b-dev/cloud/commit/8b240854cfb5ab2d21175f753cb23768111dcba0))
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
* **venue:** the schedule dialogs, colour and images of a venue's settings run on UI v2 ([#4949](https://github.com/k2b-dev/cloud/issues/4949)) ([030514e](https://github.com/k2b-dev/cloud/commit/030514e0912270b24e1316ff0eb34877d683fc77))
* **venue:** venue runs on UI v2 ([#4199](https://github.com/k2b-dev/cloud/issues/4199)) ([1b2b82c](https://github.com/k2b-dev/cloud/commit/1b2b82cbb4333f0d63305a19a79dc6f1974caa78))


### Bug Fixes

* **ci:** distinguish packed consumer release-age blocks ([#4924](https://github.com/k2b-dev/cloud/issues/4924)) ([13c61bc](https://github.com/k2b-dev/cloud/commit/13c61bc0c0fc2e9808c87662d8effaec294d9e06))
* **ci:** no single unit suite fills a shard: Mail rest and ui v2 split, weights from measured runs ([#4689](https://github.com/k2b-dev/cloud/issues/4689)) ([685c58d](https://github.com/k2b-dev/cloud/commit/685c58d2e2b7c3a4af0fda00240c1a60503344ef))
* **ci:** unit shards balance by fresh measured times, and the slowest suites split ([#4404](https://github.com/k2b-dev/cloud/issues/4404)) ([723464e](https://github.com/k2b-dev/cloud/commit/723464eb40fde2c9b94247f5296973995f181268))
* **cloud:** no icon stands as an empty box for a filled Tabler name ([#4560](https://github.com/k2b-dev/cloud/issues/4560)) ([e79bd17](https://github.com/k2b-dev/cloud/commit/e79bd1790c386970d9973923a0047774c471822f))
* **core:** a Plex face that arrives late no longer changes the width of what a Cloud page already shows ([#4545](https://github.com/k2b-dev/cloud/issues/4545)) ([4539431](https://github.com/k2b-dev/cloud/commit/453943163b1aa62e406695073632a113c8eacd37))
* **core:** the Core admin browser test waits for what it expects to see ([#4607](https://github.com/k2b-dev/cloud/issues/4607)) ([306d846](https://github.com/k2b-dev/cloud/commit/306d846a4df93050571a8273212e27650ff079dc))
* **notebooks:** graph displays that show only their icon name themselves on hover ([#4319](https://github.com/k2b-dev/cloud/issues/4319)) ([94d76b1](https://github.com/k2b-dev/cloud/commit/94d76b1f528b373a645640c2d1f4e24d898019ae))
* **test:** a wait for a page's client names the scripts that did not load ([#4418](https://github.com/k2b-dev/cloud/issues/4418)) ([7952e9b](https://github.com/k2b-dev/cloud/commit/7952e9b685ce6595635c18686b4177ded8f06f7a))
* **test:** finish popup focus work before DOM teardown ([#4994](https://github.com/k2b-dev/cloud/issues/4994)) ([537f55c](https://github.com/k2b-dev/cloud/commit/537f55cfdf020686d10caa1b0895cb456cec78ba))
* **test:** the shared test DOM provides matchMedia, so a v2 menu renders in behavior tests ([#4471](https://github.com/k2b-dev/cloud/issues/4471)) ([b633c2c](https://github.com/k2b-dev/cloud/commit/b633c2c343d7b9fee1b1e0e9ee9ed65a55d99863))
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


### Performance Improvements

* **ui:** a v2 Select loads its list's behaviour when someone first reaches for it ([#4980](https://github.com/k2b-dev/cloud/issues/4980)) ([6985021](https://github.com/k2b-dev/cloud/commit/6985021dd210196035974815d6e030ab3caa22a8))
* **ui:** a v2 Table builds its phone list in the browser only once it shows ([#4960](https://github.com/k2b-dev/cloud/issues/4960)) ([aadc2ba](https://github.com/k2b-dev/cloud/commit/aadc2ba86861efd7afad8e2435aa072d539e0c85))
* **ui:** reactions load their emoji picker on first open, and the picker draws every emoji in colour ([#5034](https://github.com/k2b-dev/cloud/issues/5034)) ([fe5c57c](https://github.com/k2b-dev/cloud/commit/fe5c57c7c43c468cc5d02f915c911a6fb9c6d7f1))
* **ui:** the shipped v2.css gives an inner part of a primitive no way through an island wrapper ([#4357](https://github.com/k2b-dev/cloud/issues/4357)) ([fbfc73b](https://github.com/k2b-dev/cloud/commit/fbfc73bc03c68734d848ea1c8f3a6eb3ef27bf43))
* **ui:** v2.css asks WebKit only :has() questions it can key, back to a clear margin under the style-cost limit ([#4902](https://github.com/k2b-dev/cloud/issues/4902)) ([00bca30](https://github.com/k2b-dev/cloud/commit/00bca3049d335473f0364cfbda38fa87d4619c03))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/stdlib bumped from 0.36.1 to 0.37.0
  * devDependencies
    * @k2b/ssr bumped from 0.23.2 to 0.24.0
  * peerDependencies
    * @k2b/ssr bumped from ^0.12.0 || ^0.13.0 || ^0.14.0 || ^0.15.0 || ^0.16.0 || ^0.17.0 || ^0.18.0 || ^0.19.0 || ^0.20.0 || ^0.21.0 || ^0.22.0 || ^0.23.0 || ^0.24.0 to ^0.24.0

## [0.66.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.65.0...npm-ui-v0.66.0) (2026-11-24)


### Features

* **ui:** @k2b/ui ships the k2b-ui skill for building v2 screens ([#4079](https://github.com/k2b-dev/cloud/issues/4079)) ([842609e](https://github.com/k2b-dev/cloud/commit/842609e34f9e8ef7ecd340666b32eaa130db510d))
* **ui:** @k2b/ui/v2 brings its primitives ([#4058](https://github.com/k2b-dev/cloud/issues/4058)) ([5976e51](https://github.com/k2b-dev/cloud/commit/5976e513408c2de52dc551f261b083750225fe7f))
* **ui:** @k2b/ui/v2 brings the v2 tokens, styles and layout rules ([#4052](https://github.com/k2b-dev/cloud/issues/4052)) ([39c7f34](https://github.com/k2b-dev/cloud/commit/39c7f34f137535faccaa89a5cde3c7b7f545f781))
* **ui:** an open v2 detail has one way back on the phone, the part Back ([#4085](https://github.com/k2b-dev/cloud/issues/4085)) ([6256a3f](https://github.com/k2b-dev/cloud/commit/6256a3fcd118133c0af4b3e1f9a9eb129dde7ce8))
* **ui:** the k2b-ui skill teaches empty, loading and failed, links that open in place, and the way back ([#4086](https://github.com/k2b-dev/cloud/issues/4086)) ([8183f5d](https://github.com/k2b-dev/cloud/commit/8183f5db41b19511b89979407e47dc876cedc8eb))
* **ui:** v2 places show empty, loading and failed in place, the search field takes keys and focus, and links open in place ([#4081](https://github.com/k2b-dev/cloud/issues/4081)) ([e5c225f](https://github.com/k2b-dev/cloud/commit/e5c225f1a17217e4d9480fa1ca3c81302abff206))
* **ui:** v2 primitives carry the Mail pilot on the phone and in narrow panes ([#4077](https://github.com/k2b-dev/cloud/issues/4077)) ([6b1b531](https://github.com/k2b-dev/cloud/commit/6b1b531bb4a6f1f1be675862ddaabe1df50de45c))


### Bug Fixes

* **deps:** raise seroval, the MCP SDK, body-parser and undici past their high advisories ([#4098](https://github.com/k2b-dev/cloud/issues/4098)) ([2fe5d7f](https://github.com/k2b-dev/cloud/commit/2fe5d7f07911ebd414c262c82a60485aa0320059))
* **ui:** the v2 layout measure clips each axis on its own ([#4060](https://github.com/k2b-dev/cloud/issues/4060)) ([8d932a6](https://github.com/k2b-dev/cloud/commit/8d932a6b4479b9a8658dab09a654b7b7b6682ac1))
* **ui:** the v2 layout measure reports lines inside one thing, cut labels and cut or hidden text ([#4080](https://github.com/k2b-dev/cloud/issues/4080)) ([f63dc31](https://github.com/k2b-dev/cloud/commit/f63dc312a0c9ab7090545af6a8e9021b672e6253))
* **ui:** the v2 way back cuts a long name and shows at every phone width ([#4088](https://github.com/k2b-dev/cloud/issues/4088)) ([8d0769d](https://github.com/k2b-dev/cloud/commit/8d0769d2a676949768d25a4adae970303927c639))
* **ui:** v2 screens on the phone cut nothing and break no part ([#4083](https://github.com/k2b-dev/cloud/issues/4083)) ([9665abf](https://github.com/k2b-dev/cloud/commit/9665abfba08c675494c7aef75644cbe5100ae1a2))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @k2b/ssr bumped from 0.23.1 to 0.23.2
  * peerDependencies
    * @k2b/ssr bumped from ^0.12.0 || ^0.13.0 || ^0.14.0 || ^0.15.0 || ^0.16.0 || ^0.17.0 || ^0.18.0 || ^0.19.0 || ^0.20.0 || ^0.21.0 || ^0.22.0 || ^0.23.0 to ^0.23.2

## [0.65.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.64.0...npm-ui-v0.65.0) (2026-11-23)


### ⚠ BREAKING CHANGES

* **ui:** @k2b/ui removes TaskRow, DropdownSubmenu, PanelDialogError, the @k2b/ui/layout-check entry and the submenu, PanelDialog error and progress path current options of the flat build; applications use the 0.63 building blocks again.
* **ui:** @k2b/ui removes the flat build's Area, FactGroup, FieldGrid, FileName, FloatingPill, RowGroup and StatusRow components, the PlaceholderTone type and the flat options of DataTable, Placeholder, Section, AppWorkspace, Breadcrumbs, NoticeCard and StatusBadge; applications use the 0.63 building blocks again.

### Bug Fixes

* **apps:** Files, Grids, Weather, Contacts, Notebooks, FAQ and Gustav return to their look from before the flat build ([#4013](https://github.com/k2b-dev/cloud/issues/4013)) ([a51c840](https://github.com/k2b-dev/cloud/commit/a51c840ff17b05f27777ef3f374077523e292291))
* **chat:** a message sent right after Quote shows at once and never goes out without a quote that could not load ([#4036](https://github.com/k2b-dev/cloud/issues/4036)) ([cadd95a](https://github.com/k2b-dev/cloud/commit/cadd95a2004eb115988135beb8417f929c310c27))
* **cloud:** an app page loads the shared stylesheet after the app's own again ([#4044](https://github.com/k2b-dev/cloud/issues/4044)) ([b4a433a](https://github.com/k2b-dev/cloud/commit/b4a433afc39c81686c3327d61226efef2277a867))
* **ui:** a refreshed DataTable keeps the focus on a link or button inside a cell ([#4034](https://github.com/k2b-dev/cloud/issues/4034)) ([d215888](https://github.com/k2b-dev/cloud/commit/d215888e5ddc7a53ea3dc6ade09eec6718f07bf5))
* **ui:** dialogs, menus, sheets and tokens return to their look from before the flat build ([#4027](https://github.com/k2b-dev/cloud/issues/4027)) ([a97740d](https://github.com/k2b-dev/cloud/commit/a97740dcdf4dd851c71fa8f25f2166a0f5f708c4))
* **ui:** the app shell, tables and fields return to their look from before the flat build ([#4026](https://github.com/k2b-dev/cloud/issues/4026)) ([64d11cb](https://github.com/k2b-dev/cloud/commit/64d11cbd672de0713c4a03df4d60e86ac8942a93))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/stdlib bumped from 0.36.0 to 0.36.1

## [0.64.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.63.0...npm-ui-v0.64.0) (2026-11-22)


### Features

* **assistant:** Gustav asks for a secret as a card in the conversation, also for an automation ([#3871](https://github.com/k2b-dev/cloud/issues/3871)) ([f0efaae](https://github.com/k2b-dev/cloud/commit/f0efaae61ed93ef80bd92144692262fa3c88cb81))
* **assistant:** Gustav is flat – cards in the reading column and a docked "In this chat" column with a grip ([#3930](https://github.com/k2b-dev/cloud/issues/3930)) ([aa21c44](https://github.com/k2b-dev/cloud/commit/aa21c44bb3cbda93af30e9e8645fb37dace35449))
* **ui:** a table that scrolls sideways fades at the edge where it continues ([#3948](https://github.com/k2b-dev/cloud/issues/3948)) ([904857e](https://github.com/k2b-dev/cloud/commit/904857ed718f048a84a17e3a698dec6ea434eaee))
* **ui:** Cloud flach foundation – tokens, radius roles, and checks ([#3895](https://github.com/k2b-dev/cloud/issues/3895)) ([8053203](https://github.com/k2b-dev/cloud/commit/805320338d803eca667523bf5657afd256b6fb74))
* **ui:** decision cards can ask for one value ([#3796](https://github.com/k2b-dev/cloud/issues/3796)) ([f673047](https://github.com/k2b-dev/cloud/commit/f6730477738e595a827cdc0ea61a972a79d30b61))
* **ui:** drag and drop that never jumps – dimmed card in place, target line, drop overlay, keyboard and touch ([#3904](https://github.com/k2b-dev/cloud/issues/3904)) ([31f5b8b](https://github.com/k2b-dev/cloud/commit/31f5b8bcdf197ba0c0c7c7c300d8afb53818fa2f))
* **ui:** flat app shell with hairlines, grips, a status row, and tabs or a path in the head ([#3909](https://github.com/k2b-dev/cloud/issues/3909)) ([23ec84e](https://github.com/k2b-dev/cloud/commit/23ec84e6b26fedea9aade60f56b3155cb95501fb))
* **ui:** flat overlays – dialog B, sheet, menus with submenus, toast ([#3898](https://github.com/k2b-dev/cloud/issues/3898)) ([594ec25](https://github.com/k2b-dev/cloud/commit/594ec25b4a3ef7f95f456c571c13f2d4ceb350d7))
* **ui:** flat tables, fields, sections, areas and alert cells ([#3902](https://github.com/k2b-dev/cloud/issues/3902)) ([7dcd200](https://github.com/k2b-dev/cloud/commit/7dcd200ec7f9bca06024daa01a45eb2ba3f3cca9))
* **ui:** flat task row, a progress path with the current step, and the layout self-check for apps ([#3903](https://github.com/k2b-dev/cloud/issues/3903)) ([dd73fe5](https://github.com/k2b-dev/cloud/commit/dd73fe5c2f70554887c35020455f637cb730f888))


### Bug Fixes

* **cloud:** an app's own stylesheet loads after the shared one, so its utilities win ([#3928](https://github.com/k2b-dev/cloud/issues/3928)) ([1cc7b4f](https://github.com/k2b-dev/cloud/commit/1cc7b4f6746119558a8fef18ed61f49be31d8bda))
* **pulse:** a 5-second refresh keeps the sources tab, its scroll position and the focused row ([#3997](https://github.com/k2b-dev/cloud/issues/3997)) ([d85bd55](https://github.com/k2b-dev/cloud/commit/d85bd55e29ceaf2bc4cdb5fd9cf0e9c6c41cc457))
* **ssr:** keep unused barrel modules out of island static closures ([#3901](https://github.com/k2b-dev/cloud/issues/3901)) ([1257c4b](https://github.com/k2b-dev/cloud/commit/1257c4bf3f6f975d4f31bd890f909c1a91b5f35e))
* **test:** a browser launch gets its own budget instead of failing inside a hook's 5 s default ([#3874](https://github.com/k2b-dev/cloud/issues/3874)) ([09aeea8](https://github.com/k2b-dev/cloud/commit/09aeea8facc180a2576808d94c61bf7560bf9f02))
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


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @k2b/ssr bumped from 0.23.0 to 0.23.1
  * peerDependencies
    * @k2b/ssr bumped from ^0.12.0 || ^0.13.0 || ^0.14.0 || ^0.15.0 || ^0.16.0 || ^0.17.0 || ^0.18.0 || ^0.19.0 || ^0.20.0 || ^0.21.0 || ^0.22.0 || ^0.23.0 to ^0.23.1

## [0.63.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.62.0...npm-ui-v0.63.0) (2026-11-21)


### ⚠ BREAKING CHANGES

* **code:** Studio apps, Mail rules and automatic replies, and routines in their old form are removed. Export Mail rules and routines before the upgrade; Gustav rebuilds them as Code. See "Upgrade to Code": https://github.com/k2b-dev/cloud/blob/main/docs-site/docs/en/operations/upgrade-to-code.md

### Features

* **cloud:** accept stdlib service error statuses ([#3806](https://github.com/k2b-dev/cloud/issues/3806)) ([09a9c2f](https://github.com/k2b-dev/cloud/commit/09a9c2f9a234516a353dea616d36c1613e04f98a))
* **code:** Gustav writes and runs Code for people, mailboxes and other apps ([#3010](https://github.com/k2b-dev/cloud/issues/3010)) ([d3ec882](https://github.com/k2b-dev/cloud/commit/d3ec88209d488af76a4db6e19db21be7cf2c5b5e))


### Bug Fixes

* **mail:** chip labels and calendar bars show their descenders ([#3834](https://github.com/k2b-dev/cloud/issues/3834)) ([a624e0e](https://github.com/k2b-dev/cloud/commit/a624e0e75ebf61c42d638964fb56f2f3aeda9210))
* **ui:** accept @k2b/ssr 0.23 as a peer ([#3891](https://github.com/k2b-dev/cloud/issues/3891)) ([30b3c9e](https://github.com/k2b-dev/cloud/commit/30b3c9eb2b394b0f39b0ec6abacd2f82ae5964c8))
* **ui:** dialogs that load their code first open with the context of their call ([#3832](https://github.com/k2b-dev/cloud/issues/3832)) ([8b97195](https://github.com/k2b-dev/cloud/commit/8b971959657d98cb0f66d4f688314030a729591a))
* **ui:** the QR scanner restarts a camera picture that freezes on its first frame ([#3842](https://github.com/k2b-dev/cloud/issues/3842)) ([a99e8d1](https://github.com/k2b-dev/cloud/commit/a99e8d1a7feed93fbe4b86a02b6f65504772bfb2)), closes [#3421](https://github.com/k2b-dev/cloud/issues/3421) [#3364](https://github.com/k2b-dev/cloud/issues/3364) [#3713](https://github.com/k2b-dev/cloud/issues/3713) [#3452](https://github.com/k2b-dev/cloud/issues/3452)


### Performance Improvements

* **ui:** load form prompt fields on demand ([#3783](https://github.com/k2b-dev/cloud/issues/3783)) ([336de46](https://github.com/k2b-dev/cloud/commit/336de46b094744ebcf96a14a81cfcf59d146fbf7))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @k2b/ssr bumped from 0.22.0 to 0.23.0
  * peerDependencies
    * @k2b/ssr bumped from ^0.12.0 || ^0.13.0 || ^0.14.0 || ^0.15.0 || ^0.16.0 || ^0.17.0 || ^0.18.0 || ^0.19.0 || ^0.20.0 || ^0.21.0 || ^0.22.0 || ^0.23.0 to ^0.23.0

## [0.62.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.61.0...npm-ui-v0.62.0) (2026-11-19)


### Features

* **ui:** make dialog content following opt-in ([#3633](https://github.com/k2b-dev/cloud/issues/3633)) ([617e386](https://github.com/k2b-dev/cloud/commit/617e386c1cf4cd06d461062c444d19f6fdc1723c))


### Bug Fixes

* **ui:** activity rows read calmly, also in Mail events ([#3650](https://github.com/k2b-dev/cloud/issues/3650)) ([309c61c](https://github.com/k2b-dev/cloud/commit/309c61ccd6efe7d1f1df9a6089f7342a77cb87b5))


### Performance Improvements

* **mail:** load the composer, viewer and dialogs on demand ([#3769](https://github.com/k2b-dev/cloud/issues/3769)) ([4b93d3e](https://github.com/k2b-dev/cloud/commit/4b93d3e4aaa8782651514d44e1faea8f4144d42d))

## [0.61.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.60.0...npm-ui-v0.61.0) (2026-11-19)


### Features

* **assistant:** queued messages wait in one row above the field, with a list and Send now ([#3684](https://github.com/k2b-dev/cloud/issues/3684)) ([a5920d8](https://github.com/k2b-dev/cloud/commit/a5920d8f26829614a34426fc05a121b062553662))
* **mail:** the composer closes after send, and toasts carry a short title ([#3678](https://github.com/k2b-dev/cloud/issues/3678)) ([92abba6](https://github.com/k2b-dev/cloud/commit/92abba648dc1d5c7cb61cacdf3f58b3486d173bb))
* **ui:** inputs use thin edges with a soft focus ring ([#3681](https://github.com/k2b-dev/cloud/issues/3681)) ([3c08671](https://github.com/k2b-dev/cloud/commit/3c0867140751e9aeb63e7c8c361a2c4cf78aeb53))
* **ui:** show run steps and output in RunLog ([#3649](https://github.com/k2b-dev/cloud/issues/3649)) ([c2fb92c](https://github.com/k2b-dev/cloud/commit/c2fb92c0497585109d203e3272ee0566bb00eb68))


### Bug Fixes

* **ci:** ui job drops its duplicate test run covered by unit shards ([#3655](https://github.com/k2b-dev/cloud/issues/3655)) ([d6580f9](https://github.com/k2b-dev/cloud/commit/d6580f98781a705e4d0b4137d04a8afd8ee58548))
* **cloud:** finish panel setup when its frame has no document root ([#3701](https://github.com/k2b-dev/cloud/issues/3701)) ([c8475d5](https://github.com/k2b-dev/cloud/commit/c8475d5123f8ea6678c1b6724689cce220751339))
* **mail:** keep reply composer height on focus ([#3642](https://github.com/k2b-dev/cloud/issues/3642)) ([6508558](https://github.com/k2b-dev/cloud/commit/6508558569d7dba468aa62f2318107e82e2de16e))
* **mail:** reduce date formatting work when changing folders ([#3672](https://github.com/k2b-dev/cloud/issues/3672)) ([c1a9b3e](https://github.com/k2b-dev/cloud/commit/c1a9b3e62d276c9aa2eeaa029627f2fb017fef87))
* **mail:** reduce folder switch style work ([#3668](https://github.com/k2b-dev/cloud/issues/3668)) ([c8bda24](https://github.com/k2b-dev/cloud/commit/c8bda245ae55282fbb2fd8bf377f12411f501263))
* **ui:** previews fill the whole screen with floating controls ([#3708](https://github.com/k2b-dev/cloud/issues/3708)) ([c80ecbf](https://github.com/k2b-dev/cloud/commit/c80ecbffbe59acf8d8d9ce2f4a5c3d9e7e6a0beb))
* **ui:** pull to refresh starts once and stays calm while it loads ([#3695](https://github.com/k2b-dev/cloud/issues/3695)) ([c791648](https://github.com/k2b-dev/cloud/commit/c7916484262cbef1ff63b0d59981551d53732cfc))

## [0.60.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.59.0...npm-ui-v0.60.0) (2026-11-17)


### Features

* **chat:** quote parts of a message in a reply ([#3502](https://github.com/k2b-dev/cloud/issues/3502)) ([6efa3b7](https://github.com/k2b-dev/cloud/commit/6efa3b7aa1f2f9418d4425ca87a0e937e0b8ef8b))
* **chat:** the panel follows a place shared after it loaded, and Discover channels stays visible beside Channels ([#3529](https://github.com/k2b-dev/cloud/issues/3529)) ([4ce2d6f](https://github.com/k2b-dev/cloud/commit/4ce2d6f0d0cf114d96c31502a27637b482e6c6c3))
* **cloud:** conflicts read the sentence they were given, on @k2b/stdlib 0.33.0 ([#3576](https://github.com/k2b-dev/cloud/issues/3576)) ([84b3ed1](https://github.com/k2b-dev/cloud/commit/84b3ed115927be23e0bc703ec9d8d384ea48db20))
* **cloud:** Gustav's steps are one-line rows on one grid, with their details behind an ⓘ ([#3559](https://github.com/k2b-dev/cloud/issues/3559)) ([d0b8e2c](https://github.com/k2b-dev/cloud/commit/d0b8e2c28bb8da78473bc8bff94a236791538fe8))
* **cloud:** Gustav's thinking line changes its word with time, one word at a time ([#3477](https://github.com/k2b-dev/cloud/issues/3477)) ([38f6371](https://github.com/k2b-dev/cloud/commit/38f637186d009f63561167cf6c77c396feddb3cb))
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

* **chat:** a calmer chat list with a filter menu, aligned section chevrons and channel discovery beside its section ([#3482](https://github.com/k2b-dev/cloud/issues/3482)) ([06dcc32](https://github.com/k2b-dev/cloud/commit/06dcc3268658c6a414cb05c9265ebd810db2e5b6))
* **ci:** every unit shard keeps headroom below its 20-minute budget ([#3540](https://github.com/k2b-dev/cloud/issues/3540)) ([1aa701b](https://github.com/k2b-dev/cloud/commit/1aa701b652a6e9daf40dee612100cb4170f88efa))
* **cloud:** keep the sign-out warning background blurred during countdown ([#3625](https://github.com/k2b-dev/cloud/issues/3625)) ([51adc93](https://github.com/k2b-dev/cloud/commit/51adc931c0ab8cd234d37b02b935c8bdd5c01f4f))
* **deps:** mutations ignore a second call while one runs ([#3602](https://github.com/k2b-dev/cloud/issues/3602)) ([3745df6](https://github.com/k2b-dev/cloud/commit/3745df635929ba3d0a4a42cf80404b9032ac61b5))
* **editor:** a line over dates starts its axis at its first value ([#3454](https://github.com/k2b-dev/cloud/issues/3454)) ([d3742d2](https://github.com/k2b-dev/cloud/commit/d3742d233b86504b5eb86cc1cf158959dc86c81b))
* **ssr:** keep text typed before an island renders, so the first chat message is sent; name untitled chats in the caller's language ([#3544](https://github.com/k2b-dev/cloud/issues/3544)) ([38ec07f](https://github.com/k2b-dev/cloud/commit/38ec07f502642dbc42d973a2deb434789bb4cb02))
* **test:** a browser runner too slow for 5 s tests stops at the warm-up instead of failing tests as hangs ([#3541](https://github.com/k2b-dev/cloud/issues/3541)) ([aef9936](https://github.com/k2b-dev/cloud/commit/aef9936ff5babc4825c5e093d2dfe70a55344860))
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


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @k2b/ssr bumped from 0.21.3 to 0.22.0
  * peerDependencies
    * @k2b/ssr bumped from ^0.12.0 || ^0.13.0 || ^0.14.0 || ^0.15.0 || ^0.16.0 || ^0.17.0 || ^0.18.0 || ^0.19.0 || ^0.20.0 || ^0.21.0 || ^0.22.0 to ^0.22.0

## [0.59.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.58.0...npm-ui-v0.59.0) (2026-11-15)


### Features

* **assistant:** things of a chat open as tabs beside it, remembered per chat, and web pages open as a reading view ([#3389](https://github.com/k2b-dev/cloud/issues/3389)) ([402edce](https://github.com/k2b-dev/cloud/commit/402edce8b928509ed4d7a57a450bd6415e780c0a))
* **assistant:** what a chat holds shows in a compact box beside it, and as a button when tabs are open ([#3385](https://github.com/k2b-dev/cloud/issues/3385)) ([f919d59](https://github.com/k2b-dev/cloud/commit/f919d593a6aa6c5c7127480bb9d80128d370f43a))
* **cloud:** Gustav cites its sources with numbered chips and lists them under the answer ([#3359](https://github.com/k2b-dev/cloud/issues/3359)) ([fe8a475](https://github.com/k2b-dev/cloud/commit/fe8a475ad6e212ce322f7d9e9057dcb346d31678))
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
* **cloud:** the AI chat shows text between steps in three lines and leaves no empty space when a status is replaced ([#3344](https://github.com/k2b-dev/cloud/issues/3344)) ([0350973](https://github.com/k2b-dev/cloud/commit/0350973d7fc4fb4feb9fa9871e5a0b3821ebccdc))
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


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @k2b/ssr bumped from 0.21.2 to 0.21.3
  * peerDependencies
    * @k2b/ssr bumped from ^0.12.0 || ^0.13.0 || ^0.14.0 || ^0.15.0 || ^0.16.0 || ^0.17.0 || ^0.18.0 || ^0.19.0 || ^0.20.0 || ^0.21.0 to ^0.21.3

## [0.58.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.57.1...npm-ui-v0.58.0) (2026-11-14)


### Features

* **mail:** write a reply large with draft, conversation and preview side by side ([#3312](https://github.com/k2b-dev/cloud/issues/3312)) ([1866d63](https://github.com/k2b-dev/cloud/commit/1866d632a080a5c593d7b68199ac2bc4ebcb3796))
* **ui:** panes show their arrangement and separate with the shadow edge ([#3311](https://github.com/k2b-dev/cloud/issues/3311)) ([ab181a8](https://github.com/k2b-dev/cloud/commit/ab181a874e9776280df05909044a9a5d41bb8e15))
* **ui:** the PDF viewer keeps the current pages while a new document loads ([#3308](https://github.com/k2b-dev/cloud/issues/3308)) ([68a8b28](https://github.com/k2b-dev/cloud/commit/68a8b28576f428dc850a9a9094b9782b1a589154))


### Bug Fixes

* **ui:** text selection in the PDF viewer selects text again ([#3305](https://github.com/k2b-dev/cloud/issues/3305)) ([2827b68](https://github.com/k2b-dev/cloud/commit/2827b68a535e0f375c56c8746be9fb3fb4f8f9cc)), closes [#3302](https://github.com/k2b-dev/cloud/issues/3302)
* **ui:** the PDF viewer builds its text layer without blocking the page ([#3309](https://github.com/k2b-dev/cloud/issues/3309)) ([5082e37](https://github.com/k2b-dev/cloud/commit/5082e3780001a16f4420724144daae574b76fdea)), closes [#3307](https://github.com/k2b-dev/cloud/issues/3307)

## [0.57.1](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.57.0...npm-ui-v0.57.1) (2026-11-13)


### Bug Fixes

* **ui:** keep popup anchors stable while pressing ([#3292](https://github.com/k2b-dev/cloud/issues/3292)) ([a7fe35b](https://github.com/k2b-dev/cloud/commit/a7fe35bc113274fb5556e60b8ba62659652ef655))

## [0.57.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.56.0...npm-ui-v0.57.0) (2026-11-13)


### Features

* **mail:** Mail v5 with full width, one reply draft per conversation and notes in the timeline ([#3239](https://github.com/k2b-dev/cloud/issues/3239)) ([b61018d](https://github.com/k2b-dev/cloud/commit/b61018d7903905ca6d3c1abc8498d64245a62650))


### Bug Fixes

* **ui:** a split button shows one colour under a host tone ([#3220](https://github.com/k2b-dev/cloud/issues/3220)) ([0c91e12](https://github.com/k2b-dev/cloud/commit/0c91e1218f89ce36d536714059d2b76757bb3d99))

## [0.56.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.55.0...npm-ui-v0.56.0) (2026-11-12)


### Features

* **files:** a selection pill offers what fits, and PDFs merge in place ([#3158](https://github.com/k2b-dev/cloud/issues/3158)) ([f8a16ad](https://github.com/k2b-dev/cloud/commit/f8a16adc0a4658b54af8ceea355ecd61ebbfe54b))
* **files:** every file shows its preview in the list, grid and details ([#3155](https://github.com/k2b-dev/cloud/issues/3155)) ([b215752](https://github.com/k2b-dev/cloud/commit/b215752455b8b40ae43d547e92ba824a05e1ac0e))
* **ui:** one Lightbox shows every file, in every app ([#3195](https://github.com/k2b-dev/cloud/issues/3195)) ([46b7290](https://github.com/k2b-dev/cloud/commit/46b7290da45cf467fe7965003fb2042f49db375c))


### Bug Fixes

* **assistant:** a new chat keeps its open command list while its draft is saved ([#3163](https://github.com/k2b-dev/cloud/issues/3163)) ([6edb27b](https://github.com/k2b-dev/cloud/commit/6edb27bd4498954dd01d9ff29bb73b18df53157b)), closes [#2233](https://github.com/k2b-dev/cloud/issues/2233)
* **ui:** code highlighting stays fast on long repetitive input ([#3205](https://github.com/k2b-dev/cloud/issues/3205)) ([4be193d](https://github.com/k2b-dev/cloud/commit/4be193d6c7ba661e7dbc5b6fabbb41f9dcd3ef7f))
* **ui:** inputs draw one edge, and steppers fill up to it ([#3153](https://github.com/k2b-dev/cloud/issues/3153)) ([4434947](https://github.com/k2b-dev/cloud/commit/4434947a0316184a2dc649ec94efc0763fa4965f))
* **ui:** the WebKit Tab test of the day view no longer scrolls by its own focus call ([#3216](https://github.com/k2b-dev/cloud/issues/3216)) ([22f59a6](https://github.com/k2b-dev/cloud/commit/22f59a6bbfe04a449abb47d4fccd989f24cb776b)), closes [#3215](https://github.com/k2b-dev/cloud/issues/3215)


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @k2b/ssr bumped from 0.21.1 to 0.21.2
  * peerDependencies
    * @k2b/ssr bumped from ^0.12.0 || ^0.13.0 || ^0.14.0 || ^0.15.0 || ^0.16.0 || ^0.17.0 || ^0.18.0 || ^0.19.0 || ^0.20.0 || ^0.21.0 to ^0.21.2

## [0.55.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.54.0...npm-ui-v0.55.0) (2026-11-11)


### Features

* **cloud:** chat maps open in the map dialog with their route tools ([#3145](https://github.com/k2b-dev/cloud/issues/3145)) ([6c8348e](https://github.com/k2b-dev/cloud/commit/6c8348e36dda3bf32a777100ab57a0b6c5e1ca00))
* **cloud:** the file chooser remembers where you were, previews files, and searches subfolders ([#3131](https://github.com/k2b-dev/cloud/issues/3131)) ([217df5b](https://github.com/k2b-dev/cloud/commit/217df5bfacf0f6005396e9635d0ad2e652d267cb))
* **ui:** a map opens as a small map app in a dialog ([#3139](https://github.com/k2b-dev/cloud/issues/3139)) ([86c351e](https://github.com/k2b-dev/cloud/commit/86c351ee337a0b7706d5d24f81e963ec046fa749))


### Bug Fixes

* **ui:** floating toolbars keep the same space around their buttons on every side ([#3136](https://github.com/k2b-dev/cloud/issues/3136)) ([4a71184](https://github.com/k2b-dev/cloud/commit/4a71184d3e8d5950e6dac8caaeb31f6fac202f6b))

## [0.54.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.53.0...npm-ui-v0.54.0) (2026-11-10)


### ⚠ BREAKING CHANGES

* **ui:** `PdfPreview`, `PdfPreviewProps`, and `PdfPreviewRequest` are removed from `@k2b/ui`. Migrate to `PdfViewer`: keep `request`, `autoLoad`, and `emptyText`; pass `title`; rename `buttonLabel` to `loadLabel`; pass `disabled` as a boolean; replace `openHref` with `open` (`true` or the address); drop `children`, `renderError`, `openButtonLabel`, and `onDownload` and place the viewer in your own container.

### Features

* **cloud:** the app bar editor saves each change in one ordered list ([#3073](https://github.com/k2b-dev/cloud/issues/3073)) ([487da82](https://github.com/k2b-dev/cloud/commit/487da823121c68c27e6bf1bf94d0b00f45938d85))
* **filesv2:** Activity becomes the place for your recent files, with a calmer start page ([#2939](https://github.com/k2b-dev/cloud/issues/2939)) ([8bb2389](https://github.com/k2b-dev/cloud/commit/8bb2389b3707bdf800eae7c2aa3579000c3750bf))
* **filesv2:** uploads sit as a socket at the toast rail's edge ([#2982](https://github.com/k2b-dev/cloud/issues/2982)) ([7a6e871](https://github.com/k2b-dev/cloud/commit/7a6e8719ff26599663f1491c20faba94c00e2fad))
* **mail:** the composer never sends to fewer people than typed and stays calm while it works ([#3084](https://github.com/k2b-dev/cloud/issues/3084)) ([3f90cda](https://github.com/k2b-dev/cloud/commit/3f90cdaf11b479024944acff2e8844eb239d09b5))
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

* **editor:** preserve pasted content and speed up long notes ([#3088](https://github.com/k2b-dev/cloud/issues/3088)) ([4a5b296](https://github.com/k2b-dev/cloud/commit/4a5b2968808ae8aaf94aa6d3b2602b840616e418)), closes [#3077](https://github.com/k2b-dev/cloud/issues/3077) [#3078](https://github.com/k2b-dev/cloud/issues/3078) [#3079](https://github.com/k2b-dev/cloud/issues/3079)
* **ui:** a section heading's action moves under the title before the title truncates ([#3024](https://github.com/k2b-dev/cloud/issues/3024)) ([9a86f1c](https://github.com/k2b-dev/cloud/commit/9a86f1c4de617414adb2a25d91d89d310267cfb7))
* **ui:** browser test cleanup counts only living processes ([#3132](https://github.com/k2b-dev/cloud/issues/3132)) ([6761e98](https://github.com/k2b-dev/cloud/commit/6761e98d37142ef81b950656d15b0eb81dc66f6e)), closes [#2871](https://github.com/k2b-dev/cloud/issues/2871)
* **ui:** the detail float test times its slide by the animation, not the wall clock ([#3135](https://github.com/k2b-dev/cloud/issues/3135)) ([4ab807a](https://github.com/k2b-dev/cloud/commit/4ab807a0342a5eb7cec6510b06e46fe364e6fae2)), closes [#1622](https://github.com/k2b-dev/cloud/issues/1622)

## [0.53.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.52.0...npm-ui-v0.53.0) (2026-11-09)


### Features

* **mail:** a floating reply pill above the newest message replaces the reply box ([#2976](https://github.com/k2b-dev/cloud/issues/2976)) ([bbac324](https://github.com/k2b-dev/cloud/commit/bbac3244e98b2031972471299ed0179f54cca3f7))
* **mail:** external images notice as one steady row with load, always-allow, and revoke in place ([#2936](https://github.com/k2b-dev/cloud/issues/2936)) ([e238623](https://github.com/k2b-dev/cloud/commit/e238623052f8b1a01e430beaee62fe61b00b98f2))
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

## [0.52.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.51.0...npm-ui-v0.52.0) (2026-11-08)


### Features

* **assistant:** app frames receive only the chart kinds they draw ([#2915](https://github.com/k2b-dev/cloud/issues/2915)) ([bba4b9f](https://github.com/k2b-dev/cloud/commit/bba4b9fb2add20a9ce2b7e3585515fbec95d3d80))
* **ui:** a selection toolbar for MarkdownEditor that floats above selected text ([#2798](https://github.com/k2b-dev/cloud/issues/2798)) ([86aee61](https://github.com/k2b-dev/cloud/commit/86aee61997bcde50f732e3fa0ae05ed7bba2874c))
* **ui:** a shared thumbnail strip, in the gallery from four images ([#2898](https://github.com/k2b-dev/cloud/issues/2898)) ([d1002be](https://github.com/k2b-dev/cloud/commit/d1002beba448a6564e28d8ae739d4acead5424a7))
* **ui:** funnels and ranked bar lists ([#2736](https://github.com/k2b-dev/cloud/issues/2736)) ([b2875ae](https://github.com/k2b-dev/cloud/commit/b2875ae2d34782a6bd013d598133570ef1457600))
* **ui:** named bubbles with averages and radar charts ([#2779](https://github.com/k2b-dev/cloud/issues/2779)) ([334f441](https://github.com/k2b-dev/cloud/commit/334f4417ca4be015c9650b26a723f2c43ce15e90))
* **ui:** pictures and videos fill the preview dialog under floating chips ([#2899](https://github.com/k2b-dev/cloud/issues/2899)) ([9a1c2b8](https://github.com/k2b-dev/cloud/commit/9a1c2b87f44b3ceb549d74533bb5521410385570))
* **ui:** place slider value and reset beside the label ([#2910](https://github.com/k2b-dev/cloud/issues/2910)) ([ce81cde](https://github.com/k2b-dev/cloud/commit/ce81cdead2ce1b5bd30aeea7bb01bfd6c11693e3))
* **ui:** treemaps and pareto charts ([#2777](https://github.com/k2b-dev/cloud/issues/2777)) ([6fefdbf](https://github.com/k2b-dev/cloud/commit/6fefdbf3f5f428d2f6aebc1464ff7190b127e1f4))


### Bug Fixes

* **cloud:** description panels sort and search tables by what they show, keep table heights, money tones and a named empty figure ([#2896](https://github.com/k2b-dev/cloud/issues/2896)) ([7b81f1c](https://github.com/k2b-dev/cloud/commit/7b81f1c347459a6335ac7aae9bfd5f5c16fecf43))
* **ssr:** focus survives an island's first render, and focused charts keep their tooltip ([#2851](https://github.com/k2b-dev/cloud/issues/2851)) ([115b3f3](https://github.com/k2b-dev/cloud/commit/115b3f31770747b84852fa50f7b05c7e509d4e9b))
* **ui:** dashboard frames keep their subtitle's text across the first client render ([#2900](https://github.com/k2b-dev/cloud/issues/2900)) ([545e1d2](https://github.com/k2b-dev/cloud/commit/545e1d2865f6cbf72a3c371eac8fe191d98f6203))
* **ui:** keep a saved workspace sidebar width on every frame ([#2922](https://github.com/k2b-dev/cloud/issues/2922)) ([eded6aa](https://github.com/k2b-dev/cloud/commit/eded6aa05260bdee00beed5590bde22fc94e995a))
* **ui:** make disabled sliders visibly unavailable ([#2911](https://github.com/k2b-dev/cloud/issues/2911)) ([25b2942](https://github.com/k2b-dev/cloud/commit/25b2942e29080d8e28024bee4e282faf6a786200))
* **ui:** tables keep their text across the first client render ([#2814](https://github.com/k2b-dev/cloud/issues/2814)) ([b251339](https://github.com/k2b-dev/cloud/commit/b2513396fb8be7678ae553dd0671cb7a6858209f))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @k2b/ssr bumped from 0.21.0 to 0.21.1
  * peerDependencies
    * @k2b/ssr bumped from ^0.12.0 || ^0.13.0 || ^0.14.0 || ^0.15.0 || ^0.16.0 || ^0.17.0 || ^0.18.0 || ^0.19.0 || ^0.20.0 || ^0.21.0 to ^0.21.1

## [0.51.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.50.0...npm-ui-v0.51.0) (2026-11-08)


### ⚠ BREAKING CHANGES

* **tools:** Cloud no longer serves speedtest transfer data, JavaScript or Python measurement scripts. Download the shared Node/Bun CLI from the standalone speedtest server; see its operator guide.

### Features

* **cloud:** Chat and Notebooks share one chart description owned by @k2b/ui ([#2778](https://github.com/k2b-dev/cloud/issues/2778)) ([05299cb](https://github.com/k2b-dev/cloud/commit/05299cb9d7451df2c91e712407614a267435b589))
* **cloud:** the model trigger shows its level ([#2837](https://github.com/k2b-dev/cloud/issues/2837)) ([b11c3f6](https://github.com/k2b-dev/cloud/commit/b11c3f6c41167bb788bfb6b93a3a7ad86db100a4))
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

* **cloud:** Chat loads chart drawing on first use ([#2791](https://github.com/k2b-dev/cloud/issues/2791)) ([da1b8f5](https://github.com/k2b-dev/cloud/commit/da1b8f5b7e1c1cc6b408e0650a37dc6c82d979ee))
* **docs:** chart showcase draws its Sankeys, sizes cards by kind and lists each option once ([#2793](https://github.com/k2b-dev/cloud/issues/2793)) ([24cf0ba](https://github.com/k2b-dev/cloud/commit/24cf0baec56fdc9015176c74c723527f8231c909))
* **filesv2:** append entries with quiet load-more actions ([#2829](https://github.com/k2b-dev/cloud/issues/2829)) ([851797f](https://github.com/k2b-dev/cloud/commit/851797f888b8492813d4c84493c6df8dd903740c))
* **ui:** status-line retry links are underlined and the chart showcase uses the dashboard grid ([#2883](https://github.com/k2b-dev/cloud/issues/2883)) ([c270f4d](https://github.com/k2b-dev/cloud/commit/c270f4d1ed5e42df293726a7f4b6e2ca6eb92fdb))

## [0.50.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.49.0...npm-ui-v0.50.0) (2026-11-07)


### Features

* **mail:** quieter sidebar with a Mailboxes menu for new and deleted mailboxes ([#2752](https://github.com/k2b-dev/cloud/issues/2752)) ([9c24e57](https://github.com/k2b-dev/cloud/commit/9c24e578caf666bedc1867ae1b2e6bd9893be32b))
* **pulse:** dashboards read in the base's time zone with round time ticks ([#2723](https://github.com/k2b-dev/cloud/issues/2723)) ([ec40dbd](https://github.com/k2b-dev/cloud/commit/ec40dbd740debb312abaf09d40fd07b7670774c0))
* **pulse:** dashboards show plain icons, framed tables and explorable line charts ([#2721](https://github.com/k2b-dev/cloud/issues/2721)) ([23a7763](https://github.com/k2b-dev/cloud/commit/23a7763e74eef0072616079aea82714bf154f84f))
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

* **test:** closing a dead browser no longer waits up to 2 s for its profile cleanup ([#2136](https://github.com/k2b-dev/cloud/issues/2136)) ([50c1956](https://github.com/k2b-dev/cloud/commit/50c19560d37a27a360b2562c73c0bfe2189b4748))
* **ui:** a chosen context-menu entry returns focus, and an open Mail row menu hides the row's tooltip ([#2228](https://github.com/k2b-dev/cloud/issues/2228)) ([f5d903e](https://github.com/k2b-dev/cloud/commit/f5d903e437cfd64d30414b3bd4c89cfde0317f64))
* **ui:** chart axes finish drawing for every finite value ([#2785](https://github.com/k2b-dev/cloud/issues/2785)) ([391bf9e](https://github.com/k2b-dev/cloud/commit/391bf9e6814cc691cde95279675d285f9cc35570))
* **ui:** fade workspace head filters at the edge that hides chips ([#1804](https://github.com/k2b-dev/cloud/issues/1804)) ([43393b0](https://github.com/k2b-dev/cloud/commit/43393b0008b5680e61b82782cbc25fcd2947d5c5))
* **ui:** key figure tiles never cut their value ([#2773](https://github.com/k2b-dev/cloud/issues/2773)) ([cafacd8](https://github.com/k2b-dev/cloud/commit/cafacd815b170c807d96762270ac3f169c7ab835))
* **ui:** key figures in a row share one line and never cut their comparison ([#2785](https://github.com/k2b-dev/cloud/issues/2785)) ([391bf9e](https://github.com/k2b-dev/cloud/commit/391bf9e6814cc691cde95279675d285f9cc35570))

## [0.49.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.48.0...npm-ui-v0.49.0) (2026-11-06)


### Features

* **cloud:** the phone web shell opens the panel full height with a draggable handle and drops the bottom dock ([#2678](https://github.com/k2b-dev/cloud/issues/2678)) ([aa0aecc](https://github.com/k2b-dev/cloud/commit/aa0aecc68f4c1eb9ba5aca35fe5e689064c77906))
* **spaces:** add a task in the Cloud app from the field above the keyboard ([#2687](https://github.com/k2b-dev/cloud/issues/2687)) ([aae9f03](https://github.com/k2b-dev/cloud/commit/aae9f03b47f8e394daa81dca4c01f07ab2ec36ac))
* **spaces:** the Cloud app switches Spaces from the title and lists a Space by status ([#2684](https://github.com/k2b-dev/cloud/issues/2684)) ([0c249ce](https://github.com/k2b-dev/cloud/commit/0c249ce4862e6e41bed7c97bf46317ca12962c66))
* **ui:** confirm prompts can warn without being destructive ([#2691](https://github.com/k2b-dev/cloud/issues/2691)) ([336d901](https://github.com/k2b-dev/cloud/commit/336d90105d9794265caddeb09c30553419d69cdd))


### Bug Fixes

* **cloud:** the access dialog marks you in every app and the public link warns and copies as in the mockup ([#2696](https://github.com/k2b-dev/cloud/issues/2696)) ([07b86b1](https://github.com/k2b-dev/cloud/commit/07b86b147996216b59a1edf676409e6025585f5e))
* **cloud:** the access dialog shows every state of the approved mockup and Remove is red ([#2681](https://github.com/k2b-dev/cloud/issues/2681)) ([9b92493](https://github.com/k2b-dev/cloud/commit/9b92493a958e8ca727d25a4e314b0b1a4b667f58))
* **ui:** detail pages drop the back row beside a sidebar that marks their ancestor ([#2710](https://github.com/k2b-dev/cloud/issues/2710)) ([3e34b52](https://github.com/k2b-dev/cloud/commit/3e34b524c7480df735a207f95cc1789797a7d641))
* **ui:** pad committed NumberInput values to their decimal precision ([#2679](https://github.com/k2b-dev/cloud/issues/2679)) ([1c03ca4](https://github.com/k2b-dev/cloud/commit/1c03ca4fb483378a54b3287b2371330f303d73d5))

## [0.48.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.47.0...npm-ui-v0.48.0) (2026-11-05)


### ⚠ BREAKING CHANGES

* **ui:** `CalendarEvent.dataSpaceItemId` is removed; pass `data: { spaceItemId }` instead, which still renders `data-space-item-id`. Without `onEventActivate`, a click on an entry opens the calendar's own detail instead of following `href` at once. An entry with `checked: false` whose time has passed turns red in every view.

### Features

* **ui:** calendar entries are light with an edge in their color ([#2670](https://github.com/k2b-dev/cloud/issues/2670)) ([dbeac7c](https://github.com/k2b-dev/cloud/commit/dbeac7c865469c23039739088e77c289ad953db9))
* **ui:** calendar entries draw icons, people, links, and their own detail ([#2672](https://github.com/k2b-dev/cloud/issues/2672)) ([3329ac4](https://github.com/k2b-dev/cloud/commit/3329ac41b2f21699f6b22768c13db538e87f42f2))
* **ui:** composer attachments show upload progress, and a blocked microphone in an installed app names no browser path ([#2645](https://github.com/k2b-dev/cloud/issues/2645)) ([950166c](https://github.com/k2b-dev/cloud/commit/950166c7c3218021afa9c82a3d6f06688430522d))


### Bug Fixes

* **cloud:** the access dialog keeps full level words and marks on a phone ([#2669](https://github.com/k2b-dev/cloud/issues/2669)) ([27e121a](https://github.com/k2b-dev/cloud/commit/27e121a7d24997f7748b8a62c5cd0709dac1d78f))
* **ui:** overlapping faces show the row behind them and file glyphs stay centred ([#2671](https://github.com/k2b-dev/cloud/issues/2671)) ([c04f100](https://github.com/k2b-dev/cloud/commit/c04f1006c5fb2dac29b8cc1f418c2e45c2340eb3))
* **ui:** sending from a chat composer creates no stray computations ([#2652](https://github.com/k2b-dev/cloud/issues/2652)) ([63faa5b](https://github.com/k2b-dev/cloud/commit/63faa5b13ee016da6cc6c8424a1f31dbefe8cf2e))
* **ui:** the chat composer keeps the 2 px field edge and no shadow ([#2655](https://github.com/k2b-dev/cloud/issues/2655)) ([fb16528](https://github.com/k2b-dev/cloud/commit/fb165288fae01af7a70a04f06f2de76d7ccc6275))

## [0.47.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.46.0...npm-ui-v0.47.0) (2026-11-05)


### Features

* **ui:** a decision can wait for the network, and a phone screen can take the footer's place ([#2643](https://github.com/k2b-dev/cloud/issues/2643)) ([6ded792](https://github.com/k2b-dev/cloud/commit/6ded792a1aa27389e3aea9e2153b36315c492d60))
* **ui:** detail sections carry link commands, loading states, and access rows ([#2603](https://github.com/k2b-dev/cloud/issues/2603)) ([f8e3586](https://github.com/k2b-dev/cloud/commit/f8e3586ddf48eb76a4bb664f51974fb3ab2f3fae))
* **ui:** the mobile shell's header, tab bar, and sidebar stand still in view transitions ([#2620](https://github.com/k2b-dev/cloud/issues/2620)) ([5d601eb](https://github.com/k2b-dev/cloud/commit/5d601eb1786003f72aebdbb8598f19925d5b15dc))


### Bug Fixes

* **cloud:** the access dialog's states and level menu match the approved mockup ([#2631](https://github.com/k2b-dev/cloud/issues/2631)) ([290f221](https://github.com/k2b-dev/cloud/commit/290f221f1218fe888b9bb2d2a8558cb63562ba76))


### Performance Improvements

* **ui:** keep Cloud app counter islands small ([#2622](https://github.com/k2b-dev/cloud/issues/2622)) ([9709b1a](https://github.com/k2b-dev/cloud/commit/9709b1ac0fb657c712907364383acd3c191539df))
* **ui:** the virtual feed measures before it writes ([#2637](https://github.com/k2b-dev/cloud/issues/2637)) ([ff70a91](https://github.com/k2b-dev/cloud/commit/ff70a9151f159e008dc445943505de029975baae))

## [0.46.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.45.0...npm-ui-v0.46.0) (2026-11-03)


### Features

* **cloud:** one access dialog collects changes and shows what changes before saving ([#2543](https://github.com/k2b-dev/cloud/issues/2543)) ([f88a68d](https://github.com/k2b-dev/cloud/commit/f88a68dcab732a6cb640b2d4a4c568330cb87dce))
* **cloud:** the file chooser is a compact file dialog ([#2481](https://github.com/k2b-dev/cloud/issues/2481)) ([f771fd0](https://github.com/k2b-dev/cloud/commit/f771fd01eecfe54ac0e67931237e3274f4891fb7))
* **cloud:** the profile menu hides the sidebar and the panel button matches search and help ([#2486](https://github.com/k2b-dev/cloud/issues/2486)) ([ed36267](https://github.com/k2b-dev/cloud/commit/ed36267bc4862090cfb5321b67efecfd40bd47e8))
* **mail:** shared mailboxes show what happened in an events tab ([#2506](https://github.com/k2b-dev/cloud/issues/2506)) ([419acae](https://github.com/k2b-dev/cloud/commit/419acae5c1f22ede57cb331eacf08aeb5f6c070a))
* **mail:** the wide list shows who took part in a conversation ([#2515](https://github.com/k2b-dev/cloud/issues/2515)) ([78a1b4c](https://github.com/k2b-dev/cloud/commit/78a1b4ce485230cd0cfb797e59f851d29249f8ea))
* **mail:** wide screens show more of the head and a labelled search filter ([#2521](https://github.com/k2b-dev/cloud/issues/2521)) ([c7043a7](https://github.com/k2b-dev/cloud/commit/c7043a7312ba735556ea16eaf0aef40904a82720))
* **notebooks:** the detail panel shows who is here and who has access ([#2499](https://github.com/k2b-dev/cloud/issues/2499)) ([5c4b65e](https://github.com/k2b-dev/cloud/commit/5c4b65e1d40fc02fcf1e5fe9382a6963c9988522))
* **ui:** details toggles use the info icon ([#2497](https://github.com/k2b-dev/cloud/issues/2497)) ([05aaf5e](https://github.com/k2b-dev/cloud/commit/05aaf5e7dbd5995fced3ebae3137717a177fbba7))


### Bug Fixes

* **notebooks:** typing in notebooks no longer lags ([#2492](https://github.com/k2b-dev/cloud/issues/2492)) ([5861ced](https://github.com/k2b-dev/cloud/commit/5861cedeca224228618bb4200e536f1cbe6a9c68))
* **ui:** keyboard hints use normal weight ([#2488](https://github.com/k2b-dev/cloud/issues/2488)) ([1638384](https://github.com/k2b-dev/cloud/commit/163838488167e687e451d1090ccbbd966a95d427))
* **ui:** pickers are wide enough for names ([#2490](https://github.com/k2b-dev/cloud/issues/2490)) ([8b8d732](https://github.com/k2b-dev/cloud/commit/8b8d73233d2da7e9cfa373c5127ee56336c77c22))
* **ui:** search results never flash 'nobody found' or trip a ResizeObserver loop ([#2528](https://github.com/k2b-dev/cloud/issues/2528)) ([eed463d](https://github.com/k2b-dev/cloud/commit/eed463d13c46db1b4a7f610de88770a3be7c0c9c))
* **ui:** table grips show again after a menu closes before it announced itself ([#2523](https://github.com/k2b-dev/cloud/issues/2523)) ([c41ce83](https://github.com/k2b-dev/cloud/commit/c41ce8390ce203ab4d16b3462303d9d83922680c)), closes [#2520](https://github.com/k2b-dev/cloud/issues/2520)
* **ui:** the shell no longer restyles the whole page when a node changes ([#2495](https://github.com/k2b-dev/cloud/issues/2495)) ([6bb2c9c](https://github.com/k2b-dev/cloud/commit/6bb2c9c40a572ccdb3e567f2b3d4c654e38b70b6))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @k2b/ssr bumped from 0.20.2 to 0.21.0
  * peerDependencies
    * @k2b/ssr bumped from ^0.12.0 || ^0.13.0 || ^0.14.0 || ^0.15.0 || ^0.16.0 || ^0.17.0 || ^0.18.0 || ^0.19.0 || ^0.20.0 to ^0.21.0

## [0.45.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.44.0...npm-ui-v0.45.0) (2026-11-02)


### Features

* **core:** admin settings put name, field and source in one row ([#2452](https://github.com/k2b-dev/cloud/issues/2452)) ([4dc2462](https://github.com/k2b-dev/cloud/commit/4dc246227e42f0e7ea97bb9db23715545afbd58a))
* **core:** apps open beside a searchable list ([#2461](https://github.com/k2b-dev/cloud/issues/2461)) ([bae395e](https://github.com/k2b-dev/cloud/commit/bae395ea2c0c91e56f3b0248989cf3e46bd0d1cd))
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

* **mail:** the composer scrolls long messages again ([#2455](https://github.com/k2b-dev/cloud/issues/2455)) ([85aa816](https://github.com/k2b-dev/cloud/commit/85aa8167860d22dabbcb14b45a1233844cbdd1cb))
* **ui:** a tab strip keeps its selected tab in view without scrolling the page ([#2465](https://github.com/k2b-dev/cloud/issues/2465)) ([32d93b8](https://github.com/k2b-dev/cloud/commit/32d93b8edd28bcc5f63486d2807b3228f94c385e))
* **ui:** file grid items that select or open show the pointer ([#2447](https://github.com/k2b-dev/cloud/issues/2447)) ([ac645e6](https://github.com/k2b-dev/cloud/commit/ac645e68e563d4adce615e62550058eacfe4409e))

## [0.44.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.43.0...npm-ui-v0.44.0) (2026-11-02)


### Features

* **platform:** run on Bun 1.4.4 and Alpine 3.24 so isolated test runs stop segfaulting ([f551aa6](https://github.com/k2b-dev/cloud/commit/f551aa683f43dbf51c709973292649c18e729292))


### Bug Fixes

* **ui:** the phone menu no longer rebuilds its navigation for every row ([#2440](https://github.com/k2b-dev/cloud/issues/2440)) ([ce18b0a](https://github.com/k2b-dev/cloud/commit/ce18b0abeee73208bf6da4cbb64d8eeb55ae0224))

## [0.43.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.42.0...npm-ui-v0.43.0) (2026-11-02)


### Features

* **ui:** add a country map that shades the world by one value per country ([#2373](https://github.com/k2b-dev/cloud/issues/2373)) ([bbcea1d](https://github.com/k2b-dev/cloud/commit/bbcea1d2dd46cbb460420be85e64e14adfa31b14))

## [0.42.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.41.0...npm-ui-v0.42.0) (2026-11-01)


### Features

* **notes:** the slash menu and table formulas work as in Notebooks ([#2363](https://github.com/k2b-dev/cloud/issues/2363)) ([a9a277f](https://github.com/k2b-dev/cloud/commit/a9a277ff1136d972d00ae95ec930d18f436a036f))
* **spaces:** every + opens one menu with the Space's templates ([#2329](https://github.com/k2b-dev/cloud/issues/2329)) ([967d59a](https://github.com/k2b-dev/cloud/commit/967d59a5284ee3814a3f8da27669db01801a94a0))
* **ui:** menus can search their entries and open from a server-rendered link ([#2320](https://github.com/k2b-dev/cloud/issues/2320)) ([98c50d2](https://github.com/k2b-dev/cloud/commit/98c50d2767588c608b7db6b126f65968d4483965))


### Bug Fixes

* **editor:** a checked box shows its check under a strict content policy ([#2370](https://github.com/k2b-dev/cloud/issues/2370)) ([0c67781](https://github.com/k2b-dev/cloud/commit/0c67781d3268793a5d4f3027fa814d26acbf6dd9))
* **mail:** stop disposed test windows from querying file providers ([#2356](https://github.com/k2b-dev/cloud/issues/2356)) ([40ce1af](https://github.com/k2b-dev/cloud/commit/40ce1af8af7a8323cf32b236da1e693a5eab1c20))
* **test:** no unit shard runs into its time limit ([#2381](https://github.com/k2b-dev/cloud/issues/2381)) ([3ec64b1](https://github.com/k2b-dev/cloud/commit/3ec64b120f330318e8239bd625a8172ae391e99e))
* **test:** the first browser test no longer pays the engine's warm-up ([#2365](https://github.com/k2b-dev/cloud/issues/2365)) ([0decf0e](https://github.com/k2b-dev/cloud/commit/0decf0e581af9f036c3d15937a97c3283102815c)), closes [#2149](https://github.com/k2b-dev/cloud/issues/2149) [#2073](https://github.com/k2b-dev/cloud/issues/2073)
* **ui:** a long task no longer stops the dayHours week's reveal short of a drawer ([#2379](https://github.com/k2b-dev/cloud/issues/2379)) ([c217a52](https://github.com/k2b-dev/cloud/commit/c217a52696a7791a00497f89677938affcb0c057)), closes [#2199](https://github.com/k2b-dev/cloud/issues/2199)
* **ui:** checked checkboxes keep their rounded corners ([#2360](https://github.com/k2b-dev/cloud/issues/2360)) ([781668c](https://github.com/k2b-dev/cloud/commit/781668c6622074a2b901ffcc42b6b62caa607070))
* **ui:** settings categories and toolbars separate groups with space, not lines ([#2309](https://github.com/k2b-dev/cloud/issues/2309)) ([c2b1435](https://github.com/k2b-dev/cloud/commit/c2b14356c146df0b9139479f2f74b4c22d3b7c02))
* **ui:** text no longer jumps when someone types below a table ([#2380](https://github.com/k2b-dev/cloud/issues/2380)) ([814c4fe](https://github.com/k2b-dev/cloud/commit/814c4fe85b66a994c1f14bec80dfa9695f51f476))

## [0.41.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.40.0...npm-ui-v0.41.0) (2026-11-01)


### Features

* **ui:** live dictation building blocks for composers and editors ([#2296](https://github.com/k2b-dev/cloud/issues/2296)) ([a45cb4f](https://github.com/k2b-dev/cloud/commit/a45cb4f94bf86a533e08e4dbfe32bee626d19c6c))


### Bug Fixes

* **mail:** the composer always edits formatted, with the toolbar right under the subject ([#2294](https://github.com/k2b-dev/cloud/issues/2294)) ([196a753](https://github.com/k2b-dev/cloud/commit/196a75306c9a4f19b8b3a61498c87755cab60711))
* **ui:** settings dialogs show every allowed section, so mailbox admins can rename again ([#2299](https://github.com/k2b-dev/cloud/issues/2299)) ([2d0a790](https://github.com/k2b-dev/cloud/commit/2d0a790efd19cb8b7e1592798083ea1e190e38bc))
* **ui:** the icon picker opens wide enough, searches every group strictly, and speaks German ([#2255](https://github.com/k2b-dev/cloud/issues/2255)) ([8f0d4c5](https://github.com/k2b-dev/cloud/commit/8f0d4c534b90cf73a84287a6a919de3a0f42ea84))
* **ui:** the StatGrid header sets itself apart by its surface, not a line ([#2315](https://github.com/k2b-dev/cloud/issues/2315)) ([1196746](https://github.com/k2b-dev/cloud/commit/11967464506569bd6ba2199477ff7b42e2d61609))
* **ui:** the workspace drawer marks its edge with one shade, not a line ([#2321](https://github.com/k2b-dev/cloud/issues/2321)) ([a9188da](https://github.com/k2b-dev/cloud/commit/a9188dad5780f0c678beed1d8c4a5ebee774ca8b))

## [0.40.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.39.0...npm-ui-v0.40.0) (2026-11-01)


### Features

* **notebooks:** drop the head above notes; navigation and Details move to the note toolbar ([#2261](https://github.com/k2b-dev/cloud/issues/2261)) ([328ffb8](https://github.com/k2b-dev/cloud/commit/328ffb88daef3bc53ab8cd1595ab37aad53d68c3))


### Bug Fixes

* **editor:** show other people's carets where they are ([#2234](https://github.com/k2b-dev/cloud/issues/2234)) ([06aeab4](https://github.com/k2b-dev/cloud/commit/06aeab4efe052f49d1d2a4437e297734413dcfc0))

## [0.39.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.38.1...npm-ui-v0.39.0) (2026-10-31)


### Features

* **editor:** polish table editing with outside grips, scoped menus and full-height cells ([#2226](https://github.com/k2b-dev/cloud/issues/2226)) ([10d326e](https://github.com/k2b-dev/cloud/commit/10d326e35fc4ca35b9c6909d79dc24ee09e1b3c3))


### Bug Fixes

* **ui:** keep shortcut hints from covering selection toolbar icons ([#2231](https://github.com/k2b-dev/cloud/issues/2231)) ([4880c02](https://github.com/k2b-dev/cloud/commit/4880c022b1ea285a8daf48e2dc273c79f32b3cc1))
* **ui:** the chat command list holds its rows while one is pressed, so arriving rows cannot move it away from the pointer ([#2239](https://github.com/k2b-dev/cloud/issues/2239)) ([c6c6eb6](https://github.com/k2b-dev/cloud/commit/c6c6eb6fc8d4170225e13e9dece3ce17cd3db3ac))

## [0.38.1](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.38.0...npm-ui-v0.38.1) (2026-10-31)


### Bug Fixes

* **mail:** keep list times whole, quiet date headings, and even sidebar counts ([#2223](https://github.com/k2b-dev/cloud/issues/2223)) ([965fa2b](https://github.com/k2b-dev/cloud/commit/965fa2ba10c9001b42f1c92118a44dac878f8e5e))
* **ui:** give every column edge one shadow in every state ([#2216](https://github.com/k2b-dev/cloud/issues/2216)) ([cdd8ffd](https://github.com/k2b-dev/cloud/commit/cdd8ffdaea8f72d4d25081c68b4da7a6e51e5838))

## [0.38.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.37.0...npm-ui-v0.38.0) (2026-10-31)


### Features

* **core:** one Apps page in Administration ([#2197](https://github.com/k2b-dev/cloud/issues/2197)) ([97bfd2b](https://github.com/k2b-dev/cloud/commit/97bfd2be3e218edd6b53f9f73a860511a400d6bb))

## [0.37.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.36.0...npm-ui-v0.37.0) (2026-10-30)


### Features

* **chat:** Assistant and MCP take part in item discussions ([#2138](https://github.com/k2b-dev/cloud/issues/2138)) ([20d6804](https://github.com/k2b-dev/cloud/commit/20d6804bf3afab12ceb0599b09f22d8df8dd8601))
* **ui:** search prompt results take an optional id, so a newer answer keeps a pressed row ([#2179](https://github.com/k2b-dev/cloud/issues/2179)) ([7a9fab4](https://github.com/k2b-dev/cloud/commit/7a9fab49a9b7a15224c875d2279658aef759e73d))


### Bug Fixes

* **ui:** a click on a chat command runs it even when the host rebuilds its commands during the press ([#2154](https://github.com/k2b-dev/cloud/issues/2154)) ([26ed213](https://github.com/k2b-dev/cloud/commit/26ed213fab3e52488fa8bc9814db4acfdb3bebae))
* **ui:** a click on an option in RichSelect, Combobox or Cloud search lands even when the data is rebuilt during the press ([#2164](https://github.com/k2b-dev/cloud/issues/2164)) ([6f9fdc9](https://github.com/k2b-dev/cloud/commit/6f9fdc9d517334828ecde02499846ae45b5d33da))
* **ui:** a pressed chat command runs on release even when the whole command menu was rebuilt in between ([#2176](https://github.com/k2b-dev/cloud/issues/2176)) ([c1e9f9a](https://github.com/k2b-dev/cloud/commit/c1e9f9a3e6bf0981f32650e41dab712230fef39f))
* **ui:** menus and tabs keep their rows when the host rebuilds equal items, so a click in progress lands ([#2170](https://github.com/k2b-dev/cloud/issues/2170)) ([1d21662](https://github.com/k2b-dev/cloud/commit/1d21662d573f0f3527f887866f2dcc87097b8b3e))
* **ui:** rename the text editor without dispatching, also during a view update ([#2159](https://github.com/k2b-dev/cloud/issues/2159)) ([e1a3fea](https://github.com/k2b-dev/cloud/commit/e1a3fead3626c1bf70ae62eee7308fa0b53934fd))
* **ui:** text editor headings are no longer underlined ([#2147](https://github.com/k2b-dev/cloud/issues/2147)) ([34a06d5](https://github.com/k2b-dev/cloud/commit/34a06d51179280bcf57163c5053403565dd9b3e4))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @k2b/ssr bumped from 0.20.1 to 0.20.2
  * peerDependencies
    * @k2b/ssr bumped from ^0.12.0 || ^0.13.0 || ^0.14.0 || ^0.15.0 || ^0.16.0 || ^0.17.0 || ^0.18.0 || ^0.19.0 || ^0.20.0 to ^0.20.2

## [0.36.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.35.0...npm-ui-v0.36.0) (2026-10-30)


### Features

* **chat:** notification settings and unread marks in Chat ([#2077](https://github.com/k2b-dev/cloud/issues/2077)) ([5a6aca9](https://github.com/k2b-dev/cloud/commit/5a6aca99752a1da767075e8facaeee56e7e7ef9a))
* **cloud:** save and edit maps across Assistant, Contacts and Notebooks ([#1848](https://github.com/k2b-dev/cloud/issues/1848)) ([0831cd2](https://github.com/k2b-dev/cloud/commit/0831cd22824819e86c06df16b37a34ccb5cf2616))


### Bug Fixes

* **ui:** keep the same space inside both edges of every workspace column ([#2107](https://github.com/k2b-dev/cloud/issues/2107)) ([e71ac10](https://github.com/k2b-dev/cloud/commit/e71ac1020f6d36b65242fb540ebbaab0b2eef2e8))

## [0.35.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.34.0...npm-ui-v0.35.0) (2026-10-29)


### Features

* **filesv2:** search with typos, folder names, relevance and filters ([#1984](https://github.com/k2b-dev/cloud/issues/1984)) ([628e024](https://github.com/k2b-dev/cloud/commit/628e024ce8fead105b9eeca5f1644d3d895d7de1))
* **notebooks:** edit tables directly with the shared text editor ([#1737](https://github.com/k2b-dev/cloud/issues/1737)) ([11ee4f6](https://github.com/k2b-dev/cloud/commit/11ee4f65f176cc2a3646c18a0846dca29e3b7d40)), closes [#1762](https://github.com/k2b-dev/cloud/issues/1762)


### Bug Fixes

* **test:** every browser test page answers the shell's capability catalog read ([#2080](https://github.com/k2b-dev/cloud/issues/2080)) ([0fd10db](https://github.com/k2b-dev/cloud/commit/0fd10db4d1ddd0489b84061ae8a09d65151d814f))
* **ui:** hints let the pointer through, so the row under one gets its hover at once ([#2089](https://github.com/k2b-dev/cloud/issues/2089)) ([6138dcb](https://github.com/k2b-dev/cloud/commit/6138dcb007c0b234528affe77c5cdcfc306a02c5))

## [0.34.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.33.0...npm-ui-v0.34.0) (2026-10-29)


### Features

* **chat:** search chats, Spaces, notebooks and threads from the list ([#1908](https://github.com/k2b-dev/cloud/issues/1908)) ([e20f06c](https://github.com/k2b-dev/cloud/commit/e20f06c708fa2552cdc61a2a9c5d5c90041945e2))
* **cloud:** change the profile picture in one dialog with a built avatar ([#1854](https://github.com/k2b-dev/cloud/issues/1854)) ([06bfe8b](https://github.com/k2b-dev/cloud/commit/06bfe8bf19cb66be0b90f29d2ff0b2c79c52c56d))
* **cloud:** choose the model with a fixed chip and a card with the class slider ([#2020](https://github.com/k2b-dev/cloud/issues/2020)) ([1c2f932](https://github.com/k2b-dev/cloud/commit/1c2f932646090319d5618ba92e18e66e7d30a3b5))
* **cloud:** Cloud element cards show kind, place and status ([#1901](https://github.com/k2b-dev/cloud/issues/1901)) ([9abf58c](https://github.com/k2b-dev/cloud/commit/9abf58c1bde328450b4dcae921946a1e101a99a1))
* **cloud:** copy a resource's Cloud ID from every detail panel and row menu ([#1997](https://github.com/k2b-dev/cloud/issues/1997)) ([d5fba95](https://github.com/k2b-dev/cloud/commit/d5fba954e9d3eee7281505560f7fa2a817ced235))
* **cloud:** show Administration › Observability as one area in columns ([#2034](https://github.com/k2b-dev/cloud/issues/2034)) ([e461047](https://github.com/k2b-dev/cloud/commit/e461047c332caaea94fdc319c2a6c88229736da0))
* **cloud:** the phone bar shows app counts like the rail ([#2064](https://github.com/k2b-dev/cloud/issues/2064)) ([1a5fb00](https://github.com/k2b-dev/cloud/commit/1a5fb006f782586d6cf0bb7e702efaa1b337cf5a))
* **core:** show Administration › AI as one area in columns ([#2012](https://github.com/k2b-dev/cloud/issues/2012)) ([e4a3d64](https://github.com/k2b-dev/cloud/commit/e4a3d646f89fd57f7c4aa938250f7582c4b7dbf2))
* **mail:** copy a mail's Cloud ID from every menu and open the menu by right-click ([#1989](https://github.com/k2b-dev/cloud/issues/1989)) ([fbfabb9](https://github.com/k2b-dev/cloud/commit/fbfabb9be2004ba6836e63c394d50228cde20a39))
* **mail:** dry run automations on the last mails without AI ([#1971](https://github.com/k2b-dev/cloud/issues/1971)) ([39fd929](https://github.com/k2b-dev/cloud/commit/39fd9298462ddc924ba2ec8a69c93c06490a9c15))
* **mail:** mailboxes open in columns, each person chooses the view per mailbox, and the list shows what was done today ([#2027](https://github.com/k2b-dev/cloud/issues/2027)) ([202b45b](https://github.com/k2b-dev/cloud/commit/202b45b5527777876119dbc74c0dba69d84bc082))
* **notebooks:** a new comment shows as a quiet row in the page's chat, linking to the passage ([#1970](https://github.com/k2b-dev/cloud/issues/1970)) ([7fa1184](https://github.com/k2b-dev/cloud/commit/7fa118438f7e8794f576df3ba84e9ebc2b799f3d))
* **pwa:** Chat in the Cloud app, and Start, sidebar and tabs say what waits in each part ([#1882](https://github.com/k2b-dev/cloud/issues/1882)) ([e7d520a](https://github.com/k2b-dev/cloud/commit/e7d520af86e32e6662a926af1f4a4ecd982cc92b)), closes [#1104](https://github.com/k2b-dev/cloud/issues/1104)
* **spaces:** details panels in every app follow one outline ([#2021](https://github.com/k2b-dev/cloud/issues/2021)) ([473bbfd](https://github.com/k2b-dev/cloud/commit/473bbfdf192c7135ad33fd0f1f7cfaf931f1acd4))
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

* **dashboard:** widgets show their whole content without an inner scrollbar ([#2051](https://github.com/k2b-dev/cloud/issues/2051)) ([f4e8bfb](https://github.com/k2b-dev/cloud/commit/f4e8bfbe0ad97462e0c8200d06118b8c13ea902a))
* **spaces:** settle the dayHours week on a whole pixel beside a tablet drawer ([#2018](https://github.com/k2b-dev/cloud/issues/2018)) ([562d401](https://github.com/k2b-dev/cloud/commit/562d40175135e1af43d360b300c3078fff54a92f)), closes [#1713](https://github.com/k2b-dev/cloud/issues/1713)
* **test:** Chat browser tests wait for view transitions and collect page errors with pageErrors() ([#2053](https://github.com/k2b-dev/cloud/issues/2053)) ([fd222d9](https://github.com/k2b-dev/cloud/commit/fd222d933117e9647258e87e370ea0a846566973))
* **ui:** let settled() await the view transition of a navigation ([#1976](https://github.com/k2b-dev/cloud/issues/1976)) ([4d1f14c](https://github.com/k2b-dev/cloud/commit/4d1f14c0e52767b7c4163cf27468a76d315e5e16))
* **ui:** preserve workspace stepping and Escape under tooltips ([#2009](https://github.com/k2b-dev/cloud/issues/2009)) ([7999596](https://github.com/k2b-dev/cloud/commit/79995969281e29095d2ca8ca547d103f10518ebf))
* **ui:** QR scanner offers to restart a camera picture that does not start and keeps its frame centred ([#2049](https://github.com/k2b-dev/cloud/issues/2049)) ([24c28f3](https://github.com/k2b-dev/cloud/commit/24c28f365e26e0e22432ab177c0f2494bef77968))
* **ui:** show the quiet column shadow at every workspace boundary ([#2002](https://github.com/k2b-dev/cloud/issues/2002)) ([dc57d5d](https://github.com/k2b-dev/cloud/commit/dc57d5d0f6980bc600e8dcc244d4d54f8c51258c))
* **ui:** sidebar rows keep long names readable next to hover actions ([#1925](https://github.com/k2b-dev/cloud/issues/1925)) ([3962a21](https://github.com/k2b-dev/cloud/commit/3962a2167c5fd850c7a28eb5a9bf454648159f78)), closes [#1972](https://github.com/k2b-dev/cloud/issues/1972)
* **ui:** the Cloud app's sidebar is white with a tinted selection, like the web's ([#1879](https://github.com/k2b-dev/cloud/issues/1879)) ([28d96d7](https://github.com/k2b-dev/cloud/commit/28d96d7a51bfc6047a4a9f16adf3acbf5e5e3c63)), closes [#1104](https://github.com/k2b-dev/cloud/issues/1104)
* **ui:** the sidebar label room test waits for the row's hover before it measures ([#2088](https://github.com/k2b-dev/cloud/issues/2088)) ([e52b1df](https://github.com/k2b-dev/cloud/commit/e52b1dfde1ab94f32c096d23b02ca2e9bdd39c74))


### Performance Improvements

* **notebooks:** load Book's navigation a level at a time in the reading order ([#1900](https://github.com/k2b-dev/cloud/issues/1900)) ([d9ee91b](https://github.com/k2b-dev/cloud/commit/d9ee91b3c08ae745e1dc857fb9838d77a5e99de2))

## [0.33.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.32.0...npm-ui-v0.33.0) (2026-10-27)


### Features

* **apps:** declare access rules for every built-in application ([#1852](https://github.com/k2b-dev/cloud/issues/1852)) ([4cf7b8e](https://github.com/k2b-dev/cloud/commit/4cf7b8eca70615fccc6f10ccbd7e0f2782804ab0))
* **chat:** changes to Space items and notes show as quiet rows ([#1903](https://github.com/k2b-dev/cloud/issues/1903)) ([ee1c216](https://github.com/k2b-dev/cloud/commit/ee1c2164ad7aaaf36b3162215dbb7badc1dfbed5))
* **chat:** threads with All threads, replies, and a thread column from 1800 px ([#1856](https://github.com/k2b-dev/cloud/issues/1856)) ([470f6b4](https://github.com/k2b-dev/cloud/commit/470f6b481af518e0e566a56a9a7a58ee73c3bb17))
* **cloud:** let apps offer calendars and show them all in one Spaces calendar ([#1955](https://github.com/k2b-dev/cloud/issues/1955)) ([00c8503](https://github.com/k2b-dev/cloud/commit/00c85034c22cce71a7cc84dcbc0de6bf1b492093))
* **pwa:** the Cloud app uses iPad and monitor widths, and Spaces opens a task beside the list ([#1802](https://github.com/k2b-dev/cloud/issues/1802)) ([c1026c1](https://github.com/k2b-dev/cloud/commit/c1026c1452a9cfef0545657d24be447b59e1d3e9)), closes [#1104](https://github.com/k2b-dev/cloud/issues/1104)


### Bug Fixes

* **ui:** keep focus in text inputs after clearing ([#1936](https://github.com/k2b-dev/cloud/issues/1936)) ([2373758](https://github.com/k2b-dev/cloud/commit/237375836d270e86891d1b6734fd91c558cd338c))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @k2b/ssr bumped from 0.20.0 to 0.20.1
  * peerDependencies
    * @k2b/ssr bumped from ^0.12.0 || ^0.13.0 || ^0.14.0 || ^0.15.0 || ^0.16.0 || ^0.17.0 || ^0.18.0 || ^0.19.0 || ^0.20.0 to ^0.20.1

## [0.32.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.31.0...npm-ui-v0.32.0) (2026-10-23)


### Features

* **cloud:** keep the shell and panel during in-app page changes ([#1653](https://github.com/k2b-dev/cloud/issues/1653)) ([7dc9247](https://github.com/k2b-dev/cloud/commit/7dc92472f4eada6534a6a55c4e9bef3d0e90168d))
* **core:** provide budgeted maps and editable routes through Geoapify EU ([#1703](https://github.com/k2b-dev/cloud/issues/1703)) ([90f996d](https://github.com/k2b-dev/cloud/commit/90f996d801fa654f14e0189d7639a30555b68aeb))
* **mail:** keep search, filters and reader actions in the workspace head ([#1665](https://github.com/k2b-dev/cloud/issues/1665)) ([c4956a5](https://github.com/k2b-dev/cloud/commit/c4956a5096fc3fd6d7016dd3f4359dd219d7232e))
* **mail:** retain the workspace when switching mailbox contexts ([#1659](https://github.com/k2b-dev/cloud/issues/1659)) ([660704b](https://github.com/k2b-dev/cloud/commit/660704b93f17f8c242704d461ea65f1577052b20))
* **pulse:** ask Pulse in SQL from the console, the CLI and the Assistant ([#1662](https://github.com/k2b-dev/cloud/issues/1662)) ([a74c42c](https://github.com/k2b-dev/cloud/commit/a74c42cc0cb09acc9bf828aba8f99f4cc8278d6d))
* **ui:** explain rich selections with optional previews ([#1655](https://github.com/k2b-dev/cloud/issues/1655)) ([4b03a10](https://github.com/k2b-dev/cloud/commit/4b03a1040eba27660dabf23c673cfc6ec2551d8a))
* **ui:** keep workspace controls reachable across layouts ([#1661](https://github.com/k2b-dev/cloud/issues/1661)) ([9a53dff](https://github.com/k2b-dev/cloud/commit/9a53dff2d06dd60749e15b08dc5056570652b0ca))


### Bug Fixes

* **deps:** remove vulnerable runtime and build dependency copies ([#1682](https://github.com/k2b-dev/cloud/issues/1682)) ([fba8cb9](https://github.com/k2b-dev/cloud/commit/fba8cb99b44b4684f74ff00a91e6e61237e17c9c))
* **ui:** await phone picker readiness before accessibility audits ([#1668](https://github.com/k2b-dev/cloud/issues/1668)) ([3fe4f84](https://github.com/k2b-dev/cloud/commit/3fe4f84c1a41dbb74d9702f1c3d34cc5b36ee8ee))
* **ui:** guard formatted chart values when copying ([#1729](https://github.com/k2b-dev/cloud/issues/1729)) ([ec5a399](https://github.com/k2b-dev/cloud/commit/ec5a399faaf3aa14dff38702661065b38379bd90))
* **ui:** keep phone workspace heads with their list pane ([#1663](https://github.com/k2b-dev/cloud/issues/1663)) ([9ac019e](https://github.com/k2b-dev/cloud/commit/9ac019e917a515e356102a01e7bf9753193d4cc6))
* **ui:** refine workspace Details presentation and focus ([#1672](https://github.com/k2b-dev/cloud/issues/1672)) ([ceec88c](https://github.com/k2b-dev/cloud/commit/ceec88c68d11cf861614ee7a71e4c532bcb3f631))
* **ui:** round card corners on Core Administration and every app when the sidebar is hidden ([#1644](https://github.com/k2b-dev/cloud/issues/1644)) ([e44abea](https://github.com/k2b-dev/cloud/commit/e44abeaf066dfa4404aaa56f3a6e7dbaf68ce36c))
* **ui:** settle theme transitions before RichSelect contrast audits ([#1664](https://github.com/k2b-dev/cloud/issues/1664)) ([658b226](https://github.com/k2b-dev/cloud/commit/658b226b0db4a0e8bdc29e9452f600fc2827d99f))
* **ui:** show a consistent resize shadow on every resizable edge ([#1652](https://github.com/k2b-dev/cloud/issues/1652)) ([8f99273](https://github.com/k2b-dev/cloud/commit/8f9927348d0466d5e09088c5fb93498c966aa8a4))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @k2b/ssr bumped from 0.19.0 to 0.20.0
  * peerDependencies
    * @k2b/ssr bumped from ^0.12.0 || ^0.13.0 || ^0.14.0 || ^0.15.0 || ^0.16.0 || ^0.17.0 || ^0.18.0 || ^0.19.0 || ^0.20.0 to ^0.20.0

## [0.31.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.30.0...npm-ui-v0.31.0) (2026-10-20)


### Features

* **assistant:** show 'Wartet auf dich' above the composer and a dot on chats with an open question ([#1579](https://github.com/k2b-dev/cloud/issues/1579)) ([b16523b](https://github.com/k2b-dev/cloud/commit/b16523b8877df50c6dc5a8eda22ad7a1072c6d30))
* **mail:** a calm reader on wide windows, three-line rows, and reader actions that move into '…' when space is tight ([#1635](https://github.com/k2b-dev/cloud/issues/1635)) ([31d81f0](https://github.com/k2b-dev/cloud/commit/31d81f0791dfccdcfa6a236544428ab0c8075491)), closes [#1545](https://github.com/k2b-dev/cloud/issues/1545) [#1467](https://github.com/k2b-dev/cloud/issues/1467)
* **ssr:** give history one owner, so Back and Forward swap between server pages and islands keep their own entries ([#1616](https://github.com/k2b-dev/cloud/issues/1616)) ([50192a8](https://github.com/k2b-dev/cloud/commit/50192a883d417c6136659de59e86cf9f320719cf))
* **ui:** a flat Cloud map style in light and dark, built from the @k2b/ui tokens, with self-served label glyphs ([#1630](https://github.com/k2b-dev/cloud/issues/1630)) ([9c8ae1f](https://github.com/k2b-dev/cloud/commit/9c8ae1f9e49d604122a5945f1a131308dbeda4e6))
* **ui:** MapView shows numbered places, routes and areas on a flat map that loads only when visible ([#1611](https://github.com/k2b-dev/cloud/issues/1611)) ([12367d7](https://github.com/k2b-dev/cloud/commit/12367d7a10e66e7c4fe21f3d881a4b179d01a3c0))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @k2b/ssr bumped from 0.18.0 to 0.19.0
  * peerDependencies
    * @k2b/ssr bumped from ^0.12.0 || ^0.13.0 || ^0.14.0 || ^0.15.0 || ^0.16.0 || ^0.17.0 || ^0.18.0 || ^0.19.0 to ^0.19.0

## [0.30.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.29.0...npm-ui-v0.30.0) (2026-10-20)


### Features

* **assistant:** show recently sent references first in the slash menu ([#1531](https://github.com/k2b-dev/cloud/issues/1531)) ([5082c87](https://github.com/k2b-dev/cloud/commit/5082c870415bb020e3d7db161aa342dcda119c28))
* chosen views, ranges and filters use tabs, segments and chips instead of filled primary buttons ([#1578](https://github.com/k2b-dev/cloud/issues/1578)) ([55490a1](https://github.com/k2b-dev/cloud/commit/55490a149441e533ee285462d75936e8620036cb))
* **cloud:** open app commands from the slash menu and return to the chat ([#1521](https://github.com/k2b-dev/cloud/issues/1521)) ([397bda5](https://github.com/k2b-dev/cloud/commit/397bda59590ee28289cdbb1e59827f2e6bf38da5))
* **cloud:** show Assistant questions as one sentence with the thing itself ([#1556](https://github.com/k2b-dev/cloud/issues/1556)) ([a1d1389](https://github.com/k2b-dev/cloud/commit/a1d13895389a010514bd757a917edb30c0e94375))
* **spaces:** task deadlines are all-day by default, a time is optional ([#1432](https://github.com/k2b-dev/cloud/issues/1432)) ([a4db766](https://github.com/k2b-dev/cloud/commit/a4db766d53e7b6439ebe57582e14abbf43216c95))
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

* **cloud:** depend on @k2b/stdlib 0.30.0 ([#1500](https://github.com/k2b-dev/cloud/issues/1500)) ([2342456](https://github.com/k2b-dev/cloud/commit/2342456df0ae93fa79393a722f5586f39a9042a4))
* **cloud:** mix the selected navigation fill over the white sidebar it sits on ([#1512](https://github.com/k2b-dev/cloud/issues/1512)) ([a45fb98](https://github.com/k2b-dev/cloud/commit/a45fb98f0527483c77fef99f3e11916d995598bc))
* **ui:** one color and selection guide for Cloud apps, with live states ([#1591](https://github.com/k2b-dev/cloud/issues/1591)) ([540a005](https://github.com/k2b-dev/cloud/commit/540a005f1f6255fb2a7204e64cd3bdc1c4bec420))
* **ui:** view tabs keep their full labels on phones, and the strip scrolls sideways to the current view ([#1569](https://github.com/k2b-dev/cloud/issues/1569)) ([2d496b7](https://github.com/k2b-dev/cloud/commit/2d496b70c41f12d2ef463db3ccabe1fff544f50d))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @k2b/ssr bumped from 0.17.0 to 0.18.0
  * peerDependencies
    * @k2b/ssr bumped from ^0.12.0 || ^0.13.0 || ^0.14.0 || ^0.15.0 || ^0.16.0 || ^0.17.0 || ^0.18.0 to ^0.18.0

## [0.29.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.28.0...npm-ui-v0.29.0) (2026-10-18)


### Features

* **ai:** say which routine stopped and why ([#1448](https://github.com/k2b-dev/cloud/issues/1448)) ([da8fc05](https://github.com/k2b-dev/cloud/commit/da8fc0511451965593d7e530e6c4569cdb764a50))
* **cloud:** a panel beside every app that any app can offer with `panel` in defineApp ([#1439](https://github.com/k2b-dev/cloud/issues/1439)) ([53bf2e7](https://github.com/k2b-dev/cloud/commit/53bf2e77757ac8d3211ee4d54f312fb90d3665c1))
* **cloud:** insert notes, contacts, tasks and other Cloud content from the slash menu ([#1370](https://github.com/k2b-dev/cloud/issues/1370)) ([d2514a7](https://github.com/k2b-dev/cloud/commit/d2514a7133277868624074cbbdf66812ed80a912))
* **cloud:** soft shell on iPad and phone: rail in an app-gradient container and the app as a card (I5), a soft card on the gradient and a floating bottom bar (P5) ([#1419](https://github.com/k2b-dev/cloud/issues/1419)) ([99e9e3e](https://github.com/k2b-dev/cloud/commit/99e9e3e626967cf08ff4020bbe09b53d2f07b79a))
* **spaces:** react to items with emoji through the API, capabilities and cld ([#1362](https://github.com/k2b-dev/cloud/issues/1362)) ([fc55f73](https://github.com/k2b-dev/cloud/commit/fc55f73496f2a838cbab908f733d249b804df53d))
* **ui:** add chat questions with typed chips and an object preview ([#1412](https://github.com/k2b-dev/cloud/issues/1412)) ([899b7bf](https://github.com/k2b-dev/cloud/commit/899b7bfe5a8dd81b32ee698d6ff44ead7c7e27e7))
* **ui:** app and file-type icons sit in a soft chip of their color ([#1451](https://github.com/k2b-dev/cloud/issues/1451)) ([4589907](https://github.com/k2b-dev/cloud/commit/45899070079ba3e5321d51c2b5956c7fe208f510))
* **ui:** every Chart shows tooltips by default ([#1357](https://github.com/k2b-dev/cloud/issues/1357)) ([a2605a0](https://github.com/k2b-dev/cloud/commit/a2605a065473f9824463fc45cbe8129c9ff2e9b2))
* **ui:** lay out workspaces by the width their host gives them and let a detail that does not fit wait ([#1380](https://github.com/k2b-dev/cloud/issues/1380)) ([a57ba45](https://github.com/k2b-dev/cloud/commit/a57ba45bac687e335b96d134e0ea2c848c33cd85))
* **ui:** one drag and drop for rows, tasks, events and paragraphs, with a keyboard and menu path ([#1376](https://github.com/k2b-dev/cloud/issues/1376)) ([682e08b](https://github.com/k2b-dev/cloud/commit/682e08babc1500275b413e30336a9a7a9b474ffb)), closes [#1255](https://github.com/k2b-dev/cloud/issues/1255)
* **ui:** show an overview's objects as chips on iPad and phone instead of the grey block, with an All sheet and a phone title menu ([#1441](https://github.com/k2b-dev/cloud/issues/1441)) ([6643a73](https://github.com/k2b-dev/cloud/commit/6643a73dbc14a864d1658a6ea6871254814529d1))
* **ui:** stat trends name and format their values in tooltips ([#1420](https://github.com/k2b-dev/cloud/issues/1420)) ([7f42bb3](https://github.com/k2b-dev/cloud/commit/7f42bb35afadaf701bbf3c31617f2431dafae050))


### Bug Fixes

* **spaces:** keep kanban cards and columns in place while a refresh updates them ([#1396](https://github.com/k2b-dev/cloud/issues/1396)) ([0cd224d](https://github.com/k2b-dev/cloud/commit/0cd224d99cd9c952916a83d4a2eafdb0a9ea8085))
* stop WebKit's network process from crashing on Back in browser tests ([#1431](https://github.com/k2b-dev/cloud/issues/1431)) ([#1447](https://github.com/k2b-dev/cloud/issues/1447)) ([4c5d68d](https://github.com/k2b-dev/cloud/commit/4c5d68d9e8a18fb960970e7cbf80815da29c9ff8))

## [0.28.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.27.0...npm-ui-v0.28.0) (2026-10-17)


### Features

* **assistant:** choose the model, search the chat, and run scheduled tasks from the slash menu ([#1305](https://github.com/k2b-dev/cloud/issues/1305)) ([8f63bf4](https://github.com/k2b-dev/cloud/commit/8f63bf4560aa24fb03d034b5b1d6fed1fb0fffea))
* **assistant:** Studio charts print their values as a table ([#1343](https://github.com/k2b-dev/cloud/issues/1343)) ([6c72058](https://github.com/k2b-dev/cloud/commit/6c7205814c51a932a1c0f5a1ac09318986699729))
* **assistant:** Studio charts show tooltips by default ([#1329](https://github.com/k2b-dev/cloud/issues/1329)) ([6cbfff0](https://github.com/k2b-dev/cloud/commit/6cbfff0ba065b9d21dfc941c6c8417b9927eaffb))
* **cloud:** write Help with task kinds, needs, next steps, key caps and details ([#1324](https://github.com/k2b-dev/cloud/issues/1324)) ([48560d3](https://github.com/k2b-dev/cloud/commit/48560d3c861dd4f0d61c03899a583b2928a4379f))
* **notebooks:** a calm note side panel with one action row, clear sections and translated activity ([#1339](https://github.com/k2b-dev/cloud/issues/1339)) ([c1682b4](https://github.com/k2b-dev/cloud/commit/c1682b4bbc0b3e7dd9fe4791697e992f3ec2cc71))
* **notebooks:** read chart values by pointer, tap and keyboard, as a table, or copy them ([#1344](https://github.com/k2b-dev/cloud/issues/1344)) ([3d423e7](https://github.com/k2b-dev/cloud/commit/3d423e7c2114d0674079125943e71288eb26f573))
* **ui:** a floating bottom toolbar that keeps its most important actions and shows key hints ([#1318](https://github.com/k2b-dev/cloud/issues/1318)) ([efdc555](https://github.com/k2b-dev/cloud/commit/efdc5557d69160830306ab0199d2b4ff98cca31f))
* **ui:** draw an avatar's status ring inside the avatar so panels never cut it off ([#1320](https://github.com/k2b-dev/cloud/issues/1320)) ([0d675c0](https://github.com/k2b-dev/cloud/commit/0d675c066d7df8dbcee592a2448deef7bcf26aa5))
* **ui:** know whether a person uses touch, a trackpad or a keyboard without moving anything ([#1291](https://github.com/k2b-dev/cloud/issues/1291)) ([558cb3f](https://github.com/k2b-dev/cloud/commit/558cb3fefaceb22d70c3316aece6658e31b51252))
* **ui:** offer chart inspection without Solid for sandboxed hosts ([#1316](https://github.com/k2b-dev/cloud/issues/1316)) ([6c7d65d](https://github.com/k2b-dev/cloud/commit/6c7d65d4197a16663f67d04a198ce4b18be3e9aa))
* **ui:** open the hold menu at the finger on tablets ([#1335](https://github.com/k2b-dev/cloud/issues/1335)) ([7278cf7](https://github.com/k2b-dev/cloud/commit/7278cf76c497cc303fbd4fcf159153419206a0a6))
* **ui:** print page content without the app chrome, starting with Notebooks ([#1321](https://github.com/k2b-dev/cloud/issues/1321)) ([e1b2b21](https://github.com/k2b-dev/cloud/commit/e1b2b2188d08c9426af13261969a6db12ed03485)), closes [#1281](https://github.com/k2b-dev/cloud/issues/1281)
* **ui:** share the message reaction chips as ReactionBar, with names on hover, focus and a long press ([#1337](https://github.com/k2b-dev/cloud/issues/1337)) ([14e5055](https://github.com/k2b-dev/cloud/commit/14e50552a25d1300f38e801fbe3253e0fd61ec50))
* **ui:** show the slash menu as a sheet above the phone keyboard ([#1336](https://github.com/k2b-dev/cloud/issues/1336)) ([3b4dff1](https://github.com/k2b-dev/cloud/commit/3b4dff10ef1db29409d54a38091510cb5c6dd46e))


### Bug Fixes

* **tools:** convert iPhone HEIC photos and show one calm drop state ([#1284](https://github.com/k2b-dev/cloud/issues/1284)) ([#1330](https://github.com/k2b-dev/cloud/issues/1330)) ([da468f4](https://github.com/k2b-dev/cloud/commit/da468f4d99650caef34578e0802f475017d706ea))

## [0.27.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.26.0...npm-ui-v0.27.0) (2026-10-16)


### Features

* **chat:** start chats and manage members from the full view ([#1252](https://github.com/k2b-dev/cloud/issues/1252)) ([dc04b5c](https://github.com/k2b-dev/cloud/commit/dc04b5ce4c929d7db1b4ec1c809431c46c9ae13d))
* **cloud:** show the app as a rounded card from 1024 px with a 56 px rail on every tablet and desktop width ([#1261](https://github.com/k2b-dev/cloud/issues/1261)) ([52e392e](https://github.com/k2b-dev/cloud/commit/52e392e2ba945c3fe47e8d05377f1c16c19b7d7f))
* **ssr:** content-hashed island asset URLs and modulepreload for the page's island modules ([#1219](https://github.com/k2b-dev/cloud/issues/1219)) ([a254388](https://github.com/k2b-dev/cloud/commit/a254388aad6301f3d8afe57e41cd1e0a33fcdc9f))
* **ui:** group the slash menu into fixed sections with forgiving German and English search ([#1276](https://github.com/k2b-dev/cloud/issues/1276)) ([42f7894](https://github.com/k2b-dev/cloud/commit/42f7894bdb47d37e51d2769185bb0831baacd841))
* **ui:** keep the slash list steady, find commands by German words, and say why one is unavailable ([#1264](https://github.com/k2b-dev/cloud/issues/1264)) ([907e798](https://github.com/k2b-dev/cloud/commit/907e79811fe337e011cee5f61dbf14f93592af78))
* **ui:** show bottom sheets as a centered dialog on tablets, starting with Cloud Login approvals ([#1270](https://github.com/k2b-dev/cloud/issues/1270)) ([af93a95](https://github.com/k2b-dev/cloud/commit/af93a95d5b9f5f48104ada493ba2095e59ccc4a6))
* **ui:** workspace columns that collapse by width, with a fixed back step and resizable widths ([#1249](https://github.com/k2b-dev/cloud/issues/1249)) ([144f2ab](https://github.com/k2b-dev/cloud/commit/144f2abc0afc8e2af014f60fa8a173226dffe238))


### Bug Fixes

* **ui:** keep focus on a day view run of empty days while days load into it ([#1245](https://github.com/k2b-dev/cloud/issues/1245)) ([df01d61](https://github.com/k2b-dev/cloud/commit/df01d61995e59bbd6d3a253b033c3368d5b86e9c))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @k2b/ssr bumped from 0.16.0 to 0.17.0
  * peerDependencies
    * @k2b/ssr bumped from ^0.12.0 || ^0.13.0 || ^0.14.0 || ^0.15.0 || ^0.16.0 || ^0.17.0 to ^0.17.0

## [0.26.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.25.0...npm-ui-v0.26.0) (2026-10-16)


### Features

* **ui:** one motion vocabulary and one reduced-motion switch for every animation ([#1208](https://github.com/k2b-dev/cloud/issues/1208)) ([b24836b](https://github.com/k2b-dev/cloud/commit/b24836b49ce9d936fae3c8ef9262e734125df2f7))


### Bug Fixes

* **spaces:** keep the space settings open when a person is added ([#1222](https://github.com/k2b-dev/cloud/issues/1222)) ([3de096b](https://github.com/k2b-dev/cloud/commit/3de096badaa71c54d0f7ca5ef3acf6668f2c003c))
* **ui:** keep the app sidebar list in place after a reload ([#1197](https://github.com/k2b-dev/cloud/issues/1197)) ([1486c00](https://github.com/k2b-dev/cloud/commit/1486c002c832f7095058890f473452fa73d478dc))

## [0.25.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.24.0...npm-ui-v0.25.0) (2026-10-15)


### Features

* **chat:** keep read positions and unread counts ([#1083](https://github.com/k2b-dev/cloud/issues/1083)) ([9df2652](https://github.com/k2b-dev/cloud/commit/9df2652d330911c7cfb118d3805631c93c602b71))
* **cloud:** switch appearance with one button that cycles Automatic, Light, Dark ([#1131](https://github.com/k2b-dev/cloud/issues/1131)) ([aefeb09](https://github.com/k2b-dev/cloud/commit/aefeb0955897b6f5b85515aa51e5e538e260bd87))
* **filesv2:** create nested and several folders at once with a live path preview ([#1114](https://github.com/k2b-dev/cloud/issues/1114)) ([4c711eb](https://github.com/k2b-dev/cloud/commit/4c711ebc527daca4bc1f77e6c81cd75f5a7d99ef))
* **filesv2:** start Files at an overview of all storage places ([#1129](https://github.com/k2b-dev/cloud/issues/1129)) ([6820878](https://github.com/k2b-dev/cloud/commit/6820878c14a435ac8c7a283e2359964dacc08b91)), closes [#1096](https://github.com/k2b-dev/cloud/issues/1096)
* **notebooks:** a clear toolbar with active states, one shortcut dialect, and finer undo steps ([#1087](https://github.com/k2b-dev/cloud/issues/1087)) ([96e05ce](https://github.com/k2b-dev/cloud/commit/96e05ceda9e47cce42b977f274324b411ac446d0))
* **spaces:** scroll the month view continuously through weeks ([#1108](https://github.com/k2b-dev/cloud/issues/1108)) ([88e5aee](https://github.com/k2b-dev/cloud/commit/88e5aeec2e59be4ecdf4af3b740aa615e9feea22)), closes [#813](https://github.com/k2b-dev/cloud/issues/813)
* **ssr:** mount island props without eval so pages run under a CSP without unsafe-eval ([#1106](https://github.com/k2b-dev/cloud/issues/1106)) ([06b0b42](https://github.com/k2b-dev/cloud/commit/06b0b4280a1dfa858ee4ee4be5b6922106659d72)), closes [#1080](https://github.com/k2b-dev/cloud/issues/1080)
* **ui:** add key caps, label chips, a table of contents, and callout icons ([#1134](https://github.com/k2b-dev/cloud/issues/1134)) ([ae8c68c](https://github.com/k2b-dev/cloud/commit/ae8c68c546bc188add1df26f15c4b1e553a8f777))


### Bug Fixes

* **ui:** calm sidebar hover and wrap long row names instead of scrolling them ([#1093](https://github.com/k2b-dev/cloud/issues/1093)) ([f8a0a44](https://github.com/k2b-dev/cloud/commit/f8a0a4426ff19c7e18c05805fdb88f33ae539274))
* **ui:** keep hover and focus from moving or lifting elements ([#1162](https://github.com/k2b-dev/cloud/issues/1162)) ([2778d49](https://github.com/k2b-dev/cloud/commit/2778d4931a85d408a549b53479ffd073254c0f42))
* **ui:** keep server-rendered month rows in place in WebKit after mount ([#1157](https://github.com/k2b-dev/cloud/issues/1157)) ([1b1561e](https://github.com/k2b-dev/cloud/commit/1b1561e9b5406c74c036b270f75f9fefae2cdf17)), closes [#1132](https://github.com/k2b-dev/cloud/issues/1132)
* **ui:** keep the rounded app card on wide screens for flat workspaces too ([#1135](https://github.com/k2b-dev/cloud/issues/1135)) ([480faf5](https://github.com/k2b-dev/cloud/commit/480faf515983a00cd44e84c8a03f336881756124)), closes [#1088](https://github.com/k2b-dev/cloud/issues/1088)


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @k2b/ssr bumped from 0.15.1 to 0.16.0
  * peerDependencies
    * @k2b/ssr bumped from ^0.12.0 || ^0.13.0 || ^0.14.0 || ^0.15.0 || ^0.16.0 to ^0.16.0

## [0.24.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.23.0...npm-ui-v0.24.0) (2026-10-13)


### Features

* **ui:** let the app area reach the window edge in the installed iPad app ([#1067](https://github.com/k2b-dev/cloud/issues/1067)) ([5d6493e](https://github.com/k2b-dev/cloud/commit/5d6493eb92a39fed8e6349e0587c0ce073bc7d71)), closes [#1049](https://github.com/k2b-dev/cloud/issues/1049)
* **ui:** one sidebar switcher for the current notebook, space, mailbox or base in every app ([#1059](https://github.com/k2b-dev/cloud/issues/1059)) ([9783993](https://github.com/k2b-dev/cloud/commit/9783993ffd04b327fc242c38a009a49a874a05e1)), closes [#1047](https://github.com/k2b-dev/cloud/issues/1047)


### Bug Fixes

* **ui:** keep the selected event beside the detail in the day and week views with dayHours ([#1076](https://github.com/k2b-dev/cloud/issues/1076)) ([5095e7f](https://github.com/k2b-dev/cloud/commit/5095e7fb4abce838fe6d0f7fbd11d9f201f52c3b)), closes [#1066](https://github.com/k2b-dev/cloud/issues/1066)
* **ui:** keep wide boards and tables tidy beside the detail panel ([#1015](https://github.com/k2b-dev/cloud/issues/1015)) ([2dd2777](https://github.com/k2b-dev/cloud/commit/2dd2777438e12cb59ae1fd7a9a1fa2adf4f8ac52)), closes [#1031](https://github.com/k2b-dev/cloud/issues/1031)
* **ui:** leave the focus where the person went when a slow quick create save closes ([#1072](https://github.com/k2b-dev/cloud/issues/1072)) ([b674abf](https://github.com/k2b-dev/cloud/commit/b674abf8a32700d9e35a07703e4df0d35188e08f)), closes [#1063](https://github.com/k2b-dev/cloud/issues/1063)
* **ui:** let the week's hours glide to a selected day and keep items clear of the hour gutter ([#1061](https://github.com/k2b-dev/cloud/issues/1061)) ([2361b12](https://github.com/k2b-dev/cloud/commit/2361b12049baf19cd18941230c36d18517ca859d))
* **ui:** sidebar switcher keeps app colors on phones, never covers or jumps around its trigger, and keeps one head height ([#1075](https://github.com/k2b-dev/cloud/issues/1075)) ([6eaef4b](https://github.com/k2b-dev/cloud/commit/6eaef4b7d46d1f94a38934eecd7b69011c7b2ad0))


### Performance Improvements

* **cloud:** render the app shell with at most four islands ([#1033](https://github.com/k2b-dev/cloud/issues/1033)) ([759266b](https://github.com/k2b-dev/cloud/commit/759266bc70bf702871832013dc3cfdaf98afff94))
* **cloud:** stop loading dayjs and big.js on pages that do not use them ([#1065](https://github.com/k2b-dev/cloud/issues/1065)) ([84fcc0b](https://github.com/k2b-dev/cloud/commit/84fcc0bb258aeb22f0e9152800c8c7411d82e65e))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @k2b/ssr bumped from 0.15.0 to 0.15.1
  * peerDependencies
    * @k2b/ssr bumped from ^0.12.0 || ^0.13.0 || ^0.14.0 || ^0.15.0 to ^0.15.1

## [0.23.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.22.0...npm-ui-v0.23.0) (2026-10-12)


### Features

* **ai:** chart groups with a shared cursor, more chart kinds and one render path ([#965](https://github.com/k2b-dev/cloud/issues/965)) ([98fd68a](https://github.com/k2b-dev/cloud/commit/98fd68af0d2a6c09a7bff6c6b858f27c493091a3))
* **ai:** explore a computed dataset in the chat with views, filters and comparison ([#986](https://github.com/k2b-dev/cloud/issues/986)) ([cf55b85](https://github.com/k2b-dev/cloud/commit/cf55b850f6a15d1c1f71cecf247dfac83aa54c3d))
* **ai:** show charts and tables computed in code runs without retyping their values ([#949](https://github.com/k2b-dev/cloud/issues/949)) ([49399e0](https://github.com/k2b-dev/cloud/commit/49399e0a7f3d9f4e0880697e60794bfa1f30e52f))
* **ai:** show key figures, record details and linked Cloud objects from code runs ([#972](https://github.com/k2b-dev/cloud/issues/972)) ([0898cc3](https://github.com/k2b-dev/cloud/commit/0898cc380ba2f7b77eee23286113a18bac56fbaa))
* **cloud:** approve pending actions inside Cloud, in the owning app and in the Assistant ([#963](https://github.com/k2b-dev/cloud/issues/963)) ([cf15171](https://github.com/k2b-dev/cloud/commit/cf151710d46bceb04f21059f46179f63f1831c6f))
* **notebooks:** list numbers repair themselves, indent without Tab, and move items with their sub-items ([#1010](https://github.com/k2b-dev/cloud/issues/1010)) ([6e7b973](https://github.com/k2b-dev/cloud/commit/6e7b9737dc7d0b599c53732e67385e6a8f9139e0))
* **spaces:** day and week views with a 06:00 day start, folded nights and scrolling between days ([#1025](https://github.com/k2b-dev/cloud/issues/1025)) ([d8d1bdf](https://github.com/k2b-dev/cloud/commit/d8d1bdf8a9d3ae55601914f2b5601eef32bdeb7b))
* **spaces:** step through items with J and K while the detail panel is open ([#1040](https://github.com/k2b-dev/cloud/issues/1040)) ([d1d84b4](https://github.com/k2b-dev/cloud/commit/d1d84b40a9de586d02a01dac812f65b6c3353656))
* **ui:** give the detail panel the full height and drop page titles the sidebar already shows ([#1003](https://github.com/k2b-dev/cloud/issues/1003)) ([081daf9](https://github.com/k2b-dev/cloud/commit/081daf9c4497590c181648ac5d3f13de7cde5038))
* **ui:** show row actions only on the hovered row when a tablet has a mouse ([#989](https://github.com/k2b-dev/cloud/issues/989)) ([32bb9d0](https://github.com/k2b-dev/cloud/commit/32bb9d0dd118e86c9d6716280c7f82f0829d7124))


### Bug Fixes

* **ui:** give sidebar rows the same inset on the right as on the left ([#974](https://github.com/k2b-dev/cloud/issues/974)) ([514b9f9](https://github.com/k2b-dev/cloud/commit/514b9f9a8dff7b3f656e18becaaef77cbd54a067))
* **ui:** keep the conversation composer's placeholder on one line on phones ([#995](https://github.com/k2b-dev/cloud/issues/995)) ([3cbd442](https://github.com/k2b-dev/cloud/commit/3cbd4429aaa6bcad3e7e653157d323b3a05af34c))
* **ui:** keep the selected week or day calendar event beside the tablet detail drawer ([#1032](https://github.com/k2b-dev/cloud/issues/1032)) ([f220f1e](https://github.com/k2b-dev/cloud/commit/f220f1ec0679d9906dc6f9feb5613b33c4bd21d3)), closes [#945](https://github.com/k2b-dev/cloud/issues/945)
* **ui:** let one Escape close a dialog whose first field is a Combobox ([#970](https://github.com/k2b-dev/cloud/issues/970)) ([c68cb37](https://github.com/k2b-dev/cloud/commit/c68cb375599197df0722c0bbeebe4e313f5d2628))

## [0.22.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.21.0...npm-ui-v0.22.0) (2026-10-11)


### Features

* **cloud:** use the whole window on tablets and laptops, and show the way up to the pages above ([#908](https://github.com/k2b-dev/cloud/issues/908)) ([677cf5d](https://github.com/k2b-dev/cloud/commit/677cf5dbde0dd7f66f2f91a7826f3aad9ae6ea52))
* **dashboard:** one board of widgets in three sizes that people can arrange themselves ([#885](https://github.com/k2b-dev/cloud/issues/885)) ([0ff5872](https://github.com/k2b-dev/cloud/commit/0ff5872d5f558b41b27dfa43b50e7d3da6f4b67e))
* **notebooks:** one sidebar instead of the Navigator and simple modes ([#916](https://github.com/k2b-dev/cloud/issues/916)) ([42df3f6](https://github.com/k2b-dev/cloud/commit/42df3f610df8daad48a0edaaec9984a6e7aa7cc0))
* **spaces:** give ticking a task off hover feedback, a short animation, and Undo ([#906](https://github.com/k2b-dev/cloud/issues/906)) ([6e85414](https://github.com/k2b-dev/cloud/commit/6e85414594e375bdac11f2b9569edfacb343e279))
* **ui:** float the workspace detail panel instead of docking it ([#934](https://github.com/k2b-dev/cloud/issues/934)) ([cf25e0b](https://github.com/k2b-dev/cloud/commit/cf25e0b06f009dda6a8c51321bdfd7ce31e9147f))
* **ui:** keep drags from selecting page text on iPad ([#902](https://github.com/k2b-dev/cloud/issues/902)) ([d65a827](https://github.com/k2b-dev/cloud/commit/d65a827d24a8a7fa10589d07be52e8dc561a1ea4))


### Bug Fixes

* **ai:** align the expanded work flush left and fold repeated steps into one row ([#928](https://github.com/k2b-dev/cloud/issues/928)) ([ffa193b](https://github.com/k2b-dev/cloud/commit/ffa193be5202be3ae74908df3aa3897f701f929a))
* **ui:** open hover previews only for the row still under the mouse ([#883](https://github.com/k2b-dev/cloud/issues/883)) ([d9718f7](https://github.com/k2b-dev/cloud/commit/d9718f7695d46b7aff46e33584f6533f619f5e9f))


### Performance Improvements

* **ui:** split the message catalog per component family so small imports stay small ([#936](https://github.com/k2b-dev/cloud/issues/936)) ([b8373dc](https://github.com/k2b-dev/cloud/commit/b8373dc432eea88a183ad652b3e09d90c722ba74)), closes [#841](https://github.com/k2b-dev/cloud/issues/841)

## [0.21.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.20.0...npm-ui-v0.21.0) (2026-10-10)


### Features

* **dashboard:** stream widgets in as they load instead of failing the whole board ([#831](https://github.com/k2b-dev/cloud/issues/831)) ([e7ff2ce](https://github.com/k2b-dev/cloud/commit/e7ff2ce2c13a4a6e2e49fc4c2ef7b9a236ca78b9))
* **spaces:** select days, create over a range, and show long events as one bar in the month view ([#826](https://github.com/k2b-dev/cloud/issues/826)) ([ed10713](https://github.com/k2b-dev/cloud/commit/ed1071320af6a09e177d4115f15328bcfb7bc8a7))
* **ui:** mark today in every date picker ([#839](https://github.com/k2b-dev/cloud/issues/839)) ([de47b30](https://github.com/k2b-dev/cloud/commit/de47b3010ac5a6f0ef32aff638edaa30dadf50d2))


### Bug Fixes

* **ui:** keep busy buttons at their width and name them by their loading label ([#845](https://github.com/k2b-dev/cloud/issues/845)) ([1bd875a](https://github.com/k2b-dev/cloud/commit/1bd875ae479b276cdcea6e3d11a1f95cc1257325))
* **ui:** show bare dialogs on iPad instead of only blurring the page ([#799](https://github.com/k2b-dev/cloud/issues/799)) ([285b00f](https://github.com/k2b-dev/cloud/commit/285b00ff6b655443e468bf6e167a82ad5ffd2fec))

## [0.20.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.19.0...npm-ui-v0.20.0) (2026-10-09)


### Features

* **ui:** add swipe, long-press and double-tap gestures ([#786](https://github.com/k2b-dev/cloud/issues/786)) ([6f72eae](https://github.com/k2b-dev/cloud/commit/6f72eae8d64a6d9f5a728a93e6cee31e83a04579))


### Bug Fixes

* **scripts:** run one heavy check or test run per machine with bounded type checkers ([#791](https://github.com/k2b-dev/cloud/issues/791)) ([bbc4932](https://github.com/k2b-dev/cloud/commit/bbc493290e9088dbbf2c3f14b4ea141a6609eca5))
* **ui:** keep phone keyboards from capitalizing user names and addresses ([#792](https://github.com/k2b-dev/cloud/issues/792)) ([5b9b9a1](https://github.com/k2b-dev/cloud/commit/5b9b9a14d91593014a8f1f71e50d4e5e650b2a6b))
* **ui:** keep short table columns readable next to long ones ([#785](https://github.com/k2b-dev/cloud/issues/785)) ([4f12a78](https://github.com/k2b-dev/cloud/commit/4f12a7807795dc66e68e38d834bb7be4e8ed2967))
* **ui:** keep the chat composer's formatting row short and aligned with the field ([#789](https://github.com/k2b-dev/cloud/issues/789)) ([ae018fc](https://github.com/k2b-dev/cloud/commit/ae018fc7a8a27389aaad7bd33aeb89f78d2ed607))

## [0.19.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.18.0...npm-ui-v0.19.0) (2026-10-09)


### Features

* **ai:** show the Studio check calmly in the chat ([#766](https://github.com/k2b-dev/cloud/issues/766)) ([f3c6342](https://github.com/k2b-dev/cloud/commit/f3c63426d16e2ffe512f4b08b4ac9463ca53e03f))
* attach files from Cloud apps in Spaces, Grids, Notebooks and Assistant ([#749](https://github.com/k2b-dev/cloud/issues/749)) ([435d7ae](https://github.com/k2b-dev/cloud/commit/435d7aedea05cf4ab42d7911e2b2fc57c2f84815))
* **cloud:** show a calm error state instead of a frozen app view ([#740](https://github.com/k2b-dev/cloud/issues/740)) ([1fd7220](https://github.com/k2b-dev/cloud/commit/1fd7220f21382424ded073a5e843a02949a25930))
* save attachments into Files from Mail and other apps ([#765](https://github.com/k2b-dev/cloud/issues/765)) ([a6d9ae9](https://github.com/k2b-dev/cloud/commit/a6d9ae939a94886750904160ab904524b1e79d45))
* **spaces:** add a timeline calendar view ([#763](https://github.com/k2b-dev/cloud/issues/763)) ([fae29fa](https://github.com/k2b-dev/cloud/commit/fae29fa06de80b69059ab04f794ff7eedde59a76))
* **spaces:** add task and event templates ([#764](https://github.com/k2b-dev/cloud/issues/764)) ([8c98ecd](https://github.com/k2b-dev/cloud/commit/8c98ecd44e17bf517554caad1c74eb9051d2b076))
* **spaces:** color calendar items by their tags and choose what the color shows ([#754](https://github.com/k2b-dev/cloud/issues/754)) ([c396691](https://github.com/k2b-dev/cloud/commit/c3966915d0fdaaef59182a7d75d99f8035dcf5aa))
* **ui:** add a resource card that keeps its height in every state ([#746](https://github.com/k2b-dev/cloud/issues/746)) ([01c1a95](https://github.com/k2b-dev/cloud/commit/01c1a95d60fff513fa574bec9f1384584ce0c974))
* **ui:** add a SignatureInput that draws with finger, pen or mouse or types the name ([#782](https://github.com/k2b-dev/cloud/issues/782)) ([b85ebd8](https://github.com/k2b-dev/cloud/commit/b85ebd8bef26699613b8e3c56d209944b17f7efc)), closes [#708](https://github.com/k2b-dev/cloud/issues/708)
* **ui:** add a Timeline that shows time as a continuous filmstrip ([#751](https://github.com/k2b-dev/cloud/issues/751)) ([fe0980d](https://github.com/k2b-dev/cloud/commit/fe0980d684e6b0a7596737aa8abd18e9cd3658da))
* **ui:** add an emoji picker with search, recents and skin tones ([#778](https://github.com/k2b-dev/cloud/issues/778)) ([1e291a9](https://github.com/k2b-dev/cloud/commit/1e291a9b5e3f4dc69b25a50bdef30ddef97f89c0))
* **ui:** grow the chat composer from one line with formatting on demand ([#770](https://github.com/k2b-dev/cloud/issues/770)) ([d5e7ff2](https://github.com/k2b-dev/cloud/commit/d5e7ff2c5f4b222ec20a59ac3756728f165274ba))
* **ui:** show counts, dots and mention marks in sidebar items ([#756](https://github.com/k2b-dev/cloud/issues/756)) ([16122af](https://github.com/k2b-dev/cloud/commit/16122afd3883741c79911ef6753758160443742d))


### Bug Fixes

* **ui:** keep PdfPreview loading until the PDF has loaded and explain a missing viewer ([#767](https://github.com/k2b-dev/cloud/issues/767)) ([938dbb1](https://github.com/k2b-dev/cloud/commit/938dbb14c1979e6349feeb3c0fe1f67f56979fd8))
* **ui:** make a renewed VideoPlayer address continue where it stopped in WebKit ([#768](https://github.com/k2b-dev/cloud/issues/768)) ([be7b95c](https://github.com/k2b-dev/cloud/commit/be7b95ce52dd64600700207af4f37d706e5b2a37))

## [0.18.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.17.0...npm-ui-v0.18.0) (2026-10-08)


### Features

* **ai:** calm, clear Assistant surfaces ([#719](https://github.com/k2b-dev/cloud/issues/719)) ([400da10](https://github.com/k2b-dev/cloud/commit/400da1004a259e12135050f249f565d45fe4de9b))
* **ai:** keep failed turns visible with a clear next step ([#712](https://github.com/k2b-dev/cloud/issues/712)) ([2edd0da](https://github.com/k2b-dev/cloud/commit/2edd0da4d48a98ade02a23a4604f4c81a1abdce6))
* **filesv2:** play videos in Files and attach them in Spaces ([#714](https://github.com/k2b-dev/cloud/issues/714)) ([6cd619d](https://github.com/k2b-dev/cloud/commit/6cd619dd4fa1a17a1b3d6e8ad7d12024f38cb610))
* **notebooks:** let writers order notes by hand ([#731](https://github.com/k2b-dev/cloud/issues/731)) ([0835dee](https://github.com/k2b-dev/cloud/commit/0835dee1ebedd72323089d1156abf62b98245f5e))
* **notebooks:** list the homepage note in the tree with a home icon ([#726](https://github.com/k2b-dev/cloud/issues/726)) ([304d103](https://github.com/k2b-dev/cloud/commit/304d1031d681735c88286bc8e95f0623397ec86a))
* **ui:** calm reference pills and quiet links in every Markdown view ([#733](https://github.com/k2b-dev/cloud/issues/733)) ([4b00e92](https://github.com/k2b-dev/cloud/commit/4b00e92e52a9a54e28b4020732e96fe830d46be9))
* **ui:** drop files anywhere on the page, not into a thin strip ([#718](https://github.com/k2b-dev/cloud/issues/718)) ([732e64a](https://github.com/k2b-dev/cloud/commit/732e64a49cacf2fcd2608200a18da6815cba2a75))


### Bug Fixes

* **ui:** give table lines and hover highlights one consistent width ([#722](https://github.com/k2b-dev/cloud/issues/722)) ([e9bd63e](https://github.com/k2b-dev/cloud/commit/e9bd63e84a6208cdca8e2f0b947a720823da142e))
* **ui:** make the VideoPlayer playback tests reach the end reliably in WebKit ([#724](https://github.com/k2b-dev/cloud/issues/724)) ([be41bb8](https://github.com/k2b-dev/cloud/commit/be41bb81d87af0e29e9199cbd0f942897ee35021))

## [0.17.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.16.0...npm-ui-v0.17.0) (2026-10-07)


### Features

* **mail:** show mailbox details to everyone who can read it ([#703](https://github.com/k2b-dev/cloud/issues/703)) ([2b5b306](https://github.com/k2b-dev/cloud/commit/2b5b306c1eb913cdeec589bf8eaab665220ce110))

## [0.16.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.15.0...npm-ui-v0.16.0) (2026-10-07)


### ⚠ BREAKING CHANGES

* **ai:** fold finished work into one summary line ([#692](https://github.com/k2b-dev/cloud/issues/692))

### Features

* **ai:** fold finished work into one summary line ([#692](https://github.com/k2b-dev/cloud/issues/692)) ([b4cd708](https://github.com/k2b-dev/cloud/commit/b4cd708d85581db60c51ebd7a863ea77c32cefca))
* **ui:** add a classless base stylesheet for HTML apps ([#695](https://github.com/k2b-dev/cloud/issues/695)) ([8a83654](https://github.com/k2b-dev/cloud/commit/8a83654754e200e85f624ffb104a756b21b36bcd))


### Bug Fixes

* **ai:** show capabilities and approvals in the reader's language ([#682](https://github.com/k2b-dev/cloud/issues/682)) ([2c70089](https://github.com/k2b-dev/cloud/commit/2c700894d34f4b0ef5608931433f41a749dc9a10))

## [0.15.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.14.0...npm-ui-v0.15.0) (2026-10-06)


### Features

* **browser:** attach files from Cloud apps through one source chooser ([#672](https://github.com/k2b-dev/cloud/issues/672)) ([be21047](https://github.com/k2b-dev/cloud/commit/be21047cabbe011445242a62636fac25fcb3b33f))
* **ui:** add a virtualized message list that keeps the reading position ([#668](https://github.com/k2b-dev/cloud/issues/668)) ([67b39a4](https://github.com/k2b-dev/cloud/commit/67b39a4b85f8f218984b71ba328e1da8ca499666))
* **ui:** add message rows for conversations with many people ([#676](https://github.com/k2b-dev/cloud/issues/676)) ([0598121](https://github.com/k2b-dev/cloud/commit/059812142bfb38e60ac10aa981cf69a0b949304b))
* **ui:** keep the QR camera running and say why it cannot start ([#675](https://github.com/k2b-dev/cloud/issues/675)) ([8861ae7](https://github.com/k2b-dev/cloud/commit/8861ae7a562b70898b05fead34f530630fbd78b2))
* **ui:** send Samsung Internet to Chrome to install apps on Android ([#674](https://github.com/k2b-dev/cloud/issues/674)) ([c23e072](https://github.com/k2b-dev/cloud/commit/c23e07260d64160845c01b5d5a7f79586d083dc2))
* **ui:** show quotes, reactions, threads and rich content in message rows ([#680](https://github.com/k2b-dev/cloud/issues/680)) ([626a12c](https://github.com/k2b-dev/cloud/commit/626a12c6ff9abce21707fa305a6735e752678ccf))


### Bug Fixes

* **ui:** keep VirtualFeed's place through flings, resizes and keyboard scrolling ([#678](https://github.com/k2b-dev/cloud/issues/678)) ([147a2e0](https://github.com/k2b-dev/cloud/commit/147a2e011c95e859fe883de5cf6bf53449e612cf))

## [0.14.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.13.0...npm-ui-v0.14.0) (2026-10-06)


### Features

* **pwa:** switch app tabs at the first touch ([#640](https://github.com/k2b-dev/cloud/issues/640)) ([74cad11](https://github.com/k2b-dev/cloud/commit/74cad11ad1accdc9267c90e5fdc7c7695547f802))
* **ui:** render info blocks in every Markdown view ([#655](https://github.com/k2b-dev/cloud/issues/655)) ([d1382ed](https://github.com/k2b-dev/cloud/commit/d1382ed0d25ad8ef149e484dbcb401429b6f09fd))


### Bug Fixes

* **ui:** keep focus that moved before a dialog's first frame ([#665](https://github.com/k2b-dev/cloud/issues/665)) ([2573f5c](https://github.com/k2b-dev/cloud/commit/2573f5cec1019a2e146c458f4dfc85a64b96443a))

## [0.13.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.12.0...npm-ui-v0.13.0) (2026-10-05)


### Features

* **core:** flatten the account pages ([#572](https://github.com/k2b-dev/cloud/issues/572)) ([deaf537](https://github.com/k2b-dev/cloud/commit/deaf537c25414d89785ef24407b839d880c49252))
* **notebooks:** preview attached files instead of only downloading them ([#574](https://github.com/k2b-dev/cloud/issues/574)) ([8c443eb](https://github.com/k2b-dev/cloud/commit/8c443eb73cde98ff26c98035d0ab15d7fc9f80c1))
* **pwa:** add the installable mobile app ([#605](https://github.com/k2b-dev/cloud/issues/605)) ([27e42cc](https://github.com/k2b-dev/cloud/commit/27e42cc1eccaf4b1943645fcb7cf34855507bc22))
* **pwa:** calm app shell without lines and warn when the install page is not open in Safari ([#626](https://github.com/k2b-dev/cloud/issues/626)) ([4a64cc8](https://github.com/k2b-dev/cloud/commit/4a64cc874e7e10e180b5b90d0ccf58fc24af6abd))
* **ui:** announce action outcomes to screen readers in every app ([#616](https://github.com/k2b-dev/cloud/issues/616)) ([e19e7ac](https://github.com/k2b-dev/cloud/commit/e19e7ac8b67ab7bfb0c5433a97cce68197f01485))
* **ui:** share phone app building blocks with Cloud Login ([#591](https://github.com/k2b-dev/cloud/issues/591)) ([394af22](https://github.com/k2b-dev/cloud/commit/394af22d4053b7418481ee25beda9288b88d038b))


### Bug Fixes

* announce quiet confirmations in Spaces, confirm hidden completions with Undo, and keep create and edit dialogs open until saved ([#585](https://github.com/k2b-dev/cloud/issues/585)) ([0a40a67](https://github.com/k2b-dev/cloud/commit/0a40a675282a976597c0a6f5d406cecb3e5d45aa))
* give every detail panel section the same flat frame, comments included ([#592](https://github.com/k2b-dev/cloud/issues/592)) ([42e81a6](https://github.com/k2b-dev/cloud/commit/42e81a6a6d9ff36d01fda71b73ac23b5a423795c))
* **pwa:** open app pages on the first tap and check off tasks instantly ([#622](https://github.com/k2b-dev/cloud/issues/622)) ([0c063eb](https://github.com/k2b-dev/cloud/commit/0c063ebcd856cfd4991a2830d0fc940bd4cdf9ec))
* **ui:** finish the flat-frame sweep in dialogs and keep Mail's detail layout ([#595](https://github.com/k2b-dev/cloud/issues/595)) ([ff405ea](https://github.com/k2b-dev/cloud/commit/ff405eacda76c76b3e81182568b0f6494f6a2a02))
* **ui:** keep icons the same width while the icon font loads ([#581](https://github.com/k2b-dev/cloud/issues/581)) ([cb58bbc](https://github.com/k2b-dev/cloud/commit/cb58bbc157f8f838c442d4c06036701358ff27f5))

## [0.12.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.11.0...npm-ui-v0.12.0) (2026-10-03)


### Features

* **files:** open previews with the document title and no second frame ([#563](https://github.com/k2b-dev/cloud/issues/563)) ([79864a1](https://github.com/k2b-dev/cloud/commit/79864a1d21e4e11db9ae22545ed09651588c9e5e))
* **files:** show every upload in one calm list with the total progress ([#533](https://github.com/k2b-dev/cloud/issues/533)) ([5100c3e](https://github.com/k2b-dev/cloud/commit/5100c3eb32c1d7fa98f13ef781aa1413c771ff4f))
* **notebooks:** let admins reserve deleting notes for themselves ([#552](https://github.com/k2b-dev/cloud/issues/552)) ([53c89c1](https://github.com/k2b-dev/cloud/commit/53c89c153079fb43b99b382916b8897558619fe2))
* **spaces:** show blockers, properties and who is working at a glance ([#551](https://github.com/k2b-dev/cloud/issues/551)) ([7348cf8](https://github.com/k2b-dev/cloud/commit/7348cf8d8088e16f5a5d20d56c2b2fb7635110b6))
* **ui:** calmer Markdown tables, quotes and code ([#561](https://github.com/k2b-dev/cloud/issues/561)) ([666ebae](https://github.com/k2b-dev/cloud/commit/666ebae2669bcc2054ed964dab64231464ab54e5))
* **ui:** give every surface a single frame ([#541](https://github.com/k2b-dev/cloud/issues/541)) ([9d613ed](https://github.com/k2b-dev/cloud/commit/9d613edf6afd047fb0f56c95bf0e02d7ae691f59))
* **ui:** group dialog sections without frames ([#558](https://github.com/k2b-dev/cloud/issues/558)) ([e6ec679](https://github.com/k2b-dev/cloud/commit/e6ec67959355bbca8c296b1cd64d76714dc9a402))
* **ui:** show toasts as one calm line ([#536](https://github.com/k2b-dev/cloud/issues/536)) ([8b3b358](https://github.com/k2b-dev/cloud/commit/8b3b358ee3c627e5b58cd037d7cee3bbb8c5f692))


### Bug Fixes

* **ui:** keep dialog headers in view and apply the code and table styles meant for previews ([#532](https://github.com/k2b-dev/cloud/issues/532)) ([cc93131](https://github.com/k2b-dev/cloud/commit/cc931312f21e7b11d05528c1a418c8072bd0c35a))
* **ui:** keep toasts timing out after a held control leaves the page ([#555](https://github.com/k2b-dev/cloud/issues/555)) ([e191790](https://github.com/k2b-dev/cloud/commit/e191790f56a3c5a67313d5df19e70f8bc4c4c099))

## [0.11.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.10.0...npm-ui-v0.11.0) (2026-10-01)


### Features

* **mail:** show a quick look card when hovering a conversation ([#517](https://github.com/k2b-dev/cloud/issues/517)) ([a8402c8](https://github.com/k2b-dev/cloud/commit/a8402c8ceac8d54960f13d9d1145542eee3e0a46))
* **notebooks:** hide the navigation completely for focused writing ([#520](https://github.com/k2b-dev/cloud/issues/520)) ([e78fd79](https://github.com/k2b-dev/cloud/commit/e78fd797e6d7e5a190fa3906bf4796a7308260a5))

## [0.10.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.9.1...npm-ui-v0.10.0) (2026-10-01)


### ⚠ BREAKING CHANGES

* **assistant:** the exported browser-safe type `AiChatQuotaSnapshot` and `GET /api/ai/quotas` (and `getAiChatQuotas()`) no longer carry money: `unit`, `limit`, `used`, `input`, `output`, and `estimated` are gone. Each balance is now `{ scope, unlimited, usedPercent, resetsAt }`. `usedPercent` is a whole number from 0 to 100, reaches 100 only when the allowance is used up, and is `null` when the allowance is unlimited or cannot be measured. Administrators still configure allowances in money in the admin settings, and the administrator endpoints keep amounts.

### Features

* **assistant:** show chat usage as a quiet ring without money ([#486](https://github.com/k2b-dev/cloud/issues/486)) ([27f6b77](https://github.com/k2b-dev/cloud/commit/27f6b7721c44d5328387c5cdfa99b1473f22a84a))
* **ui:** add a hover preview card that opens beside its anchor ([#516](https://github.com/k2b-dev/cloud/issues/516)) ([3a05dd3](https://github.com/k2b-dev/cloud/commit/3a05dd3ec8528766bcee25cd8f49f553b19b540a))
* **ui:** keep focus rings visible inside clipping containers ([#484](https://github.com/k2b-dev/cloud/issues/484)) ([b5051f9](https://github.com/k2b-dev/cloud/commit/b5051f99cd6238c12cd7f99aac1e25803a488b8a))


### Bug Fixes

* **ui:** give icon-only controls a tooltip with their label ([#497](https://github.com/k2b-dev/cloud/issues/497)) ([f3119bc](https://github.com/k2b-dev/cloud/commit/f3119bc687158c0209699273e77798ab08b53664))
* **ui:** keep a just-opened context menu open ([#512](https://github.com/k2b-dev/cloud/issues/512)) ([591c840](https://github.com/k2b-dev/cloud/commit/591c8409414a9a14df0fd224d4fb28db97a3086e))
* **ui:** keep field errors red inside dialog sections ([#501](https://github.com/k2b-dev/cloud/issues/501)) ([6ee0b0a](https://github.com/k2b-dev/cloud/commit/6ee0b0a8d6494797b375e397bc2069fed82bf2ec))
* **ui:** keep multi-line fields with a description inside form dialogs ([#508](https://github.com/k2b-dev/cloud/issues/508)) ([ef6738f](https://github.com/k2b-dev/cloud/commit/ef6738f4e1678bb5cee9a3b8022797c3f1c129e6))
* **ui:** keep the tab list from scrolling vertically ([#500](https://github.com/k2b-dev/cloud/issues/500)) ([fac3137](https://github.com/k2b-dev/cloud/commit/fac3137141f37871555de2381ec4349f1708f0cf))
* **ui:** return focus without a ring when a pointer opened the overlay ([#496](https://github.com/k2b-dev/cloud/issues/496)) ([5be160b](https://github.com/k2b-dev/cloud/commit/5be160bbc2e62078b0da6bb6ac181d2677c1c7bc))
* **ui:** reveal the sidebar preview button without shrinking the item label ([#511](https://github.com/k2b-dev/cloud/issues/511)) ([8f0ffa5](https://github.com/k2b-dev/cloud/commit/8f0ffa5a6463705d13bf9328e9f9545426ee4f08))
* **ui:** show the loading placeholder while a PDF preview loads ([#506](https://github.com/k2b-dev/cloud/issues/506)) ([b94acfd](https://github.com/k2b-dev/cloud/commit/b94acfdbab3b16bf78c9a2be23484996bd55bd05))
* **ui:** size menus to their content so every label is readable ([#503](https://github.com/k2b-dev/cloud/issues/503)) ([2f38dae](https://github.com/k2b-dev/cloud/commit/2f38daed413d962715fe754be8cf8ebd92709b30))

## [0.9.1](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.9.0...npm-ui-v0.9.1) (2026-09-30)


### Bug Fixes

* **deps:** move to @k2b/stdlib 0.27.0 and show dates in each locale's order ([#472](https://github.com/k2b-dev/cloud/issues/472)) ([163ace1](https://github.com/k2b-dev/cloud/commit/163ace136dd89d587a700d579df9a42502d71f60))
* **deps:** move to marked 18 ([#474](https://github.com/k2b-dev/cloud/issues/474)) ([5dd1d3a](https://github.com/k2b-dev/cloud/commit/5dd1d3aca52b03744fc0059fc5619a32e9972143)), closes [#463](https://github.com/k2b-dev/cloud/issues/463)
* **ui:** keep iPhones from zooming when a text field takes focus ([#477](https://github.com/k2b-dev/cloud/issues/477)) ([8b480ec](https://github.com/k2b-dev/cloud/commit/8b480ec6e27b51e4cf3c445cee2e23509f57d197))
* **ui:** keep the CheckboxCard input inside its card when lists scroll ([#445](https://github.com/k2b-dev/cloud/issues/445)) ([e466802](https://github.com/k2b-dev/cloud/commit/e466802ee642192ab5035f53c78c54b5d0f1c2ac)), closes [#404](https://github.com/k2b-dev/cloud/issues/404)
* **ui:** make dropdown and menu items finger-sized on phones ([#448](https://github.com/k2b-dev/cloud/issues/448)) ([8c843b3](https://github.com/k2b-dev/cloud/commit/8c843b31c93bf5a92c32177233fe973e9cfe77c7))
* **ui:** scroll the settings panel, not the dialog frame, when a hidden control takes focus ([#473](https://github.com/k2b-dev/cloud/issues/473)) ([849f439](https://github.com/k2b-dev/cloud/commit/849f439b2a11ee988e43eeb2668e83ffa9ef8a70))

## [0.9.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.8.0...npm-ui-v0.9.0) (2026-09-29)


### Features

* **files:** open a previewed PDF in a new tab at a stable address ([#415](https://github.com/k2b-dev/cloud/issues/415)) ([6cdb6c9](https://github.com/k2b-dev/cloud/commit/6cdb6c9351a04300f8983c25d77a5827341f0d11))


### Bug Fixes

* **cloud:** keep Tailwind utilities above the property fallback layer in older browsers ([#426](https://github.com/k2b-dev/cloud/issues/426)) ([6729676](https://github.com/k2b-dev/cloud/commit/672967631f061eaee49ca8f87379801568ece666))
* **files:** download or open a previewed PDF in a new tab ([#392](https://github.com/k2b-dev/cloud/issues/392)) ([ce978d1](https://github.com/k2b-dev/cloud/commit/ce978d1de3b2b60cc414a30308bc344577c52617))
* **files:** offer PDF actions only for PDFs and show loading instead of an error before the preview starts ([#434](https://github.com/k2b-dev/cloud/issues/434)) ([08e5c47](https://github.com/k2b-dev/cloud/commit/08e5c478bda33335f324d6f9033a1ba86a1d960f))
* **notebooks:** keep phone menu folds and settings categories usable on narrow screens ([#416](https://github.com/k2b-dev/cloud/issues/416)) ([4bedff0](https://github.com/k2b-dev/cloud/commit/4bedff059361d3f711e60d94a4f4fad5ef85da29))
* **ui:** give toast actions and close buttons finger-sized touch targets ([#435](https://github.com/k2b-dev/cloud/issues/435)) ([31174a7](https://github.com/k2b-dev/cloud/commit/31174a75b6b640366f5672ec19dde457ab353ae6))
* **ui:** keep phone header and settings close touch targets finger-sized without overlap ([#424](https://github.com/k2b-dev/cloud/issues/424)) ([9024d79](https://github.com/k2b-dev/cloud/commit/9024d7948687182472381dd1063301a975ae02a3))
* **ui:** keep phone tap areas clear of neighbouring controls and give the header Home link a finger-sized target ([#433](https://github.com/k2b-dev/cloud/issues/433)) ([b0be346](https://github.com/k2b-dev/cloud/commit/b0be34624d7840f0f4e87a4691958b9a47b899d5))
* **ui:** make compact controls, toasts and the detail panel work on phones ([#419](https://github.com/k2b-dev/cloud/issues/419)) ([fa92fd0](https://github.com/k2b-dev/cloud/commit/fa92fd081d435764f5247d2675ded32d84b20993))
* **ui:** make detail panel action rows finger-sized on phones ([#437](https://github.com/k2b-dev/cloud/issues/437)) ([9f68b99](https://github.com/k2b-dev/cloud/commit/9f68b99b0c6007547a66be4d2df99f3774df7219))
* **ui:** show built-in confirmation, toast and form messages in the reader's language ([#425](https://github.com/k2b-dev/cloud/issues/425)) ([8545490](https://github.com/k2b-dev/cloud/commit/8545490d8868491722bf299fe808336e0f0878d6))
* **venue:** polish schedule, feedback, monitor and public page details on desktop and phones ([#428](https://github.com/k2b-dev/cloud/issues/428)) ([72c9452](https://github.com/k2b-dev/cloud/commit/72c945262ab3effc4a1b50a0d2dbe0a702cb0629))

## [0.8.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.7.0...npm-ui-v0.8.0) (2026-09-28)


### Features

* **ui:** add an inline Placeholder for empty lists and use it in empty notebooks ([#365](https://github.com/k2b-dev/cloud/issues/365)) ([792c256](https://github.com/k2b-dev/cloud/commit/792c256f2798d9ac3efbe237bffbf24331617ed1)), closes [#359](https://github.com/k2b-dev/cloud/issues/359)


### Bug Fixes

* **ui:** load more table rows when the page scrolls ([#377](https://github.com/k2b-dev/cloud/issues/377)) ([a9d4e6d](https://github.com/k2b-dev/cloud/commit/a9d4e6dfca2971fb154ca5470ddde25c5dbdc0f6))
* **ui:** show how many selections a narrow multi-select hides ([#357](https://github.com/k2b-dev/cloud/issues/357)) ([38c1b2c](https://github.com/k2b-dev/cloud/commit/38c1b2cc7e2102e3de553dfd588bf5187cc45638))

## [0.7.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.6.3...npm-ui-v0.7.0) (2026-09-27)


### Features

* **assistant:** delete chat files from the Files list ([#347](https://github.com/k2b-dev/cloud/issues/347)) ([5246601](https://github.com/k2b-dev/cloud/commit/52466014b27cc5405041ecfe4a8c01fe9709483a))
* **spaces:** group the item detail panel by planning, content, work, and context ([#325](https://github.com/k2b-dev/cloud/issues/325)) ([38436fa](https://github.com/k2b-dev/cloud/commit/38436fac87380971530c6b7b1471f299da6667ea)), closes [#322](https://github.com/k2b-dev/cloud/issues/322)


### Bug Fixes

* **ui:** keep sidebar row menus open while the pointer moves into them ([#338](https://github.com/k2b-dev/cloud/issues/338)) ([fdae52d](https://github.com/k2b-dev/cloud/commit/fdae52de7bbedbb5fbfed050d37cc7ffdd6398f7))
* **ui:** preview PDFs from loaded bytes when no inline URL exists ([#341](https://github.com/k2b-dev/cloud/issues/341)) ([1f15850](https://github.com/k2b-dev/cloud/commit/1f158501cb1d84dacc81db58abf6a92d2a0590f7))
* **ui:** reveal a nav tree row's actions only for that row ([#343](https://github.com/k2b-dev/cloud/issues/343)) ([f039ab2](https://github.com/k2b-dev/cloud/commit/f039ab2ba1e99226d2746c86582cc8c3b415c5e5))

## [0.6.3](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.6.2...npm-ui-v0.6.3) (2026-09-26)


### Bug Fixes

* **core:** polish account pages and settings source labels ([#259](https://github.com/k2b-dev/cloud/issues/259)) ([c73dbf8](https://github.com/k2b-dev/cloud/commit/c73dbf80b3bd345b8aa5036ef0f5d99f3fc51d5a))

## [0.6.2](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.6.1...npm-ui-v0.6.2) (2026-09-26)


### Bug Fixes

* **ui:** open bottom sheets without a focus ring and extend the footer into the safe area ([#243](https://github.com/k2b-dev/cloud/issues/243)) ([fa82d9b](https://github.com/k2b-dev/cloud/commit/fa82d9bb2df4f310287df67f60f8048e3bc8d804))

## [0.6.1](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.6.0...npm-ui-v0.6.1) (2026-09-25)


### Bug Fixes

* **ui:** localize default toast titles ([#239](https://github.com/k2b-dev/cloud/issues/239)) ([9bcf6e9](https://github.com/k2b-dev/cloud/commit/9bcf6e90b02f7da8d7a123977cb3f45a2079befe))

## [0.6.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.5.1...npm-ui-v0.6.0) (2026-09-24)


### Features

* **notebooks:** zoom, pan, and open Mermaid diagrams fullscreen ([#194](https://github.com/k2b-dev/cloud/issues/194)) ([b88ac25](https://github.com/k2b-dev/cloud/commit/b88ac253479f3ba01676383fe06107cd31813614))


### Bug Fixes

* **ui:** align entity search results left with the action on the right ([#192](https://github.com/k2b-dev/cloud/issues/192)) ([8f34e22](https://github.com/k2b-dev/cloud/commit/8f34e22db573839de5831992d8f9a5d6e00a9ed1))
* **ui:** keep a custom TextInput icon while the field is focused ([#199](https://github.com/k2b-dev/cloud/issues/199)) ([07f0a5b](https://github.com/k2b-dev/cloud/commit/07f0a5b08bfef32777a2cac2cd53a5b5d84b08db))
* **ui:** keep the TextInput focus ring visible over browser autofill ([#188](https://github.com/k2b-dev/cloud/issues/188)) ([714e658](https://github.com/k2b-dev/cloud/commit/714e6585b7bb5913afcebaa6605ac1875ff34bf5))
* **ui:** spin the pull-to-refresh indicator and calm the Mail search summary link ([#217](https://github.com/k2b-dev/cloud/issues/217)) ([ac77eb7](https://github.com/k2b-dev/cloud/commit/ac77eb7e98855eb3e146a8b4afcfabd4a03afbe8))

## [0.5.1](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.5.0...npm-ui-v0.5.1) (2026-09-23)


### Bug Fixes

* **mail:** show one aligned needs-action count per mailbox ([#176](https://github.com/k2b-dev/cloud/issues/176)) ([4239477](https://github.com/k2b-dev/cloud/commit/4239477c3f44ad5e21f1ed282df511b46d8d8e79)), closes [#175](https://github.com/k2b-dev/cloud/issues/175)

## [0.5.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.4.2...npm-ui-v0.5.0) (2026-09-22)


### Features

* align Weather, Pulse, Venue, and Capabilities overviews as cards ([#130](https://github.com/k2b-dev/cloud/issues/130)) ([ce747fa](https://github.com/k2b-dev/cloud/commit/ce747fa0137ee0edc30cbdea6878d9f66edd4056))
* **mail:** pull to refresh the conversation list ([#109](https://github.com/k2b-dev/cloud/issues/109)) ([ad3a5f4](https://github.com/k2b-dev/cloud/commit/ad3a5f4a6166138e4a27622578f5eeb3d625d5d1))
* **overview:** sidebar-first Mail and Notebooks overviews ([#125](https://github.com/k2b-dev/cloud/issues/125)) ([311972c](https://github.com/k2b-dev/cloud/commit/311972c0b8f642983422273891e79cdd1e6eb9fd))
* **tools:** calm card overview with the shared page header ([#128](https://github.com/k2b-dev/cloud/issues/128)) ([d0234db](https://github.com/k2b-dev/cloud/commit/d0234dbc52fc4d62895bceeff6e99afea9be72b7))

## [0.4.2](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.4.1...npm-ui-v0.4.2) (2026-09-22)


### Bug Fixes

* **ui:** align paired field controls regardless of description length ([#110](https://github.com/k2b-dev/cloud/issues/110)) ([6ddad3e](https://github.com/k2b-dev/cloud/commit/6ddad3ed5267353c72267880a2f2eb05657acd7b)), closes [#92](https://github.com/k2b-dev/cloud/issues/92)
* **ui:** show dialog and sheet focus rings only for keyboard focus ([#103](https://github.com/k2b-dev/cloud/issues/103)) ([98a8ae7](https://github.com/k2b-dev/cloud/commit/98a8ae74a9c52db080d0fd8049ddb4b07ad6e1c7)), closes [#102](https://github.com/k2b-dev/cloud/issues/102)

## [0.4.1](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.4.0...npm-ui-v0.4.1) (2026-09-22)


### Bug Fixes

* **core:** allow decimal AI model prices ([#75](https://github.com/k2b-dev/cloud/issues/75)) ([603ab9e](https://github.com/k2b-dev/cloud/commit/603ab9e278a6ca6660e888138a5421db98f5ad75)), closes [#72](https://github.com/k2b-dev/cloud/issues/72)
* **ui:** keep check and switch inputs inside their label ([#71](https://github.com/k2b-dev/cloud/issues/71)) ([3a451c0](https://github.com/k2b-dev/cloud/commit/3a451c04da7741f3ba49c3e63ae69d4fb9015cb2)), closes [#63](https://github.com/k2b-dev/cloud/issues/63)
* **ui:** keep the workspace sidebar scroll position across navigations ([#81](https://github.com/k2b-dev/cloud/issues/81)) ([fe52d9d](https://github.com/k2b-dev/cloud/commit/fe52d9dedb6555b40a009e44ebbc57faf228176e)), closes [#78](https://github.com/k2b-dev/cloud/issues/78)

## [0.4.0](https://github.com/k2b-dev/cloud/compare/npm-ui-v0.3.0...npm-ui-v0.4.0) (2026-09-21)


### Features

* adopt a release train with gated CI and one configuration model ([7fa46ac](https://github.com/k2b-dev/cloud/commit/7fa46ac88f7af9fe5c58152beae2bda5180fcd55))
