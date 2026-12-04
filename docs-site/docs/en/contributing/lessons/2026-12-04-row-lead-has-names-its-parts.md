### Asking whether a row's lead holds anything with "> *" cost every page

- **What happened:** Eighteen rules ask whether a row's lead holds anything, with `:has(> .k2-row-lead > *)`. In WebKit they made up the largest share of the shipped v2 sheet's style time on a page that inserts nodes.
- **Root cause:** WebKit files a `:has()` argument under a class of its subject. It cannot file `> *`, so it asks that argument again for every element any page inserts or removes. The lead is an inner part of Row that only @k2b/ui fills, with a closed set of parts. Each of them has its own class.
- **Error class:** A `:has()` argument that names "anything" where the set of possible children is closed and each child has a class.
- **Guard:** `packages/ui/src/v2/row-lead-children.render.test.ts` reads every place in the v2 sources that renders a lead and follows its children through control flow. It fails on a child that the list in v2.css does not name, and on an expression it cannot see into. The repository rule `v2-unkeyed-has` fails on a new `> *` in the shipped sheet.
