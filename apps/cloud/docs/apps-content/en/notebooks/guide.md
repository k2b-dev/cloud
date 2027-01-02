---
title: Write and share notes
navTitle: User guide
section: Work
order: 121
description: Create a note, share a notebook, read in Book, and recover from common editing problems.
tags: [notebooks, guide, markdown, collaboration]
updated: 2027-01-02
---

# Write and share notes

Write a page, then open it in Book to see what readers will see.
You need a signed-in account to create a notebook and **Edit** access to change
an existing one. Creating a notebook makes you its manager.

## Create your first note

1. On the Notebooks overview, choose **Blank notebook**, enter **Team handbook**
   under **Name**, and choose **Create**. In an open notebook, **New notebook**
   starts the same blank-notebook dialog.
2. In the new notebook, choose **New note**. **New note from template** next
   to it lists the templates.
3. Replace its first heading with `# First meeting` and add a sentence below it.
   The note's title in navigation becomes **First meeting**. Text saves automatically.
4. Wait for pending changes to finish. Choose the book (**Read as book**) in the
   bar at the bottom of the page.
5. Your heading and sentence now appear as a reading page. Reload to confirm
   the saved page is still there. Choose **Back to note** to return to writing.

Choosing a template on the welcome page adds it to the address. Reload to reopen the form with that template, or use Back to return to the cards.

## Share a notebook

Open **Settings → Sharing → Access** and edit the access entries. Save the
access changes before asking someone to open the notebook.

| Access | What it permits |
| --- | --- |
| **View** (`read`) | Read notes and attachments in Book |
| **Edit** (`write`) | Also edit notes, arrange the tree, use templates, and contribute to discussions |
| **Manage** (`admin`) | Also manage access, API keys, notebook defaults, and deletion |

All notes in one notebook share these rights. A note link grants no access.
Give another account Manage before removing the last manager; otherwise the
change fails with `LAST_MANAGER`. For credentials, see
[share with an integration or agent](/en/apps/notebooks/automation#share-a-notebook-with-an-integration-or-agent).

## Use Notebooks

The overview shows recently edited notes and activity from notebooks you can
read. Pin notebooks to keep them first. Use the notebook name in navigation or
the phone menu to switch notebooks.

Arrange the page tree by dragging, with **Move up** / **Move down** in a note's
menu, or with **Alt+ArrowUp/ArrowDown**. That order applies to everyone in the
sidebar, Book, and export. Use the folder menu to sort a level alphabetically
again. The sidebar loads one level at a time. Use the controls at the top
and bottom of a long branch to see earlier or later notes.

### Find a note or an attachment

Open **All notes** to search titles and note text or filter by tag and
favorite status. Select a column heading to sort, then select it again to
reverse the order. The sort menu also works on a narrow screen. The address
keeps your search, filters, order, and page. **Favorites** shows only your
starred notes. The sidebar keeps its own search and filter. Changing one
leaves the other as it is, also after a reload.

Scroll to load another 50 notes. If a request fails, choose **Retry** below
the last row. Open a note and use Back to return to your place in the list.

Editors and managers can open **Attachments** and filter by images, PDFs,
or spreadsheets. Search by file name or by the title of a note that uses
the file. Select a file to preview it. The link underneath opens the most
recently changed matching note. Use the file menu to download, save, copy
as Markdown, or delete an attachment.

Switching between the two lists keeps your place in the unfiltered sidebar.
If you searched in the sidebar, the switch clears that search. If loading
the other list fails, the current list stays open and you can retry.

### Name new notes

In **Settings → Notebook → General**, editors can change the name, icon,
description, home page, and default note title. Check the title preview as
you edit. For example, `{{ notebook.name }} · {{ date }}` gives a new empty
note a heading such as *Workshop · 2026-03-16*. The preview uses a top-level
note. Expand **Variables** for the meaning of each value. When creating a
subnote, `parent.title` is the title directly above it and `parent.path`
includes all the titles leading to that parent. Existing notes keep their
titles when you edit the template.

### Reuse a note as a template

Choose **Save as template…** in a note's menu. Everyone with Edit access to that
notebook can use, rename, and delete its templates under **Settings → Notebook
→ Templates**. A notebook has up to 100 own templates, alongside built-in ones.
`{{date}}` and `{{author}}` fill in when the new note is made. Later template
changes leave existing notes as they are.

## Choose a reading or writing view

Choose **Edit** to work on a page with other writers or **Book** to read it.
People with View access always use Book. Managers can choose **Write** or
**Book** as the default under **Settings → Notebook → View & behavior**.
A view in the URL takes precedence.

The bar at the bottom of the page switches between them. While you write,
**Edit** is pressed. Press it again, or choose the book next to it, to read
the page in Book. There, **Back to note** returns you to writing.

A locked page or a link to a comment can open the editor with the text
protected. You can read the page and its comments there.

Book search, tags, query pagination, Back, and Forward keep your reading route.
Book shows what others write as soon as Notebooks has saved it, usually about
ten seconds later. The text you are reading stays where it is, in Book and
while you write. Without JavaScript, ordinary links still work and queries show
their first page.

At the end of a page in Book, the forward link opens its first subpage or the
next page in the reading order. The back link follows the same order in
reverse, including the last subpage of the chapter before.

A note opens with its whole first screen: lists, tables, callouts, images,
queries and links look as they do in the editor. You can read, scroll, select
text and follow links while the editor still loads. If you press a task, a
button or a comment before the editor is ready, Notebooks does it as soon as you can write,
also when you have scrolled on by then, and the note stays where you read. If
someone changed that line in the meantime, a message asks you to press again.
If you leave the note before that, Notebooks or your browser asks first.

When you go to another note, the open one stays until the next is complete. If
that takes longer than a second, the link you pressed slowly fades in and out.
You can go on reading until then. If you write in the open note meanwhile, also
in a comment, a reply or another field, it stays open. If you have words in such
a field and open another note, Notebooks asks first. Back, Forward and a reload
return to the place where you were reading, also when the address names a
heading. If the next note cannot load, a message offers **Retry**, and the open
note stays as it is.

If the editor cannot load, the note stays readable. Choose **Retry** above the
text to load the editor again.

### Use the bar

The bar at the bottom of the note holds the writing tools, **Edit**, the way to
the book, the people who are here and **⋯**. It keeps its width when you move
through the text.

Open **⋯** for everything you can do with the whole note:

| Entry | What it does |
| --- | --- |
| **Add favorite**, **Copy link** | Keep the note in your favorites, or copy its address. |
| **Edit with AI** | Opens the Assistant with this note. |
| **Version history** | Shows the saved versions. |
| **Show in the network of notes** | Opens **Links** with this note in the middle. |
| **Copy as text**, **Copy Cloud ID** | Copy the note's Markdown, or the ID that commands and other apps use. |
| **Export**, **Print** | Download the note as Markdown or PDF, or print it. |
| **Duplicate**, **Save as template** | Use the note again in this notebook. |
| **Formatted**, **Markdown** | Choose how the editor shows the text. |
| **Delete** | Deletes the note after a question. |

You see only what you may do. If you can only read the notebook, **⋯** has no
entry that changes the note, and no **Version history**. On a locked note, and
on one that you can only read, the bar says so with **Locked** or **Read only**.

When other people have the note open, the bar shows their faces. Choose them to
see who is writing and under which heading. Choose a person who is writing to go
to that place. If the connection that reports this is interrupted, the list says
so, shows who was last seen, and offers **Reconnect**.

If the note itself loses its connection, the bar shows **Offline** with the time
of the last save and **Reconnect**. You can go on writing. Your changes are sent
once the connection is back.

If the note can no longer be saved, for example because your session expired,
your access changed or someone locked the note, the bar says whether your last
changes were saved and when the note was last saved. Choose **Sign in again**
where the bar offers it, or **Copy text** to keep what you wrote.

Lines of text are at most 820 pixels wide, so they stay easy to read on a wide
screen. Covers, tables and charts use the whole width of the note. While
comments stand beside the text, tables and charts end where the text ends.

Hover over a heading or use **Tab** to reveal its arrow. On a touchscreen the
arrow stays visible. Collapsing a section affects only your view.

On a phone, the bar shows **Edit**, the book, the people who are here, the
contents and **⋯**, which also holds the note's symbol, cover and comments. Tap
the text to get the writing tools above the keyboard, and **Done** to close
them.

### See what belongs to the note

The line under the title shows who changed the note last and when, how many
links and files it has, and how many of its tasks are done. A note without
files shows no files, and the same holds for links and tasks. Choose a part to
open its panel. **Esc** closes it.

| Part | What the panel shows |
| --- | --- |
| Last change | The newest saved versions and **All versions** if you can edit the notebook. Below them the activity, who created the note and when, its number of words, its size and the reading time. |
| Links | The notes that link here, each with the words around the link, then the notes this one links to. A very long note that names this one many times without a link can stand there without the words. |
| Files | Each file with its kind and size. Choose a file to preview it. The button next to it shows the file in the note, and its menu downloads it or saves a copy to Files. |
| Tasks | Every task of the note. A task you check here is checked in the text, and the other way around. Undo in the text takes it back. |

The line counts what the note shows as a link, a file or a box to check. A link
in code, in a comment or in a formula is text and does not count, and the other
note does not list it. The same holds for a `note://` address on its own: write
it as `[Name](note://…)`. Links from and to notes you cannot open are not counted
and not listed. Deleted files and files of other notebooks do not count.

A picture in a link counts as a file, and the link counts too. In Book, the
picture is the link. In the text, the signs of the link stand as text above and
below the picture. In a notice and in a table cell, the text shows such a link
and its picture as they are written.

The text and Book show some notes differently, and each counts what it shows:

- A task in a quote or in a notice has a box in Book. In the text it has none.
  The same holds for a task behind a second list mark, as in `- - [ ] Tents`,
  and for the tasks below such a line.
- A task without words has a box in the text and none in Book.
- A formula block in a list or in a quote is a formula in Book. The text shows
  its source, with the links in it.
- A table cell and a notice show the source of a formula, with the links in it.
  Book draws the formula. Two prices are enough for that: in Book, the cell
  `$5 [Price list](note://…) to $7` is a formula without a link. A table in a
  list or in a quote shows its source in the text. There, two prices in one row
  are a formula too, even in different cells.
- In a line, the text draws a formula between `\(` and `\)` only if it holds no
  closing round bracket, and a formula block only if it holds no `$`. Otherwise
  it shows the source, with the links in it. Book draws both.
- If one `$` stands in bold words and the next one behind them, the text draws a
  formula. Book draws none, and shows the links between them.
- A cell to the right of the last column title shows only in the text, with its
  links.
- An address for a word, such as `[plan]: note://…`, works in the whole note. If
  it stands in a notice, Book uses it only in that notice.
- A notice without its closing `:::` shows its source in Book. The text shows
  it as normal text, with its links.
- Leave an empty line above and below tables, notices, formula blocks and
  indented code. Without it, the text and Book can read the lines beside them
  differently.

The note's [properties](#give-notes-properties) stand below that line, and its
tags below them. Choose a tag to see the notes that have
it. If you can write in the note, **+ Tag** adds one at the end of the text, and
suggests the tags of the notebook. To take a tag away, remove it in the text.

A note with three or more headings shows its **Contents** there too, to the
right of the properties and tags, or alone if the note has none.
Choose a heading to go there, or choose **Contents** to close the list. A dot
marks a heading whose text changed since yesterday, a face shows who is writing
there, and a number shows its finished tasks. If the text has a table of
contents of its own, the note shows only that one.

When you scroll past the contents, short lines at the right edge take their
place, one for each heading. Point at them, tap them, or reach them with
**Tab** to see the list. In a window that leaves the note 880 pixels or less,
the first button of the bar opens the contents instead.

A note's title is its first line, if that is a heading of the highest level. In
a note that begins with anything else, the line and the contents stand above the
text. While you write in the first line they keep their place, and move once you
go on to another line.

Book and notes you can only read show the same line and contents. You cannot
check tasks there.

### Give notes properties

A property holds one fact about a note, such as its status, a due date or a
price. It stands as a row below the title, with its name on the left and the
value on the right.

Choose **+ Property**, or **Insert (+) → Property** in a note that has no row
yet. The list offers the properties of the notebook that this note does not
show. Choose one and type its value, or choose **New property**, enter a name
and choose a kind:

| Kind | Examples of what you can enter |
| --- | --- |
| **Text** | One line of any words |
| **Number** | `1234.5` or `1,234.50` |
| **Euro** | `12.50` |
| **Percent** | `12 %` |
| **Date** | `2027-01-15`, `tomorrow` or `+14`, or a day in the calendar |
| **Yes/no** | A box to check |
| **Person** | One or more people whom you can find in Cloud |
| **Tags** | One or more tags of the notebook, or a new one |
| **Link** | One or more notes, or web addresses such as `example.com/plan` |

Notebooks reads and shows numbers and dates in your language. If you use Cloud
in German, `1.234,50` and `15.1.2027` work.

For people, tags and links a list opens with a search field. Choose an entry to
add it, and choose it again to take it away. The list stays open until you press
**Esc** or choose a place outside it. With the keyboard, type to search, move
with the arrow keys and press **Enter**.

To change a value, choose it. **Enter** or a press elsewhere saves it, **Esc**
leaves it as it was. Empty the value to take it away. With the keyboard, use the
arrow keys to go from the title through the rows and on into the text. Start to
type on a row to replace its value.

Names and kinds belong to the notebook, and a name exists once in it. Upper and
lower case make no difference. Everyone with **Edit** access can change them.
Choose the name of a property to do so:

- A new name shows in every note of the notebook at once.
- Before you change the kind, Notebooks tells you how many notes have a value
  that does not fit. Such a value stays as it is, with a warning sign, until
  somebody changes it.
- **Remove from this note** takes the value away here only.
- **Delete property** asks first and names the number of notes with a value. The
  values stay in the text of the notes. They show again if somebody creates a
  property with the same name later.

A note shows the properties that have a value in it. A new property therefore
changes no other note. A notebook can have up to 50 properties.

Book, the PDF and printed notes show the properties with a value. In the
**Markdown** view, and in a note you download as Markdown, they stand at the top
of the text as `status: open`, where `status` is the fixed key that Notebooks
made from the first name. If you copy a note into another notebook, its values
go to the properties with the same name and kind there, and Notebooks creates
the ones that are missing.

#### People, tags and links

- **A person** stands in the note as their account, so the note always shows
  their present name and picture. Two people with the same name show their
  account behind it. If an account is deleted, the value stays and reads
  **Deleted account**. To enter somebody gives them no access and sends them no
  message. The list offers only people whom you can find elsewhere in Cloud.
- **Tags** are the same as tags in the text. The tag list, searches, queries and
  the overview count a note once, wherever its tag stands.
- **A link to a note** shows the title and icon the note has today. If you cannot
  open that note, you see what a link in the text would show. The other note
  lists this one under its links, once, even if the text links it too. A web
  address opens in a new tab.

People who can read a notebook only because it is public do not see the people
in its properties: not in the note, its older versions, the PDF, a copy or a
download. They read a notebook that holds people in Book. Everybody else with
access sees them.

#### Properties that fill themselves

These kinds take their value from the note. You cannot change the value, and it
is not in the text of the note:

| Kind | Shows |
| --- | --- |
| **Created** | When the note was created and by whom |
| **Last changed** | When it was last changed and by whom |
| **Linked from** | The notes that link to this one |
| **Links to** | The notes that this one links to |
| **Files** | The number of its files |
| **Tasks** | How many of its tasks are done, such as 1 of 3 |

Such a property stands in every note of the notebook that has something to show.
The line under the title then leaves that part out. To take the property away,
delete it or change its kind.

### Write and format text

The first button of the bar names the style of the line you are in, for example
**Normal text** or **Heading 2**. Open it for headings, formatting, indentation,
block actions, **Undo** and **Redo**. Use **Insert (+)** for links, files, tags,
lists, tables, code blocks, quotes and callouts. Select text first to use it as
the label of a link. To preview a note link, hover over it or place the caret in
the link and press **F2**. Press **Esc** to close the preview.

To write a tag, type `#` at the start of a word. A list of the notebook's tags
opens at once, and each letter narrows it. Press **Enter** or **Tab** to take a
tag, or **Esc** to close the list. A space or a punctuation mark ends the tag.
`#` and a space at the start of a line still make a heading.

A tag starts with a letter, including letters such as `ä`, `ß`, and `é`. Digits,
`-`, and `_` can follow, and `/` nests tags, as in `#house/garden`. Upper and
lower case make no difference. `#1`, a `#` inside a word or a link, and code are
not tags.

Choose a tag such as `#delivery` to see the notes that have it and that you may
open. If you can edit the note, the same menu offers **Remove tag** for this
one place. **Backspace** right behind a tag also removes all of it. A line with
two or more tags offers **+ Tag**. Choose a suggestion or enter a new name and
press **Enter**. Press **Esc** to cancel. Tags also work in callouts and table
cells. An open cell shows its Markdown.

To write a callout yourself, start a quote with a word in brackets:

```md
> [!recipe] Pancakes
> Mix flour, milk, and eggs.
```

Any word works, and the text behind it is the title. `note`, `info`,
`success`, `warning`, `danger`, `tip`, `important`, and `caution` have their
own icon and color; every other word is gray with a bookmark. A callout that
starts with `:::note` looks the same as before.

Type `/` on a blank line, filter the choices with text and press **Enter**
to insert the highlighted item. **Esc** closes the menu.

Type `:::` for a query, table of contents, or chart. Queries, tables of
contents, charts, maps, data blocks, diagrams, and formulas on lines of
their own appear in place of their source. You can click on them, next to
them, and move past them with the arrow keys without changing the page.
To edit one, choose **Show source** (`</>`) in its corner. To reach that
button with the keyboard, put the caret in the line right above the block and
press **Esc**, then **Tab**. From the line right below the block, press
**Esc**, then **Shift+Tab**. If you can only read the note, click on that line
instead of placing the caret. **Esc** or the same button closes the source
again. The source also opens when a search or an edit takes the caret into the
block, when a selection reaches into it, or when the note has no text on that
side of it.
Invalid settings are marked at their source lines. Previewing a draft does
not save it or change the saved data returned by queries.

**Ctrl/⌘+Shift+1/2/3** toggles heading levels; repeat to restore normal text.
On macOS, use the style menu for H3 because ⌘+Shift+3 takes a screenshot.
**Ctrl/⌘+Shift+H** toggles highlight.

Tab indents lists or moves between table cells. Press **Esc**, then **Tab** to
leave the text for the next button or link, or **Esc**, then **Shift+Tab** to
leave the editor. To keep Tab for focus movement, enable **Tab moves focus
instead of indenting** under **Settings → Notebook → View & behavior**.
**Indent**, **Outdent**, **Ctrl/⌘+]**, and **Ctrl/⌘+[** still work.

Use **Ctrl/⌘+Shift+7/8/9** for numbered lists, bullets, and checklists;
**Ctrl/⌘+Enter** checks the current task. **Alt+Up/Down** moves a list item
with its children. Each formatting action and Enter is its own undo step;
undo preserves other people's concurrent text.

### Write in a table

Click a cell to select it, then type to replace its content. To change the
content instead, click the cell again, or press **Enter** or **F2**. **Esc**
brings the old content back. Arrow keys, **Tab** and **Enter** take you to other
cells; **Tab** in the last cell adds a row. Hold **Shift** or drag to select
several cells. You can copy, cut, paste and empty them together. Everything you
write in one cell is one undo step.

If somebody removes the cell you are writing in, your text appears in a separate
field so you can copy it.

A table is as wide as the note, and its columns share that width by what stands
in them. Their widths stay the same while you write. When you finish a cell with
**Enter**, **Tab** or an arrow key, the columns adapt to the new text. In a table
with more than 100 cells they adapt when you open the note again. A table with
more columns than fit scrolls sideways.

Point at a cell to see the controls of its column and row. On a phone, tap the
cell instead. The arrow in the head of a column and the small grip on its upper
edge open the menu of the column. The grip on the left edge opens the menu of the
row. **+** beside the table adds a column on a wide screen, and **Row** below it
adds a row.

### Calculate in a table

Start a table cell with `=` to calculate, for example `=SUM(Price)` for the
column **Price**. While you type, the editor suggests functions and column
names, explains each function with a short example and shows the result below
the cell.

A formula can also name cells as in a spreadsheet:

| You write | It means |
| --- | --- |
| `B4` | The cell in column B, row 4. The header is row 1. |
| `D2:D5` | The cells from D2 to D5 |
| `E` or `E:E` | The whole column E, without the header and without the cell of the formula |

If a column has the title `E`, then `E` means that column. A range must not
contain the cell of its own formula. The error suggests a range that works.

When you insert, delete or move rows and columns, the addresses follow
their cells. A formula shows `#REF!` when you delete a cell that it uses; undo
brings the cell and the formula back. When you rename a column, the formulas
that name it change as soon as you leave the header cell.

Compare with `=` and `<>`, join text with `&` and write a power with `^`. A
decimal comma works outside the parentheses of a function, for example
`=Price * 0,05`. Inside the parentheses, `,` and `;` separate the values.

`&` and `JOIN` write a value as its cell shows it, for example `98,34 EUR` for
`=C2 & " EUR"`. A link becomes its words and a progress bar its label, such as
`50%`. To compare with a cell in `SUMIFS` or `COUNTIFS`, join it to the sign:
`">" & C2`. If that cell is empty, the formula shows an error. The sign can
stand in a cell too: with `>=` in B2, write `B2 & C2`. Conditions know the
signs `=`, `<>` or `!=`, `<`, `<=`, `>` and `>=`.

Conditions and `LOOKUP` read a cell as it was typed, with its formatting:
`"Oak"` does not match a bold name or a link. Name a cell with the same
content instead, such as `=LOOKUP(A2, Item, Price)`.

| To | Use | Example |
| --- | --- | --- |
| Multiply a column or a range | `PRODUCT` | `=PRODUCT(D2:D5)` |
| Find the place in a ranking | `RANK` | `=RANK(Points, Points)` |
| Add up rows that meet several conditions | `SUMIFS` | `=SUMIFS(Price, Status, "open", Price, ">10")` |
| Count rows that meet several conditions | `COUNTIFS` | `=COUNTIFS(Status, "open", Due, "<2026-11-01")` |
| Find a value in another column | `LOOKUP` | `=LOOKUP("Ada", Name, Phone)` |
| Write the cells of a column as one text | `JOIN` | `=JOIN(Name, ", ")` |
| Choose between several cases | `IFS` | `=IFS(Points > 90, "A", Points > 75, "B", "C")` |
| Round up or down | `ROUNDUP`, `ROUNDDOWN` | `=ROUNDUP(Price, 1)` |
| Move a date | `DATEADD` | `=DATEADD(Start, 2, "weeks")` |
| Read a part of a date | `YEAR`, `MONTH`, `DAY` | `=YEAR(Start)` |
| Find the day of the week, Monday is 1 | `WEEKDAY` | `=WEEKDAY(Start)` |
| Find the calendar week after ISO 8601 | `WEEK` | `=WEEK(Start)` |

Write the numbers in the cells as you are used to: `1234.5`, `1,234.50`,
`1.234,50`, or `1 234,50`, also with a currency or a unit. A single dot or
comma before exactly three digits, as in `1.234`, follows the other numbers in
its column, or else in the rest of the table; without such a number, a dot is
a decimal point and a comma is an error. If those numbers disagree, both are
errors.

If a formula cannot read a cell as one number, for example `10-20`, it shows
**⚠** and the text of that cell instead of a result. Open the formula cell to
read which column and row to correct.

## Discuss a passage

Select text and choose **Comment** to discuss a passage. Open the comment
in the margin to read replies or resolve the thread. From Book, the comment
count takes editors to the first unresolved passage in the protected editor.
On a phone, closing the comment keeps your draft. Open the comments again to
continue, or choose **Cancel** to discard it. The draft follows its passage
while the note changes. If you open another note or leave the page, Cloud asks
before the draft is lost.
For older page discussions, see [comment tools](/en/apps/notebooks/automation#automate-comments-on-the-text).

**Links** shows connections between pages. Above 500 notes it shows the
neighborhood of the open note and says so.

## Reserve deleting and locking notes for admins

Deleting or permanently locking a note cannot be undone. By default, Edit
access permits both. A manager can choose **Admins only** for **Who can delete
and lock notes** under **Settings → Sharing → Access**. It saves immediately.
Others keep editing, but their Delete and Lock actions are disabled with a reason.
A locked note's saved versions remain readable but cannot be restored into it.

Use saved versions to recover earlier text before deleting or locking.
Restricting deletion does not prevent writers from removing text inside a note.

### Recover an earlier version

With Edit access, open **⋯ → Version history** and select a saved version.
Compare its content or changes with the current note. **As new note** creates a
copy beside the original so you can inspect it first. **Restore this version**
replaces the current note's content and offers Undo. A locked note cannot be
restored in place. The address keeps the selected version and its comparison,
so closing **Links** or going back returns you to them.

## Show data as a chart

A chart reads only this note's data, including evaluated table formulas.
Point at or tap a chart value to see its series, x label, and formatted value.
You can also focus the chart and use the arrow keys to read each value.
Press Escape to close the tooltip.

**Show as table** shows the values as a table in the same place.
**Copy data** copies the values as tab-separated text for a spreadsheet.
These controls work in Book, the protected editor, the rich preview,
and version history. PDF export keeps the chart and its data table.

```text
@sales
| Date | Revenue | Costs |
| --- | --- | --- |
| 2026-01-01 | 1200 | 600 |
| 2026-02-01 | 1400 | 700 |

:::chart
type: area
title: Sales 2026
data: @sales
x: Date
y: [Revenue, Costs]
tooltip:
  label: Amount
  format: EUR
:::
```

Choose `line`, `area`, `bar`, `pie`, `donut`, `scatter`, or `stat`. Line, area, and scatter need numeric or ISO-date x values. Bar uses one value column. You can also reference a named list or data block, or write inline `columns` and `rows`. A note allows 20 charts, each data list at most 480 values, and a chart at most 8 series. Invalid blocks keep their source with a diagnostic.


## Build a handbook index

Define your own fields beside the page text. A name directly above a data block
makes its properties available to queries:

```text
@profile
:::data
owner: Ada
status: active
reviewDays: 30
approved: true
teams:
  - operations
  - support
:::
```

Data values are strings, numbers, booleans, or flat lists. Use unique block
names and keys; nested objects and inline arrays are not supported. Quote
numeric-looking text when it must remain a string. Dates remain strings.
Invalid or duplicate named data is excluded from queries and reported.

A hub page can list the active handbook pages without maintaining links by hand:

```text
:::query
source: notes
scope: notebook
match: all
where:
  - field: $tags
    op: contains-all
    value: [handbook]
  - field: profile.status
    op: eq
    value: active
sort:
  field: $updated
  direction: desc
columns:
  - $title
  - profile.owner
limit: 25
:::
```

Queries support the current notebook, direct children, or all descendants of
the current page. Combine filters with `match: all` or `match: any`. Use
equality, membership, text matching, numeric comparisons, or existence checks
on your data. Tags support `contains`, `contains-any`, and `contains-all`.
Field names and equality are case-sensitive; text contains/prefix filters and
tags ignore case. Negative comparisons do not match missing fields.

Sort by `$title`, `$created`, or `$updated`, ascending or descending. The
default is most recently updated first. In Book and the editor, `limit` (1 to
100, default 25) sets the rows per page, at most 20, and page buttons reach
every match. The CLI, capabilities, and PDFs return the first `limit` matches
and say how many more match. Queries do not aggregate table
rows, join datasets, evaluate expressions, or modify notes.

For the headings on one page, insert:

```text
:::toc
min-depth: 2
max-depth: 3
:::
```

This includes matching headings before and after the block. Omit the depth
settings to include levels 1–6. Book and rich editor previews use the same
server-rendered results. The protected editor shows the last loaded source.
Reload the page to see changes to that source.

Code fences are displayed as text and never executed. Use `:::query` for page
indexes and `:::toc` for heading lists.


## Attach and export files

Drop or paste a file into the editor. You can also use **Insert (+) → Attach
file or image** to choose a file from this device or from a connected app
such as Files. Attachments belong to the notebook.

In the bar, choose **⋯ → Export**, then **Download as Markdown** or **Export as
PDF**. PDF uses the live editor content and offers Document, Report, Compact,
and Custom A4 styles. It does not save a generated copy. Links within this note jump inside the PDF; links to other
Cloud content still require sign-in and notebook access.

After export, review the dialog's list of omitted content. Each omission also
appears in the PDF, for example **Image not included: …**. Attached JPEG, PNG,
WebP, and GIF images render within the administrator's image budget; SVG stays
a download link. External images need reachable public HTTPS without redirects.
Download an omitted attachment separately or ask an administrator about the
renderer limits before exporting again.

## Actions in Cloud search

Choose **New note** in global search to select a writable notebook. Inside a
notebook, it uses that notebook. **Cmd/Ctrl+Alt+N** creates a note;
**Cmd/Ctrl+Shift+K** searches the current notebook. Selected-note actions offer
Markdown/PDF export and, when available, AI editing.

Search matches title substrings and words in saved content. A final word of at
least two characters also matches word starts: `backu` finds `backup`. A fragment
from the middle of a body word does not match.

## Fix common problems

| What you see | What to check or do |
| --- | --- |
| A notebook is missing | Ask its manager to check your access. A link does not share it. |
| Only Book is available | View access forces Book. Ask for Edit if you need to write. |
| A note cannot be edited | Check whether it is locked and whether you have Edit access. A permanent lock cannot be removed. |
| Pending text or a save failure | Keep the tab open and use **Retry saving**. Copy your text before discarding device changes. **Edit in this tab only** loses unsent text when the tab closes. |
| Incomplete-history warning | Contact an administrator and compare the preserved version or backups before relying on the recovered text. Editing does not clear the warning; downloads retain it. |
| A query shows old data | Queries read saved notes. Wait for the source note to save, then reload the protected editor. |
| A PDF is unavailable | Ask the operator to check the optional PDF renderer in deployment requirements. Markdown download remains available. |
| Delete or Lock is disabled | A manager may have reserved these actions for admins. Ask an admin; do not empty the note to work around the rule. |

## Image upload privacy

Notebooks removes location and device metadata from new JPEG, PNG, WebP,
and GIF images. If an image is malformed, export a fresh copy and try again.
Other formats, originals in Files, and earlier uploads can retain metadata. See
[Image upload privacy](/en/docs/platform/image-upload-privacy) for formats and limits.
