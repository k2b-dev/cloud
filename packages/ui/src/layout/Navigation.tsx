import { Link, linkClick, swapPage } from "@k2b/ssr/nav";
import { createSignal, createUniqueId, For, Show } from "solid-js";
import { IconButton } from "../actions/Button";
import { Dropdown } from "../actions/Dropdown";
import { cssColor } from "../internal/color";
import type { NavigationController, NavigationItem } from "./navigation-model";
import { AppWorkspaceSidebarSwitcher } from "./SidebarSwitcher";
import { useWorkspaceMessages } from "./workspace-messages";

export type NavigationProps = {
  navigation: NavigationController;
  label: string;
  /** A host can finish dismissing its menu before the selected operation runs. */
  beforeSelect?: () => boolean | void | Promise<boolean | void>;
};

/** A named icon is an image screen readers announce; any other icon is decoration. */
const iconAccessibility = (label: string | undefined) => (label ? { role: "img" as const, "aria-label": label } : { "aria-hidden": true });

export default function Navigation(props: NavigationProps) {
  const workspaceMessages = useWorkspaceMessages();
  const [expanded, setExpanded] = createSignal<Record<string, boolean>>({});
  const ready = async () => (await props.beforeSelect?.()) !== false;
  /** `keepOpen` changes only what the menu shows, so the host does not dismiss it first. */
  const activate = async (id: string, keepOpen = false) => {
    if (keepOpen || (await ready())) await props.navigation.activate(id);
  };
  // Link reads this again on press and on click. A JSX condition here would create a fresh Solid memo outside a render.
  const navigationFor = (item: NavigationItem): NavigationController["onNavigate"] => {
    if (item.navigation === "enhanced" && props.navigation.onNavigate) return props.navigation.onNavigate;
    if (props.beforeSelect || item.scroll === "preserve")
      return (event) => swapPage(event.url.href, item.scroll === "preserve" ? { scroll: "preserve" } : {});
    return undefined;
  };
  const Rows = (rows: { items: readonly NavigationItem[]; disabled?: boolean; labelledBy?: string }) => (
    <ul class="k2b-navigation__list" aria-labelledby={rows.labelledBy}>
      <For each={rows.items.map((item) => item.id)}>
        {(id) => {
          const item = () => rows.items.find((entry) => entry.id === id)!;
          const disabled = () => rows.disabled || item().disabled;
          const headingId = `k2b-navigation-section-${createUniqueId()}`;
          const describedBy = () => (item().description ? `${headingId}-description` : undefined);
          // `expanded` hands disclosure to the item's owner; every other toggle stays local to this renderer.
          const open = () => item().disclosure === false || (item().expanded ?? expanded()[id] ?? item().defaultExpanded ?? true);
          const toggle = () => {
            if (item().disclosure === false) return;
            if (item().expanded !== undefined) props.navigation.onExpandedChange?.(id, !open());
            else setExpanded((current) => ({ ...current, [id]: !open() }));
          };
          const content = () => (
            <>
              {/* a row without a symbol keeps the symbol's place where rows beside it have one, so all words start on
                  one edge (a fold "Mehr" between folders) */}
              <Show
                when={item().icon}
                fallback={
                  <Show when={rows.items.some((entry) => entry.icon)}>
                    <span class="k2b-navigation__icon-space" aria-hidden="true" />
                  </Show>
                }
              >
                <i class={item().icon} {...iconAccessibility(item().iconLabel)} />
              </Show>
              <span class="k2b-navigation__copy">
                <span>{item().label}</span>
                <Show when={item().description}>
                  <small id={describedBy()} aria-hidden={item().href || item().action || item().disclosure !== false ? true : undefined}>
                    {item().description}
                  </small>
                </Show>
              </span>
              <Show when={item().color}>
                <span class="k2b-navigation__color" style={{ "background-color": cssColor(item().color) }} />
              </Show>
              <Show when={item().badge !== undefined}>
                <span class="k2b-navigation__badge">{item().badge}</span>
              </Show>
              {/* `null` keeps the empty slot, so a status that appears later takes no width from the label. */}
              <Show when={item().status !== undefined}>
                <span class="k2b-navigation__status" data-tone={item().status?.tone} title={item().status?.label}>
                  <Show when={item().status}>
                    {(status) => (
                      <>
                        <i class={status().icon} aria-hidden="true" />
                        <span class="k2b-sr-only">{status().label}</span>
                      </>
                    )}
                  </Show>
                </span>
              </Show>
            </>
          );
          return (
            <Show
              when={item().section}
              fallback={
                <li>
                  <div
                    class="k2b-navigation__row"
                    data-active={item().active || undefined}
                    data-description={item().description ? "" : undefined}
                    data-unread={item().unread || undefined}
                    data-context={item().context === undefined ? undefined : String(item().context)}
                  >
                    <Show
                      when={item().href}
                      fallback={
                        <Show
                          when={item().action || item().disclosure !== false}
                          // a group whose children always show and that does nothing itself is a heading row, no button
                          fallback={<span class="k2b-navigation__control">{content()}</span>}
                        >
                          <button
                            type="button"
                            class="k2b-navigation__control"
                            disabled={disabled()}
                            aria-label={item().spokenLabel}
                            aria-describedby={describedBy()}
                            aria-expanded={!item().action && item().disclosure !== false ? open() : undefined}
                            onClick={() => (item().action ? void activate(id, item().keepOpen) : toggle())}
                          >
                            {content()}
                            <Show when={!item().action && item().children?.length && item().disclosure !== false}>
                              <i class={open() ? "ti ti-chevron-down" : "ti ti-chevron-right"} aria-hidden="true" />
                            </Show>
                          </button>
                        </Show>
                      }
                    >
                      {(href) => (
                        <Link
                          class="k2b-navigation__control"
                          href={href()}
                          aria-label={item().spokenLabel}
                          aria-describedby={describedBy()}
                          aria-current={item().active ? "page" : undefined}
                          aria-disabled={disabled() || undefined}
                          tabIndex={disabled() ? -1 : undefined}
                          scroll={item().scroll}
                          beforeNavigate={props.beforeSelect}
                          data-nav-prefetch={disabled() || item().action ? "off" : undefined}
                          onNavigate={navigationFor(item())}
                          onClick={(event) => {
                            if (disabled()) {
                              event.preventDefault();
                              return;
                            }
                            if (!item().action || !linkClick(event)) return;
                            // Local opening can fetch before committing navigation, outside a view transition.
                            event.preventDefault();
                            void activate(id);
                          }}
                        >
                          {content()}
                        </Link>
                      )}
                    </Show>
                    <Show when={(item().href || item().action) && item().children?.length && item().disclosure !== false}>
                      <button
                        type="button"
                        class="k2b-navigation__disclosure"
                        aria-label={item().label}
                        aria-describedby={describedBy()}
                        aria-expanded={open()}
                        disabled={disabled()}
                        onClick={toggle}
                      >
                        <i class={open() ? "ti ti-chevron-down" : "ti ti-chevron-right"} aria-hidden="true" />
                      </button>
                    </Show>
                    {/* Keyed by id like the rows, so a button keeps its identity and focus when the model updates. */}
                    <For each={(item().inlineActions ?? []).map((action) => action.id)}>
                      {(actionId) => {
                        const action = () => item().inlineActions?.find((entry) => entry.id === actionId);
                        return (
                          <Show when={action()}>
                            {(current) => (
                              <IconButton
                                class="k2b-navigation__inline-action"
                                label={current().label}
                                disabled={disabled() || current().disabled}
                                onClick={() => void activate(actionId)}
                              >
                                <i class={current().icon} aria-hidden="true" />
                              </IconButton>
                            )}
                          </Show>
                        );
                      }}
                    </For>
                    <Show when={item().actions?.length}>
                      <Dropdown.Root
                        items={(item().actions ?? []).map((action) => {
                          const entry = {
                            label: action.label,
                            icon: action.icon,
                            description: action.description,
                            disabled: disabled() || action.disabled,
                          };
                          const href = action.href;
                          if (!href) return { ...entry, action: () => void activate(action.id) };
                          if (!props.beforeSelect) return { ...entry, href };
                          return {
                            ...entry,
                            href,
                            action: async () => {
                              if (await ready()) await swapPage(href);
                            },
                          };
                        })}
                      >
                        <Dropdown.Trigger iconOnly label={`${item().label}: ${workspaceMessages().rowAction}`} variant="ghost">
                          <i class="ti ti-dots" aria-hidden="true" />
                        </Dropdown.Trigger>
                      </Dropdown.Root>
                    </Show>
                  </div>
                  <Show when={item().children?.length}>
                    <div hidden={!open()}>
                      <Rows items={item().children ?? []} disabled={disabled()} />
                    </div>
                  </Show>
                </li>
              }
            >
              <li class="k2b-navigation__section">
                <div class="k2b-navigation__heading" id={headingId}>
                  {item().label}
                </div>
                <Rows items={item().children ?? []} disabled={disabled()} labelledBy={headingId} />
              </li>
            </Show>
          );
        }}
      </For>
    </ul>
  );
  return (
    <nav class="k2b-navigation" aria-label={props.label}>
      <Show when={props.navigation.switcher?.()}>
        {(switcher) => <AppWorkspaceSidebarSwitcher {...switcher()} beforeSelect={props.beforeSelect} />}
      </Show>
      <Rows items={props.navigation.items()} />
    </nav>
  );
}
