### A delivered Mail file could be previewed but could not send the real draft

- **What happened:** Assistant could present a `.eml` preview without giving the person a path to edit and send the real Mail draft.
- **Root cause:** File presentation carried bytes, while draft identity, authorization, review and delivery belonged to Mail. Importing the file would create a second object and lose that ownership.
- **Error class:** A cross-application result lost the identity and provider-owned interaction of its resource.
- **Guard:** `present-resources.test.ts` roundtrips two independent providers and rejects stale or forbidden references. Mail's capability integration checks the real draft and revision. Frame-host behavior tests isolate two owners and reject stale windows or late disposal calls. Resource browser tests check fresh reads, reload, access loss and unfinished-work vetoes; Mail's panel browser tests exercise the existing composer review, send and undo path from an Assistant result. `MailDraftPanel.shell.browser.test.ts` repeats the path on Gustav's real page inside the shell: the chat shows the delivered result, the tab frames Mail's page without a second shell, and an edited draft sends with Undo at 1440 and 390 px.

The provider frame must also own its layout edge: Mail's inline composer borrows
padding from its normal reader, and phone suggestions use a negative margin to
tint that reader's full width. In the standalone draft panel those assumptions
put text at the frame edge. The browser guard uses the real panel-page styles
and a suggestion draft, measures the 16 px content edge in both engines, and
keeps the send/Undo path in the same frame.
The toolbar must reserve its controls' full width; only the neighbouring status
text may shorten. Measuring the last real button catches a shrinking wrapper
whose children otherwise overlap that status.

Stored result labels belong to the chat snapshot; current provider reads belong
to the mounted card and resource tab. Integration checks that snapshot loading
does not discover or call providers and ignores retired `code_open` results.
The first card render keeps the delivered title or a fixed-height loading label,
so provider latency cannot block SSR or move the surrounding content.

Two contract slips surfaced in a whole-package run after merging `main`. Adding `frame`
to the shared semantic link enum also changed every data schema that embeds
links, such as Universal Search results, so manifests compiled by earlier
releases no longer matched their hashes. `frame` now exists only in the result
envelope's links; the pinned earlier-release hash tests in
`capabilities.test.ts` and `file-provider.test.ts` catch the class. Re-exporting
the frame host from `@k2b/cloud/browser/panel` pulled `@k2b/ui` rendering into
every provider's small panel module and broke its DOM-free imports; the host
now has its own `@k2b/cloud/browser/panel-frame` entry, and `panel.test.ts`
imports the small module without a DOM. The reader route check also needs the
app registration in every dispatch path; MCP tests now supply it.

