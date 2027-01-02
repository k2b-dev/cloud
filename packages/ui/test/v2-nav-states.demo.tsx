import { createSignal, Show } from "solid-js";
import { Nav, type NavGroup, type NavItem, Notice, navFace, Pane, Text, Workspace } from "../src/v2";

// A sidebar whose places are what a person picks from (`Nav` `phone: "groups"`): signs at the end of an entry, a group
// without entries that says so or shows bars, and a notice in the place of the list. Hooks on `window`:
// - `__navStates(part)` changes what the sidebar holds, as live data does;
// - `__navStatesOpen(true)` opens the pane, `__navStatesOpen(false)` closes it.

type Scene = { shared: readonly string[]; loading: boolean; notice: boolean };

declare global {
  interface Window {
    __navStates?: (part: Partial<Scene>) => void;
    __navStatesOpen?: (open: boolean) => void;
  }
}

export function Demo() {
  const [scene, setScene] = createSignal<Scene>({ shared: [], loading: false, notice: false });
  const [open, setOpen] = createSignal(false);
  if (typeof window !== "undefined") {
    window.__navStates = (part) => setScene((now) => ({ ...now, ...part }));
    window.__navStatesOpen = setOpen;
  }
  const shared = (label: string): NavItem => ({
    label,
    icon: "robot",
    color: "#15803d",
    count: label === "Invoices" ? 2 : undefined,
    onClick: () => setOpen(true),
  });
  const groups = (): NavGroup[] => [
    {
      items: [
        { label: "Anna", icon: "user", face: navFace({ name: "Anna" }), count: 1, onClick: () => setOpen(true) },
        {
          label: "Handbook",
          spokenLabel: "Handbook, chats stay private",
          icon: "book",
          color: "#8e1b6f",
          sign: { icon: "lock", label: "Chats stay private" },
          count: 12,
          dot: "ok",
          onClick: () => setOpen(true),
        },
        { label: "Archive", icon: "archive", sign: { icon: "lock", label: "Read only" }, href: "/archive" },
        {
          label: "Support",
          icon: "lifebuoy",
          hint: "Answers questions of customers",
          sign: { icon: "lock", label: "Chats stay private" },
          dot: "warn",
          count: 3,
          menu: [{ label: "Pin", icon: "pin", onClick: () => undefined }],
          href: "/support",
        },
      ],
    },
    { label: "Shared", items: scene().shared.map(shared), empty: "None yet", loading: scene().loading ? "Loading agents" : undefined },
  ];
  return (
    <Workspace
      sidebar={
        <Nav
          title="Agents"
          icon="robot"
          groups={groups()}
          phone="groups"
          list={
            <Show when={scene().notice}>
              <Notice tone="bad" title="Agents were not refreshed" actions={[{ label: "Try again", onClick: () => undefined }]}>
                The server did not answer. Try it again.
              </Notice>
            </Show>
          }
          foot={[{ label: "Hidden", icon: "eye-off", href: "/hidden" }]}
        />
      }
    >
      <Show when={open()}>
        <Pane label="Anna" back={{ label: "Agents", onClick: () => setOpen(false) }}>
          <Text>A chat.</Text>
        </Pane>
      </Show>
    </Workspace>
  );
}
