# Calendar

`Calendar` renders portable day, week, month, year, and compact mobile-month
views, and hosts views an application adds, such as a
[Timeline](/en/ui/content/timeline). The application owns the selected date
and view, canonical URLs, event data, permissions, and editor flows.

## Use Calendar

Use it for schedules that need timezone-aware placement, all-day and timed
events, or direct manipulation. Keep date and view state in the URL when the
calendar is a primary application surface.

A calendar is a daily tool. Use color to help people find their entries, and
let them change an entry where it stands. Try an unusual idea as a clickable
prototype before it becomes part of `Calendar`.

On a v1 page the calendar is a card with its own edge and rounded corners. In
a v2 screen, put it in a `Canvas`: there it lies flat, without an edge or
corners of its own, so the lines of the structure around it stand once.

Day groups and event details inherit the section heading level: `h2` on a
page, `h3` inside a v2 `Dialog`. Set `headingLevel` (2–5) when the host places
the calendar deeper in its outline. People and links in an event detail
use the next level.

## Import

```tsx
import {
  Calendar,
  type CalendarAttendee,
  type CalendarCommand,
  type CalendarController,
  type CalendarCustomView,
  type CalendarDayBadge,
  type CalendarEvent,
  type CalendarEventColor,
  type CalendarEventLink,
  type CalendarEventRenderContext,
  type CalendarEventTimeChange,
  type CalendarExternalDrag,
  type CalendarLabels,
  type CalendarProps,
  type CalendarQuickCreateControls,
  type CalendarRange,
  type CalendarRecurrence,
  type CalendarResource,
  type CalendarSelectionControls,
  type CalendarView,
} from "@k2b/ui";
```

## Events

Every `CalendarEvent` has an `id`, `title`, and `start`. `end` and `allDay`
control placement. `color` accepts the shared semantic palette; `colorHex`
supports an application-defined calendar color.

An event is a light neutral surface with neutral text and a 1px edge in its
color; the edge carries the category, never the text or a dot. The calendar
darkens the edge on the light theme and lightens it on the dark theme as
needed, so any `colorHex` keeps at least 3:1 against the surface. All-day and
multi-day bars add a soft fill of their color and a bolder title, so they
read stronger than a one-day entry. Selection doubles the edge inside and
tints the surface; nothing changes size.

Four fields cover what most applications drew with `renderEvent` before, the
same in every application:

- `icon` is a Tabler class such as `"ti ti-truck"`. It leads the title in the
  color of the edge; a phone's month cell leaves it out.
- `attendees` (`{ name, src?, status? }`) show as faces where there is room.
  A week or day band shows up to three and then "+n", and the day list shows
  one. The compact month shows none. The time always stays whole; faces give
  way first. Without `src`, a face shows initials. The accessible description adds
  how many people there are.
- `links` (`{ label, href, icon? }`) show only in the entry's detail, never
  inside the entry, which is a link or button itself. Week and day bands and
  the day list show how many there are with a quiet link icon; the month does
  not.
- `data` (`Record<string, string>`) adds host attributes to the entry's
  element: `{ spaceItemId: "Item01" }` becomes `data-space-item-id="Item01"`.
  Keys are camelCase letters and digits; the calendar leaves out other keys
  and keys that start with `calendar`, which belong to it.

`checked` marks a to-do or deadline in every view. `true` strikes the title
through, also in the month. `false` turns the entry red once its time has
passed, with a soft red fill and a red edge, and the accessible description says
"overdue". The day and week views with `dayHours` also draw the check.

Without `onEventActivate`, activating an entry opens the calendar's own
detail: title, time, place, description, people, links, and "Open" for its
`href`. It lies beside the entry, rises from the bottom on a phone, and closes
with Escape or a click outside; the focus then returns to the entry. A click
with a modifier on an entry with `href` still opens the link, for example in a
new tab. With `onEventActivate` the host opens the entry, and the calendar
draws no detail.

Optional event detail includes `meta`, `description`, `location`,
`calendarName`, resources, and recurrence metadata. `display:
"background"` renders a non-interactive time range as a soft fill without an
edge. `display: "marker"` draws a point in time, such as a deadline, on the
plain surface with a dashed edge instead of a solid one; hover and selection
tint it like an event. `href` or `getEventHref` makes an event a canonical
link. Hover darkens the surface of an event that opens or links; it never
moves the event or adds a shadow.
The visible content names each event, including custom content and its visible
time format. Its accessible description adds the complete time or date range,
people and link counts, and nonvisual state.
`accessibleDetail` adds short text to that description for state
that its content shows only visually, such as a priority flag in a custom
`renderEvent` output.

`description` is optional plain text. The default timed-event card shows up to
two lines when its duration is at least 90 minutes; compact, all-day, and
smaller cards omit it. Applications that store Markdown or other rich text
should pass a short plain-text preview instead of the source markup.

`renderEvent(event, context)` receives the event and normalized `CalendarEventRenderContext`, including
the effective start, end, duration, time label, compact or fill state, and in
the month view the `leadingTime` to show before a one-day entry's title. In
the day and week views with `dayHours`, `context.timeline` is set; render the
title in `k2b-calendar-event__title` and the time in `k2b-calendar-event__meta`
there, so the views size them, and show `context.remaining` after the time of
the running event. `context.checkbox` says the calendar draws the event's
checkbox, so the content leaves its own out. A small icon such as a priority
flag takes `k2b-calendar-event__flag` and sits at the top right of a band.
Custom output must retain useful visible event text. Entries of the month
view and its day list are always `compact` and one line high, the height of
a lane: render a single line there, title first, or the lane cuts the rest
off. Put state that the line shows only as an icon into `accessibleDetail`.

## Views and navigation

Weekend shading follows the locale's week data in month, week, and phone month
views, with Saturday and Sunday as the fallback. Day and year views keep their
existing backgrounds without weekend shading.

`view` accepts:

- `day` for one timed column;
- `week` for seven timed columns;
- `month` for the standard month grid;
- `year` for a compact twelve-month overview;
- `mobile-month` for a bounded month picker with the selected day's agenda.
  Its weeks are compact rows at least 44 px (2.75rem) tall instead of the
  month view's full height, so the agenda follows close below the grid.

Without `dayHours`, a week needs 40 rem: 36 rem shared by its days plus the
hour gutter. A day view's single day needs 12 rem per overlapping lane.
A narrower calendar, such as one beside the detail panel or on a phone,
scrolls the hours sideways inside its rounded frame. The day and all-day rows
follow, the hour gutter stays in view, and the vertical scrollbar stays at the
frame's edge. An event or day that is selected or focused at the start edge
stops beside the hour gutter, not under it. The "+n" of overlapping events
opens its list as a popover beside it, over the hour gutter and inside the
window, so a narrow calendar does not cut it. A press outside or Escape closes
it.

The head starts with "Today ‹ › title": the title comes last, so a longer
month or week name never moves Today or the arrows. `toolbarContent` follows
the title, and the views and `toolbarActions` end the row.

The title zooms out. In the day and week views it opens the month at the shown
day, or the year when `views` has no month. In the month view it opens the
year, and in the year view it opens Go to. It is a link when the host pages by
links (`getDateHref`), otherwise a button that switches the view the same way
the view switcher does. Its text stays where it was; a custom view's title
stays plain text.

`toolbarContent` can also be a function receiving `{ weekLabel }`: the localized
ISO week label of the first visible day in week view, or `null` in other views.
It follows the same live visible-day state as the grid corner, including a
Sunday-first week. Keep the title's width reservation when placing it after the
title, so paging across a year boundary leaves its position stable.

For a host menu, set `shortcutsButton={false}` and call
`controller.openShortcuts()` on the controller received through `controller`.
Focus the host menu's trigger before opening it so closing the dialog returns there. Existing calendar
commands and their keys are unchanged; the host registers its own help key.
The returned promise resolves on close. A menu that manages its own focus return
can focus its trigger again after awaiting it.

Limit the switcher with `views`, or leave it out with `viewSwitcher={false}`
when the page shows the views elsewhere, such as tabs in its head; the view
commands stay. Below a 40 rem wide head, such as on a phone, the head is one
row: Today, the arrows, the title, which ends in "…" before anything moves to a
second row, and the views as a menu that names the view on screen
("Week ▾"), never a segmented control. `toolbarContent` that does not fit
beside them takes a second row; it never covers an arrow. The button opens its list through
`popovertarget`, and the views in it are the switcher's links, so the server's page
switches views before any script runs. `getDateHref`, `getViewHref`, and
`getEventHref` keep navigation functional in the server response.
`onNavigate` progressively enhances those links after mount.
For commands that follow a view or date URL, `onNavigateHref` takes precedence.
Otherwise the calendar uses the installed `@k2b/ssr/nav` page swap in its scope
and opens a document outside that scope or without a page swap.

### Add a view

`customViews` adds views after the built-in ones, each with a `value` and a
`label`. While `view` is one of them, the calendar keeps its header and
`toolbarContent` and shows `children` as the body; `events` are not drawn.
The header names the day of `date` and pages by one day, as in the day view,
or by `days` when the view sets it, such as 14 for a two-week list.
The view's value reaches `getViewHref`, `getDateHref`, `onViewChange`, and
`onDateChange` like a built-in one, and JSX infers its type from
`customViews`. The application renders the body from its own data, for
example a `Timeline` of the loaded days.

```tsx
<Calendar
  view={view()}
  customViews={[{ value: "timeline", label: "Timeline" }]}
  date={date()}
  events={events()}
  getViewHref={(next) => `?view=${next}`}
  getDateHref={(next, current) => `?view=${current}&date=${dateKey(next)}`}
>
  <Show when={view() === "timeline"}>
    <Timeline items={items()} from={range().from} to={range().to} />
  </Show>
</Calendar>;
```

### Month view

The month view is a grid of selectable days (`role="grid"`, each day a
`gridcell` with `aria-selected`). A click or tap on a day selects it and never
navigates. A drag across days, or Shift with a click or an arrow key, selects
a range; the selection shows as one tinted band with stronger ends and an
inner line. The arrow keys move the selection; Home and End go to the start
and end of the week, Page Up and Page Down to the same day of the previous and
next month, or to that month's last day when it is shorter; the previous and
next buttons step a month the same way. Escape closes an open popover first
and then clears the selection. A range takes a mouse or the keyboard; on a
touch screen a tap selects one day.

Without `range`, the month view shows one month and pages: the arrow keys
page at the edge of the grid, and a new month starts without a selection.

With `range`, the month view scrolls through the weeks of `range` from top to
bottom, without stops. Six rows share the height below the weekday row,
which stays in place, so a month shows all of its weeks when it opens, also
when it needs six. The week in the middle of the view sets the month in
focus by its middle day (Thursday when weeks start on Monday): the header
names that month, and the days of other months are dimmed. Each 1st names its
month, such as “Nov 1” or “1. Nov”. While the weeks glide by, a label names the
month in focus and leaves once the view rests; phones leave it out.

- The previous and next buttons, J and K, and Page Up and Page Down move one
  month and put the week with its 1st on top; quick repeated steps add up.
- Today goes to today's month the same way, scrolls on when today lies below
  the visible rows, and lets today's number pulse once. With reduced motion
  every move is instant and nothing pulses.
- Go to shows the month of its day, and that day when it lies further down.
- The arrow keys scroll their day into view, also across months. The
  selection, the focused day, and an open popover stay while the view scrolls.
- A drag across days or of an entry scrolls at the top and bottom edges once it
  has been in the middle of the view, however quick it is. A drag along the
  first or last row alone keeps the view still.
- The Today button points up or down until more than half of today's week is
  in view, and shows a calm dot then.

Near the first or the last loaded week, scrolling calls `onLoadEarlier` or
`onLoadLater` once for each range; extend `range` and `events` there, and keep
the shown `events` until the new ones arrive. Weeks that arrive above the view
do not move what the reader sees. A step to a month past the loaded weeks
asks for them the same way and moves there once they arrive; the reader's own
scrolling ends the wait. Return a promise from `onLoadEarlier` or
`onLoadLater` to mark an end: when it settles without moving that end of
`range`, steps past it go through `getDateHref` or `onDateChange`, as they do
without these callbacks. `onVisibleDateChange(date, last, focus)` reports the
first and the last day of the weeks more than half in view, and `focus`: the
first selected day in the month in focus, else `date` when it lies in that
month, else today when it lies there, else that month's 1st. It reports once the view opened and
whenever one of them changed, for example to keep `focus` in the URL or to
count what is in view. A `date` that names the reported `focus` keeps the
view in place; another `date` shows its month as soon as `range` covers it.
The year and the compact mobile-month views ignore `range`.

The day view is a deliberate step, never a side effect of a click:

- the view switcher opens the day, week, and year views at the first
  selected day;
- the menu of a day ends with “Open day” and “Open week”;
- the day list behind “+N” or Space has an “Open day” button;
- with `withWeekNumbers`, each week number opens its week.

They use `getDateHref`, or `onViewChange` and then `onDateChange` with the
day and the view when the host has no links, and appear only for views in
`views`.

Creating works on the selection:

- `renderQuickCreate(range, { create, close })` renders the content of the
  quick create, a popover at the selection. After a mouse click on a day it
  opens quietly: the grid keeps the focus, the arrow keys move the selection
  and the popover with it, and Space still opens the day list. Tab moves
  into it, and so does any other character, N included, as the first letter
  of its first field. After a drag across days, a double-click, Enter, or N
  it opens with the focus in its first field. On a touch screen a tap only
  selects; a second tap on the selected day opens it. Escape or a click
  elsewhere closes it and keeps the selection. The application owns the
  form, calls `close` after saving, and receives in `create` what a menu
  entry asked for; a `close` that comes after another quick create took its
  place, such as at the end of a slow save, does nothing. A `close` returns
  the focus to the day only while it is still in the quick create; when the
  person moved on, the focus stays where they went and a newer selection stays
  in place. It never shifts the layout of the grid.
- `selectionMenu(range, { quickCreate })` returns the application's entries
  of the menu that a right-click, a long press, the Context Menu key, or
  Shift+F10 opens on a day. The calendar heads them with the day, or the
  range and its number of days, and adds “Open day”, “Open week”, and, for a
  range, “Clear selection”. `quickCreate(create)` opens the quick create at
  the menu's days with the focus in it. A press inside the selection acts on
  all of it; elsewhere it selects the day under the pointer first, also on a
  bar that spans several days. Escape closes the menu and returns the focus
  to the pressed day. Without the prop the menu holds the calendar's own
  entries; only a host that can open no other view leaves the browser its own
  menu. Entries that are links or buttons always keep the browser's menu.
- `onSelectionChange(range)` reports every change of the selected days, and
  `null` when nothing is selected, also when another view replaces the month
  view, for actions outside the grid such as a toolbar button that creates
  on the selected days.
- Without `renderQuickCreate`, Enter and a double-click call
  `onSlotActivate` with the selection.

Every range these props receive is all-day: `start` is the first day's
midnight and `end` the midnight after the last day.

All-day and multi-day events are bars: one bar per week row, in a lane it
keeps on all of its days, with its title in each row it reaches. Where the
row cuts the event off, the bar ends in a torn, zigzag edge. When the bar has
room for its title and a date, the torn end names where the event continues,
for example “until 13” and “from 7” (“bis 13.” and “seit 7.” in German), with
the month when that day lies outside the shown month (“until Nov 3”); a
narrow bar leaves the date out. A bar's accessible description names the whole
range, for example “Fair setup, October 7 to October 13”. Pointing at one bar
of an event highlights its bars in the other rows. One-day events stack below
the bars of their day in start-time order and show the start time before the
title, which `renderEvent` receives as `context.leadingTime`.

Each cell draws as many rows as fit its height. A day with more
entries gives its last row to “+N more”, which counts every entry of the day
that is not drawn, hidden bars included; days that fit keep all their rows.
A bar is drawn only when it fits on every day it covers, so a count never
cuts it. “+N more” and Space open the day list: every entry of the day, “Open
day”, and, with `renderQuickCreate`, “New event”. The cells' size depends
only on the grid, never on their content, so resizing changes the counts and
moves nothing. The stylesheet picks the row count from the cell's height
with container queries, so the server's picture is already the final one and
hydrating changes no entry and no count.
On a narrow screen the entries keep their titles at a tighter padding, and
the count shows only “+N”. Dragging a bar with `onEventDrop` moves the event
by as many days as the pointer moved and highlights the days it would cover.
No drag in the calendar selects page text.

`mobile-month` keeps its compact picker: its days link to their agenda
through `getDateHref`, and colored dots stand for the day's events.

### Day and week views with `dayHours`

`dayHours={[6, 22]}` gives the day and week views waking hours. A day then
runs from 06:00 to 06:00 of the next day: the night after 22:00 belongs to
the day before, so an event from 23:00 to 01:30 stays one band of its
evening, and a deadline at 00:30 belongs to the evening too. An event under
24 hours that crosses the day start, such as 05:30 to 06:30 or 22:00 to 09:00,
shows with its time in both days: in the night of the day before and at the
top of the day it ends on. Without
`dayHours` the views keep their midnight grid with `startHour`, `endHour`,
and the visible hours.

- **Nights** fold into one slim row unless an entry lies in them. A night
  with an entry opens at half the height of a waking hour below a bar that
  names it, such as "Night · Fri 9 → Sat 10", and folds again with that bar
  or, in the week view, with the moon in the hour column. A folded night
  lists its entries as chips with their time; a to-do keeps its checkbox
  there, and in the week view the arrow keys reach the chips after the
  waking hours.
- **The day view** scrolls through the loaded days. The calendar header
  names the month of the first visible day. Each open day keeps its heading
  at the top and reserves one line for all-day entries, so the first entry
  can load without moving the hours. More entries add lines.
  Within each calendar week, consecutive empty days share one button.
  The date or range, “Nothing planned” and a chevron fit on one line.
  A date whose hours before `dayHours[0]` hold an entry has a row of its own
  that says “Nothing planned from 06:00”: that entry stands in the night above.
  The hover and focus area extends a little beyond the text on both sides.
  Tap anywhere on the row or press Enter or Space to open its days.
  Keyboard focus moves to the first day's heading button. The up chevron
  in any expanded day's header folds the empty days that opened together
  and returns keyboard focus to the row. Today, the day opened through
  `date` and days with entries or omitted counts stay open. Go to opens
  its target on its own. A host writing the first visible date back into
  `date` leaves the choice of folded rows alone.
  Selecting a date heading marks it with a check and “Selected”. This sets
  the day for the next new entry. Select it again to clear the selection.
  Folding a row clears any day or time selection it would hide.
  Each additional empty week adds a row to scroll to. Days that join a row
  at either end leave focus on its button. Folded rows scroll freely.
  The wheel slows within 72 px of an open day's start. A scroll that rests
  within 40 px (88 px after a touch) glides onto it. A thin line under the
  heading fills as the day reaches the top. Previous and Next glide to the
  adjacent day or row. Today brings the current time into the upper third
  of the view.
- **The week view** is a strip of the loaded days, seven to a screen or three
  on a phone, with the hours in a column that stays on the left. A trackpad,
  Shift with the wheel, or a finger scroll it sideways; each gesture keeps the
  axis it started on, and the strip settles on the nearest day start once it
  rests. A scroll without a gesture, such as an event scrolled into view,
  settles on the next day start in its own direction, so what it brought into
  view stays there. The previous and next buttons move to the start of the week before or after,
  and Today returns to this week, on a phone to today within it. Nights open
  for the whole strip when an entry of the shown week lies in one. The all-day
  row is as high as the weeks in view need, at least one line, so a week that
  loads off screen moves nothing, and neither does an entry that arrives for an
  empty row. It opens at the start of the week of `date`, or on a phone
  at that day within its week.
- **Entries.** Timed events are bands as long as they last, filled in their
  color with a fine 1 px edge of the same hue all around and no stripe at
  their start, with their time; the running one keeps its one even tint,
  draws its edge stronger, and says what is left, such as "27 min left",
  while the now line crosses it. A past entry keeps its edge and mutes its text. `display:
  "marker"` draws a deadline with a time as a dashed line with a pill, red with
  a soft red fill once an unchecked one is overdue; pills that
  would cover each other, such as two to-dos due at 17:00, sit side by side,
  the earlier one on the left, and each line stays at its own time. An all-day
  event, a timed event of 24 hours or longer, and a date-only marker sit in
  the all-day row; in the week view a long event is one bar per week with a torn
  edge and, where it has room, "from 20" and "until 27". With `onEventDrop`,
  dragging an entry of the all-day row moves it by whole days and keeps it
  all-day: the week highlights the days it would cover, the day view the
  all-day line of the day it would land on. A move of a few pixels is a click,
  and a finger scrolls as on every other entry.
- **Crowded hours.** At most two bands stand side by side at any time, on
  every screen, so the server's picture stays. The entries that find no place
  collapse into a "+n" at the end of the column where the first of them
  starts; "+n" closer than its own height joins the one above, and a band that
  a "+n" reaches leaves it room. Its name starts with what it shows, such as
  "+2 more events from 10:15"; it opens a list of a color dot, the start time
  and the title of each, named without the "+", towards the days, and Escape
  or a second press closes it. On a phone's week a later band lies over the
  earlier one, indented by 1 rem with a line of the page between them; the
  earlier band's title and time end above it, and bands that start closer than
  a title line stay side by side.
- **Titles and times.** A band's title takes whole lines, at most two, with
  the time below it when a line of it fits too. Two lines end with "…" once;
  a long word is hyphenated in the page's language. One line is one line of
  text cut by its letters with "…"; when the time finds no line below such a
  title, it stands beside it as far as there is room. The time is its start, "–end" and what is
  left of a running entry, each whole: a narrow band shows the start alone and
  never cuts a time inside its digits. The ghost of an entry that is drawn or
  dragged chooses its form by its drawn height as a band does, so an entry
  keeps its form while it is dragged, and its time is never cut.
- **Checkboxes.** An event with `checked` shows a small ring in its edge color
  in the line of its title, outlined while open and filled with a check once
  done; it never lies on the entry's edge, and checking it moves nothing. On a
  touch screen it reaches 44 px without taking room. `onEventCheck(event,
  checked)` makes it a checkbox control, and Space on the entry checks it as
  well. The check draws itself and the title strikes through until the host's
  events agree; when `onEventCheck`
  returns a promise that rejects, the box goes back. When the reader checks
  off the last open entry due today, today's heading says "All done for
  today" for about two seconds, in the place of its note, so nothing moves.
- **Free time** between the timed entries of the waking hours is labelled
  from an hour on with a quiet tinted pill of text only, such as "1 hr 15 min free", and stands out from three
  hours on. Shorter free time shows only while something is dragged into it. Activating it opens `renderQuickCreate` with that time, or calls
  `onSlotActivate` without it: a gap up to two hours whole, a longer one for
  an hour from its start, and a free morning from 09:00. In the week view
  free time shows in the column under the pointer or the focus, or after a
  tap on a touch screen. A click on empty time selects an hour, a
  double-click or a drag creates; a second tap on a touch screen proposes an
  hour with handles for its start and end. A finger draws after a long
  press, so a swipe still scrolls; the edges scroll while it draws. Drawing
  shows the live length, such as "14:00–15:30 · 1 hr 30 min", as a ghost
  entry on 15 minutes, with Shift on 5, and moves nothing; releasing opens
  the quick create at that range, and Escape cancels. On focused free time,
  Shift+Down and Shift+Up move the end of its proposal by 15 minutes; the
  ghost shows the range, a screen reader hears it ("Tuesday, October 6,
  10:00–11:30"), and Enter creates it. Drawing needs `renderQuickCreate` or
  `onSlotActivate`, the same contract as the rest of creating.
- **Dragging in.** `controller.dragIn(event, item, onDrop)` follows a pointer
  that pressed an entry outside the calendar, such as a task in a list below
  the day view: the entry follows the pointer, the free time under it says
  "fits" or how much is missing, and `onDrop` receives the time where it is
  released. A mouse drags at once, a finger after a long press. Mark the
  element the finger holds, such as the list row, with
  `data-calendar-drag-source`: it lifts while it is held, and the stylesheet
  turns off text selection and the system's long-press callout on it, so a
  link preview cannot take the hold over. A hold that ends without a drop
  leaves the page scrolling as before. `dragIn` stays the calendar's own drop into free time; [`DragSource` and `DropTarget`](../actions/drag-and-drop) handle drops elsewhere.
- **Now** is a line across the day with the time beside it; the header of the
  day says what starts within the hour, such as "Planning in 12 min".

`range` names the days of `events`, from `from` up to `to`, which is
exclusive: the start of the day after the last one. Without it the views
cover the day or the week of `date`; the month view reads it as described
above. Near the first or the last loaded day, scrolling toward it calls
`onLoadEarlier` or `onLoadLater` once for each range; extend `range` and
`events` there. Days that arrive above the view do not move what the reader
sees. In day view each callback also adds a button at its end of the list.
The button names the boundary date and works even when all days fit on
screen. Return a promise that settles after updating the range. If the
range ends there, the button can open the adjacent day through
`getDateHref` or `onDateChange`. A rejected load offers a retry.

`onVisibleDateChange(date, last, focus)` reports the first and the last
day on screen, with the first as `focus`, once the view opened and whenever
scrolling changed them, for example to keep the first in the URL or to count
what is in view; the header title, the view switcher, and the previous and
next links follow the first too. A week grid under `display: none` reports no
visible dates. When shown again, it keeps the reader's day and hour while that
day is still loaded and `date` is unchanged; otherwise it opens at `date`.
Navigation accepted while hidden opens its target when shown. A grid first shown
after mounting hidden also opens at `date`. Returning to the last reported
day cancels a pending report for another day. A `date` outside `range` puts its day on
screen as soon as `range` covers it, so a host may change `date` first and
load the days after. A `date` that names the first day on screen keeps the
reader's place, so a host that writes the reported day back into `date` does
not move the view.
`onSelectionChange` reports a selected hour or day of these views as it does
the month's days.

The server renders the shown day or week; the views take their first
position once they mount.

### Shortcuts and the Today button

In the day and week views with `dayHours`, the Today button shows an arrow
toward today, left or right in the week and up or down in the day view, or a
calm dot while today is on screen. The continuous month view points up or
down until more than half of today's row is visible. The icon keeps its
place, so the button never changes its width. Paged month and the other
views keep a plain Today button.

`onCommandsChange(commands)` receives the calendar's commands for the host's
shortcut dispatcher, command palette, and help: Today (H), Next (J),
Previous (K), the views (1 to 4), and Go to (G), which reads a date such as
"3/15", "15.3.", "March 15", or "2027-03-15", a weekday such as "Friday" or
"next Fri", a month such as "March", or a week number such as "W 12", in
English or German. Pass the application's own in `commands`, such as New
event (N); the calendar includes them. With `onCommandsChange` the header
shows a keyboard button where a pointer can hover, which opens a dialog with
the same list and the arrow keys beside J and K. `controller`
receives `quickCreate(create)`, which opens the quick create where a new
entry fits (the selection, today at the next full hour while today shows, or
09:00 of the first shown day), and `createTarget()`, which returns that
time. The year view has no quick create, so `quickCreate` does nothing there.

While the month's quiet quick create waits for typing, the calendar publishes
its commands and those of `commands` without their single keys, so the first
letter typed at a selected day starts the title; Ctrl and Meta combinations
stay. With `onCommandsChange` the left and right arrow keys page like K and J
while the keyboard is in the calendar or nowhere, unless something there uses
them, such as the grid of the week or the month, or a text field.

On a device with a coarse pointer, the previous and next buttons accept taps
in the same invisible 44 px area as other buttons, following the
[touch target contract](/en/ui/actions/buttons#touch-targets); their visible
size stays the same.

Use `onDateChange`, `onViewChange`, and `onEventActivate` only when client state
is appropriate. `navigationPending` exposes loading state without replacing
the canonical links.

## Date and layout policy

`dateConfig` passes the `@k2b/stdlib` date context. `timeZone` and
`firstDayOfWeek` are convenience overrides. `withWeekNumbers` adds week
labels. An explicit `dateConfig.locale` wins; without one the calendar
inherits the render locale from `LocaleProvider` or the browser's
`<html lang>` (see the Locale and formatting page). The timezone never comes
from the locale context.

Day and week views accept `startHour`, `endHour`, `visibleStartHour`, and
`visibleEndHour`. `hideAllDay` and `allDayMaxHeightRem` control the all-day
lane. `selectedDate`, `selectedEventId`, and `dayBadges` add host-owned
selection and compact status context.

When the host sends only part of each day's events, `omittedByDay` supplies
the number of entries it left out, keyed by `YYYY-MM-DD` like `dayBadges`.
Month and mobile-month overflow counts add these to the supplied events that
do not fit. A day with omitted entries shows "+N" even if every supplied
event fits or none were supplied. Only positive integers count; other values
are ignored. Day and week views show omitted counts beside the date heading,
without assigning a time to entries the host has not sent. With `dayHours`,
overlapping timed entries retain their own overflow buttons.

`loadDay(dayKey, signal)` optionally supplies the full list behind every
month, day, and week overflow opening. It replaces that list with the returned
entries, including those absent from `events`; it does not change the grid.
The popover shows list placeholders while loading and an error with Retry
when loading fails. Long lists scroll inside the viewport while the date title
stays visible. Tab reaches each entry; Escape returns to the overflow button
that opened the list. Closing aborts the signal and discards late answers;
opening again loads again, without a cache. The loader runs only in the
browser when a list opens. Without it, overflow lists keep showing their
supplied entries. Mobile-month keeps its link to the day agenda.

Use `planCalendarSnapshot` on the server to bound the events you send. It
shares the Calendar’s date normalization, spanning-bar layout, month fitting,
and capped time-band layout. Pass the same date, range, timezone, week start,
and `dayHours` as the Calendar. Its `shownIds` select the supplied snapshot;
pass its `omittedByDay` straight through. An entry drawn on any included day
stays in the snapshot on all its days. The returned counts exclude those
retained entries, so they are not counted twice.

```tsx
const snapshot = planCalendarSnapshot({
  view: "month", date, range, events: allEvents, timeZone: "Europe/Berlin",
});
const ids = new Set(snapshot.shownIds);
<Calendar
  view="month" date={date} range={range} timeZone="Europe/Berlin"
  events={allEvents.filter((event) => ids.has(event.id))}
  omittedByDay={snapshot.omittedByDay}
  loadDay={loadFullDay}
/>;
```

The planner keeps every entry that can appear in an initial month cell from
one row up to `MONTH_MAX_LANES` (16), including the overflow lane. Hiding a high spanning
bar in a shorter cell can reveal singles that the tallest cell hides, so
planning only the tallest cell would change its overflow count. Time views
keep `CALENDAR_TIME_MAX_LANES` (2) overlapping bands and count the rest.
Shorter month cells choose their entries and counts from the same snapshot.

Time planning requires `dayHours` and keeps the spans and markers alongside the capped bands. Its per-day
omitted count appears beside the date; any supplied timed overlaps retain
their own overflow buttons. The planner reads no viewport, current clock,
Solid state, or DOM. Without `range`, it plans the month, week, or day of
`date`; with `range`, it plans that range, including the month’s padding days.
Supply the full set of overlapping events for that range. The constants are
also public for callers that need to describe the limits; neither is a daily
event limit.

The day and week views mark their own scroller with `k2b-detail-trail`, so
applications add nothing beside an
[AppWorkspace detail panel](/en/ui/layout/workspace#detail-and-panel).
Without `dayHours`, that is the hour scroller,
`k2b-calendar-time-grid__scroll`; with `dayHours`, it is the strip of days
in the week and the stream of days in the day view.
Under an open waiting drawer, the week keeps the width of its days and
scrolls sideways, with its day header and all-day row. Selecting an event
scrolls its day out beside the drawer. With `dayHours`, the strip then
settles on the next day start or day end at the drawer in the direction it
scrolled, never back over the event, so the event stays whole beside the
drawer, also in a lane of overlapping events. The day view narrows into the space beside the drawer, so the hours
stay in view. Without `dayHours`, a day with three or more overlapping events
scrolls at 12 rem per lane. The month view keeps its full width under the
drawer.

## Interaction

The following callbacks enable matching interactions in browser code:

- `onEventDrop` moves an event;
- `onEventCopy` copies an event that is dragged with Alt (Option on a Mac);
- `onEventResize` changes a timed event duration;
- `onEventActivate` activates an event;
- `onSlotActivate` activates an empty time range, or the selected days of
  the month view when it has no `renderQuickCreate`.

Set `eventActivation` or `slotActivation` to `"double"` only for dense editing
surfaces that deliberately reserve single click for selection. The month view
always reserves a single click for selecting days, whatever
`slotActivation` says. Both default to
`"single"`. The component does not delay single-click callbacks to guess
whether a second click will follow.

`onEventActivate(event: CalendarEvent)` receives the selected event.
`onEventDrop(event, next)` and `onEventResize(event, next)` receive the original
event and `{ start: Date; end: Date; allDay?: boolean }`.
`onSlotActivate(slot)` receives that time-range shape alone. All return `void`.
The host validates permissions and persists changes.

`onEventCopy(event, next)` takes the same arguments as `onEventDrop` and needs
it, because `onEventDrop` starts the drag. When Alt (Option) is held as the
entry is let go, the calendar calls `onEventCopy` instead of `onEventDrop`.
Alt can be pressed or let go during the drag. While Alt is held, the entry
keeps its place and look, the pointer shows a copy cursor, and the ghost of a
timed entry in the day and week views starts with "Copy" (German "Kopie"). The host
creates the copy. Some Linux desktops use Alt with a drag to move windows; there
the browser does not see that drag.

The keyboard also changes a focused entry in the day and week views with
`dayHours`:

- With `onEventDrop`, Alt with Up or Down moves a timed entry or deadline by 15
  minutes. Alt with Left or Right moves any entry, also an all-day one, by one
  day at the same time. The entry keeps its length.
- With `onEventResize`, Alt+Shift with Up or Down moves the end of a timed entry
  by 15 minutes, within the day's hours and down to 15 minutes.

Each key press calls `onEventDrop` or `onEventResize` once, as a drag does, so
the host's confirmation and Undo apply unchanged. A screen reader hears the
result, the focus stays on the entry when the host shows it anew, and the
entry's `aria-keyshortcuts` and the grid's help text name the keys.

The toolbar is one row: previous and next, the period title,
`toolbarContent`, and then Today, the view switcher, and `toolbarActions` at
the end. Put application controls such as filters in `toolbarContent`; there
is no separate row below the toolbar, and the content fills the space up to
Today, so a status such as a count can sit at its end. The title reserves the
width of the widest title of its view (all months of the year, the weeks of
the month, or the longest day names), so paging never moves what follows it.
On a phone the title keeps only its own width: Today and the actions sit at
the end of its row, so a shorter title moves nothing either.
The toolbar draws no line toward the body. It adapts to its own width, not
the window's:

- up to 84rem, filter chips in `toolbarContent` show only their icon, with
  their name kept as accessible name;
- up to 64rem, `toolbarContent` takes a row of its own below the title, with
  the chips' names;
- up to 40rem, the first row holds the navigation, the title, Today, and
  `toolbarActions`, and the second the view switcher and `toolbarContent`,
  with icon-only chips. Keep `toolbarActions` compact there, for example an
  icon with a visually hidden label.

Chips give up their names only to make room for the view switcher: with
`viewSwitcher={false}` they keep their names at every width.

## API reference

```ts
type CalendarView = "day" | "week" | "month" | "year" | "mobile-month";

type CalendarEventColor = "blue" | "emerald" | "amber" | "red" | "violet" | "cyan" | "zinc";

type CalendarAttendee = {
  name: string; src?: string; status?: "accepted" | "declined" | "tentative" | "needs-action";
};

type CalendarEventLink = {
  label: string; href: string; icon?: string;
};

type CalendarResource = {
  name: string; kind?: "room" | "equipment" | "link" | "other";
};

type CalendarRecurrence = {
  rrule: string; exdate?: Array<Date | string>; recurrenceId?: Date | string;
};

type CalendarEvent = {
  id: string; title: string; start: Date | string; end?: Date | string; allDay?: boolean;
  color?: CalendarEventColor; colorHex?: string; href?: string; data?: Record<string, string>;
  icon?: string; links?: CalendarEventLink[]; meta?: string;
  description?: string; display?: "event" | "background" | "marker"; accessibleDetail?: string;
  checked?: boolean; location?: string; calendarName?: string;
  attendees?: CalendarAttendee[]; resources?: CalendarResource[]; recurrence?: CalendarRecurrence;
};

type CalendarLabels = Partial<{
  today: string; day: string; week: string; month: string; year: string; allDay: string; noEvents: string;
  previous: string; next: string;
}>;

type CalendarDayBadge = {
  icon?: string; label: string;
};

type CalendarCustomView<V extends string = string> = {
  value: V; label: string; days?: number;
};

```

### Callback data

```ts
type CalendarEventRenderContext = {
  compact: boolean; fill: boolean; start: Date; end: Date; allDay: boolean; durationHours: number;
  timeLabel: string; leadingTime?: string; remaining?: string; checkbox?: boolean; timeline?: boolean;
};

type CalendarRange = { from: Date | string; to: Date | string };

type CalendarCommand = {
  id: string; label: string; shortcut?: string; description?: string; icon?: string; run: () => void;
};

type CalendarExternalDrag = {
  title: string; color?: CalendarEventColor; colorHex?: string; minutes: number;
};

type CalendarController = {
  openShortcuts: () => Promise<void>;
  quickCreate: (create?: string) => void;
  createTarget: () => CalendarEventTimeChange;
  dragIn: (event: PointerEvent, item: CalendarExternalDrag, onDrop: (slot: CalendarEventTimeChange) => void) => void;
};

type CalendarSelectionControls = {
  quickCreate: (create?: string) => void;
};

type CalendarQuickCreateControls = {
  create?: string; close: () => void;
};

type CalendarEventTimeChange = {
  start: Date; end: Date; allDay?: boolean;
};

```

### Calendar lane limits

```ts
const MONTH_MAX_LANES = 16;
const CALENDAR_TIME_MAX_LANES = 2;
```

Import these alongside `Calendar` and `planCalendarSnapshot` from `@k2b/ui`.

### Snapshot planner

```ts
type CalendarSnapshotOptions = {
  events: readonly CalendarEvent[];
  date: Date | string;
  dateConfig?: DateContext;
  timeZone?: string;
  firstDayOfWeek?: 0 | 1;
  range?: CalendarRange;
} & ({ view: "month" } | { view: "week" | "day"; dayHours: readonly [number, number] });

type CalendarSnapshot = { shownIds: string[]; omittedByDay: Record<string, number> };

function planCalendarSnapshot(options: CalendarSnapshotOptions): CalendarSnapshot;
```

### Hours before a day starts

```ts
function calendarReachesBeforeDay(
  events: readonly CalendarEvent[],
  day: string, // YYYY-MM-DD
  dayHours: readonly [start: number, end: number],
  dateConfig?: DateContext,
): boolean;
```

The day and week views draw the hours before `dayHours[0]` in the night of the
day before. Use this helper when text outside the calendar says that a day is
empty. If it returns `true`, say from which hour nothing is planned. The day
view uses the same rule for its own empty line.

### Calendar props

```ts
type CalendarProps<V extends string = never> = {
  date: Date | string; events: CalendarEvent[]; view?: CalendarView | V; views?: CalendarView[]; viewSwitcher?: boolean;
  customViews?: CalendarCustomView<V>[]; children?: JSX.Element; labels?: CalendarLabels; dateConfig?: DateContext; timeZone?: string; firstDayOfWeek?: 0 | 1;
  withWeekNumbers?: boolean; startHour?: number; endHour?: number;
  dayHours?: readonly [start: number, end: number]; range?: CalendarRange;
  onLoadEarlier?: () => unknown; onLoadLater?: () => unknown; onVisibleDateChange?: (date: Date, last: Date, focus: Date) => void;
  visibleStartHour?: number;
  visibleEndHour?: number; allDayMaxHeightRem?: number; hideAllDay?: boolean; selectedDate?: Date | string;
  selectedEventId?: string; dayBadges?: Record<string, CalendarDayBadge>;
  omittedByDay?: Record<string, number>;
  loadDay?: (dayKey: string, signal: AbortSignal) => Promise<CalendarEvent[]>;
  getViewHref?(view: CalendarView | V): string; getDateHref?(date: Date, view: CalendarView | V): string;
  getEventHref?: (event: CalendarEvent) => string | undefined;
  renderEvent?: (event: CalendarEvent, context: CalendarEventRenderContext) => JSX.Element;
  onNavigate?: (event: LinkNavigateEvent) => void | Promise<void>; onNavigateHref?: (href: string) => void;
  onPrefetch?: (href: string) => void; navigationPending?: boolean;
  onViewChange?(view: CalendarView | V): void; onDateChange?(date: Date, view: CalendarView | V): void;
  onEventActivate?: (event: CalendarEvent) => void; eventActivation?: "single" | "double";
  onEventDrop?: (event: CalendarEvent, next: CalendarEventTimeChange) => void;
  onEventCopy?: (event: CalendarEvent, next: CalendarEventTimeChange) => void;
  onEventResize?: (event: CalendarEvent, next: CalendarEventTimeChange) => void;
  onSlotActivate?: (slot: CalendarEventTimeChange) => void; slotActivation?: "single" | "double";
  onEventCheck?: (event: CalendarEvent, checked: boolean) => void | Promise<unknown>;
  onSelectionChange?: (range: CalendarEventTimeChange | null) => void;
  selectionMenu?: (range: CalendarEventTimeChange, controls: CalendarSelectionControls) => readonly DropdownItem[];
  renderQuickCreate?: (range: CalendarEventTimeChange, controls: CalendarQuickCreateControls) => JSX.Element;
  toolbarActions?: JSX.Element;
  toolbarContent?: JSX.Element | ((state: { weekLabel: string | null }) => JSX.Element);
  shortcutsButton?: boolean;
  commands?: readonly CalendarCommand[]; onCommandsChange?: (commands: readonly CalendarCommand[]) => void;
  controller?: (controller: CalendarController) => void; class?: string;
};
```

Dates accept `Date` or parseable strings. Prefer date-only strings for calendar days and offset-bearing ISO instants for timed events. Recurrence is metadata; the host supplies the occurrences to display. `dayBadges` and `omittedByDay` are keyed by `YYYY-MM-DD`. `dateConfig` uses [DateContext](/en/ui/content/intl#date-and-locale-options).

Defaults: `view="month"`, week starts Monday unless overridden, `visibleStartHour=0`, `visibleEndHour=24`, `startHour=8`, `endHour=18`, and `allDayMaxHeightRem=7`. Visible hours bound the grid; start/endHour mark business hours. Boolean features are opt-in except the single-click activation defaults described above. `onNavigate` uses [LinkNavigateEvent](/en/ui/getting-started#icons-tones-and-navigation); `onNavigateHref` is the separate string callback without a document view transition. `onPrefetch` receives the canonical URL to preload. Callbacks do not persist edits.

## Migrate from `dataSpaceItemId`

`dataSpaceItemId` is gone; `data` replaces it for any host attribute. Move the
value into `data` under the camelCase name of the attribute you read:

```ts
const before = { id, title, start, dataSpaceItemId: itemId };
// the entry still carries data-space-item-id="…"
const after = { id, title, start, data: { spaceItemId: itemId } };
```

Read it back from `event.data?.spaceItemId` in callbacks. Selectors such as
`[data-space-item-id]` keep working. Two more changes come with the same
release: an entry with `checked: false` whose time has passed now turns red in
every view, and without `onEventActivate` a click on an entry opens the
calendar's own detail instead of following `href` at once; "Open" in the
detail and a click with a modifier still follow it.

## Accessibility

Canonical links remain available before mount. Date cells, navigation,
events, and interaction handles have text or accessible labels. Color is
supplementary to event title, time, and metadata.
An event keeps its visible content as its accessible name. Its description adds
the complete time or date range in the render locale, such as “Review, 09:00
to 10:00” (German: “Review, 09:00 bis 10:00”), followed by done or overdue state,
people and link counts, and `accessibleDetail`. Custom `renderEvent` output
keeps its visible words in the name; state shown only through an icon or
color belongs in `accessibleDetail`. Date cells and week headers likewise
keep their visible text as their name and describe the complete date.

The day and week views scroll to `startHour` once they mount: smoothly by
default, and at once when the person prefers reduced motion. With `dayHours`
they open at now in the upper third today, else an hour before the first
entry of the day; gliding and settling are instant under reduced motion, and
the checkbox and fill animations stop.

In the week view with `dayHours` the grid is one tab stop: the arrow keys move
between the day headings, entries, and free time of a column and to the
nearest stop of the next column, Home and End go to the first and last stop
of the column, Enter opens or creates, and Space checks off. Free time of
less than an hour, which the column hides, is no stop. The day view keeps
every entry and every gap of an hour or more in the tab order, in time order;
Tab into it starts at the first stop on screen, and Space on an entry with a
checkbox checks it off.

## Runtime

All views, labels, dates, and links render on the server. Drag, resize,
pointer-slot selection, day selection, the month menu and popovers, measured
month lanes, prefetch, and callback navigation require browser code. With
`dayHours` the server renders the shown day or week; the earlier loaded days,
the first scroll position, the stops, the sideways strip, free-time actions,
and dragging in require browser code.

## Example

```tsx
const events: CalendarEvent[] = [
  {
    id: "review",
    title: "Design review",
    start: "2026-07-15T09:00:00Z",
    end: "2026-07-15T10:00:00Z",
    color: "emerald",
    location: "Studio",
  },
  {
    id: "release",
    title: "Release",
    start: "2026-07-18T00:00:00Z",
    allDay: true,
    color: "blue",
  },
];

<Calendar
  date="2026-07-15T12:00:00Z"
  events={events}
  view="month"
  views={["day", "week", "month", "year"]}
  timeZone="UTC"
  withWeekNumbers
  getDateHref={(date, view) =>
    `?view=${view}&date=${date.toISOString()}`
  }
  getViewHref={(view) => `?view=${view}`}
  onEventActivate={(event) => openEvent(event.id)}
  onSlotActivate={(slot) => createEvent(slot)}
/>;
```
