import { installPageSwap, replaceUrl } from "@k2b/ssr/nav";
import { createNavigation } from "@k2b/ui";
import { render } from "solid-js/web";
import { openCloudMobileMenu } from "./MobileNavigation";
import V2WorkspaceNavigation from "./V2WorkspaceNavigation";
import { provideWorkspaceNavigation } from "./workspace-navigation";

const owner = document.getElementById("workspace")!;
render(() => {
  if (document.documentElement.hasAttribute("data-filters")) {
    installPageSwap();
    const navigation = createNavigation({
      items: () => [
        { id: "favorites", label: "Favorites", action: "favorites", keepOpen: true },
        { id: "note", label: "Second note", href: "/app/notes/two?view=favorites", navigation: "enhanced" },
      ],
      onAction: () => replaceUrl("/app/notes/one?view=favorites"),
      onNavigate: (event) => {
        owner.dataset.followed = String(Number(owner.dataset.followed ?? 0) + 1);
        event.push();
      },
    });
    provideWorkspaceNavigation(navigation, { label: () => "Notes", owner: () => owner });
    return (
      <button
        onClick={async () => {
          delete owner.dataset.closed;
          await openCloudMobileMenu({ apps: [], legalLinks: [] });
          owner.dataset.closed = "";
        }}
      >
        Open menu
      </button>
    );
  }
  if (document.documentElement.dataset.hints !== undefined)
    return (
      <>
        <V2WorkspaceNavigation
          label="Mail"
          groups={[
            {
              items: [
                {
                  label: "Posteingang",
                  icon: "inbox",
                  href: "#inbox",
                  current: true,
                  count: 3,
                  hint: "Neue Nachrichten aller verbundenen Postfächer, die noch auf eine Antwort warten.",
                },
                { label: "Gesendet", icon: "send", href: "#sent" },
                {
                  label: "Mehr",
                  hint: "Archiv, Papierkorb und Spam dieses Postfachs anzeigen und verwalten.",
                  items: [{ label: "Spam", icon: "alert-octagon", href: "#spam" }],
                },
              ],
            },
          ]}
        />
        <button onClick={() => void openCloudMobileMenu({ apps: [], legalLinks: [] })}>Open menu</button>
      </>
    );
  const navigation = createNavigation({
    // `<html data-folds>`: a mailbox with its folders, among them a fold without a symbol ("Mehr")
    items: () =>
      document.documentElement.dataset.accessories !== undefined
        ? ["Plain", "Described"].map((label) => ({
            id: label,
            label,
            href: `#${label}`,
            color: "#008f4c",
            status: null,
            description: label === "Described" ? "An explanation spanning beneath the colour dot and reserved status slot." : undefined,
          }))
        : document.documentElement.dataset.folds === undefined
          ? [{ id: "notes", label: "Notes", href: "#notes", active: true }]
          : [
              {
                id: "box",
                label: "Kontakt",
                icon: "ti ti-mail",
                href: "#box",
                disclosure: false,
                children: [
                  { id: "inbox", label: "Posteingang", icon: "ti ti-inbox", href: "#inbox", active: true },
                  { id: "more", label: "Mehr", children: [{ id: "spam", label: "Spam", icon: "ti ti-alert-octagon", href: "#spam" }] },
                  { id: "suppliers", label: "Lieferanten", icon: "ti ti-folder", href: "#suppliers" },
                ],
              },
            ],
    switcher: () => ({
      currentId: "work",
      label: "Work",
      icon: "ti-notebook",
      switchLabel: "Switch notebook",
      options: [{ id: "work", label: "Work", href: "#work" }],
    }),
  });
  provideWorkspaceNavigation(navigation, { label: () => "Workspace", owner: () => owner });
  return <button onClick={() => void openCloudMobileMenu({ apps: [], legalLinks: [] })}>Open menu</button>;
}, owner);
