/** Browser-only test probes. Mount and dispose application islands through their public APIs. */

import { attachCommandShortcuts } from "./command-shortcuts";
import { runContextAwareCommand } from "./commands";

export { readWorkspaceNavigation } from "../ssr/workspace-navigation";
export { collectContextAwareCommands } from "./command-bridge";
export { contextCommandsWithShortcuts } from "./command-shortcuts";
export { registerGlobalSearchHost } from "./search-bridge";

/**
 * The Cloud layout's keyboard dispatcher, for a fixture that mounts an island without the layout: a key press runs the
 * context action registered for it through `runContextAwareCommand`, under the layout's shortcut rules (Fibel:
 * platform/search, "Context command shortcuts"). An arrow key reaches the focused element first. A field keeps its
 * unmodified keys, while registered Control/Command combinations still run there. Application shortcuts do not run
 * behind an open dialog, while the search shortcut and the privacy screen's `mod+.` stay available. A combination that
 * two actions claim runs neither. Call the returned function to detach it.
 */
export const attachTestCommandShortcuts = (): (() => void) => attachCommandShortcuts((command) => void runContextAwareCommand(command));
