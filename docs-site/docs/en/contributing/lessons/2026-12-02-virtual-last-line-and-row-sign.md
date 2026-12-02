### The last virtual row drew a line, and the sign of a one-line row hung below its words

- **What happened:** A virtual list or phone table ended with a line below its last row. In a one-line row with a mark or a person the sign stood 2 px below the middle of the title, on the phone 10 px.
- **Root cause:** A virtual row is the only child of its slot, so the rule for the last row of a list never matched it. The line of a row is set on its baseline, which starts at the top of the grid row; a taller sign made that grid row taller than the line.
- **Error class:** A rule that counts siblings does not reach rows that stand alone in a slot; an element that is only centred beside a line may not size the track the line stands in.
- **Guard:** `row-lead-centre.browser.test.ts` measures the sign against the line for every lead at 1440 and 390 px, and checks the last row of virtual lists and tables that end inside the pane and after a scroll.
