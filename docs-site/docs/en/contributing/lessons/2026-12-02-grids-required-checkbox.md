### Required form checkboxes accepted an unticked answer

- **What happened:** An untouched required checkbox had no field error, and ticking then unticking it allowed a Form to store false.
- **Root cause:** Browser validation excluded booleans from its empty check, while Form submission treated false as a supplied value and reused the record boolean validator.
- **Error class:** A form answer requirement was confused with a storage type requirement.
- **Guard:** Checkbox validation unit tests, rendered submission behavior tests, and Form submission integration tests cover missing, null, false and true answers, inherited requirements, inline rows and false defaults; separate assertions preserve false in object lists, record dialogs and server-applied values.
