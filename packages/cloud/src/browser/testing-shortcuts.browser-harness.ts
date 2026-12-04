import { registerContextAwareCommand } from "@k2b/cloud/browser/commands";
import { attachTestCommandShortcuts } from "@k2b/cloud/browser/testing";

declare global {
  interface Window {
    /** How often "Nächster Eintrag" ran, and the dispatcher's detach. */
    __shortcuts?: { ran: number; detach: () => void };
    /** For each key press, whether the dispatcher took it (set by the test). */
    __prevented?: boolean[];
  }
}

// An island's context action on → (testing-shortcuts.browser.test.ts), mounted without the Cloud layout: only the public
// test helper dispatches its key.
const state = { ran: 0, detach: () => {} };
window.__shortcuts = state;
registerContextAwareCommand({
  id: "fixture.next",
  title: "Nächster Eintrag",
  description: "Zum nächsten Eintrag",
  shortcut: "arrowright",
  action: () => {
    state.ran += 1;
  },
});
state.detach = attachTestCommandShortcuts();
document.body.dataset.ready = "true";
