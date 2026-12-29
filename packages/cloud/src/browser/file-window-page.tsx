import { createSignal, type JSX, onCleanup, Show, untrack } from "solid-js";
import { readRailContext } from "../ssr/rail-context";
import { projectRailNavigation } from "../ssr/rail-navigation";
import { readShellData } from "../ssr/shell-data";
import { FileWindow, type FileWindowProps } from "./file-window.port";
import { createFileWindowMemory } from "./file-window-memory";

/** The applications as the person's app bar shows them, the pinned ones first. */
const barOrder = (locale: string): string[] => {
  const rail = readRailContext();
  if (!rail) return [];
  const { shortcuts, apps } = projectRailNavigation(rail.apps, rail.settings, locale);
  return [...new Set([...shortcuts.flatMap((shortcut) => shortcut.appId ?? []), ...apps.map((app) => app.id)])];
};

/**
 * The window on a Cloud page: with the order of the person's app bar and what this browser keeps for them. Once the
 * session belongs to someone else, a new window with a list of applications of its own takes the place of the open one,
 * so nothing of the first person stays.
 */
export function FileWindowPage(
  props: Omit<FileWindowProps, "memory" | "order" | "startedOver"> & { generation: string | null },
): JSX.Element {
  const memory = untrack(() =>
    createFileWindowMemory({ userId: readShellData()?.profile?.userId, generation: props.generation }, () => props.caller()),
  );
  const [round, setRound] = createSignal(1);
  memory.onOther(() => {
    props.retryProviders();
    setRound(round() + 1);
  });
  // Someone else signs in on another tab, so the person who comes back to this one may be the next.
  const back = () => void memory.check();
  addEventListener("focus", back);
  onCleanup(() => removeEventListener("focus", back));
  return (
    <Show when={round()} keyed>
      {(current) => (
        <FileWindow {...props} memory={memory} order={untrack(() => barOrder(props.caller().locale))} startedOver={current > 1} />
      )}
    </Show>
  );
}
