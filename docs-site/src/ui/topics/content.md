---
thumbnail: content
---

# Content

What people read and look at: reading text, a key or code to copy, files and media, and drawings such as a plan, a map or a chart. Text takes a type role, reading text is `Prose`, files are `Tiles`, and everything drawn stands in a `Canvas`.

## A page to read

A guide of a consuming app: the title and the one deed "Bearbeiten" in the head, the text as Markdown in `Prose`, a device key to copy, the attachments as tiles and a plan of the yard in a `Canvas`. Switch the state: empty, loading and failed stand where the text would stand, and the head stays.

<Example recipe="content" height="560" default="Text" />

## A month of appointments

Use the arrows or Today to change months. Open the extra appointments on 17 December, then narrow the pane to see the agenda. The app supplies the delivery filter and shows which day or appointment you picked in the page header.

<Example recipe="calendar" height="840" />

## A chart in a screen

A chart is the `Chart` of `@k2b/ui` (data types in `@k2b/ui/charts`, every kind in [Charts](/en/ui/charts)) in a `Canvas` with a height, directly in its `Section`. The chart fills the `Canvas`; with no data, `Empty` stands in place of the `Canvas`.

```tsx
<Section title="Installationen je Monat">
  <Canvas label="Installationen je Monat, Juni bis November" height={240}>
    <Chart kind="line" style={{ height: "100%" }} series={series} xAxis={{ format: (x) => months[x] ?? "" }} />
  </Canvas>
</Section>
```

Inside a v2 screen a chart speaks v2: the v2 font, its words in the meta role (12/16), the v2 inks and lines, the surface between slices in both themes, its legend on the text edge, and a tooltip like a v2 overlay. A chart needs the `@k2b/ui` stylesheet and a `.k2b-ui` ancestor, which every Cloud page has, so this page shows no live chart.

## Parts

Each part in one line. Props are generated from the types of `@k2b/ui/v2`, so this list cannot fall behind the code.

### Text

Words in one of the four type roles (meta, row, body, lead); emphasis is a weight, never a size. The fifth step, figure (600 30px/34px), belongs to `Figures` alone.

On touch screens, a standalone `Text href` in a column or its `Inline` row reserves at least 44 × 44 px. Links inside a sentence follow the surrounding text. For a linked fact, pass the link as the value, for example `{ label: "Customer", value: <Text href={url}>{name}</Text> }`. Its touch target stays separate from the copy button and adjacent facts.

<Props of="Text" />

### Inline

Keep related items on one line. Set `wrap` for a growing list, such as selected tags followed by an **Add** button.

<Props of="Inline" />

### Hit

A search's hit inside words, such as the letters of a row's title that match what was searched: a quiet tint of the app's colour behind it. The words keep their ink, weight and place, so a list whose hits are marked stands exactly as the same list without them. The app knows where its hits are and puts each one in a `Hit`, as `<Row lines={[<>Holz<Hit>werk</Hit> Brandt</>, …]} />`. It is never emphasis or a state. The conversations example in [Screens](/en/ui/v2/screens) shows it in its state "Searched".

<Props of="Hit" />

### VisuallyHidden

Words only for assistive technology: a screen reader reads them where they stand, the screen shows nothing and the layout stays. For words that complete a name the screen gives by place, such as "Belege offen" after a count, or a column head whose column shows no words of its own; never for an action or words a sighted person needs. A control names itself (`Button label`, `Check labelHidden`).

When the navigation already names a page without a visible heading, use `<VisuallyHidden as="h1">` to give the page a heading for keyboard and screen reader navigation. Use the existing heading on pages with a `RecordHead`.

<Props of="VisuallyHidden" />

### Prose

Reading text, 14/22 with a measure of 720 px; Markdown is rendered safely, without raw HTML or images. Inline code and code blocks use the mono face at the size of the text. A code block stands on the code surface of a `CodeLine` and keeps its lines: a line wider than the column scrolls the block sideways, never the page. A Markdown table reads like a small table: cells 12 px apart on the text edge, the head as a Table head, a line between rows; a column aligned right (`--:`) holds numbers in tabular figures. With `compact`, for short text a person wrote such as a comment, a table shows its rows as lines of text instead and a heading is no larger than the text; links and inline code stay. As a part of a column it stands on the column's edge; inside an entry, such as a row's line or a comment drawn in a `Canvas`, it takes no edge of its own and starts on the entry's text edge.

<Props of="Prose" />

### Facts

Values with their labels; `mono` and `copy` make a key, a token or an ID easy to read and copy.

Use `media` for a photo or map next to the values. The picture keeps a 3:2
frame up to 460 px wide. When there is less than 660 px inside the record,
the picture moves above the list. The fields and the media stay mounted as
the column changes width. A caption link belongs in the map's
[footer](/en/ui/content/map-view). Use a list of facts for this layout and
reserve `inline` for a short line of values.

```tsx
<Facts
  items={[{ label: "City", value: "Ulm" }]}
  media={<img src={photo} alt="Entrance on the courtyard side" />}
/>
```

<Props of="Facts Fact" />

### Code

A command, a line of code or a program's output in monospace, with a button that copies it. Words break only between words: a path, an address or a flag stays whole, and a word wider than the line scrolls the block sideways. A wrapped line goes on a little further in. Where the text goes on beyond an edge, that edge fades. After a copy the button shows a tick or a warning for two seconds and is named "Copied" or "Not copied", in the inherited locale, and assistive technology hears it; nothing floats and nothing moves. `copy` copies another text (a command beside its output) or none; `terminal` draws a program's output dark, a number of rows high.

<Props of="Code" />

### CodeFigure

Show a public code for comparison on two screens. `<CodeFigure value="482913" label="Pairing code" />` displays **482 913**. Keep secrets out of this display. Use `CodeInput` on the screen where someone enters the code.

<Props of="CodeFigure" />

### FileDrop

Click **Choose files**, drag files onto the control or paste them while it has focus. All three paths send accepted files to `onFiles`.

<Props of="FileDrop" />

Set `accept` and `maxSize` (bytes per file). A mixed drop can call both callbacks. Keep the accepted files and explain the rejected ones in `onReject`. Use `single` to take one file. In Cloud, [connect the file chooser](/en/ui/cloud/file-chooser#choose-or-drop-files-in-a-v2-form) to include files from other apps.

### FileDropTarget

Accept drops across a page or dialog. Keep a visible picker for keyboard and touch users. A drop directly on a `FileDrop` goes to that control only.

<Props of="FileDropTarget DroppedFolders" />

Place the target inside the pane that should highlight. In this example, both controls add attachments to the same draft. A drop on the page adds each file once.

```tsx
import { FileDrop, FileDropTarget } from "@k2b/ui/v2";

export function Attachments(props: { add: (files: File[]) => void }) {
  return (
    <>
      <FileDropTarget label="Drop to attach files" onFiles={props.add} />
      <FileDrop onFiles={props.add} />
    </>
  );
}
```

For folder uploads, set `folders.maxEntries` to the upload limit for files and folders combined. Use `folders.onTooMany` to explain why an oversized drop added nothing. Read each file’s `webkitRelativePath` to preserve its location. The optional second argument of `onFiles` lists all folders, including empty ones, in `folders` and skipped paths in `unreadable`.

### Tiles

Like things to press, such as attachments and media files; each opens its file. A plain tile can carry its own deeds at its end: a copy button for a value (an endpoint's address) and its further deeds behind "…". `variant="media"` shows photos, pages and videos as a grid of pictures that people select. A video without a picture of its own gives its address as `video`: its first frame becomes the picture, and its symbol stands until the frame shows. Among other sections, such as the attachments of a task, `flat` draws the pictures wide and 72 px high. Use `action` for one separate shortcut on the picture, such as a quick view. Give it an icon, a label that names the item and either an `href` or an `onClick` handler. The checkbox, shortcut and main link each have their own focus and touch target. File actions such as Download, Save to Files and Delete belong in the `Lightbox`.

<Props of="Tiles Tile" />

### Preview

The large picture of the open thing at the top of its detail, 4:3; its symbol stands while the picture loads, fails or is missing.

<Props of="Preview" />

### Lightbox

Import `Lightbox`, `LightboxProps`, `LightboxItem` and `LightboxAction` from `@k2b/ui/v2`. When migrating from the package root, include `@k2b/ui/v2.css` and choose the `renderers` prop explicitly. The root still provides `lightboxRenderers` for text files.

Use one viewer for the full screen and for a pane with a fixed height. Editors keep their editing surface. Mount the overlay to open it and remove it in `onClose`. In a pane, `embedded` adds controls to expand and restore the same document. Omit the index and its callback there to let the viewer track the file itself.

```tsx
import { lightboxRenderers } from "@k2b/ui";
import { Lightbox } from "@k2b/ui/v2";

<Lightbox items={files} index={index()} onIndexChange={setIndex} onClose={close} renderers={lightboxRenderers} />

<div style={{ height: "70dvh" }}>
  <Lightbox embedded items={[receipt]} initialPages="closed" initialFit="page" renderers={null} />
</div>
```

Keep the item objects stable when switching files. The strip appears for two or more files, wraps at both ends and shows up to nine neighbours. Its counter opens the complete list. The arrow keys step between files. In a playing video or audio file they seek instead. The thumbnails on the left always navigate pages of the current PDF.

- **PDF** accepts `src` or `load`. Use `preview` for documents converted to PDF. `initialPages` accepts `"closed"`, `"open"` and `"auto"`. The default opens thumbnails for a multi-page document on a wide screen and keeps them closed in a pane. `initialFit` accepts `"page"` or `"width"`. By default the widest page fits up to 100%. The viewer keeps the scale when the browser zoom changes. Use Home and End, the page field or the scale menu to navigate. Use Ctrl or Command with F to find text, or with P to print. The print button passes large documents to the browser’s native PDF viewer.
- **Scans** can contain images of up to 36 million pixels each, enough for an A4 page at 600 dpi. The viewer draws each page on a canvas of at most 16 million pixels. It loads the decoders for JPEG 2000, JBIG2 and CCITT fax images from the app only when needed. If an image exceeds the limit, the viewer offers to open the original PDF in a new tab. If a decoder fails to load, choose **Try again**.
- **Tables** use the original CSV, TSV or XLSX bytes from `src` or `load`. Supply bytes as Base64 when a loader must preserve the original encoding. The viewer detects delimiters and character encoding and saves manual choices across files in browser storage. Only the settings are saved. A workbook has a tab per sheet. CSV and TSV previews accept up to 2 MiB. XLSX accepts up to 64 MiB with a 128 MiB limit on expanded data.
- **Pictures, video and audio** use `src`. A function can resolve a temporary address. Forward the signal passed to each loader so switching files, closing and retrying cancel pending requests.
- **Text, Markdown and code** use `load` with `renderers={lightboxRenderers}`, the full stylesheet of `@k2b/ui` and a `.k2b-ui` ancestor. Pass `renderers={null}` on a page with only `v2.css`. Text files then show their details and a download action when provided.

Use `content` to expand a view the page already holds. The viewer loads on demand and offers **Retry** if loading fails. Put file commands in the item’s `actions`. They move into a menu on narrow screens. The component’s `actions` callback supplies extra v2 buttons with `variant="ghost"`.

<Props of="Lightbox" />

### Canvas

Use `appAccent` for a canvas whose primary actions and selected segments should inherit the application colour.

The one place for a drawing of its own: a plan, a map, a chart. Inside it CSS is free, and the rules do not measure it.

<Props of="Canvas" />

### Ticks

One tick per time slot, such as the scrapes of the last 30 minutes: ok in the soft colour of what it belongs to, a failure red and taller, a slot without data a low stub. The slots read in the writing direction, oldest first. It is the one column of a list that shows its data over time, 140 × 20 px in a cell, for at most 60 slots; with `stretch` in a detail its slots stand 2 px apart and grow up to 12 px, and a wider place keeps the strip at its start. Its `label` always says what, over which time, and what happened, such as "postgres-haupt, letzte 30 Minuten: 3 von 30 Abrufen fehlgeschlagen".

<Props of="Ticks" />

### RangeBar

A range on the one scale its list shares, such as each day of a week from its low to its high on the week's lowest low and highest high: the rows read at a glance, a cold day at the start, a warm one at the end. It reads in the writing direction, as `Ticks` do. It takes the width of its place on a quiet track, a range of one value still shows as a short bar, a range past the scale stops at its end, and a range that is no number leaves the track empty.

`ranges` puts several ranges on one track in place of `from` and `to`, such as a day's opening hours with a break (8 to 12 and 14 to 18) on a week's scale from 6 to 24. Each range stands at its place, so the break shows as the gap between them; an empty list leaves the track empty, such as a closed day. The row's `label` then names every range ("Di.: 08:00 bis 12:00 und 14:00 bis 18:00"). A table's open row, such as today, keeps its tint around the bars.

`stops` colour the bar by meaning along the scale, such as cold to warm. A stop's colour is a hex colour, an `oklch()`, a custom property of the page or `light-dark()` of two of them; anything else is dropped. The owner keeps the colours at 3:1 on the surface in light and dark, and text never takes them. Without `stops` the bar is neutral; inside a `Workspace accent` it takes the page's colour instead, in a quiet tone at 3:1 on the surface, and in the open row of its table (today in a week) in the colour's ink, the strongest.

Its `label` says the range in words, such as "2,9° bis 9,1°": assistive technology reads it instead of the bar. When the low and the high stand as text beside the bar, the bar is `decorative` and says nothing a second time. In forced colours the range draws in the text colour on an outlined track.

<Props of="RangeBar" />

### Heat

A year of days as a picture, such as the mails of a mailbox: one column per week with the newest at the end of the writing direction, one row per weekday, each day in a tone of one colour by its count. The four tones split the distinct counts into quarters, so the busiest day is always the strongest and one busy day does not leave the rest pale. It takes 53 weeks from one bounded aggregate (one entry per day) and `today` from the server, so the first paint needs no measuring. It fits its place by layout alone: the days shrink and never cut the newest weeks, up to 12 px each. The arrows walk the days; one tip, shared by every day, shows the day and its count (and a `detail` line) on hover and keyboard focus. Its `summary` line sums it up above it, such as "2.262 Mails in den letzten 12 Monaten · Ø 6 pro Tag". As the `hero` of a `Workspace`'s `detailEmpty`, make it once in the component and hand it over. A `color` must keep 3:1 to the surface at its strongest; without one the days take the app's readable ink.

<Props of="Heat HeatDay" />

### Reactions

Reactions to a comment or a message: a chip per emoji with its count, pressed where the reader reacted, and a "+" for another. `onToggle(key)` asks the application to update the reader's reaction. Without it, chips only show. A reaction's `label` names who reacted in its hint. Emoji and count stand 4 px apart. With a coarse pointer, the chips and add button are visibly 36 px high with 8 px gaps; their hit areas reach 44 px high without overlapping.

`add={{ onPick }}` opens the searchable emoji picker: a popover on wide screens, a sheet on phones. Its data downloads on first open. Search matches English and German names, keywords, and shortcodes. Enter in search picks the first match. Arrow Down from search enters the grid; arrows move between cells, Enter picks, typing returns to search, and Escape closes and returns focus to "+". Loading, no matches, and a failed download with retry have visible states. The add button and search use the inherited English or German locale; `add.label` can name the button differently.

Supply `add={{ label, choices, onPick }}` for a short list instead, or `add={{ label, onOpen }}` to open an application-owned picker at the button. All picks call the application: it owns counts, limits on distinct emoji, and save errors. At a limit, keep the picker available so existing emoji can still be chosen, and check new emoji in `onPick`.

```tsx
<Reactions label="Reactions" reactions={reactions()} onToggle={toggle} add={{ onPick: pick }} />
```

<Props of="Reactions Reaction ReactionChoices ReactionPicker" />

### EmojiPicker

`EmojiPicker onPick` is the same labelled search and emoji grid for an application's own v2 `Popover` or `Dialog`. Mount it only while that surface is open; its emoji data loads when mounted. `Reactions` loads the picker module and its data only after the first open of “+”, with loading and retry states while they arrive. The containing surface owns dismissal and focus return. A pick calls `onPick(emoji)`; close the surface there if the pick completes the task.

<Props of="EmojiPicker" />

### Calendar

A month of events, directly in a `Pane`. The app controls `month` (`YYYY-MM`) through `onMonthChange` and supplies the events for the visible weeks. Pass the server's `today` (`YYYY-MM-DD`) in the same `timeZone` on both renders. Names, clock and first weekday follow the inherited locale. Set `weekStart` to override the first weekday (Sunday is 0).

Give each event a unique `id`, a `title` and a `start`. A date key means all day by default. A wall time such as `2026-12-17T09:30` belongs to the calendar's zone. A `Date` or timestamp with an offset denotes an instant. Use an instant to distinguish the two occurrences of a repeated hour. An event appears on each day it covers, up to its exclusive `end`. Without an end it appears only on its starting day. All-day events come first, followed by start time.

Pressing free space calls `onDayActivate(date)`. An event with `href` is a link. Other events call `onEventActivate(event)` when supplied. Set `selected` to the open event's ID. Use `icon` and a data palette `tone` to distinguish kinds of appointments. `renderEvent(event)` replaces the title with inline content. Keep controls out of it, since the event itself owns activation. Put app actions in `toolbar`.

Each day shows up to three events. The overflow button opens all of them. Arrow keys move by day or week, Home and End reach the edges of the week, and Page Up and Page Down move by month. Enter activates the day, Tab reaches the events and Escape returns from the popover to its button.

Below 800 px of available width, the agenda lists every event by day in the chosen month. Today stays in the agenda even with no events. `empty` fills an empty today or a month with no agenda days. The wide month grid stays available to pick a day even when empty.

<Props of="Calendar CalendarEvent" />

### DayBar

A day as a bar over its whole hours (`from` to `to`), such as the appointments of today above their list: each span at its time in its data colour, a red line at `now`, and the hours under it at the start, every third hour and the end. `now` comes from the server, as hours with a fraction, so the first paint is final. Spans outside the hours are cut at the bar's edges. It is one picture with one `label` for assistive technology; the list after it says the same in words.

<Props of="DayBar DaySpan" />

### Disclosure

Something that opens in place, such as the answer to a question. Its content is made only while it is open: a closed answer is not in the page, so the browser's find in page does not reach it.

<Props of="Disclosure" />

## Not in v2 yet

- The menus of the Markdown editor: inside a `Canvas` the editor and its toolbar follow v2 (see [Editor](/en/frontend/editor)), but its bubble menu, slash menu and toolbar menus still open with the v1 look.
- A code block with highlighting (`Code` shows code without colours).
- A text view of its own: the `Lightbox` borrows it from `@k2b/ui` through `renderers`.
- A chart with `v2.css` alone: without the `@k2b/ui` stylesheet and a `.k2b-ui` ancestor it has no size.
- A loading or failed state as high as a drawing: `Loading` and `Failed` hold rows, so the page moves while a chart loads.

Until they ship, use the nearest part and write `// k2b-ui gap: …` at that place.

## Do and don't

### Do

- Put reading text in `Prose`, with the text as `markdown` when it comes as Markdown.
- Give a key or an ID `mono` and `copy` in `Facts`.
- Stand a drawing in a `Canvas` with a `label` and a `height`, directly in its `Section`.
- Show `Empty` in place of a chart that has no data.

### Don't

- Set a font size for text; pick its type role.
- Render a user's Markdown or HTML yourself with `innerHTML`.
- Wrap a `Canvas` in a plain element or make it the root of a component.
- Draw your own frame or line around a chart.

## Next

[All examples](/en/ui/v2/screens)
