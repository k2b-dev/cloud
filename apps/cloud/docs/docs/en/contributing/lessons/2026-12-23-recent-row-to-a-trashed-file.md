### The recent files led to files in the trash

- **What happened:** "Recent" on the start page of Files listed files that lay in the trash. A click led to a page that said the folder does not exist, and the preview of the row answered 404.
- **Root cause:** The list joins opened files with the person's own changes. An upload keeps the place it was recorded with, and the reader returned that place in the same form for a file that is gone as for one it could not check. The list took both for reachable. It left out the entry of the deletion, but not the older upload of the same file.
- **Error class:** A record of the past is used as an address of today.
- **Guard:** The reader now marks a side `gone` when it looked and found nothing there, and the list leaves such a side out. Tests in `activity-reader.test.ts` and `files-start.render.test.tsx` cover a file that is gone, and one that an outage only hid.
