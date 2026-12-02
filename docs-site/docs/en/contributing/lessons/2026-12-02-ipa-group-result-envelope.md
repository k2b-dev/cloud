### Read mutation results from their response envelope

- **What happened:** FreeIPA group changes now report directory rejections and let repeated changes complete successfully.
- **Root cause:** Member and manager mutations read `failed` inside the returned entry, while FreeIPA places it beside that entry. Local duplicate checks also stopped an addition before its directory result could be applied.
- **Error class:** A mutation reads the wrong response level or treats an already completed operation as a failure.
- **Guard:** `groups-result.integration.test.ts` checks member and manager additions and removals for people and groups, including real rejections, repeated changes, mirror repair and mixed results.
