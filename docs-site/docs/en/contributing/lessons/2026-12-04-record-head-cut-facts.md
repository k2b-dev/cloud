### A record's head dropped its fifth fact without a word

- **What happened:** Mail's reader gives its head five facts, as its approved mockup shows: where the conversation stands, who has it, what is linked, its tags, and who reads along. Once Mail moved to `RecordHead`, "Liest mit" no longer showed, and nothing said so.
- **Root cause:** `RecordHead` rendered `facts.slice(0, 4)` in the head and in its line, because its contract said "at most four". The contract was a guideline for the design, but the code enforced it by dropping data.
- **Error class:** Silent truncation of caller data in a shared primitive.
- **Guard:** `RecordHead` shows every fact it is given. More than four wrap to a second line, and on the phone they stand two by two. The line of a head that scrolls away still shows only the facts that fit beside the name, whole and from the first, because the head above it always holds all of them. `record-head-facts.browser.test.ts` gives five facts at 1440 and 390 px, checks that all show without overlap, and pins how far a fact that comes and goes moves the content. It failed before the change.
