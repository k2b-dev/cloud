### Enabling a button with a reason interrupted the selection update

- **What happened:** Selecting an item on a consumer page removed a disabled button's reason and threw `Stale read from <Show>`, interrupting the update before the action became usable.
- **Root cause:** A non-keyed `Show` passed its guarded element accessor into `MarkReason`. The tooltip's page layer and cleanup could read that accessor after the condition became false. Keyed branches pass a stable element through disposal; the popup adapter's portal target uses the same pattern.
- **Error class:** A conditional accessor escapes its valid branch into a portal, effect, or cleanup handler.
- **Guard:** `packages/ui/src/v2/button-reason.browser.test.ts` enables a disabled button from a checkbox change with the reason tip open and closed, checks for page errors, clicks the enabled action, and repeats the transition. `packages/ui/src/v2/behavior/overlays.browser.test.ts` exercises repeated menu portal disposal without the top layer. Convention: pass a stable value from a keyed branch when descendants retain it through cleanup.
