### A record's phone line kept the sign that the newer mockup left out

- **What happened:** On the phone, a record's head in its one line (`RecordHead condense`) showed its sign of 32 px before the name. The approved mockup's newer version leads that line with the name alone, in the head's 18/24.
- **Root cause:** The head was built from the mockup's version 4. Version 5 changed the phone's line, and nobody compared the build against it.
- **Error class:** A build follows an older version of an approved mockup, because the comparison read an earlier version than the newest one.
- **Guard:** `record-head-condense.browser.test.ts` checks that the phone's line has no sign, that its name is 18/24, and that the name starts at the head's own edge. At 1440 px it checks that the sign stays at 32 px.
