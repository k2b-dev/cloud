# Notebook Markdown

Every construct that Notebooks renders, with one compact example each. Read this page before you write note content, and write only what it lists. For the CLI workflow, start with [Notebooks CLI](index.md).

## Contents

- [Basics](#basics)
- [Text](#text)
- [Links, tags, and attachments](#links-tags-and-attachments)
- [Lists and tasks](#lists-and-tasks)
- [Tables and formulas](#tables-and-formulas)
- [Callouts](#callouts)
- [Code, diagrams, and math](#code-diagrams-and-math)
- [Named blocks](#named-blocks)
- [Data blocks](#data-blocks)
- [Note properties](#note-properties)
- [Charts](#charts)
- [Contents and queries](#contents-and-queries)
- [Complete example](#complete-example)

## Basics

A note is GitHub-flavored Markdown; a single line break stays a line break. Book, the editor, and the PDF export all render this source. `cat` always returns that source, never rendered values such as formula results.

The first `# Heading` is the note title. Use `##` and deeper levels for sections. A heading needs a space after the `#`; `#word` is a tag.

## Text

| Write | Shows |
| --- | --- |
| `**bold**`, `*italic*`, `~~old~~` | bold, italic, strikethrough |
| `` `code` `` | inline code |
| `==marked==` | highlighted text |
| `H~2~O`, `x^2^` | subscript, superscript |
| `$a^2 + b^2$` | inline math (KaTeX) |
| `> quoted text` | a quote |
| `---` after a blank line | a horizontal rule |

Two `$` signs on one line become math. Write an amount as `\$5`, which Book and the PDF show as `$5`; the editor ignores the backslash, so write `5 USD` when a line holds two amounts. Raw HTML is shown as text. Footnotes are not supported. The reader shows `->` as `→` and `!=` as `≠` without changing the source; write `\->` to keep the characters.

## Links, tags, and attachments

```markdown
[Cloud docs](https://example.com/docs)
[Backup runbook](note://Ab12Cd)
[Restore steps](note://Ab12Cd#restore)

#projects #kickoff/q4

![Floor plan](attach://Xy34Zw =400x "Ground floor")
[Offer.pdf](attach://Pq56Rs)
```

- **Note links** use the six-character note ID from `ls`, `search`, or `cat --json`. Add a heading's slug after `#` to open the note at that heading: `#restore` for "Restore", `#backup-restore` for "Backup & Restore". A heading the note does not have opens the note at its top.
- **Tags** start with `#` and a letter of any script, followed by letters, digits, `_`, or `-`; `/` nests them. `#prüfung` and `#house/garden` are tags, `#1` is not. Write them at the start of a line, after a space, or after an opening parenthesis. They are stored in lowercase, and a name has at most 200 characters. Any other character ends the tag. A `#` in code, in a link or an address, in HTML, in a formula cell, or in a `:::query` or `:::data` block is no tag. Tags come only from the content; `write` has no tag option.
- **Attachments** come from `cld notebooks attach <note> <file>`, which prints the Markdown to paste. Images render inline, other files as links; the PDF includes attached JPEG, PNG, WebP and GIF images at the size Book shows them, within the shared input budget. SVG images are not printed yet. External `https://` images print when the server can reach them at a public address without a redirect. Missing images have a visible placeholder and are listed in the export dialog. `=400x`, `=x300`, or `=400x300` after the address sets the image size in the editor and Book. An optional title follows the size, as in `![Floor plan](attach://Xy34Zw =400x "Ground floor")`. The editor and Book also display external HTTP(S) images.

There are no mentions of people and no embedded notes. Typing `[[` in the editor only opens a picker that inserts a `note://` link.

## Lists and tasks

```markdown
1. Prepare the agenda
2. Book the room
   - Nested below item 2

- [ ] Send the invitations
- [x] Reserve the room
  - [ ] Test the projector
```

Indent a nested item to the text of its parent item: two spaces below `- `, three below `1. `. Tasks are plain checkboxes, with no due date, assignee, or priority. Write such facts into the item text or a table. Name the list to edit it later without touching the rest of the note; see [Named blocks](#named-blocks).

## Tables and formulas

```markdown
| Item | Price | Quantity | Total |
| --- | ---: | ---: | ---: |
| Hosting | 20 | 3 | =Price * Quantity |
| Domain | 12 | 1 | =Price * Quantity |
| Sum | | | =SUM(Total) |
```

`:---`, `:---:`, and `---:` align a column. A cell that starts with `=` is a formula; read [Table formulas](formulas.md) before you write one. Other cells accept bold, italic, strikethrough, inline code, links, and tags. Keep math, highlights, and images out of cells: the editor shows their source, and a cell that starts with `==` is a broken formula there. A cell holding only an ISO timestamp, such as `2026-10-12T09:00:00Z`, is shown in the reader's locale.

## Callouts

```markdown
> [!warning]
> **Budget open:** approve it before the kickoff, or we move the date.
```

```markdown
> [!danger] Before deleting
> Export the notebook first. Deleting it cannot be undone.
```

```markdown
> [!recipe] Pancakes
> Mix flour, milk, and eggs.
```

A callout is a quote whose first line holds `[!word]` and an optional plain-text title after a space; the title is the visible heading. Start every line of it with `>`, and leave a blank line before the next callout. Any word works: up to 60 letters, digits, spaces, `-`, and `_`, starting with a letter or a digit, in any letter case. `note`, `info`, `success`, `warning`, `danger`, `tip`, `important`, and `caution` each have their own icon and color; every other word is gray with a bookmark. Without a title, `note`, `info`, `success`, `warning`, and `danger` show only the icon and tint, and screen readers hear the localized name; every other callout shows its word as the heading. Add a title when the word matters. Write callouts at the top level: inside a list or another quote they stay a quote. They follow the same rules in every Cloud app that renders Markdown, such as Spaces descriptions and comments.

Existing notes may hold the older form: `:::warning Before deleting`, the text, and a line with only `:::`. It knows only `note`, `info`, `success`, `warning`, and `danger`, looks the same, and stays readable, so do not rewrite it. Without its closing line, Book marks it as an invalid block and shows the rest of the note as source.

Book renders full Markdown inside a callout, but the editor preview shows only bold, italic, inline code, and line breaks. Keep callouts to short text and put lists or tables after them.

## Code, diagrams, and math

````markdown
```bash
cld notebooks pull Docs ~/docs-mirror
```

```mermaid
graph LR
  Draft --> Review --> Published
```

$$
E = mc^2
$$
````

A language name after the opening fence highlights code. A `mermaid` fence renders a diagram in the editor and in Book; the PDF export shows its source. `$$ … $$` or a `math` fence renders display math.

## Named blocks

```markdown
@agenda
- [ ] Welcome
- [ ] Goals
```

Put `@name` on its own line directly above a table, a list, a `:::data` block, or a heading. A name starts with an ASCII letter and has at most 64 letters, digits, `_`, or `-`. A named heading covers its section up to the next heading of the same or a higher level. Above anything else, such as a callout or a paragraph, the handle has the type `unknown`, appears as text, and covers only the next line: `cat --block` prints just that line, not the whole callout or paragraph, and `--replace-block` replaces just that line, which breaks a callout. Do not edit such a block; name the surrounding section instead. Use names with `cat --block` and `edit --replace-block`; see [Named blocks](index.md#named-blocks) in the CLI reference.

## Data blocks

```markdown
@project
:::data
status: planned
owner: Ada
kickoff: 2026-10-12
budget: 12000
approved: false
teams:
  - operations
  - support
:::
```

Values are text, numbers, `true` or `false`, or flat lists with two spaces before each `-`. Quote text that would read as a number or boolean, such as `"42"` or `"true"`. Text that starts with `[`, `]`, `{`, `}`, `&`, `*`, `!`, `|`, `>`, `@`, or a backtick must be quoted, such as `"@ada"`, or the block is invalid. Values show as plain text, without links or formatting. Dates stay text: queries match them with `eq`, `in`, or `starts-with` (`2026-10`), not with `gt` or `lt`. Book shows the block as a card of keys and values. The complete rules are in [Declarative summaries](index.md#declarative-summaries).

## Note properties

```markdown
@_properties
:::data
status: open
due: 2027-01-15
price: 1234.5
done: true
owner: user:5f0c2b1e-7d34-4c7a-9a51-2f6f0f8d1c11
topics: #garden
topics: #harvest
related: note://ns98Kq
:::
# Spring market
```

The properties of a note stand in this block, before its title. No other block can have a name that starts with `_`. The note shows them as rows below the title; `cat` returns them as they are stored.

Each line is the fixed key of a property and its value. The notebook holds the name and the kind of each key: `cld notebooks properties list <notebook>`. A key without a property in the notebook is kept but not shown. Numbers use a decimal point, percent is stored as `12` for 12 %, dates as `2027-01-15`, and yes/no as `true` or `false`. A person is the ID of an account, never a name; a tag is `#garden`; a link is `note://<id>` or a web address. Several people, tags or links of one property stand on lines of their own with the same key. A value that does not fit its kind is shown as it is written, with a warning sign.

Set values with `cld notebooks edit <note> --set-property "Status=open"`, which creates and removes the block for you. `--set-property "Owner=mara, jonas@example.com"` finds the accounts; it accepts only people whom you can find in Cloud, and gives them neither access nor a message. Keep the block when you `write` a whole note, or its values are gone. Tags in a property count like tags in the text, also in queries and `cld notebooks tags`, and links to notes count in `backlinks`. Queries do not read the other values yet.

Properties of the kinds `created`, `updated`, `backlinks`, `links`, `files` and `tasks` fill themselves from the note. They have no line in this block, `cat` and `stat` do not list them, and `--set-property` refuses them.

## Charts

Type `:::` and choose **chart**. A chart reads only data from this note. Hover over a mark to see its values.

```markdown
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
format: EUR
tooltip:
  label: Amount
:::
```

Use `line`, `area`, `bar`, `pie`, `donut`, `scatter`, or `stat` as `type`. Every chart needs a `title`; `subtitle` is optional. An area chart fills a line chart.

Set `data: @name` to a named table, list, or `:::data` block in this note. Use each name only once. Tables use evaluated formula values and exclude total rows. Lists such as `- Jan: 12` and numeric data entries supply columns called `label` and `value`. Data keys become readable labels, as in Book. For these sources, you may omit the column settings.

Use `x` for the x column and `y` for one value column or a list such as `[Revenue, Costs]`. Line, area, and scatter charts need numeric x values or ISO dates: `YYYY-MM-DD` or `YYYY-MM-DDTHH:mm[:ss]`, without an offset. Lines need at least two rows. For text labels, use `bar`. Each bar chart shows exactly one y column. Pie and donut use `label` and `value` column names. For stat, `value` can be a number, a key in the referenced data block, or a table column. A table column shows its last value and, with two or more rows, a small trend line.

Instead of `data`, write inline `columns` and `rows`:

```markdown
:::chart
type: bar
title: Sales
columns: [Month, Revenue]
rows:
  - [Jan, 1200]
  - [Feb, 1400]
x: Month
y: Revenue
:::
```

Indent row items and tooltip fields by two spaces. Each row must match the column count. Do not combine `data` with inline rows. This is a small YAML-like format, not general YAML.

Set `format` and `unit` to write the chart's values: the value axis, values at bars, tooltips, and the table. Formats are `number`, `percent`, or an uppercase three-letter currency code such as `EUR`. `unit` adds a short suffix, such as `kg`. Pie, donut, and stat use this format for their displayed number.

The chart titles its axes with the `x` column and the value name. A single value column names the value; `tooltip.label` can rename it. Two or more y columns get a legend with their names. A bar chart labels every category and shows each value next to its bar. Few short labels stand below columns. Otherwise, each category gets its own row, and the chart grows with the number of rows.

The optional `tooltip` section accepts `label`, `format`, and `unit`. A tooltip `format` or `unit` applies to tooltips and the table. Without a chart `format`, it also formats the axis and the values at bars.

A note can contain 20 charts. Each data list has at most 480 values, and a chart has at most 8 series. The shared chart also checks the total marks and whether the values and labels fit. Invalid settings show an error at the source line and keep the source visible. PDF export includes the chart followed by its data table.

## Contents and queries

```markdown
:::toc
min-depth: 2
max-depth: 3
:::

:::query
source: notes
scope: children
where:
  - field: project.status
    op: eq
    value: planned
columns:
  - $title
  - project.owner
:::
```

`:::toc` lists the headings of this note. `:::query` lists notes of the same notebook as links or, with `columns`, as a table. Settings and operators are in [Declarative summaries](index.md#declarative-summaries). Write callouts, `:::data`, `:::query`, `:::toc`, and `:::chart` at the top level, not inside lists, quotes, or code.

## Complete example

````markdown
# Kickoff checklist

#projects #kickoff

:::toc
min-depth: 2
max-depth: 2
:::

## Goal

A shared understanding of scope, roles, and the first milestones.

@kickoff
:::data
status: planned
owner: Ada
date: 2026-10-12
:::

> [!warning]
> **Budget open:** approve budget and scope before the kickoff, or we move the date.

## Dates

@dates
| Milestone | Date | Owner | Days left |
| --- | --- | --- | ---: |
| Preparation done | 2026-10-08 | Ada | =DATEDIFF(TODAY(), Date, "d") |
| Kickoff | 2026-10-12 | Ada | =DATEDIFF(TODAY(), Date, "d") |

## Open tasks

@tasks
- [ ] Send the agenda
- [ ] Book the room and the video link
````

`write` replaces a note that already exists at its address, so first confirm with `cld notebooks stat "<notebook>:Kickoff checklist"` that no note is there. Write it with `cld notebooks write "<notebook>:Kickoff checklist" --from kickoff.md --json`, then read it back with `cat --json`: `blocks` lists `kickoff` (data), `dates` (table), and `tasks` (list). `preview` checks only the query and contents blocks; callouts, data values, and formulas are not validated, so follow the rules on this page exactly.
