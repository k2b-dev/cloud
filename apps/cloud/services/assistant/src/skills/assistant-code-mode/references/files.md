# Explicit file references and transfers

Chat file tools address a chat or Project. A location is
`{scope:"chat"|"project",id,path}`. Studio App file stores are unavailable
through these tools; use discovered application capabilities for other files. A reference adds an opaque string
`version`. The current chat ID is supplied as `Chat:` in the platform context;
use it for `scope:"chat"` rather than guessing an ID. Reuse returned locations and references exactly; access to a location
never grants access to its whole store or to another resource.

Load only `code_files`, `code_file_stat`, and `code_file_copy` as needed.

1. `code_files({scope,id,after?:string,limit?:number})` returns `container`,
   `items:[{location,path,size,mediaType}]`, and `nextAfter`. Limit defaults to
   100, maximum 1,000. Continue with `nextAfter` until null.
2. `code_file_stat({file:location})` returns `{exists:false}` or
   `{exists:true,reference,size,mediaType}`. It does not print file bytes.
3. `code_file_copy({source:reference,destination:location,expectedVersion})`
   copies bytes on the server. For a new destination use `expectedVersion:null`;
   replacing a file requires its exact current version from `code_file_stat`.
   The result contains the destination `reference,size,mediaType`.

Every copy receives fresh user review with the exact source, destination, and
overwrite scope. Project files may be readable by other authorized
users; copying a private chat attachment there is an explicit disclosure.
Rejection does not copy anything. Source versions, destination versions, current
permissions, and the destination's byte limits are checked again during execution.
After a conflict, inspect current state and prepare a new review before retrying.

Project files require Read for sources and Write for destinations. Chat
files require ownership. Transfers do not mount other chat attachments
implicitly. Copy an exact returned source reference to an authorized chat or
Project destination, then inspect the returned reference and version.

Known rejections return `CONFLICT` for an occupied or changed destination and
`STORAGE_FULL` for a destination byte limit. No destination bytes were written.
Choose another path or reduce the file size, then prepare a new review.


## List Filesv2 files and download one

Discover the installed contracts first. Call `filesv2.bases.list`, then
`filesv2.entry.list` for a folder or `filesv2.entry.search-in-base` for names
below a known path. Pass the storage root's `data.items[].ref.id` from `bases.list`
as the flat `entry` target field and keep paths relative to it. Keep the filters
unchanged and follow `data.next` as
`after` until null, even after an empty page. Each `data.items` entry includes
its own `{type:"filesv2.entry",id}` ref and file metadata. Keep that ref in the
view and use both `type` and `id` as the identity.

Filesv2 refs are opaque; they do not grant access or pin a content version.
On storage with stable file IDs (`n:…` refs), a ref keeps naming the same file
across rename and move; elsewhere it names a base and path, so moving or
renaming changes it. Store refs exactly as returned and never build one from a
path. Different refs can name the same file, because older path refs stay
valid. A 404 means not found or no longer visible; 503 is an outage, not a
deletion. Refresh metadata when needed. Never construct storage URLs or turn
files into public shares for this flow.

Only on a user's download request, call `filesv2.content.download` with the
selected Filesv2 ref's exact `id`. Its `data` is `{url,method:"GET",expires}`.
Offer that returned URL unchanged to the requesting user; it is a private
bearer credential, not a stable resource link. It expires after 60 seconds;
use the returned `expires` timestamp and request a fresh lease when needed.
Do not prefetch leases for list rows, persist them in App/shared data, or
include them in logs. Do not send Cloud cookies or authorization headers to
the storage host.

Each lease request checks the current user's storage and Unix permissions.
A 403 means access is denied; a 404 means the ref or file is missing or the
base is no longer visible. Refresh the list and do not bypass the denial.
`not_file` (400) means a folder was selected. `identity_changed` (409) requires
refreshing access/identity state before trying again. Storage unavailability is an
error, not an empty list. If a lease expires or a transfer fails, discard the
URL and request a fresh lease through the same capability; if that is denied,
stop. Revoking Cloud access prevents new leases; an already issued bearer
lease can remain usable until expiry, subject to storage checks.

For analysis inside code, use `filesv2.content.read` and
`cloud.capabilities.streams.read` instead of fetching a bearer URL. See
[Capability calls](capabilities.md) for binary budgets and consent rules.

## Save a large CSV or text file in an app

A capability call carries at most 256 KiB. To create a larger file for Files,
Mail or another app, give its rows one by one from a generator:

<!-- csv-rows-example -->
```ts
import { core, files } from "@sdk";

async function* stockRows() {
  for (let number = 1; number <= 20_000; number++) {
    yield { article: `A-${String(number).padStart(5, "0")}`, stock: number % 120, price: 4.5 };
  }
}

export default async () => {
  const file = await core.file.sheet.rowsToCsv.v1({ name: "stock.csv", rows: stockRows() });
  return files.entry("Root001").file.save.v1({
    path: "Reports/stock.csv", file,
    idempotencyKey: "save-stock:2030-01-02",
  });
};
```

Take the entry ID from `filesv2.bases.list` or `filesv2.entry.list`. Saving asks
the person first. The rows are never in memory all at once, and a generator may
read page after page from an app. The file is the same CSV as `toCsv`: a
generator's first row makes the header, so name all columns in `columns` when
later rows have more. For text, use
`core.file.text.fromPieces.v1({ name, mediaType, pieces })`.

Limits are 50 MiB per file and 64 files or 250 MiB per run. The error says which
one was passed. Nothing is left of a file that was not completed. The result is a
`FileRef` for one use in this run. To give the person a download in the chat
instead, use `cloud.download`.
