// Recipe: use the same illustration and sentence in a pane or a section with room to spare.
// The translator places the one action in the sentence. Keep controls in a menu to a single line.
import { Bar, Button, Empty, Facts, Failed, Illustration, Nav, Pane, Text, Workspace } from "@k2b/ui/v2";

type State = "empty" | "failed" | "search" | "locked" | "welcome";

const folders = [
  { label: "Recent", icon: "clock" },
  { label: "My files", icon: "folders", current: true },
  { label: "Shared", icon: "users" },
  { label: "Bin", icon: "trash" },
];

export default function Folder(props: { state?: State }) {
  const state = () => props.state ?? "empty";
  return (
    <Workspace
      primary={{ label: "Upload", icon: "upload", href: "#upload" }}
      sidebar={
        <Nav
          title="Files"
          icon="folder"
          primary={{ label: "Upload", icon: "upload", href: "#upload" }}
          groups={[{ items: folders.map((folder) => ({ ...folder, href: `#${folder.icon}` })) }]}
        />
      }
      head={
        <Bar
          start={<Text weight="strong">{state() === "welcome" ? "My files" : "New building, Hall 3"}</Text>}
          end={
            <>
              <Button variant="ghost" icon="search" label="Search" />
              <Button variant="ghost" icon="dots" label="More actions" />
            </>
          }
        />
      }
    >
      <Pane label="New building, Hall 3">
        <Facts
          inline
          items={
            state() === "locked"
              ? [{ label: "Created by", value: "Mara Schulz" }]
              : [
                  { label: "Shared with", value: "Construction team" },
                  { label: "People", value: "3" },
                ]
          }
        />
        {state() === "failed" ? (
          <Failed
            illustration={<Illustration name="error" />}
            title="Could not be loaded"
            text="The connection was lost. {action}?"
            retryLabel="Try again"
            onRetry={() => location.reload()}
          />
        ) : state() === "search" ? (
          <Empty
            illustration={<Illustration name="search" />}
            title="Nothing found for “Quote 2027”"
            text="Check the spelling or {action}."
            inlineAction={{ label: "search all folders", href: "#all" }}
          />
        ) : state() === "locked" ? (
          <Empty
            illustration={<Illustration name="lock" />}
            title="No access to this folder"
            text="You can {action}."
            inlineAction={{ label: "ask Mara Schulz for access", href: "#enquiries" }}
          />
        ) : state() === "welcome" ? (
          <Empty
            illustration={<Illustration name="welcome" />}
            title="Welcome to Files"
            text="You can {action} here."
            inlineAction={{ label: "create your first folder", href: "#new" }}
          />
        ) : (
          <Empty
            illustration={<Illustration name="folder" />}
            title="This folder is empty"
            text="Drag files here or {action}."
            inlineAction={{ label: "choose them", href: "#upload" }}
          />
        )}
      </Pane>
    </Workspace>
  );
}

// The states that Fibel's Example offers beside the default; the recipe test renders each one as well.
export const states = {
  failed: () => <Folder state="failed" />,
  "no results": () => <Folder state="search" />,
  "no access": () => <Folder state="locked" />,
  "first start": () => <Folder state="welcome" />,
};
