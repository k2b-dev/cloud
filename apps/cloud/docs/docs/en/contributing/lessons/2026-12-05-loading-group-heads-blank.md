### A grouped table that loaded again still showed the old result's group heads

- **What happened:** A grouped `Table` with `loading` kept its group heads in
  place while its rows became placeholders, as #5116 made it, so nothing
  moved. The heads kept their words too: the day, the count and the action
  of the old result stood above placeholders of the new one, and the action
  could still be pressed. The loading rule says a result being replaced shows
  no real labels, numbers, buttons or group heads, only blank bars in their
  place (`look.md`, "Loading").
- **Root cause:** The fix for the moving heads kept the existing group
  renderer and changed only the data rows. The rule against old words came
  the same day in the skill, which then named the kept heads as a gap of the
  primitive instead of a defect.
- **Error class:** A shape fix kept the content of what it reserved. Keeping a
  place and keeping what stands in it are two decisions.
- **Guard:** `packages/ui/src/v2/table-loading-groups.browser.test.ts` checks,
  at 1440 and 390 px, virtual and not, that each kept group head is unseen,
  covered by one bar from its first letter over its words, count and action,
  that its action is out of reach while the rows load, and that all of it is
  back once they arrive. It fails without this change.
