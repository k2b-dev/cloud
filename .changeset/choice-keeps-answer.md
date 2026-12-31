---
"@k2b/ui": patch
---

In `@k2b/ui/v2`, a form sends the option of a `Choice` that shows as chosen, also after a page changed the options and the value at once and kept some of the option objects. Before, the form could send nothing, and a required choice stopped it although an option was chosen.
