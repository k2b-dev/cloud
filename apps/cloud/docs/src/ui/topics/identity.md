---
thumbnail: overview
---

# Things and people

Use the same `Mark` for a base, a storage space, a file or a table in the sidebar, in its rows and on its card. Show people with `Avatar` or `Avatar.Stack` and their activity with `Digest`.

## An overview of things

Each Grids base has a card with its mark, figures, contributors and changes over the last seven days. The sidebar uses the same mark. Open an event in the activity panel to see who made the change or which workflow ran. The last card offers templates for a new base. The empty state shows a new installation.

<Example recipe="overview" height="720" default="Bases" />

## The home of one place

One base: key numbers with a short history in `Cells`, then its tables, forms and workflows as rows with the mark of their kind, their figures and their state, then who changed what. Switch the state: a quiet day without anything that needs a person.

<Example recipe="home" height="720" default="Busy" />

## A first start

An app without any data yet: no sidebar, one line in the middle and four cards, the blank way first. Each card previews what it makes (a page, a table, or its sign) and opens the dialog that makes it. Four share a row on a wide screen and stand 2 × 2 on the phone. Switch the state: the first base in Grids.

<Example recipe="start" height="560" default="Notebooks" />

## Colours by name

A thing the person colours, such as a base, a choice of a field or a card, takes one of the nine colours of the data palette: `dataColors` (`blue`, `emerald`, `violet`, `orange`, `red`, `amber`, `zinc`, `cyan`, `rose`, the names of Cloud's resource colours). Store the name and give `dataColor(name)` to `color`: it is a token of the page, the tone on a light page and its light step on a dark one, so a chip's words keep 4.5:1 on its tint in both themes. `useDataColorNames()` says the names in the page's language for a select or a list. `dataColorOf(stored)` reads what an app stored before, a name or the hex of a tone, as the name, so no data has to move.

## Mark, symbol or avatar?

### Mark

- The row, tile or entry stands for a thing: a base, a file, a table, a mailbox.
- The thing has a colour or a picture; without its own, it takes the colour of its kind.

### Symbol

- The row is an action or a plain place, such as "Overview" or "Bin".

### Avatar

- The row stands for a person, or for who did something.

## Parts

Each part in one line. Props are generated from the types of `@k2b/ui/v2`, so this list cannot fall behind the code.

### Mark

Use it wherever a thing with a colour or a picture appears: a project, a file, a table. In a row, pass `mark={{ icon, color }}` to `Row`; use `<Mark>` itself in your own places.

Show the same symbol and colour for a thing everywhere, and take the colour from the data. For a person use an [`Avatar`](/en/ui/v2/identity/avatar); for a plain place such as “Overview” an [`Icon`](/en/ui/v2/identity/icon).

#### Details

- The place sets the size. There is no size prop.
- **Pictures:** the symbol shows while an `image` loads and when it fails, so always pass a fitting `icon`.
- **Videos:** without a thumbnail, pass the address of the file as `video`. The browser shows its first frame: `<Row mark={{ icon: "player-play", video: clipUrl }} lines={[name]} href={fileUrl} />`. An `image` takes precedence, also when it fails to load.
- Set `label` only when no name stands beside the mark.

<Props of="Mark" />

### Icon

Use it to support words, not to replace them. Buttons, rows and menu entries take an `icon` prop; you need `<Icon>` only inside your own text or layout.

Write the [Tabler](https://tabler.io/icons) name without `ti-`. If the icon stands alone, give it a `label`: `<Icon name="lock" label="Private" />`. Leave the `label` out when the words are already there.

#### Details

- `tone` gives a meaning: good, waiting, wrong. Say the same in words, because not everyone sees the colour.
- `color` is for colours that belong to the subject, such as a yellow sun in a weather report. It replaces `tone`. Choose one that is readable in light and dark, for example with `light-dark()`.
- The size follows the text around it.

<Props of="Icon" />

### Cover

Use it for the banner of a place, such as a team page or a public booking page. For a picture of the open item itself use a [`Preview`](/en/ui/v2/content/preview).

Put it directly in the `Pane`, as the first child, so it reaches both edges. Use `slim` above a task such as a form.

#### Details

- `alt` says what the picture shows. Write `alt=""` when it is only decoration, for example right above the name of the place.
- Without a `src` nothing is drawn, so you need no condition around it.
- The picture is cut at the top and bottom to fit. Keep what matters in its middle.
- The room is reserved before the picture loads, so the page does not jump. If it fails, a plain tint stays.

<Props of="Cover" />

### Avatar

Use it for a person or an organisation. In a `Row`, a table column or a chat, pass the person to that component instead of adding an `Avatar` yourself.

Always pass the `name`. The initials and the colour come from it, and they show while a picture loads or when it fails. Set `decorative` when the name stands beside the avatar, so it is not read out twice.

#### Details

- The colour of a name is the same everywhere in Cloud. Pass `color` only for an organisation or a team with its own colour.
- Use `soft` where many avatars stand together, such as beside each message of a conversation.
- `lines={2}` makes the avatar as tall as a row of two lines in your own layout. A `Row` does this by itself.
- `badge` puts a small symbol on the corner of the picture, such as `key` when an API key of the person acted. The words beside the avatar must say the same, because a screen reader skips the symbol.

<Props of="Avatar" />

### Avatar.Stack

Use it for the people behind one thing, such as who has access or who changed it last. Put the most important ones first. If people need to read the names, use a list.

#### Details

- It shows three faces and “+n” for the rest; `max` allows up to five. In a narrow place it shows fewer.
- If the page loaded only some of the people, pass the full number as `total` and write a `label` that contains it, such as “Lea Brandt, Jonas Roth and 238 others”.
- The names are not visible on hover. A page that needs them offers them somewhere else.

<Props of="Avatar.Stack" />

### Chip

Use it for a short word about a thing: its state, a tag, an amount or a chosen value. For one of several values that people switch between use a [`SegmentedControl`](/en/ui/v2/forms-and-input/segmented-control); for an action use a [`Button`](/en/ui/v2/actions-and-menus/button).

Always say the state in words: `<Chip status="warn">Due today</Chip>`. The colour alone is not enough.

#### Details

- **State:** `ok`, `warn` and `bad` ask for attention. `neutral`, `open` and `running` only inform. Use `quiet` in a table or list where every row has a state.
- **Tag:** `<Chip tag color={tag.color}>{tag.name}</Chip>`. Add `compact` in rows and headings.
- **Amount:** `amount="in"` and `amount="out"` add an arrow that assistive technology also reads.
- **Pressable:** `onClick` or `href` on a plain chip. Add `pressed` for one that can be on or off, such as a filter.
- **Removable:** `remove={{ name, onClick }}`. Such a chip cannot be pressed itself. After a removal the focus moves to the next chip.

<Props of="Chip" />

### Dot

Use it for a state beside its word, or to show that something is new. When the state needs more weight, use a [`Chip`](/en/ui/v2/identity/chip).

Without words beside it, a dot needs a `label` such as “Unread”. Otherwise people who cannot see it learn nothing.

#### Details

- `ok` is grey on purpose: a normal state should not attract attention. Use `new` for the green dot.
- An unread row needs no `Dot` of its own; `Row` has `unread`.

<Props of="Dot" />

### Spark

Use it beside a number to show how the number developed. It is not a chart: it has no axes and no values to read. If people need those, use a [chart](/en/ui/charts/sparkline).

Pass the oldest value first. Write in `label` what the bars show, with the numbers that matter: “Orders: up from 12 to 41 in 7 days”.

#### Details

- **Comparing rows:** give all sparks the same `max`. Without it each one fills its own height, and 5 can look as high as 500.
- The bars take the colour of the card or cell around them. Pass `color` only to change that.
- A value of 0 still shows a low bar.

<Props of="Spark" />

### Tiles card

Use cards when people recognise things by their picture, colour or figures, such as projects or templates. When they compare values or search a long list, use a [`Table`](/en/ui/v2/lists-and-tables/table) or a `List`.

Set `variant="card"` and pass the things as `items`. Without a variant you get small tiles for attachments; `variant="media"` shows photos.

#### Details

- **One target per card:** give it an `href`, or `onOpen` for an action. Figures inside such a card are plain text; only in a card without a target can a figure have its own `href`.
- **States:** a figure with `status` gets its colour and symbol. `yours` marks what waits for the reader.
- **A new thing:** `create` adds a last card. Its `choices` are shortcuts, such as templates.
- **Preview:** `preview` shows a small table, a page or a symbol at the top. Keep table cells to about twelve characters. The phone shows the first two columns, so put the important ones first.
- **A fixed number per row:** `perRow={4}` shows four cards, or two rows of two when they do not fit.
- **Long lists:** pass `paging` to load more at the end.

<Props of="Tiles Tile TileStat TileCreate TilePreview" />

### Digest activity

Use it for a history: who changed what and when, or the versions of a file. Pass the newest entry first. With `timeline` the entries are connected and the person and time stand below the sentence. When the list is 700 px wide or more, each entry is one line: the person and the time stand at its end, before an optional place or button. Use that in a side panel and for a full history; leave it out for a short plain list.

Write only the action in `text` and emphasise its object: `<>Added <Text weight="strong">{file.name}</Text></>`. Person, time and place have their own fields.

#### Details

**Who did it.** Pass `person` for the picture and `actor` for the name. For something automatic pass an `icon` and `actor: null`; the entry then says “Automatic” in the language of the page. Leave `actor` out to show no name.

**When.** `time` is the finished text for the reader, such as “Yesterday, 16:20”. `at` is the original ISO value.

**More about an entry.** `detail` makes an entry expandable and shows an arrow. It is a function and runs only when the entry opens. Keep what everyone must know in `text` or `description`.

```tsx
<Digest
  label="Activity"
  timeline
  activity={[
    {
      id: upload.id,
      person: upload.author,
      actor: upload.author.name,
      text: <>Added <Text weight="strong">{upload.name}</Text></>,
      time: upload.latestTime,
      at: upload.at,
      place: upload.folder,
      detail: () => <Text href={upload.href}>Open file</Text>,
    },
  ]}
/>
```

- **Refreshing:** give every entry a stable `id`. Open entries stay open and the focus stays where it was when new entries arrive.
- **Links and buttons:** `href` makes the sentence a link. Put a separate action, such as a download, in `end` and give it a name of its own: “Restore version 2”.
- **Grouped events:** `count` shows how many changes one entry stands for; `tag` shows where it came from.
- **Versions:** mark the one in use with `current`.
- **Keyboard:** Escape inside an open timeline entry closes it and returns the focus to its button.
- **Days, filters and paging** belong to the app. Use one `Digest` per day with `day="Today"`: the day stands quiet over its entries.
- **Very long histories:** draw single entries with `<Digest.Event timeline entry={…} connected />` in a [`VirtualList`](/en/ui/v2/lists-and-tables/virtual-list). `connected` draws the line to the next entry. Keep `open` in the app and update it in `onOpenChange`, because entries that leave the screen are removed. For rows of a fixed height set `lines={2}` on the list and `virtual` on the event; entries with details need a variable height.
- **Loading:** show `<Loading lines={2} lead="timeline" />` for the first page and pass `loadingShape={{ lead: "timeline" }}` to the `VirtualList`. The list then also takes the height of its entries, one line or two.

<Props of="Digest ActivityEntry" />

## Not in v2 yet

- A card or row that shows several pictures of a thing, such as the photos of a folder.
- Live activity that grows while the page is open: render it on the server and refresh the region.

Until they ship, use the nearest part and write `// k2b-ui gap: …` at that place.

## Do and don't

### Do

- Give each thing its mark wherever it appears, with the same colour and symbol.
- Give a kind of thing (table, form, workflow) one colour across the app.
- Write the action once in the timeline. Put the actor and place in their own fields.
- Show a state on a card or row as a chip or a figure with its tone and its word.

### Don't

- Lead a row for a thing with a plain grey symbol when the thing has a colour.
- Use a `Spark` instead of the number it explains.
- Put a second card or a box inside a card.
- Colour a mark for decoration; its colour comes from the data.

A stat longer than its card ends with "…" inside it and shows its whole words on hover. A card's `TileStat` accepts `href` and `onNavigate` for a number with a quiet “›”. Stats inside a tile with `href` or `onOpen` stay plain: the tile owns its target. A stat with `status` or `yours` also stays plain. Omit links to targets already visible on the page.

## Next

[Filter, sort, group](/en/ui/v2/filter-sort-group)
