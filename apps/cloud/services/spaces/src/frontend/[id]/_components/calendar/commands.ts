import { registerContextAwareCommand } from "@k2b/cloud/browser/commands";
import type { TimeCalendarCommand } from "@k2b/ui/v2";
import { createEffect, createSignal, onCleanup } from "solid-js";

/** Takes the calendar's commands (`onCommandsChange`) into the page's shortcuts, its palette and its help. */
export const createCalendarCommands = (): ((commands: readonly TimeCalendarCommand[]) => void) => {
  const [commands, setCommands] = createSignal<readonly TimeCalendarCommand[]>([]);
  createEffect(() => {
    for (const command of commands())
      onCleanup(
        registerContextAwareCommand({
          id: command.id,
          title: command.label,
          description: command.description ?? command.label,
          icon: command.icon ? `ti ti-${command.icon}` : undefined,
          shortcut: command.shortcut,
          action: () => command.run(),
        }),
      );
  });
  return setCommands;
};
