### A :has() argument whose subject is an :is() of classes cost every page

- **What happened:** Seven rules about a quiet filter bar in the head and six about a head with a path asked `:has(… > :is(.a, .b))`. In WebKit they cost about 90 ms (624 → 534 ms) of the shipped v2 sheet's style time on a page that inserts 300 nodes.
- **Root cause:** WebKit files a `:has()` argument under a class of its subject, the last compound. An `:is()` there names no class of its own, so WebKit asks the argument again for every element any page inserts or removes. `:has(… > .a, … > .b)` means the same and has the same specificity, and WebKit files each argument under its class.
- **Error class:** An `:is()` as the subject of a `:has()` argument, written to save repeating a path.
- **Guard:** The repository rule `v2-unkeyed-has` fails on a new `:has()` argument whose subject names no class, id, attribute or tag, and says how to split an `:is()`.
