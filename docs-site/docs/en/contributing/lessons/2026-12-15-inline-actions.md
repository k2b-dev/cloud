### A device prompt crowded out the words it asked people to read

- **What happened:** The chat sidebar put two actions beside a long German question. The text ran into the dismissal. In Code, a label and its count had a visible break in the underline.
- **Root cause:** A flex or grid gap separated parts of a single phrase. The sidebar also reserved space for a second control that repeated the question.
- **Error class:** A phrase that needs one text flow is split into independently sized controls.
- **Guard:** Chat checks wrapping, underlining, and dismissal at desktop and phone widths. The Code header test keeps the count and its space in the same inline label.
