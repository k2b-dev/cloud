import { Dropdown, type DropdownSection, prompts, useLocale } from "@k2b/ui";
import { createMemo, Show } from "solid-js";
import { registerMailtoHandler } from "./mail-compose-route";
import { createMailRefresh } from "./mail-refresh";
import { mailSidebarMessages } from "./mail-sidebar-messages";

export type MailboxMenuOptions = {
  mailboxId: string;
  reconcile: () => Promise<void>;
  syncEnabled: boolean;
  needsConnection: boolean;
  canWrite: boolean;
  canAdmin: boolean;
  /** The person sees only the conversations assigned to them; every entry here needs mailbox-wide access. */
  assignedOnly: boolean;
  managementOpening: "health" | "links" | "remote-content" | "subscriptions" | null;
  settingsOpening: boolean;
  detailsOpening: boolean;
  onOpenDetails: () => void;
  onOpenHealth: () => void;
  onOpenSharedLinks: () => void;
  onOpenRemoteContent: () => void;
  onOpenSubscriptions: () => void;
  onOpenSettings: () => void;
};

type MailboxMenuItem = DropdownSection["items"][number] & { id: string };
export type MailboxMenuSection = Omit<DropdownSection, "items"> & { items: MailboxMenuItem[] };

/**
 * The mailbox's details, tools, and settings, shared by "…" in the head and on the open mailbox's sidebar row. Each
 * entry shows only for people who may use it: nothing for a person who sees only assigned conversations.
 */
export function createMailboxMenu(options: () => MailboxMenuOptions) {
  const locale = useLocale();
  const messages = createMemo(() => mailSidebarMessages.resolve([locale()]).t);
  const refresh = createMailRefresh(options, messages);

  const registerEmailLinks = async () => {
    const result = registerMailtoHandler(navigator, window.location.origin);
    if (result.kind === "requested") {
      await prompts.alert(messages().browserHandlerInstructions, { title: messages().checkBrowser });
      return;
    }
    if (result.kind === "unsupported") {
      await prompts.alert(messages().handlerUnsupported, { title: messages().emailLinksUnsupported });
      return;
    }
    await prompts.error(messages().emailLinkRegistrationFailed, { title: messages().couldNotRegisterEmailLinks });
  };

  const sections = (): MailboxMenuSection[] => {
    const current = options();
    if (current.assignedOnly) return [];
    const t = messages();
    return [
      {
        sectionLabel: t.mailbox,
        items: [
          ...(current.canAdmin
            ? [
                {
                  id: "sync",
                  label: current.syncEnabled ? t.syncMailbox : t.mailboxPaused,
                  icon: current.syncEnabled ? "ti ti-refresh" : "ti ti-player-play",
                  action: current.syncEnabled ? refresh.onClick : current.onOpenHealth,
                  // The mailbox notice names the missing connection; a sync request would queue nothing.
                  disabled: current.syncEnabled && (current.needsConnection || refresh.busy),
                },
                { id: "health", label: t.mailboxHealth, icon: "ti ti-heartbeat", action: current.onOpenHealth },
              ]
            : []),
          { id: "settings", label: t.settings, icon: "ti ti-settings", action: current.onOpenSettings },
        ],
      },
      {
        sectionLabel: t.manage,
        items: [
          {
            id: "details",
            label: current.canWrite ? t.mailboxDetails : t.aboutMailbox,
            icon: "ti ti-info-circle",
            action: current.onOpenDetails,
            disabled: current.detailsOpening,
          },
          { id: "mailing-lists", label: t.mailingLists, icon: "ti ti-news", action: current.onOpenSubscriptions },
          { id: "remote-images", label: t.remoteImages, icon: "ti ti-photo-shield", action: current.onOpenRemoteContent },
          ...(current.canAdmin
            ? [{ id: "shared-links", label: t.sharedLinks, icon: "ti ti-link", action: current.onOpenSharedLinks }]
            : []),
        ],
      },
      {
        sectionLabel: t.thisBrowser,
        items: [{ id: "email-links", label: t.emailLinkSetup, icon: "ti ti-link", action: () => void registerEmailLinks() }],
      },
    ];
  };
  /** A dialog's code can still be loading: the trigger keeps its place and focus and shows progress. */
  const busy = () => {
    const current = options();
    return current.managementOpening !== null || current.settingsOpening || current.detailsOpening || refresh.busy;
  };
  return { sections, busy, refresh };
}

export type MailboxMenu = ReturnType<typeof createMailboxMenu>;

/**
 * "…" for the mailbox. `leading` entries come first, such as the sidebar row's own pin and hide; `trailing` entries
 * last, such as the head's choice between conversations and messages. Renders nothing when the person may use no entry.
 */
export function MailboxMenuButton(props: {
  menu: MailboxMenu;
  label: string;
  leading?: MailboxMenuSection[];
  trailing?: MailboxMenuSection[];
  size?: "xs" | "sm";
  class?: string;
}) {
  const sections = () => [...(props.leading ?? []), ...props.menu.sections(), ...(props.trailing ?? [])];
  return (
    <Show when={sections().length > 0}>
      <Dropdown.Root items={sections()} position="bottom-right" label={props.label} phone="sheet">
        <Dropdown.Trigger
          iconOnly
          type="button"
          variant={props.size === "xs" ? "text" : "ghost"}
          size={props.size ?? "sm"}
          class={props.class}
          label={props.label}
          disabled={props.menu.refresh.busy}
          aria-busy={props.menu.busy() ? "true" : undefined}
        >
          <i class={props.menu.busy() ? "ti ti-loader-2 animate-spin" : "ti ti-dots"} aria-hidden="true" />
        </Dropdown.Trigger>
      </Dropdown.Root>
    </Show>
  );
}
