---
"@k2b/cloud": minor
"@k2b/cloud-product": patch
"@k2b/ui": patch
---

A mistake in an email template no longer stops sign-in links, password resets, and other emails. Cloud refuses a template with a placeholder that its email does not know, on the page, through the API, and with `cld`, and names the wrong placeholder and the allowed ones. When a template stored earlier cannot be filled, Cloud sends the text it ships with, and the settings page shows what is wrong with it. The same applies to the global instructions of the AI: instructions that cannot be filled are left out instead of reaching the model unfilled.

The reminder about an expiring account names the kind of account in words, and the links and the sentence at the end of an email are in the language of its subject. The link suggestion of `TemplateEditor` inserts an address that the template knows.

For applications: a setting of the kind `template` with `templateVars` refuses a placeholder that `templateVars` does not name, so list every one. `renderTemplateSetting` fills such a setting and falls back to its default. A part that one value does not have, such as the second word of a name, stays empty. Use `renderLiquidTemplate` with `lenient: true` to fill other templates the same way. The entry of a setting can carry `templateProblem`.
