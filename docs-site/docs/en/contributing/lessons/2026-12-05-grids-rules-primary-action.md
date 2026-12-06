### A configuration page ported its main action as a secondary button

- **What happened:** The rules page of a v2 table showed "+ Regel" as a framed secondary button, while the fields page shows "+ Feld" as the blue main action and the approved mockup shows both blue.
- **Root cause:** The rules page passed its add button without `variant="primary"`, and no test looked at the weight of the button.
- **Error class:** A page's main action ported with the default weight, unlike its sibling pages and its mockup.
- **Guard:** The rules browser test checks that "+ Regel" is the primary action (`data-variant="primary"`).
