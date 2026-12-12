### Mail limit rejections lost their limit in German

- **What happened:** When a Mail action refused an input over a limit, a German caller read only the general
  "Die Angaben sind ungültig" text. Examples are too many assignees, too many conversations in one batch, an
  attachment over 100 MiB, an inline attachment over 105 KiB, a keep reason over 500 characters and a request body
  over its byte limit. The English message named the limit, but the German message did not, so the caller could not
  correct the input.
- **Root cause:** These rejections were plain `err.badInput` with an English sentence. `localizeMailError` can only
  translate errors whose reason it knows, so it fell back to the generic German text for `BAD_INPUT`.
- **Error class:** A human-facing rejection that carries its facts only inside an English sentence.
- **Guard:** Each limit rejection now comes from `mailLimitFailure(reason, limit)` in
  `packages/mail/src/service/limit-errors.ts`. It keeps the English message and the `BAD_INPUT` code, and it adds the
  reason and the limit as data. `localizeMailError` renders them from a catalog in every locale. `limit-errors.test.ts`
  pins the English sentence and the German text of each reason and checks that both catalogs are complete. A new limit
  is one new catalog entry, and a missing German text fails that check.
