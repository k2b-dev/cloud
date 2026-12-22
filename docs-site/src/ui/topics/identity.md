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

<Example recipe="start" height="560" default="Notizbücher" />

## Colours by name

A thing the person colours, such as a base, a choice of a field or a card, takes one of the nine colours of the data palette: `dataColors` (`blue`, `emerald`, `violet`, `orange`, `red`, `amber`, `zinc`, `cyan`, `rose`, the names of Cloud's resource colours). Store the name and give `dataColor(name)` to `color`: it is a token of the page, the tone on a light page and its light step on a dark one, so a chip's words keep 4.5:1 on its tint in both themes. `useDataColorNames()` says the names in the page's language for a select or a list. `dataColorOf(stored)` reads what an app stored before, a name or the hex of a tone, as the name, so no data has to move.

## Mark, symbol or avatar?

### Mark

- The row, tile or entry stands for a thing: a base, a file, a table, a mailbox.
- The thing has a colour or a picture; without its own, it takes the colour of its kind.

### Symbol

- The row is a deed or a plain place, such as "Übersicht" or "Papierkorb".

### Avatar

- The row stands for a person, or for who did something.

## Parts

Each part in one line. Props are generated from the types of `@k2b/ui/v2`, so this list cannot fall behind the code.

### Mark

What a thing looks like: its symbol on a tint of its colour, or its picture with a type such as `PDF`; the place sets the size.

For a video without a thumbnail, pass its URL as `video`, for example `<Row mark={{ icon: "player-play", video: clipUrl }} lines={[name]} href={fileUrl} />`. The browser loads the first frame after mount. The symbol stays visible while it loads or if it fails. An `image` takes precedence, so the browser skips the video even if the image fails. A tap on the preview opens the row.

<Props of="Mark" />

### Icon

Use the Tabler name without the `ti-` prefix. Give a standalone symbol a label, as in `<Icon name="lock" label="Private" />`. Omit the label when adjacent text already says **Private**.

<Props of="Icon" />

### Cover

A picture across its place, such as the banner of a place at the top of its page or detail: directly in the `Pane`, from edge to edge, cut to its height with nothing distorted. The height follows the width of the place alone, a third of it from 120 to 180 px, so the server's page already holds the room and nothing moves when the picture comes. `slim` is for a cover above a task, such as a form, that only says where the person is: a sixth of the width, from 72 to 88 px. While the picture loads, and when it fails, a quiet tint fills the room in light and dark. Without a `src` there is no cover at all, never an empty band. Its `alt` says what the picture shows; give `""` when it is decoration, such as a banner right above the name of its place.

<Props of="Cover" />

### Avatar

Use `<Avatar soft name={person.name} />` to show coloured initials on a tint, for example beside each message in a conversation.

Pass the person’s `name` so initials appear while the image loads or if it fails. Set `decorative` when the name is already visible beside the avatar.

<Props of="Avatar" />

### Avatar.Stack

People over each other with "+n" for the rest, as one picture with one name.

<Props of="Avatar.Stack" />

### Chip

Use `<Chip tag compact color={tag.color}>{tag.name}</Chip>` to keep a tag small in rows and record headings. The `compact` option applies only to tags.

Show a short label or status. Include the state in words, as in `<Chip status="warn">Due today</Chip>`. Use `href` for a link or `onClick` for an action.

<Props of="Chip" />

### Dot

A small round dot of a state: an unread row, or something new behind a switcher, such as news in another thread beside a chat's name. With `label` it is a picture of that name for assistive technology; without one it is decoration, so the words beside it say the same.

<Props of="Dot" />

### Spark

A few bars of a short history beside a number or on a card, the last in full colour. Sparks side by side that people compare share one `max`, so the same value has the same height in each.

<Props of="Spark" />

### Tiles card

Things as cards: mark, name, figures, people and a short history; the last card makes a new thing. A card can preview what it holds across its top (`preview`), and with `onOpen` the whole card is one button. `perRow` sets how many share a row.

<Props of="Tiles Tile TileStat TileCreate TilePreview" />

### Digest activity

Use `Digest timeline` with `activity` for a history in a panel or on a full page. Write the action in `text` and emphasize the object with `<Text weight="strong">` or `<strong>`. The second line shows the actor, time and optional place. Omit `place` when the heading already names it. Give each event a stable `id` to keep its focus and expansion when a newer page arrives.

Pass `person` for a face and `actor` for the name. An automatic event uses `icon="code"` and `actor: null` for a localized label. Omitting `actor` leaves the name out. Pass the localized `time` and the original ISO value as `at`. The timeline owns the 12 px side insets. Put it directly in the pane or section.

```tsx
import { Digest, Text } from "@k2b/ui/v2";

<Digest label="Activity" timeline activity={[{
  id: upload.id,
  person: upload.author,
  actor: upload.author.name,
  text: <>Added <Text weight="strong">{upload.name}</Text></>,
  time: upload.latestTime,
  at: upload.at,
  place: upload.folder,
  detail: () => <Text href={upload.href}>Open file</Text>,
}]} />
```

A `detail` function makes the row expandable and runs when it opens. Escape from the open timeline entry returns focus to its disclosure button. Hovering or focusing the main action emphasizes the object. Set `count` for grouped changes and `tag` for the source. Keep essential facts in the sentence or its visible `description`. Put a separate action such as a download in `end`. Set `href` on a linked event and use `onNavigate` for in-place navigation. Put other links outside that link.

For a plain activity list, leave out `timeline`. Its actor precedes the sentence and its metadata can sit beside it on a wide screen.

Give each action a distinct accessible name. When a refresh replaces a focused control, the event with the same `id` restores focus to the matching control in the same part of the row. A link must still point to the same address. If the match is ambiguous or the action disappears, focus returns to the disclosure button or the row itself.

For long feeds the app supplies the day groups, filters and paging. Use `Digest.Event timeline` with one `entry` and set `connected` when the next event belongs to the same group. Keep `open` with the event ID and update it from `onOpenChange` to preserve an expanded row across unmounts.

For fixed-height entries in `VirtualList`, set `lines={2}` on the list and pass `virtual` to `Digest.Event timeline`. The list owns the list item role. The two lines truncate independently. Use a variable-height list for expandable details.

Use `<Loading lines={2} lead="timeline" />` while the first page loads. Pass `loadingShape={{ lead: "timeline" }}` to `VirtualList` to keep the same text and marker positions when loading more events.

Use `current` to mark the version in use. The disclosure button then exposes `aria-current`. Its `toggleRef` receives the actual button if the application needs to restore focus after replacing the file. Put independent actions in `end` or inside `detail`. They remain reachable without toggling the event.

**Migration from the former activity list and card.** Import `Digest` and `ActivityEntry` from `@k2b/ui/v2`. Replace the old visible `detail` with `description` and the expandable `details` with `detail`. Use `Dialog` to show the full list and `Section` for each day. The application groups repeats on the same local date, formats the time and supplies any permitted actions. A short preview and the full history use the same entries.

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
