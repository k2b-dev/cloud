---
title: Work with files
navTitle: User guide
section: Work
order: 151
description: Upload your first file, organize folders, share documents, and recover from common Files problems.
tags: [files, storage, guide]
updated: 2026-12-21
---

# Work with files

You need readable storage to browse and download, and a writable folder to
create or upload files. Your administrator sets up storage and access; the
steps below do not need administration rights.

## Upload and download your first file

Use a small file without sensitive content, such as `meeting-notes.txt`.

1. Open **Files**. The start page is **Recent**.
2. Choose **Personal**, or a shared storage location you may write to.
3. Choose **New → New folder**, enter `First upload`, and choose **Create folder**.
4. Open **First upload**, choose **New → Upload**, and select your file. You can
   also drop it from your computer into the folder.
5. Wait for the upload to finish. The file appears in the folder. Click it to
   open its details, then choose **Download** and check the contents.

To undo the example, open the **…** menu of the file and move it to the
trash. You can [restore it](#restore-a-deleted-file) before an
administrator empties the trash.

If no storage is available, or its status says it is missing or inaccessible,
ask your administrator to check the assignment. An empty folder and unavailable
storage are different states. If **New** is disabled, leave search and open a
writable folder, or ask for write access. For a stalled transfer, keep the same
file and use **Try again**; see [upload recovery](#recover-an-interrupted-upload).

## Browse, select, and preview

The sidebar is the same on every page of Files. It leads to **Recent**,
**Favorites**, **Shares** and **Activity**, to every storage location, and to
the **Trash** at its foot. Folders with a star stand below the storage
locations under **Quick access**. Drag the edge of the sidebar to the left, or
press Enter on it, to show only its icons. Files keeps your choice for the next
page.

Click a folder in the list or the tiles to open it. The path at the top names
the folders above; click one to go there. In a deep folder the ones in between
stand behind **…**. The arrow before the path leads up one level. Search
results hide this button. Backspace in the listing and Alt+↑ also go up,
including in search results. On a phone the bar at the top names the folder
and leads back.

A file opens its details. For the details of a folder choose **Details** in
the menu of its row. Drag the divider or use the arrow keys on it to adjust the
width of the docked details panel. A cookie keeps this width.
The buttons at the top switch between a list and tiles. In the tiles a photo
fills its space, a document shows its first page, and other files show their
symbol. The menu beside the buttons sets the tile size. View and tile size are
remembered per storage location in a cookie. A saved Tree preference opens the
list.

Open a file to see its preview and history. Editable documents open in their editor.

The details of a file start with a small preview: the picture, the beginning of
the first page, the first frame of a video, or the beginning of a text or table.
A spreadsheet shows its first columns. An `.xlsx` workbook up to 2 MiB shows
them as a table. Click the preview to open the file large. Its name and size
follow, the buttons to edit, share and download it, then who changed the file,
who can see it, where it is, its tags, versions and history. The star and the
menu at the top hold everything else you can do. Texts, Markdown, JSON and CSV files open up to 2 MiB,
PDFs up to 50 MiB and `.xlsx` workbooks up to 64 MiB; download larger files.

A readable `README.md` describes the current folder above its entries.
**Open large preview** in its corner opens it large. The file remains in the listing. Detection ignores case, prefers `README.md` then
`readme.md`, and stops at 10,000 immediate entries; an incomplete scan shows
no folder description.

**Load more** appends the next page and focuses its first entry. A failed load
keeps the existing entries and offers **Try again**. Storage, folder, loaded
pages, selection, and search filters stay in the URL, so reload and browser
Back return to the same location. An expired cursor starts again at the first
page with a notice.

### Sort and find files

Click **Name**, **Modified** or **Size** above the list to sort by it, and click
again to turn the order around. The menu at the top offers the same for the
tiles; it can also show only files or only folders. On a phone the order stands
at the left of the list. The default is name ascending with folders first. Turn off **Folders first** to sort folders and files together.
Sorting and filtering apply before pagination.

Choose the magnifier to search. Search looks for file and folder names below the current folder, including
names of folders along the path. It tolerates typos and abbreviations and
shows the best matches first. It does not search file contents. Use up to
eight words, or filter by **Type**, **Size**, or **Modified** without words.
**Exact names only** narrows matching to entry names.

A result count is exact only when storage can establish it. Best-match search
can keep only its best hits, so narrow the query when you need the remainder.
If **This search takes too long** appears, open a smaller folder or add a
filter; indexed storage also offers to **search exact names**. Other failures
keep your query and filters with a retry. The sidebar's **Search** opens
Cloud search restricted to files.

### Organize a selection

Choose the tick above the list, or **Select** in the menu at the top, to choose
several entries. Ctrl+click or ⌘+click on an entry starts it too. Then use the
bar at the bottom to download, move, copy, share, or trash them. One file downloads
directly; folders and multiple entries download as a ZIP.

Moves stay inside one storage location. Copies can cross Cloud and FreeIPA
locations when you may read the source and create in the destination. If Files
reports that two areas keep their files in different storage, download the file
and upload it at the destination. Drag
entries onto a folder or **Parent folder** to move them; pausing over a folder
opens it. A folder selected with its child is processed once.

A batch reports each item's result. Successful changes remain if another item
fails; retry only failed items. A batch is not an all-or-nothing transaction.
The star in the details of a file or folder adds or removes a favorite. The
sidebar shows your first 12 favorite folders by name under **Quick access**.
Choose **Remove from favorites** in the menu of an entry there to take its star
away. A folder also loses its star when it is renamed, moved, or deleted.
Recent checks current access and existence before
showing favorites and recent files.

Recent groups your latest actions by day in your time zone. **New from others**
shows changes in your storage since the start of yesterday. **Show all** opens
the full favorites list when the first row does not include them all.

## Shared tags

Open the details of a file or folder and choose **Add tag**. Type a name and
press Enter, or choose a suggestion. The suggestions come from entries you can
read, starting with the current storage. If there are more suggestions than the
field can show, **Browse tags** opens the full list. Suggestions and search
results load as you scroll. Each change saves immediately.
Use **Edit tags** to remove a tag. Choose a tag, or **Search by tag** in the
menu at the top, to find matching entries across your storage.

A tag belongs to one file or folder. Everyone who can read the entry can see its
tags. Anyone who can write it can add or remove a tag. A public download link
never supplies tag metadata. Tags follow a rename or move inside the same
storage. A copy or a new file under the old name starts without tags. Trash
entries disappear from suggestions and results. The storage root and entries
without stable object IDs have no tags.

Each entry holds up to 100 free-text tags of up to 200 characters each.
Surrounding and repeated spaces and case differences do not create extra tags.
There is no setup step and no separate catalog to administer.

## Create folders

**New → New folder** accepts a single name, a nested path such as
`Projects/Launch`, or siblings such as `Projects/Drafts, Approved`. When you
type a comma, choose whether it separates folders or belongs in the name.
Check the preview, then create the folders.

Existing folders are reused. One submission includes at most 100 folders,
including intermediate folders. Each name is limited to 255 UTF-8 bytes and
the full path to 4,096 characters. The preview marks invalid names and access
conflicts before creation. If creation stops after a failure, earlier folders
remain; correct the marked names or permissions before trying again.

## Recover an interrupted upload

Uploads show transferred bytes and progress. **Finishing…** means the bytes
have arrived but publication is still being confirmed. An approximate time
remaining appears once enough data has transferred; it is hidden while waiting
or finishing.

If some of the files are already in the folder, Files says how many before it
uploads them. **Only the new ones** leaves the existing files as they are.
**All** also replaces the ones the question counted. If every file is already
there, choose **Skip** or **Replace**. With versions switched on for the storage,
the old content of a replaced file usually stays as a version; without versions
it is gone. A file that someone else adds while the question is open is not
replaced: Files asks again.

A folder is never replaced by a file with its name, and a file is never replaced
by a folder. Files does not count such an upload as new, and reports it as not
possible. Rename the folder or file that is already in Files, then choose
**Try again**. Or rename the one on your computer and choose it again:
**Try again** alone still uses the old name. An empty folder is not in the list
of the upload, so add it again after either change.

Temporary connection failures retain the upload session. The current file
waits while offline; pending files stay pending. Returning online triggers a
connection check. Busy or stalled requests retry five times, with waits of
2, 5, 15, 30, and 60 seconds. A server-requested rate-limit wait has a separate
budget of ten waits per file, each at most five minutes. After retries run out,
the file shows its reason and the batch continues. **Try again** starts a new
retry budget and resumes acknowledged segments of the same unchanged file.

On S3 storage, two limits can pause a file. If the same upload sends its parts
again and again, it pauses for a minute. If very many uploads run at the same
moment, a part waits until there is room. The row names the limit, the finished
parts stay, and the upload goes on by itself. Files that other people upload from
the same network do not count.

**Cancel** ends a wait immediately. Before publication, cancellation can abort
the upload. Once commit has been sent, a lost response may already mean the
file was published; Files keeps its upload identity to check the result.
Leaving the workspace ends waits; moving between folders inside it does not
stop queued uploads. While files are on their way, closing or leaving the page
asks first; downloading a file meanwhile does not. An upload session lasts 24 hours, and terminal
receipts are retained for seven days.

| Symptom | Safe next step |
| --- | --- |
| No connection or no response | Restore the connection, then retry the unchanged file |
| Busy file server or too many uploads | Let the displayed wait finish, or retry later |
| Sent too often | Let the wait of a minute finish, or select **Try again** after it. Check the connection if it happens again |
| Name or write conflict | Check the destination and choose whether replacement is intended |
| Not enough space | Ask the administrator to free space, then retry |
| File larger than this Cloud allows | Ask the administrator to raise the limit, or split the file |
| Result unconfirmed or upload changed | Retry the same upload to check its receipt; inspect the destination before starting a separate copy |

An unconfirmed result keeps its original upload key. Starting again under a
different name can publish another copy. If storage or access settings changed
since the upload began, retrying cannot repair the mismatch: ask the operator
to restore the original settings or verify the destination before saving a
separate copy.

## Markdown workspace and file templates

Choose **New → Markdown document** to create a note without Collabora. UTF-8
`.md` and `.markdown` files up to 2 MiB open in the Markdown workspace.
Choose **Save** or press Ctrl/Cmd+S, then **Close** to return. Leaving with
unsaved changes asks for confirmation. A failed save keeps the draft: reload
the current file or save a copy under another name.

On managed storage, saving checks the revision you opened and rejects newer
content instead of silently overwriting it. Other storage checks observed
metadata; this cannot prevent simultaneous writes outside Cloud. Avoid editing
the same file through another filesystem client at the same time.

**New → Template** lists the templates you may use. Search by name and press
Enter. A new search starts on the first page. When nothing matches, **clear the
search** brings back the catalog. If a page fails to load, **Try again**
requests that page with the same search.

Choose a row or use the arrow keys and press Enter. Confirm the file name
to create the copy in the current folder. Existing files are never
overwritten. Editable formats open after creation. If the response is lost,
inspect the destination before retrying with the same name.

Template access is separate from storage access. You need permission to read
the template and write to the destination. A template's permissions do not
become permissions on the new file. Changing or deleting a template leaves
files already created from it unchanged.

## Edit office documents

When your administrator enables Collabora Online, open an `odt`, `ods`, `odp`,
`docx`, `xlsx`, or `pptx` file for collaborative editing. **New** also offers
new text documents, spreadsheets, and presentations. New files use OpenDocument
unless the administrator selects Microsoft Office formats. Read-only FreeIPA
files open in view mode.

Each save replaces the file; the storage root's versioning policy determines
which saves become retained versions. Managed roots reject a changed revision
at publication. Unmanaged roots check timestamp and size with no atomic
protection against external writers. Resolve an editor conflict before saving
over another person's work.

The document takes the whole workspace of Files. To come back to the folder,
with your place in the list and the file selected, use the editor's close
button, **Back to folder** while it loads or after it failed, or Back in your
browser. On a phone, choose the folder's name at the top; the editor's own arrow
below it closes too, and its check mark while you edit only ends editing. Escape
does not close a document.

The editor opens in the Cloud language and theme. Close and reopen it after
a theme change; Files never reloads an active editor just to change its theme.
If the editor does not open within a minute, choose **Try again** or **Back to
folder**. If editing is unavailable, you can still download the document.

## Download files

Open file details and choose **Download**. A folder downloads as a ZIP from
its **…** menu. For several entries, choose them and use the download button of
the bar at the bottom. Files checks current access and issues a
short-lived transfer lease. Ordinary transfers go directly to the file server or
object storage; you need to reach its public address as well as Cloud.

Removing access or disabling storage prevents new leases. Ordinary leases
already issued can remain usable until expiry. Machine-storage transfers
[check access on each request](/en/docs/identity/files-machine-storage#transfers-and-revocation).
If a ZIP contains an entry you cannot read, the archive fails rather than
silently dropping it. Retry a failed download to request a fresh lease.

## Play videos

Open an `.mp4`, `.m4v`, `.mov`, `.webm`, or `.ogv` file in the preview and use
the browser's playback controls. Seeking streams the requested range rather
than downloading the whole video first. After a lease expires, Files requests
a new one with current permissions and continues from the same point.

Files does not convert video formats. Codec support depends on your browser.
If playback is unsupported, use **Download** in the preview. If access or the
connection fails, the preview shows the reason and **Retry**.

## Restore a deleted file

Open **Trash** for the storage location, or use **Storage** in the trash header
to choose another location. Entries show their original location, who deleted
them, and when. Choose **Restore** to put an entry back. An existing destination
is never overwritten; choose another path or resolve the conflict. The message
after a restore names the place of the entry. You can restore several entries
one after another without waiting.

An unconfirmed deletion cannot be restored yet. Refresh before retrying if
Files reports that the recorded item changed. Entries remain until an
administrator empties the trash. Only administrators can permanently delete
files or retained versions. The reserved top-level `trash` folder is excluded
from ordinary browsing and downloads.

## Public shares

Choose **Share** in the details of an entry, or choose several entries and use
the share button of the bar at the bottom. For a single folder that you may
change, choose what people may do with the link: **Download** or **Upload**.
Everything else gets a download link. A download share
contains entries from one storage location and shows their current contents,
including later additions to shared folders. Visitors can browse shared
folders, download files, or request a ZIP. **Back**, **Forward**, and reload keep
the open folder.

With **Upload**, the folder becomes an upload inbox: it receives files without
granting download access. You set how large one file and all files together may
be. Public uploads never replace existing files. Uploaded names are hidden by
default; you can choose to show names of successful uploads through that inbox.
Visitors never get a list of the other files in the folder. If a file they
upload has a name that is already taken, it gets a new name, which they see. So
they can find out that the name is taken.

Before sharing, check the selected content and expiry. Choose 1, 7, 30, or
90 days, or **No expiry**; the default is 30 days. An internal note stays
private, while the public note appears to visitors. You may set a password of
8–256 characters. Send it separately from the link. Visitors unlock the link
for twelve hours in that browser, subject to expiry, revocation, and your
current permissions.

**Copy the public URL when you create the share.** It appears only once, and
the dialog stays open until the link is there. Files cannot recover it from the stored token hash. If you lose it, create a
new link and revoke the old one.

### Manage your links and inboxes

Open **Shares** for **Active** and **Ended** links. Links expiring within three
days appear above the list. Open a link to inspect its content, visitor note,
expiry, and access statistics for the last 30 days, or choose **Revoke**.
You can still inspect and revoke your own links if you lose access to their
storage. The names stay visible, but you cannot follow a link to the original
file or folder from this view. If the storage list or access statistics fail
to load, choose **Try again**. You can still revoke the link. Administrators
can manage all links separately.

Every new public action checks your current account, membership, storage,
and permissions. Revocation prevents new actions; ordinary transfer leases
already issued retain their short remaining lifetime. Machine-owned links
have the stricter [transfer checks](/en/docs/identity/files-machine-storage#transfers-and-revocation).

Inbox defaults are **100 MiB per file** and **1 GiB total**. Total usage is
cumulative: deleting received files does not replenish it. Active uploads
reserve their declared sizes. Confirmed aborts and expiry release reservations;
uncertain results retain them until reconciled. If an unresolved reservation
exhausts the budget, ask the administrator to investigate. You can revoke the
link and create a fresh inbox with a new budget.

Failed public reads and downloads offer a retry. A failed received-name refresh
keeps the names already loaded. People behind one shared network address share
the public request budget; an uploader may wait after a rate-limit response
and then continue automatically.

## History

History is available for local Cloud storage. FreeIPA and other POSIX areas
show a notice because current Unix permissions cannot authorize historical
activity. File versions remain available according to the root's settings.

You see history only in local areas you can currently access. Losing access
also hides your earlier actions. A move or copy reveals only the locations
you may read. Recorded history grants no access to the current file.

Files records creation, uploads, edits, moves, copies, deletions, restores,
versions, shares, and administration. Selected items have separate entries
with a shared batch ID; a folder move records the whole tree once.

| State | What it tells you |
| --- | --- |
| `pending` | The intent is recorded; the result is not confirmed |
| `done` | Files has evidence of completion |
| `failed` | A definite refusal made no change |
| `unclear` | A missing response leaves the outcome unproven |
| `not_done` | An upload was confirmed aborted or expired without publication, or an administrator replaced a deletion before it began |

A plausible destination is not proof of completion. An uncertain restore or
transfer does not authorize another move or overwrite. Pending work remains
recorded until resolved, beyond normal retention if necessary. History is kept
for 365 days by default; administrators can set 30–3,650 days.

### Find changes in Activity

Open **Activity** to see your own changes across storage, newest first by day.
**All** shows everyone's changes that you may read. To see the changes in one
storage location, open the menu of that location in the sidebar and choose
**Activity of this storage**. Filter by location, person, action, period, or
words in names and old paths. When an administrator opens a storage location or
reads its history, that entry stands under **All** and under the action filter,
but not among the administrator's own changes. Filters stay in the
URL. **Today** starts at midnight in your time zone. After a failed read, **try
again** keeps your filters; an empty page may still offer older entries.

A file search without a match offers to **search in history**; with filters
set, it offers to **reset the filters** first. History can show an item's
current location and **Go there**. Stable identity confirms a move; path-only
evidence is marked probable. **Go there** checks the current location and
access again. An old folder address may show **This folder has moved** but
stays open until you choose to follow it.

Available recovery actions include **Restore**, **Move back**, **Show in
trash**, **Open old place**, and **Check now** for unclear entries. Each action
rechecks rights and identity; a denial or conflict stays visible. **Message …**
opens Chat with the recorded person selected. It sends nothing until you
choose to start or continue a chat.

File details show the four newest entries, older entries on request, and
**All in Activity**. Folder history includes descendants. Batch counts cover
retained visible events, not descendants of a selected folder; **at least**
means the 500-event reading bound prevented an exact count.

### Read an execution record

Choose **View run** on a history entry to open **Execution in Files**. It shows
that Files effect, its result, who acted and on whose behalf, the channel,
time, readable paths, and available request and invocation references.

It does not establish the result of the entire originating automation or expose
its conversation. Each load checks current history access. Missing or
inaccessible records reveal no details; failed loads offer **Try again**.
Opening a record starts no changes or rechecks. Reload opens the same record,
and Back returns to the preceding view with its filters.

### Restore an earlier version

Where storage retains versions, file details show the current file and saved
versions. You can comment on a version, download it, restore it in place, or
restore it as a new file. Restoring as a new file preserves the original and
its history. Use it when an in-place restore has no current revision to guard
against newer content.

A line above the list says which versions of this file stay. An administrator
decides that for object storage; for a file on a file server, the server
decides.

A failed version refresh keeps the last list and offers **Try again**; actions
stay disabled until refresh succeeds. A comment's author is the person who
wrote the comment, not necessarily the author of the file contents.

## Understand changes without a Cloud entry

For local Cloud storage, history may record that an item differs from its last
confirmed Cloud change. It says what Files observed and when, not who caused
the change or when it actually happened.

Stable file IDs can identify an external move. Without them, the old path can
only appear missing. Files cannot compare entries without retained history,
and same-size changes may go unnoticed without revisions. An unfinished Cloud
operation is resolved before a separate observation is recorded.

Administrators can [export local Cloud history](/en/docs/operations/files-history#export-history-for-administration)
as CSV or JSON Lines. Each export covers at most one calendar year and
100,000 entries and is recorded in the security audit. POSIX-only events are
excluded; cross-area operations include only the local side.

## Discuss a folder or file

Folders and storage roots have discussions in Chat. Each file has a thread in
its current parent folder's discussion; moving it changes that container.
Reading requires access to the file and folder. Posting also requires write
access to the folder.

Files supplies the browsed folder, or the single file open in its details panel
or an editor, as panel context. Recent, Activity, shares, and trash supply no
resource scope. Context itself grants no access.

## Fix common problems

| Problem | Check and recovery |
| --- | --- |
| Storage is missing, unassigned, or unavailable | Ask the administrator to check its displayed status; do not treat it as an empty folder |
| A file is missing or unreadable | Check the path and current access; unreadable FreeIPA entries can appear as not found |
| A search fails on FreeIPA | Open a smaller readable folder; an unreadable subtree can refuse the whole search |
| An upload is unconfirmed | Keep the same upload and retry its receipt check before creating another copy |
| Office editing is absent | Ask whether Collabora is configured; use Download in the meantime |
| A shared link no longer opens | Check expiry, revocation, password, and the creator's current access |
| A restored filename already exists | Choose another destination; Files never overwrites it during restoration |

For terminal work, integrations, and storage administration, use
[Files automation](/en/apps/filesv2/automation). Exact request schemas are in
the [HTTP reference](/en/apps/filesv2/api).
