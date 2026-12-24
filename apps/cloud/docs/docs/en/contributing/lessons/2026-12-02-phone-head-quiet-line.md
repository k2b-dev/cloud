### A phone head kept a row for a quiet count only

- **What happened:** on the phone, a list head with only a quiet count ("12 Gruppen") and a search kept its 56 px row, although the shell's phone bar already names the page and offers the search. The approved mockup has no row there.
- **Root cause:** the rule that lets a phone head give way named only a path as the start that may leave.
- **Error class:** a rule about what a head holds lists one kind of start instead of every start that only says where the page stands.
- **Guard:** the rule also covers a start that is one quiet `Text`. `phone-head-actions.browser.test.ts` checks at 390 px that such a head gives way and the host still reaches its search, and at 1440 px that it keeps its row.
