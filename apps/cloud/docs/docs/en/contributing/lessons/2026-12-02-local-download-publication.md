### Publish new local files only after the write completes

- **What happened:** A new download exposed a partial destination before it finished. Its failure cleanup could delete an edit made at that destination during the download.
- **Root cause:** The shared save helper staged replacements, but wrote new files directly to their final path and removed that path on failure.
- **Error class:** Publishing an incomplete file and treating a shared destination as a private staging file.
- **Guard:** `packages/assistant/src/cli/local-tools.test.ts` checks destination visibility, exclusive publication when another file appears, preservation of an intervening edit on failure, long destination names, unsupported publication, and staging cleanup.
