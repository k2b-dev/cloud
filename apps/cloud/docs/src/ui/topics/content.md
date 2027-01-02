---
thumbnail: content
---

# Content

What people read and look at: reading text, a key or code to copy, files and media, and drawings such as a plan, a map or a chart. Text takes a type role, reading text is `Prose`, files are `Tiles`, and everything drawn stands in a `Canvas`.

## A page to read

A guide of a consuming app: the title and the one action "Edit" in the head, the text as Markdown in `Prose`, a device key to copy, the attachments as tiles and a plan of the yard in a `Canvas`. Switch the state: empty, loading and failed stand where the text would stand, and the head stays.

<Example recipe="content" height="560" default="Text" />

## A month of appointments

Use the arrows or Today to change months. Open the extra appointments on 17 December, then narrow the pane to see the agenda. The app supplies the delivery filter and shows which day or appointment you picked in the page header.

<Example recipe="calendar" height="840" />

## A chart in a screen

A chart is the `Chart` of `@k2b/ui` (data types in `@k2b/ui/charts`, every kind in [Charts](/en/ui/charts)) in a `Canvas` with a height, directly in its `Section`. The chart fills the `Canvas`; with no data, `Empty` stands in place of the `Canvas`.

```tsx
<Section title="Installations per month">
  <Canvas label="Installations per month, June to November" height={240}>
    <Chart kind="line" style={{ height: "100%" }} series={series} xAxis={{ format: (x) => months[x] ?? "" }} />
  </Canvas>
</Section>
```

Inside a v2 screen a chart speaks v2: the v2 font, its words in the meta role (12/16), the v2 inks and lines, the surface between slices in both themes, its legend on the text edge, and a tooltip like a v2 overlay. A chart needs the `@k2b/ui` stylesheet and a `.k2b-ui` ancestor, which every Cloud page has, so this page shows no live chart.

## Parts

Each part in one line. Props are generated from the types of `@k2b/ui/v2`, so this list cannot fall behind the code.

### Text

Use it for single words, facts and short sentences outside the parts that already set their own text. Choose the size with `type`: `meta` for quiet facts, `row` and `body` for normal text, `lead` for an introduction. For emphasis use weight, never a larger size.

- For longer text, lists or Markdown use [Prose](/en/ui/v2/content/prose).
- For a large number that is the content of the page use [Figures](/en/ui/v2/record-and-detail/figures).
- For single values with labels use [Facts](/en/ui/v2/content/facts).

#### Details

- **Without `type`:** the text takes the size of its place, such as a table cell or a bar.
- **Place:** directly in a column it is a block of its own; in a sentence or a row it stays inline. In a bar, text that does not fit is cut with "…". Pass the full words as `title`.
- **Link:** with `href` the text leads somewhere and keeps its colour. The place decides whether its line shows at rest, so an application adds no line and hides none:
  - A link alone, such as the value of a fact, a cell of a table or a name under a title, has no line at rest. The line comes under the pointer and with keyboard focus.
  - A link in a sentence always has its line: with words beside it, in Markdown, a notice, an empty state or a hint. This is also so when the link stands in a `Text` or an `Inline` of its own. Any element beside the link counts as words, even an empty one, except a symbol, a mark, an avatar, a dot, a chip or a button.
  - A link anywhere else, such as in an element of the application, keeps its line. If the link is the whole value of such an element, set `data-link-alone` on the element.
  - On a device whose main pointer cannot hover, and with forced colours, a link alone keeps its line too. A laptop with a touch screen counts as a device with a mouse.
- **Touch area:** outside a sentence a link has at least 44 × 44 px on touch screens.
- **Linked fact:** pass the link as the value, so that it stays separate from the copy button:

```tsx
<Facts items={[{ label: "Customer", value: <Text href={url}>{name}</Text> }]} />
```

<Props of="Text" />

### Inline

Use it to put a few related things next to each other, such as tags, an icon with a word, or a heading with one action. It sets the space between them, so you write no layout CSS.

- Set `wrap` when the number of things can grow, such as chosen tags followed by an **Add** button. Directly in a column the line wraps by itself. In a field or a value it does not, and things that do not fit are cut.
- Use `flow="facts"` for a line of short facts, and `flow="between"` to push the last thing to the end. Both wrap.
- For icon buttons at the corner of a card use [Tools](/en/ui/v2/actions-and-menus/tools). For the actions of a page use the head of its [Pane](/en/ui/v2/frame/pane).

<Props of="Inline" />

### Hit

Use it to mark the letters that match a search, inside the title or the text of a result. Only the background changes, so the list does not move while people type.

Your app finds the matches and wraps each one. `Hit` does not search. Do not use it for emphasis or to show a state; for a state use a [Chip](/en/ui/v2/identity/chip).

```tsx
<Row lines={[<>Brandt <Hit>Tim</Hit>ber</>, "Order 118"]} />
```

<Props of="Hit" />

### VisuallyHidden

Use it for words that only a screen reader should read. The screen shows nothing and the layout does not change.

- Complete a name that sighted people understand from its place, such as "open receipts" after a number.
- Give a page a heading when the navigation already shows its name. A page with a [RecordHead](/en/ui/v2/record-and-detail/record-head) has a heading already.
- Never hide an action or words that everyone needs. Controls take their name from their own props, such as `label` on a `Button` or `labelHidden` on a `Check`.

```tsx
<VisuallyHidden as="h1">Receipts</VisuallyHidden>

<Text>
  12 <VisuallyHidden>open receipts</VisuallyHidden>
</Text>
```

<Props of="VisuallyHidden" />

### Prose

Use it for text people read: a guide, a description, a comment. Pass Markdown as `markdown`, or write your own elements as children. For single words and facts use [Text](/en/ui/v2/content/text).

Never render Markdown or HTML from people yourself with `innerHTML`. In `markdown`, raw HTML shows as plain text, so it is safe for text that someone else wrote.

#### Details

- **Links** in Markdown work with `http`, `https` and `mailto` addresses only.
- **Images** in Markdown are not loaded. Their description stands in their place. Show pictures with [Tiles](/en/ui/v2/content/tiles) or a [Preview](/en/ui/v2/content/preview).
- **Code:** a long line scrolls sideways in its own block. The page does not scroll.
- **Tables:** write `--:` under a column of numbers to align it to the end.
- **Comments:** `compact` is for short text, such as a comment. Headings are no larger than the text, and each table row becomes one line of text. It changes Markdown tables only, not a `<table>` you pass as a child.

<Props of="Prose" />

### Facts

Use it to show single values with their labels, such as an address, a key or the opening hours. For a command or a longer piece of code use [Code](/en/ui/v2/content/code); for many things with the same fields use a [Table](/en/ui/v2/lists-and-tables/table).

Add `copy` to values that people paste elsewhere, and `mono` to keys, tokens and IDs, so that every character is easy to read.

#### Details

- **One line:** `inline` suits two or three short values. It shows no copy buttons and no picture.
- **Picture:** `media` places a photo or a map beside the values. In a narrow column the picture moves above them. It is cut to a 3:2 frame, so keep what matters in its middle.
- **Map:** put a link that belongs to the map in the map's own [footer](/en/ui/content/map-view).
- **In a record:** how to edit values, line up several sections and show a calculation is described in [Record and detail](/en/ui/v2/record-and-detail/facts).

```tsx
<Facts
  items={[{ label: "City", value: "Ulm" }]}
  media={<img src={photo} alt="Entrance on the courtyard side" />}
/>
```

<Props of="Facts Fact" />

### Code

Use it to show a command, a few lines of code or the output of a program. A copy button is included.

- For a short key or ID with a label use [Facts](/en/ui/v2/content/facts) with `mono` and `copy`.
- To let people write code use [CodeField](/en/ui/v2/forms-and-input/code-field).
- The text has one colour. There is no syntax highlighting.

#### Details

- **Children** are one string. Use a template string for several lines.
- **Long lines** break between words only, so a path or an address stays whole. A word that is wider than the block scrolls sideways, also with the keyboard.
- **Copy:** by default the button copies the text it shows. Pass `copy={{ text, label }}` to copy something else, such as only the command and not its output, or `copy={false}` for no button.
- **After a copy** the button shows for two seconds whether it worked, and screen readers announce it. You need no toast. `onCopy(copied)` tells your app the same.
- **Program output:** `terminal={{ rows: 12 }}` draws a dark block with a fixed number of rows that scrolls.

<Props of="Code" />

### CodeFigure

Use it to show a short code in large digits that people compare or type on another device, such as a pairing code. The digits stand in groups of three, and screen readers read them one by one.

Do not show passwords or other secrets with it. To let people enter a code use [CodeInput](/en/ui/v2/forms-and-input/code-input).

```tsx
<CodeFigure value="482913" label="Pairing code" />
```

<Props of="CodeFigure" />

### FileDrop

Use it to let people add files. They can choose files, drop them on the control or paste them while it has focus. All three ways call `onFiles`.

- `FileDrop` keeps no files. Store and list them in your app.
- Always pass `onReject` with `accept` or `maxSize`, and say which files were left out and why.
- For one profile picture or logo use [ImageInput](/en/ui/v2/forms-and-input/image-input). To accept drops on a whole page add a [FileDropTarget](/en/ui/v2/content/file-drop-target).

#### Details

- **Limits:** `maxSize` is in bytes and counts for each file. Check type and size again on the server.
- **Mixed files:** when only some files fit, both `onFiles` and `onReject` are called.
- **Files from elsewhere:** `choose` replaces the browser's file dialog with your own. Return the chosen files, or an empty list when the person cancels. When it fails, the control shows an error. In Cloud, [connect the file chooser](/en/ui/cloud/file-chooser#choose-or-drop-files-in-a-v2-form) to offer files from other apps.

<Props of="FileDrop" />

### FileDropTarget

Use it to accept files anywhere on a page, a pane or a dialog. It is invisible until someone drags files over it.

Always keep a visible way to choose files as well, such as a [FileDrop](/en/ui/v2/content/file-drop) or a button. People cannot drop files with a keyboard or on most phones.

#### Details

- **Place:** put it inside the [Pane](/en/ui/v2/frame/pane) that should highlight. Outside a pane it covers the page.
- **Several targets:** the innermost one takes the files. A drop directly on a `FileDrop` goes to that control only, so both can add to the same list without adding a file twice.
- **Dialogs:** a target behind an open dialog takes nothing.
- **Size:** there is no `maxSize`. Check the size of each file in `onFiles`.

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

**Folders:** without `folders`, a dropped folder adds nothing. Set `folders.maxEntries` to the most files and folders you accept together. A larger drop adds nothing and calls `folders.onTooMany`, where you explain why. The path of a file inside its folder is in `webkitRelativePath`. The second argument of `onFiles` lists all `folders`, also empty ones, and the paths that were `unreadable`.

<Props of="FileDropTarget DroppedFolders" />

### Tiles

Use it for things of the same kind that people recognise by a picture or an icon and open with a click.

- Without a `variant`: small tiles for attachments or short links, with an optional copy button and menu.
- `variant="media"`: photos, videos and documents with a large picture. People can select several.
- `variant="card"`: places such as projects, with numbers, people and a status.

When people compare the same facts of many things, use a [Table](/en/ui/v2/lists-and-tables/table).

#### Details

- **Open:** give each tile an `href`, or `onOpen` when it opens something on the same page, such as the [Lightbox](/en/ui/v2/content/lightbox). Actions for a file, such as **Download** or **Delete**, belong there.
- **Keys:** selection uses `key`, which defaults to `href` and then to `title`. Set `key` when neither is unique.
- **Quick action:** `action` puts one icon button on the picture of a media tile. Name the thing in its label, such as "Quick view: Lake house.jpg". The checkbox, the action and the tile are separate targets.
- **Videos:** pass the address as `video` when there is no picture. The tile shows the first frame.
- **Small pictures:** `flat` makes media tiles lower, for attachments between other sections.
- **New thing:** `create` adds a last tile that creates one. It works with `media` and `card` only.
- **Long lists:** `paging` loads more when people reach the end, and offers **Retry** when that fails.

<Props of="Tiles Tile" />

### Preview

Use it for the picture of the open item at the top of its details, such as the first page of a document or a product photo. For small pictures in a list use [Tiles](/en/ui/v2/content/tiles). To view the file itself use the [Lightbox](/en/ui/v2/content/lightbox).

The preview keeps its shape in every state, so the page does not move. Its icon shows while the picture loads, when it fails and when there is none, so always pass a fitting `icon`. `label` describes the picture for screen readers. `emptyText` shows only when you pass no `image`.

`count` puts a number of photos on the bottom right corner, across from `kind`, such as "6 photos". Pass the finished words, so your app decides the language and the plural. Screen readers hear it with `label`. It stays while the picture loads or fails, and is left out while `emptyText` shows. The number stands in white on a dark, slightly transparent gray, the same in light and dark mode and in every app, not in `color`. While a number shows, `kind` has the same ground, so both labels match.

<Props of="Preview" />

### Lightbox

Use it to show files without a download: pictures, PDFs, tables, videos, audio and text. It works over the whole screen or, with `embedded`, inside a pane. It only shows files. To edit one, open your editor.

- **Over the page:** render the component to open it, and remove it in `onClose`.
- **In a pane:** set `embedded` and give the parent a height. People can expand it to the whole screen and return to the same place in the document. Without `index` it tracks the open file itself.
- **In place** in a column, panel, dialog, tab or unfolded result, reserve the height and use `embedded compact`. The file fills the width with square corners and one strip of tools below. Put **Open large preview** (`arrows-maximize`) in the surrounding head. Use the same handler for `onOpen` and pass the page from `onPageChange` to the large item's `page`.
- **Text files** need `renderers={lightboxRenderers}` from `@k2b/ui`, its full stylesheet and a `.k2b-ui` ancestor. On a page with only `v2.css` pass `renderers={null}`; text files then show their details and a download.

```tsx
import { lightboxRenderers } from "@k2b/ui";
import { Lightbox } from "@k2b/ui/v2";

<Lightbox
  items={files}
  index={index()}
  onIndexChange={setIndex}
  onClose={close}
  renderers={lightboxRenderers}
/>

<div style={{ height: "70dvh" }}>
  <Lightbox embedded items={[receipt]} initialFit="page" renderers={null} />
</div>
```

#### Details

**Items:** keep the item objects the same between renders. The viewer remembers page, zoom and rotation per object. Each item takes one source:

| File | Source |
| --- | --- |
| Picture, video, audio | `src`, an address or a function that returns one |
| PDF | `src` or `load`; `preview` for a document you converted to PDF |
| CSV, TSV, XLSX | `src` or `load` with the original bytes, as Base64 when the encoding matters |
| Text, Markdown, code | `load`, together with `renderers` |
| A view that is already on your page | `content` |

**A file that is made again:** give the item of every version the same `stateOf`, an identity of your own that no other file has. The shown version stays, with its page, place, zoom and rotation, until the newer one is drawn. After 400 ms a thin line at the top edge shows that it loads. Without `stateOf` a new item is another file. [Preview a draft](/en/ui/content/media#preview-a-draft) shows an example.

**Loading:** pass the `signal` that each loader receives to your request, so that closing or switching files stops it. A failed load offers **Retry**.

**Actions:** put the commands of a file in its `actions`. The **More actions** menu lists them at any width and closes when someone chooses one, so confirm its result with a toast. Mark a command that destroys something with `danger: true`: it stands in red at the end of the menu. An action with the icon `ti ti-external-link` replaces **Open in new tab**. The `actions` prop of the component adds your own buttons; use `variant="ghost"` for them.

**Keyboard**

- Left and Right arrow: previous or next file. In a playing video or audio file they seek.
- `+`, `-` and `0`: zoom in, zoom out, reset. They also change the size of a text, which has no zoom buttons.
- Space: play or pause a video or audio file. For other files it closes the viewer, as Escape does.
- `i`: open or close the panel with the details.
- In a PDF: Home and End for the first and last page, Ctrl or Command with F to search and with P to print.

**Panel:** one panel on the right shows the pages of a PDF, the sheets of a workbook, the settings of a CSV file, and the details of every file. The **Details** button in the head opens and closes it. By default it is open in a viewer wider than 1120 px and closed in a pane; `initialPages` changes that. Up to 880 px it comes from below, and with `compact` there is none. Pass `facts` on an item to add what your application knows, such as who changed the file and when. [Panel](/en/ui/content/media#panel) shows an example.

**PDF:** the panel shows small pictures of the pages, and `initialFit` fits the page or its width. For a protected PDF the viewer offers the original in a new tab, where the browser asks for the password. A scanned image can have up to 36 million pixels, enough for an A4 page at 600 dpi. Above that the viewer offers the original file in a new tab.

**New tab:** the viewer opens pictures, video, audio and PDFs in a tab of their own. When `src` is a function, it runs once more for the tab, so an address that has run out does no harm. Set `newTab: false` on an item when your server offers the file only as a download. An SVG gets no such button, because it could run scripts there.

**Tables:** the viewer detects delimiter and encoding, and people can change both in the panel or read the file as text. A workbook has one tab per sheet, and the panel lists the sheets with their number of rows. The limits are 2 MiB for CSV and TSV, and 64 MiB for XLSX (128 MiB unpacked).

<Props of="Lightbox" />

### Canvas

Use it for something you draw yourself: a plan, a map or a [chart](/en/ui/charts). It is the only place in a v2 screen for your own CSS. For everything else use the finished parts.

Put it directly in a `Section` or a `Pane`, without a plain element around it. Give it a `label` that says what the drawing shows.

#### Details

- **Height:** pass a number in pixels, or `"fill"` to take the rest of a [Pane](/en/ui/v2/frame/pane). With `"fill"` it takes one child and is at least 240 px high.
- **States:** put `Loading`, `Empty` or `Failed` inside a `Canvas` with a `height`. It keeps that height, so the page does not move when the drawing arrives.
- **Border:** the `Canvas` draws none. Do not add a frame around a chart.
- **Colour:** set `appAccent` when primary buttons inside should use the colour of the app.
- **Scrolling:** a drawing with a `height` scrolls itself. Without one, set `sticky` when parts of the drawing should stay in view while the page scrolls (`position: sticky`).

<Props of="Canvas" />

### Ticks

Use it to show whether something worked over time, one tick per check or run, such as the last 30 minutes of a server. For amounts over time use a [Spark](/en/ui/v2/identity/spark) or a chart.

- Pass the oldest slot first. Pass `"none"` for a slot without data, or the later ones stand at the wrong time.
- Write a full sentence as `label`: what, over which time, and what happened. Screen readers read it instead of the ticks.

```tsx
<Ticks label="Database, last 30 minutes: 3 of 30 checks failed" slots={slots} />
```

#### Details

- **In a table** use at most 60 slots. More are cut.
- **In a detail** set `stretch` to use more of the width.

<Props of="Ticks" />

### RangeBar

Use it in a list where each row has a lowest and a highest value, such as temperatures per day or opening hours. The bars make the rows comparable. For progress towards a goal use [Progress](/en/ui/v2/states-and-notices/progress).

- Give all rows the same `domain`. With a different one per row the bars cannot be compared.
- When the numbers stand beside the bar, set `decorative`. Otherwise write the range as `label`, such as "2.9° to 9.1°".

#### Details

- **Several ranges:** pass `ranges` in place of `from` and `to`, such as opening hours with a break. Name every range in the `label`. An empty list leaves the track empty, such as for a closed day.
- **Values:** a range beyond the scale ends at its edge, and a value that is no number leaves the track empty.
- **Colours:** `stops` colours the bar by value, such as cold to warm. A colour is a hex value, `oklch()`, a custom property or `light-dark()`; others are ignored. Choose colours with a contrast of 3:1 to the page in light and dark. Without `stops` the bar is neutral, or takes the `accent` of its `Workspace`.

```tsx
<RangeBar
  label="08:00 to 12:00 and 14:00 to 18:00"
  domain={[6, 22]}
  ranges={[{ from: 8, to: 12 }, { from: 14, to: 18 }]}
/>
```

<Props of="RangeBar" />

### Heat

Use it to show how much happened on each day of a year, such as emails or changes. For exact values or a shorter time use a [chart](/en/ui/charts).

Pass `today` from the server as a date key, so that the server and the browser draw the same year. Load the counts with one query that returns one entry per day.

#### Details

- **Days:** the picture shows 53 weeks up to the week of `today`. A day without an entry counts as 0. Two entries for the same day are added.
- **Tones:** there are four, spread over the counts that occur. One very busy day does not make the others pale.
- **Keyboard:** the arrow keys move between days, Home and End jump. The hint shows the day, its count and your `detail`.
- **Colour:** without `color` it uses the colour of the app. Your own colour needs a contrast of 3:1 to the page.
- **On a start page:** when you pass it as `hero` in the `detailEmpty` of a [Workspace](/en/ui/v2/frame/workspace), create the element once in your component, outside that object.

<Props of="Heat HeatDay" />

### Reactions

Use it for emoji reactions to a comment or a message. To choose an icon for a place use [IconInput](/en/ui/v2/forms-and-input/icon-input), or [IconPicker](/en/ui/v2/forms-and-input/icon-picker) beside the emojis in one panel.

`Reactions` stores nothing. Your app adds and removes the reaction, counts and saves, and shows an error when saving fails. Without `onToggle` people can only read the reactions.

```tsx
<Reactions
  label="Reactions"
  reactions={reactions()}
  onToggle={toggle}
  add={{ onPick: pick }}
/>
```

#### Details

- **Who reacted:** put the names in the `label` of each reaction. They show as a hint.
- **All emoji:** `add={{ onPick }}` opens a picker with search, a sheet on phones. It loads on first use. People can search in English and German.
- **A few emoji:** pass `add={{ choices, onPick }}` for a short list.
- **Your own picker:** pass `add={{ label, onOpen }}` and open it at the button that `onOpen` receives.
- **Limits:** when a message has too many different emoji, keep the picker and check in `onPick`. People can then still choose one that is already there.
- **Keyboard:** Enter in the search takes the first match. Arrow Down moves to the emoji, the arrow keys move between them, and Escape closes the picker.

<Props of="Reactions Reaction ReactionChoices ReactionPicker" />

### EmojiPicker

Use it to insert an emoji somewhere else, such as in a message people write. For reactions use [Reactions](/en/ui/v2/content/reactions), which includes it.

Put it in a [Popover](/en/ui/v2/actions-and-menus/popover) or a [Dialog](/en/ui/v2/dialogs-and-overlays/dialog) and render it only while that is open, because it loads its data at once. It closes nothing by itself: close the popover in `onPick`.

<Props of="EmojiPicker" />

### Calendar

Use it to show the appointments of a month. Put it directly in a [Pane](/en/ui/v2/frame/pane). To let people choose a date use a [DatePicker](/en/ui/v2/forms-and-input/date-picker). For one day use a [DayBar](/en/ui/v2/content/day-bar). To zoom between a day, weeks and a month use a [TimeCalendar](/en/ui/v2/content/time-calendar).

Your app holds the `month` and loads the events for all visible weeks, which include days of the months before and after. Pass `today` from the server in the same `timeZone`.

#### Details

- **Times:** a date such as `2026-12-17` is an all-day event. A time without an offset, such as `2026-12-17T09:30`, is in the time zone of the calendar. A `Date` or a time with an offset is an exact moment.
- **End:** `end` is not included. An all-day event on 17 and 18 December ends on `2026-12-19`. Without `end` an event shows on its first day only.
- **Open an event:** an event with `href` is a link. Others call `onEventActivate`. Set `selected` to the ID of the open one.
- **Add an event:** a click on free space in a day calls `onDayActivate` with its date.
- **Many events:** a day shows three. A button opens the rest.
- **Narrow places:** below 800 px the month becomes a list of days with their events. `empty` is the text for a month or a today without events, and shows only in this list.
- **Own content:** `renderEvent` replaces the title. Do not put buttons or links in it, because the event itself is one. Put the actions of your app in `toolbar`.
- **Language:** names, times and the first day of the week follow the locale. `weekStart` changes the first day.
- **Keyboard:** the arrow keys move by day and week, Home and End within the week, Page Up and Page Down by month. Enter chooses the day and Tab goes to its events.

<Props of="Calendar CalendarEvent" />

### DayBar

Use it above the list of today's appointments to show when the day is full and when it is free. For a month use a [Calendar](/en/ui/v2/content/calendar).

Keep the list below it. The bar is one picture with one `label` for screen readers and has nothing to click.

#### Details

- **Hours** are numbers: `9.5` is 09:30. `from` and `to` are whole hours. What lies outside is cut.
- **Now:** pass `now` from the server, so that the line does not jump when the page starts. Outside the hours there is no line.

<Props of="DayBar DaySpan" />

### Disclosure

Use it to hide something most people do not need, such as the answer to a question or rare form fields. Several can stand below each other in a [Section](/en/ui/v2/record-and-detail/section).

- Do not hide what people need for the task, or an error.
- To fold a part of a list use a [Group](/en/ui/v2/record-and-detail/group). For views people switch between use [Tabs](/en/ui/v2/frame/tabs).

#### Details

- **Closed content is not on the page.** The search of the browser does not find it, and what people typed is lost when it closes. Keep field values in a signal outside.
- **Open state:** with `onOpenChange`, your app decides through `open`. Without it, `open` is only the state at the start.
- **A section that folds:** `inline` draws the title as the head of a section, with the arrow beside it. In a detail column the arrow shows on hover and on keyboard focus; a touch screen always shows it.

<Props of="Disclosure" />

### TimeCalendar

Use it when people plan: they look at a day, a week with its hours, some weeks, a month or a year, zoom in without losing the day they look at, and roll on without an end. Give it a place with a fixed height, such as a [Pane](/en/ui/v2/frame/pane). For a plain month of appointments that becomes a list in a narrow place use a [Calendar](/en/ui/v2/content/calendar).

It shows the day, the week, 2, 3 and 4 weeks, the month, the year and a list of what comes next. The day needs a width of 640 px, and the week with hours 560 px. In a narrower place the month shows instead, and the chosen step comes back with more room.

Start with what it shows and where it stands, then turn on what people may change:

```tsx
const [place, setPlace] = createSignal<TimeCalendarPlace>({ step: "week", date: "2026-12-17" });
let go = 0;
/** For Back, Forward, a link and your own buttons. */
const show = (next: TimeCalendarPlace) => setPlace({ ...next, go: ++go });

<TimeCalendar
  events={events()}
  timeZone="Europe/Berlin"
  now={props.now}
  place={place()}
  onPlaceChange={(next, { history }) => writeAddress(next, history)}
  onOpen={(event) => openEvent(event.id)}
  onMove={(event, next) => saveTimes(event.id, next)}
  onResize={(event, next) => saveTimes(event.id, next)}
  onCreate={async (draft) => ({ id: await createEvent(draft) })}
/>
```

#### Show events

- **Times:** `start` is a day (`2026-12-17`), a time on the clock of `timeZone` (`2026-12-17T09:30`), or an exact moment. `end` is not included. On a day when the clocks change, every event stands at its time on the clock.
- **Changed events:** give a changed event a new object. An event that you change in place keeps its old title and time in the picture.
- **Now:** pass the server's clock as `now`, so that server and browser draw the same today. `accent` is the color of that mark.
- **Tasks:** `kind: "task"` is due at `start` and shows a ring. A click on the ring calls `onCheck`.
- **Signs:** `repeats`, `busy` (only the time is visible), up to three `dots` and a `flag`. `color` takes any hex color and stays readable in light and dark.
- **Open an event:** a click shows a small card with title, time and place. "Open" in it calls `onOpen` or follows `href`. With `card={false}` the click opens at once. Give every event an `href`, so that Ctrl and the middle button open a new tab. Set `open` to the ID of the open one.
- **Without times:** `times={false}` is for entries that only have days. There is no day with hours then, and the week shows days.

#### Where it stands

- **Address:** `place` says where the calendar opens. From there it moves by itself and calls `onPlaceChange` once it rests. Write that into the address: `push` for another step, `replace` for everything else.
- **Move it yourself:** only a `place` with a higher `go` than before moves the calendar, also to the very same place. Count `go` up for Back, Forward, a link and a button of your own. You can give back a place that the calendar told you as it is; without a new `go` it changes nothing.
- **Height of an hour:** people drag the column with the times, zoom with two fingers, or turn the wheel with Ctrl. A double click on the times resets it. The calendar tells you the height as `hourHeight` in `onPlaceChange`. Keep it per device, not in the address, and pass it in the first `place`.
- **Day and week:** they open at 7:00, or later today when the present would be out of the picture. A swipe to the side goes one page at most and keeps the time of day.
- **Year:** twelve months fill the height, and one movement turns one year. Where the months do not fit, the years roll freely. A dot says that a day has events, and a click on a day or on the name of a month opens that month.
- **List:** the button beside the slider shows what is planned from today on, only days with events. The same button or any step leads back.
- **Phone:** in a place narrower than 560 px a small month with up to three dots a day stands above the events of the chosen day. The width of the calendar counts, not the one of the window. With `onCreate`, that day has a **New event** button, and the floating `primary` of the Workspace gives way to it.

#### Put your own controls into its head

- **Controls:** `headControls` stands before "Today", on every width and also in the first picture of the server. It is the place for one control that chooses what the calendar shows, such as a `Menu` with `icon="filter"`. A button without words gets the look of the button for the list. Say in its `label` what it does and what is chosen, and set `marked` while the choice differs from the default. When the head has little room, the title gives way.
- **Nothing to show:** give `instead` an `Empty`, a `Failed` or a `Loading` while there are no days to show, such as when no calendar is chosen. It takes the place of the days. The head stays, so an open menu in `headControls` stays open and people can choose again. Leave `instead` out for days that are only free.

```tsx
<TimeCalendar
  {...calendar}
  headControls={
    <Menu icon="filter" label={`Choose calendars: ${chosen().length} chosen`} marked={!isDefault()} items={calendars()} />
  }
  instead={chosen().length === 0 ? <Empty fill text="No calendar chosen." /> : undefined}
/>
```

#### Load events as people roll

- **Which days:** `load` names the days that are loaded, loading or failed. `onNeed` asks for days that `load` does not name yet. Those days say that they load, so that they never look free.
- **When it fails:** name the days as `failed`. The calendar says so beside the title and offers "Retry", which calls `onNeed` again.
- **Everything at once:** leave `load` out when `events` holds all there is.
- **Many events:** what does not fit is counted as "+n more", and that opens a list of the whole day.
- **A short first page:** leave events of a full day out and say how many in `omitted`. The list of that day gets all of them from `loadDay`.
- **End of the list:** pass the day of the last event as `lastDay` when your server knows it. Only then, or without `load`, the list says that nothing is planned after it.

#### Let people change events

- **Your answer:** each callback returns a promise. The change shows at once. When the promise resolves, it stays until your `events` show it, also when other events arrive before that. If the promise is rejected, the change goes back and the message of the error shows. Resolve with `false` when the person gave up, such as in your question about a series. Then it goes back in silence.
- **IDs of a series:** whatever someone drags, presses or reads goes on as long as its ID is there. So give each event of a series an ID that it keeps when the series moves. If you cannot know which event is which, such as after someone else moved the series or an answer got lost, give all of them new IDs instead of guessing. Dates are no such IDs: a daily series that moves by a day gives the ID of one event to the next one. A change ends when the event with its ID has other times, or when that ID is gone, so show the new times before you resolve.
- **Move, stretch and copy:** with `onMove`, `onResize` and `onCopy` people drag an event, pull its ends, and drop a copy with Alt. A message offers "Undo", also with Ctrl+Z. Undo calls your callback again with the old times. Events with `repeats` and copies offer none.
- **Quick changes:** a second change of the same event reaches you once your answer to the first one is there. If you reject a change of an event with `repeats`, the changes that wait behind it go back with it and never reach you. Changes of other events do not wait.
- **Create:** with `onCreate` people draw a time, double-click, press the "+" of a day, or hold a finger on it. A small window asks for the title and stays open until the promise settles. What someone typed is lost only through Escape. Offer tasks with `createKinds`, and a form of your own with `onCreateMore`.
- **Another try:** an answer can get lost after your server has saved. `draft.id` stays the same for every try from one window and for its "More details". Send one request key for each `draft.id`, and your server can tell another try from another event. The ID counts only in this calendar, so do not store it.
- **ID of the new event:** resolve `onCreate` and `onCopy` with the event you made, or with `{ id }`. Without an ID the calendar looks for a new event with the same title and time. If your events never hold it, such as behind a filter, it goes 30 seconds after your answer, once other events have come.
- **Rights:** leave a callback out and nothing on the screen offers it. For a single event use `can`.
- **Menus:** `eventMenu` gives the entries of the menu on an event; without any, the menu of the browser opens. `freeMenu` adds entries to those of a free day or hour. A right click there chooses that place as a click does, and a dialog that an entry opens gives the focus back to it.

#### Keys and your own buttons

- **Commands:** `onCommandsChange` hands you the commands of the calendar with their names and keys, such as Today, Go to and New event. Register them with the shortcuts of your page, so that they also work while the focus is outside of the calendar.
- **Focus:** when a question, a menu or a panel of your page closes, the focus goes back to the event it came from, where that stands now. You do not have to do anything for it.
- **Controller:** `controller` hands you `create()` for a button of your own, `createTimes()` for your own form, `dragIn()` for things that people drag in from a list beside the calendar, and `openShortcuts()` for the help.
- **Keyboard in the calendar:** the arrow keys move by day and week, Home and End within the week, Page Up and Page Down by month, or by year in the year. In day and week the arrow keys move by day and hour, and Page Up and Page Down turn the page. The space bar lists the day or checks a task off. Enter shows the card. In the year both open the month. `h` goes to today, `j` and `k` turn the page, `+` and `-` change the step, and `1` to `4` show the day, the week, the month and the year. Alt and the arrow keys move an event, and with Shift its end. Enter or `n` on a day creates. Shift+F10 opens the menu.

<Props of="TimeCalendar TimeCalendarEvent TimeCalendarPlace TimeCalendarPlaceChange TimeCalendarLoad TimeCalendarRange TimeCalendarTimes TimeCalendarDraft TimeCalendarCommand TimeCalendarController TimeCalendarIncoming" />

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
