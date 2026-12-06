/** Browser-only test probes. Mount and dispose application islands through their public APIs. */

import { attachCommandShortcuts } from "./command-shortcuts";
import { runContextAwareCommand } from "./commands";

export { readWorkspaceNavigation } from "../ssr/workspace-navigation";
export { collectContextAwareCommands } from "./command-bridge";
export { contextCommandsWithShortcuts } from "./command-shortcuts";
export { registerGlobalSearchHost } from "./search-bridge";

/**
 * The Cloud layout's keyboard dispatcher, for a fixture that mounts an island without the layout: a key press runs the
 * context action registered for it through `runContextAwareCommand`, under the layout's rules. An arrow key reaches
 * the focused element first, fields and open dialogs keep their keys, and a combination that two actions claim runs
 * neither. Call the returned function to detach it.
 */
export const attachTestCommandShortcuts = (): (() => void) => attachCommandShortcuts((command) => void runContextAwareCommand(command));
