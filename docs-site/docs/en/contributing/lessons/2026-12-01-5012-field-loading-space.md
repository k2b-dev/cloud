### A field's loading space must use the field's responsive size

- **What happened:** Opening the reaction picker on a phone moved its panel by 8 px when its lazy module replaced the loading state with the search field.
- **Root cause:** The phone height token was scoped to text-entry controls. The space reserved for the search while loading covered the label and gaps plus the desktop control height because it sat outside that scope.
- **Error class:** The space reserved while loading and the content that replaces it use different responsive size tokens.
- **Guard:** `reactions.browser.test.ts` holds the picker module request and checks identical panel geometry before and after loading at 390 and 1440 px. Its geometry assertions remain unchanged. The reserved space now shares the phone token override; lazy Select already uses `.k2-input` for both its loading and loaded triggers.
