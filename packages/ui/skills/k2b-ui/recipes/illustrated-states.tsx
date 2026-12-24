// Recipe: choose the motif by situation. The translator places the action in the sentence.
import { Bar, Empty, Facts, Failed, HeadSearch, Illustration, Nav, Pane, Text, Workspace } from "@k2b/ui/v2";

import { createSignal } from "solid-js";

type State = "empty" | "failed" | "search" | "locked" | "welcome";

const folders = [
  { label: "Recent", icon: "clock" },
  { label: "My files", icon: "folders", current: true },
  { label: "Shared", icon: "users" },
  { label: "Bin", icon: "trash" },
];

export default function Folder(props: { state?: State }) {
  const [query, setQuery] = createSignal(props.state === "search" ? "Plans" : "");
  const state = () => (query().trim() ? "search" : props.state === "search" ? "empty" : (props.state ?? "empty"));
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
        props.state !== "welcome" &&
        props.state !== "locked" && (
          <Bar
            start={<Text weight="strong">New building, Hall 3</Text>}
            end={<HeadSearch label="Search files" value={query()} onInput={setQuery} />}
          />
        )
      }
    >
      <Pane label="New building, Hall 3">
        <Facts
          inline
          items={
            state() === "locked"
              ? [{ label: "Created by", value: "Folder owner" }]
              : [
                  { label: "Shared with", value: "Construction team" },
                  { label: "People", value: "3" },
                ]
          }
        />
        {state() === "failed" ? (
          <Failed
            illustration={<Illustration name="error" />}
            title="Files not loaded"
            text="{action} to see the files in this folder."
            onRetry={() => location.reload()}
          />
        ) : state() === "search" ? (
          <Empty
            fill
            illustration={<Illustration name="search" />}
            title={`No matches for “${query().trim()}”`}
            text="You can {action} or enter another term."
            inlineAction={{ label: "clear the search", onClick: () => setQuery("") }}
          />
        ) : state() === "locked" ? (
          <Empty
            fill
            illustration={<Illustration name="lock" />}
            title="No access"
            text="You can {action} to open this folder."
            inlineAction={{ label: "request access", href: "#enquiries" }}
          />
        ) : state() === "welcome" ? (
          <Empty
            fill
            illustration={<Illustration name="welcome" />}
            title="No folders yet"
            text="{action} to group files by project."
            inlineAction={{ label: "Create a folder", href: "#new" }}
          />
        ) : (
          <Empty
            fill
            illustration={<Illustration name="folder" />}
            title="This folder is empty"
            text="You can {action} from your device."
            inlineAction={{ label: "choose files", href: "#upload" }}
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
