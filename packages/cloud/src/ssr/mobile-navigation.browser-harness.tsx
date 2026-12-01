import { createNavigation } from "@k2b/ui";
import { render } from "solid-js/web";
import { openCloudMobileMenu } from "./MobileNavigation";
import V2WorkspaceNavigation from "./V2WorkspaceNavigation";
import { provideWorkspaceNavigation } from "./workspace-navigation";

const owner = document.getElementById("workspace")!;
render(() => {
  const navigation = createNavigation({
    items: () => [{ id: "notes", label: "Notes", href: "#notes", active: true }],
    switcher: () => ({
      currentId: "work",
      label: "Work",
      icon: "ti-notebook",
      switchLabel: "Switch notebook",
      options: [{ id: "work", label: "Work", href: "#work" }],
    }),
  });
  // The v2 adapter supplies the same phone navigation as a page's real Nav, including the fold without a symbol.
  if (document.documentElement.hasAttribute("data-folds"))
    return (
      <>
        <V2WorkspaceNavigation
          label="Workspace"
          groups={[
            {
              items: [
                { label: "Kontakt", icon: "mail", href: "#box" },
                { label: "Posteingang", icon: "inbox", href: "#inbox", nested: true, current: true },
                { label: "Mehr", nested: true, items: [{ label: "Spam", icon: "alert-octagon", href: "#spam" }] },
                { label: "Lieferanten", icon: "folder", href: "#suppliers", nested: true },
              ],
            },
          ]}
        />
        <button onClick={() => void openCloudMobileMenu({ apps: [], legalLinks: [] })}>Open menu</button>
      </>
    );
  provideWorkspaceNavigation(navigation, { label: () => "Workspace", owner: () => owner });
  return <button onClick={() => void openCloudMobileMenu({ apps: [], legalLinks: [] })}>Open menu</button>;
}, owner);
