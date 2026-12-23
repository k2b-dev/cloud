import { Nav, type NavProps, navTree } from "@k2b/ui/v2";
import { createComputed, createMemo, createSignal, on } from "solid-js";
import { apiClient } from "../../../api/client";
import type { MailFolderView } from "../../../service/messages";
import type { mailV2NavGroups } from "./mail-v2-nav";

/** A name opens the inbox. The arrow only reads folders and never switches the workspace. */
export function MailNavMailbox(props: Pick<NavProps, "primary" | "actions" | "foot"> & { navigation: ReturnType<typeof mailV2NavGroups> }) {
  const active = createMemo(() => props.navigation.openId);
  const [expanded, setExpanded] = createSignal<string[] | undefined>(props.navigation.current === active() ? [active()] : undefined);
  const [previews, setPreviews] = createSignal(new Map<string, readonly MailFolderView[]>());
  // The tree loads each branch once, then reuses its children across folds. The open
  // mailbox always takes its live counts and access from the workspace.
  createComputed(on(active, (id) => setExpanded([id]), { defer: true }));
  const groups = createMemo(() => {
    const nav = props.navigation;
    return [
      {
        ...nav.heading,
        tree: navTree({
          label: nav.heading.label,
          stickyRoots: true,
          items: nav.boxes.map((box) => {
            const folders = box.key !== active() && previews().get(box.key);
            return folders ? { ...box, branch: false, children: nav.places(box.key, folders) } : box;
          }),
          current: nav.current,
          expanded: expanded(),
          onExpandedChange: setExpanded,
          load: async (mailboxId, { signal }) => {
            const response = await apiClient.mailboxes[":mailboxId"].folders.$get({ param: { mailboxId } }, { init: { signal } });
            if (!response.ok) throw new Error(response.statusText);
            const folders = await response.json();
            if (!signal.aborted) setPreviews((previous) => new Map(previous).set(mailboxId, folders));
          },
        }),
      },
    ];
  });
  return <Nav title="Mail" icon="mail" primary={props.primary} actions={props.actions} groups={groups()} foot={props.foot} />;
}
