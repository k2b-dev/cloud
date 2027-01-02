---
title: Plan work in Spaces
navTitle: User guide
section: Work
order: 131
description: Create your first board, share work, plan dates, and recover from common Spaces problems.
tags: [spaces, tasks, calendar, guide]
updated: 2027-01-02
---

# Plan work in Spaces

Create a board and a task, then use **My work** to find what needs your attention.
You need **Edit** access to change an existing Space. When you create a Space,
you become its manager.

## Create a project board

1. Open **Spaces → New space**. On a phone, open **Spaces ⌄** first.
2. Choose the **Tasks** card, enter **Product** as the name and choose **Create**.
3. Choose **New task** (the round **+** on phones). Enter **Review the homepage**.
   Choose **More options**, select yourself under **Assignees** and choose
   **Create Task**.
4. Open **My work → For me**. Your new task appears there as well as in Product.
5. Open the task and choose **Mark complete**. It disappears from **For me**.
   To undo the change, open the completed task in **Product** and choose
   **Mark incomplete**.

The other cards are **Blank**, **Calendar** and **Project**. Each one shows the
view the Space opens with and names its first statuses. You can change the
Space's fields and workflow later.

## Share a Space

Open the Space's **… → Space settings → Access**, then **Edit access**. Add the
person, group, or service account and save the access changes. Your own service
accounts stand there as soon as you select the add field, and only you can add them.

| Access | What it permits |
| --- | --- |
| **View** (`read`) | Read items and discussions, set personal defaults, and view the calendar feed address if available |
| **Edit** (`write`) | Also create and change items, comment, react, and edit the Space's name, statuses, tags, and templates |
| **Manage** (`admin`) | Also manage access, service accounts, GitHub previews, wormholes, and deletion |

An assignment does not share the Space. If someone is absent from **Assigned**,
check their access first. A service account of the organization needs access of its
own or through a local group; public access is not enough. A service account of a
Space can only be assigned within its own Space. You cannot choose the service
accounts of a person or of Code. When a personal API key claims a task, its person
is assigned.

Give another account **Manage** before removing the last manager. Spaces refuses
a change that would leave it without a manager. A program gets an account and a key
of its own, see [connect a program to one Space](/en/apps/spaces/automation#connect-a-program-to-one-space).
Deleting the Space deletes its service accounts, and their keys stop working.

## Use Spaces

Open **My work** or a Space from the sidebar. Pinned Spaces come first.
On phones, open the title's **⌄** menu.

| In My work | What you will find |
| --- | --- |
| **For me** | Open tasks assigned to you, including tasks you claimed, and your events that have not ended before today |
| **Today** | Tasks due today and events that overlap the day, all-day entries first |
| **Upcoming** | Future tasks and events, excluding overdue work and events that started today or earlier |
| **Activity** | Recent changes you may read, including work changed through the CLI or automations |

Use search and filters to narrow work by person, priority, tag, date, or state.
**In progress** finds claimed tasks. **Inactive** finds open tasks without activity
for 30 days. Use **Reset** to clear filters and **Load more** for further rows.
Views and filters survive reload and Back. An event that ends at midnight belongs
to the previous day. In the API response, all-day events carry `allDay: true`.

When you switch Spaces in the sidebar, the next Space opens in the same view. The table and an open item scroll independently.

With task details open, the calendar adapts to the width left in its pane and
keeps the days you were looking at.

## Plan tasks and events

Open an item to edit its description, priority, tags, assignees, and links.
Tasks also have a checklist, attachments, work notes and dependencies. A checklist
entry has a label and completion state. It has no separate assignee or date.
Descriptions and comments support Markdown.

Choose **… → Edit** to change everything in one form. **Enter** in the title
saves it. If something is missing or a save fails, the form stays open with your
input and says what to do.

A task's **Due** date lasts the whole day while its time is empty. Enter a time to
set a timed deadline, and clear it to return to the whole day. An all-day task
becomes overdue the following day in the application timezone.

Use an event when you need a start and end, location, or meeting link:

- When you move the start, the end moves with it. Choose a length, such as
  **1.5 h**, to set the end from the start.
- **All day** replaces the times with a first and a last day. Turn it off to get
  the earlier times back.
- Choose under **Repeat** how often the event takes place, and under **Ends** when
  the series stops. The sentence below the fields says the whole series, such as
  "Every two weeks on Thursday, last on March 25, 2027".

When you edit a repeating event, choose how far the change applies:

- **This occurrence** changes one instance.
- **This and future** splits the series from that instance onward.
- **Entire series** changes the source event and its generated occurrences.

A series that was cut with **This and future**, or by deleting an event and all
later ones, ends after a number of events rather than on a date. Moving the
whole series keeps that number.

When a whole series moves, by dragging it or in its form, every event keeps its
place in the series: the third event becomes the third event of the moved one.
Deleted events stay deleted, and events you changed on their own, with their
comments, move along.

If you also change how often it repeats, or drag a series with fixed weekdays to
another weekday, a deleted or changed event stays with its day instead, moved by
as many days as the start. If the series has no event on that new day, the
deleted event can come back.

If the series also gets shorter, changed events behind its
new end stay in the calendar. Comments on other events behind the end are kept
and appear again when the series is long enough.
If you and your Cloud installation are in different time zones, a deleted event
can come back when the move crosses a clock change, so look over the series
afterwards.

**Delete item** in the details of an event that repeats, and **Delete** in the
calendar, ask which events go: only this one, this and the following ones, or the
entire series. Events you changed on their own go with the part you choose. The
details of a series itself delete all its events, and the question says so.

### Work together without taking the same task

Choose **I'm on it** to claim an open, unblocked task and assign yourself.
Your claim stays until it is released, the task is completed or the task moves
to another Space. It does not prevent other people from editing the task.
Choose **Release** when you stop. You can leave a handoff note.

A task that your personal API key claims is yours too. You find it under
**For me**, and you can report progress or release it here. The same holds for
comments and reactions. The name says which key it was, such as "Anna via
Backup script".

If a service account that holds a task is disabled or deleted, the task is free.
You can take it if you may edit it and it is open and not blocked. The activity of
the task says why it is free. If somebody enables the account again, it holds the
task again, unless the task was taken, completed, made an event or moved to another
Space before, or the account was taken off it. A task of a person whose account was
deleted is free too.

**Take over** makes you the current worker and replaces the previous worker's
assignment. Completing or transferring another worker's claimed task asks for
confirmation. **Latest status** and **Last result** show the latest work notes.
Earlier notes remain in activity.

A task in a done status is a completed task. If you choose a done status in the
details, in the form or in Kanban, you complete the task. If you choose an open
status, you reopen it.

A task with unfinished blockers cannot be completed. Finish those tasks first,
or remove an incorrect dependency. Both tasks in a dependency must belong to
the same Space.

## Move cards and plan dates

In Kanban, drag a card into a status column. Moving it into a done status
completes it. Hold a card to drag on touchscreens. **Show n more** reveals further
cards. If they do not load, **Retry** fetches the missing page and keeps the visible
cards. Automatic **Blocked** and **Overdue** columns gather matching tasks from
other statuses. They are not drop destinations. A task shown there still has its
original status, shown on the card.

### Use the calendar

The slider above the calendar chooses how much time you see: a day, a week, two to
four weeks, a month, a year, or a list. Click a step, drag the slider, hold **Ctrl** and
turn the wheel, or pinch with two fingers. The day you looked at stays in the
picture. Scroll or swipe to go through time. The arrows go one step on, and
**Today** brings you back.

In the year, a dot marks a day with entries. Click a day to open its month. The
list shows what comes next and leaves out days without entries. On a phone, a
small month stands above the entries of the day you tap, and **New event** beside
the day creates there.

Days that are still on their way show **loading …** beside the title. If days do
not load, **Not loaded** and **Retry** stand there. Until then, do not take an
empty day for a free one.

- **Open:** Click an entry for a small card with its time and place. **Open** in the
  card shows the details. A middle click opens the entry in a new tab.
- **Create:** Double-click a free time or draw it with the mouse, type a title and
  press **Enter**. Choose **Event** or **Task**. **More details** opens the full
  form with what you typed.
- **Move:** Drag an entry to another time or day. Pull its lower edge to change its
  length. Hold **Alt** while you let go to make a copy. **Undo** takes a move back.
  A deadline keeps its kind: a whole day stays a whole day.
- **Repeat:** If the event repeats, you choose what the change applies to. The event
  stays at its new place until you answer.
- **Delete:** Right-click an entry and choose **Delete**. It leaves the calendar at
  once, and **Undo** brings it back for a few seconds. If the event repeats, you
  choose first which events go.
- **More actions:** Right-click an entry to open, duplicate or delete it. Right-click
  a free time to create an all-day event or use a template.

The line above the calendar shows overdue tasks, the filter, how many entries you
see, and what the colors stand for. Completed tasks stay in the calendar, crossed
out. An event is never tentative; only an answer to an invitation can be.

In the day, a row below the hours lists overdue tasks and your own tasks without a
date. Drag one into free time, or choose **Schedule** and enter a date, a start and
a duration. A task planned this way keeps its deadline.

The address keeps the step, the day and the time you are looking at. Reload, Back
and Forward return to the same picture, and you can send the link to someone else.

**Calendar** in the sidebar shows all your Spaces and the calendars of other apps
together, from a day to a month and as a list. You can look and open there, and
you change an entry in its own app. If one app does not answer, the calendar names
it and shows the others. **Try again** there and **Retry** beside the title do the
same: they ask again for what is missing in the days you see.

To subscribe from another calendar app, open **Space settings → Integrations
→ Calendar feed** and copy the iCal address. It is a read-only feed. A manager
can choose **Regenerate URL** to invalidate the old address.

The feed and the invitations you send use the time zone that an administrator
set for your Cloud. A repeating event keeps its time in that zone when the
clocks change. A deleted event of a series is left out.

Managers can configure **Wormholes** under **Space settings → Integrations**.
Dropping an item into one transfers it to another Space, changing who can read
it. You need Edit access to both Spaces. Recurring items cannot be transferred.
Review the transfer notice for removed tags, assignments, or dependencies.

## Change Space settings

Under **… → Space settings**, the default view applies to this browser only.
**Set up in a calendar app** explains how to subscribe to the feed. If current
settings do not load, **Retry** reads them again and keeps your edits.

In the administration area, an administrator can open a Space to see its creation
date, open item count, recent changes and access list. Closing it returns to the
same search and page.

## Templates

For repeated work, choose a template from a **+** menu or the create form's
**Template** choices. The dates the template proposes stand below **Due** or
**Start**, for a task with **No date** as well. **More options** shows every field
the template filled in. Edit them before saving. Creating an item from a template
does not make it repeat automatically.

To reuse an existing item, choose **… → Save as template**. With Edit access,
manage templates under **Space settings → Workflow → Templates**. Each Space
can hold 100 task templates and 100 event templates, with unique names per kind.

Templates can supply a title, description, priority, tags, assignees, checklist,
or event details. `{{date}}`, `{{weekday}}` and `{{week}}` follow the selected date
until you edit the text. Under **Dates**, choose what the template proposes:
**No date**, the next three matching **Weekdays**, or one day a fixed number of
days from today (**In days**). Selecting
a time in the calendar takes precedence over the template's time. Assignees
who no longer have access are left out.

## Add attachments and resource links

Open a task to see its status, people, due date and priority below the title,
then its estimate, all its tags and what it depends on. With write access,
select a value to change it. A value that is not set says what you can add;
people who can only read see the values that are set. Only open dependencies
count as outstanding. Events show the location beside the date when
there is room. In a narrow pane the location follows the date.

Select the people, tags or dependencies to open a list. Type to narrow it
down. Select an entry to add it or select it again to remove it. Each change
saves immediately. Press **Escape** or click outside the list to close it.

Select the title of a task or an event to change it where it stands. **Enter**
or a click elsewhere saves it, **Escape** keeps the old one. An empty title is
not saved. If saving fails, your text stays and **Retry** saves it again. For a
repeating event, use **… → Edit**.

If another person changed the title since you opened it, the notice says so and
names their title. Your text stays: **Retry** replaces their title with yours,
**Discard** keeps theirs. Going to these buttons with the mouse or **Tab** saves
nothing by itself. If their title cannot be loaded yet, **Retry** loads it first
and replaces nothing you have not seen. The form that edits an item does the
same. In the mobile app, **Save** takes the place of **Retry**.

The form also notices when another person changed how an event repeats while
you had it open. If you then save a new repetition or a new time, nothing is
saved at first, and the notice names the current repetition. **Retry** replaces
it with yours. If you only changed the time, **Retry** keeps their repetition.
In the calendar, an event of such a series goes back to its place when you drag
it, and a notice says why. The same happens to an event that someone else deleted.

Select the description or the **Add description** placeholder and type
Markdown. Leaving the field saves your text. **Escape**, **Ctrl+Enter** and
**Cmd+Enter** also finish and save. Use undo to reverse an edit. If another
person changed the description, the notice shows their text as it does for a
title. Compare it with your draft before choosing **Retry** to replace it or
**Discard** to keep theirs. For an occurrence in a series, choose which events
to edit first.

Use **Checklist**, **File**, **Link** or **Cloud resource** below the description.
Once a task has a checklist, use **+** beside its heading to add the next subtask.
Open a file, link or resource from its row above the buttons.

For an event with Mail available, choose **Invite** to prepare a draft. Review
and send it in Mail. The invitation appears alongside links and resources
with its status. Open the row to see everyone invited. Use **…** to invite
again or prepare a cancellation when available.

A sent invitation does not follow later changes to the event. Choose
**… → Invite again** and send the new draft. It replaces the event in the
guests' calendars. For a repeating event the invitation leaves out deleted
dates, but does not include events you changed on their own.

Press **Enter** for a new line in a comment. Send with the arrow inside the
field, **Ctrl+Enter** or **Cmd+Enter**. If sending fails, you can edit the draft and try again. Spaces keeps
an unsaved description, and a separate unsent comment for each item or
occurrence, until you leave the page.

**History** shows the latest changes below the comments. Open an entry to see the
values before the change. Each entry shows its time and, when available, a link
to the originating work. An authorized reader can
open the corresponding run separately. Older changes load on request.

**File** accepts every kind of file from your device, connected apps such as
Files, or dropped files. A task holds up to **20 attachments**, **10 MB each**. The web
reduces large images before upload. Supported video extensions are `.mp4`,
`.m4v`, `.mov`, `.webm`, and `.ogv`. Your browser and codec determine whether a
video plays.
Download a video if it cannot play. After partial success, **Try again** resends
only failed uploads.

A task can link to Cloud resources and up to 20 external URLs. GitHub
issues/PRs show `repo#number`, title, and state. Public repositories need no setup;
a manager can store an encrypted, Space-specific token under **Space settings →
Connections → GitHub** for private previews. The token is never redisplayed.
Previews load after the page, are cached per Space for five minutes, and never
write to GitHub. Without a token, private URLs remain plain links.

## React to an item

Open a task or event and select **Reaction** beside the tags to choose an
emoji. In a Space without tags, reactions start on the left. Choose it again
to remove your reaction. **Add reaction** searches for another emoji.
At 20 different emoji on an item, use one already present. Readers can see
reactions but cannot change them. Generated calendar occurrences have none.
A failed change restores the previous state and offers **Try again**.

## Check off tasks in the Cloud app

> **Preview:** the Cloud app is not released yet.

In the [Cloud app](/en/docs/frontend/mobile-app-pages), Spaces offers
**For me**, **Today**, and **Upcoming** for the `user` role. Guests do not see it.
If the count exceeds the visible rows, follow the web link to see the rest.

### Switch to a Space

Open **My tasks** in the title to choose a Space. Tasks are grouped by status,
with done groups folded. Search, **Assigned to me** and **Tag** narrow the list.
**Reset filters** clears them. **…** opens the Space on the web or copies its link.

### Add a task

Choose **New task**, select a Space if needed, and enter a title. Set **Due**,
**Assigned** and status before pressing Enter. In a Space, you can start from
**Blank task** or a template. You can change the template's assignees before you
send. Closing keeps the device draft. If the server refuses a task, choose **Edit**
to correct it or **Discard** to remove it. It stays on the device until then. If a new row says
**Not confirmed**, use its retry action to repeat that create without a duplicate.
Creation needs Edit access and an open status.

### Open a task

Tap a row to open it. Back returns to the list and its filters. Use the circle
or checklist to save in place, or change **Status**, **Due**, **Assigned**, title
and comments. **Undo** reopens a completed task. Another worker's claim needs a
takeover confirmation. Blockers still prevent completion.

Use **Open in Spaces** for other fields and events. Offline, loaded work stays
readable and changes are disabled. Failed saves restore the saved state and
offer **Retry**. Comment drafts remain on the device.

## Fix common problems

| What you see | What to check or do |
| --- | --- |
| A Space is missing or **Read only** | Ask its manager to check your View/Edit access. Assignment alone is not access. |
| A task is missing from My work | For me needs your assignment and an open task. Upcoming excludes today and overdue work. Open the Space and reset filters. |
| A task cannot be completed | Read its blockers and current claim. Complete blockers first. Confirm takeover only when you intend to end another worker's claim. |
| New task is unavailable | Check Edit access and whether the Space has an open status. An editor can add one under Workflow → Statuses. |
| A title changed while you edited | Compare your draft with the current title and choose which to save. |
| The repetition changed while you edited | Read the current repetition in the notice and choose **Retry**, or cancel to keep it. In the calendar, move the event again. |
| A load or save failed | Use the offered Retry/Try again. Loaded rows and unfinished form values stay available. |
| Creating an entry failed | Try again in the same window or form. If the entry was created after all, it gets what you typed last, and there is no second one. If someone else has changed it meanwhile, a message says that it is already there: open it to change it. |
| A save succeeded but refresh failed | Reload before repeating the change. The saved change may already be present. |
| Settings changed elsewhere | Reload to see them. Copy unfinished edits before you reload. |

## Commands in global search

Open global search's **Actions** (or type `>`) to create a task or event. Outside
a writable Space, it asks you to choose one. An open writable item also offers
edit and completion actions.

Outside inputs and dialogs, **Cmd/Ctrl+Shift+K** searches the current Space,
**C** creates an item, **E** edits the selected item, **M** assigns yourself and
**D** completes or reopens it. Kanban arrows move between cards and **Enter**
opens one. The Space's **…** menu includes Kanban keyboard shortcuts.

## Image upload privacy

New JPEG, PNG, WebP, and GIF task attachments lose location and device metadata.
Other formats and videos may retain it. Original files in Files and old uploads
are unchanged. Check sensitive files before sharing. See
[supported formats and limits](/en/docs/platform/image-upload-privacy).
