import { LocaleProvider } from "@k2b/ui";
import { createSignal, Show } from "solid-js";
import { render } from "solid-js/web";
import GroupsScreen from "../GroupsScreen";
import NewGroupDialog from "../NewGroupDialog";
import { groupsQuery, parseGroupsAddress } from "../query";
import GroupScreen, { type GroupScreenProps } from "./GroupScreen";
import { groupList } from "./group-screens.fixture";

/**
 * A group's page for a browser test: `<html data-state>` carries the language and the props the server would pass, or
 * the dialog for a new group alone; when the dialog closes, it leaves the page, as on the group list, and
 * `<body data-closed>` says how.
 */
type State =
  | { screen: "group"; locale: string; props: GroupScreenProps }
  | { screen: "new-group"; locale: string; freeIpaEnabled: boolean; linuxEnabled: boolean }
  | { screen: "groups"; locale: string };

// when the screen starts to render, so a test can time the screen apart from loading the test page
document.documentElement.dataset.renderStart = String(performance.now());
const host = document.getElementById("root");
if (!host) throw new Error("Missing harness root");
const state = JSON.parse(document.documentElement.dataset.state ?? "{}") as State;
const NewGroup = (props: { freeIpaEnabled: boolean; linuxEnabled: boolean }) => {
  const [open, setOpen] = createSignal(true);
  return (
    <Show when={open()}>
      <NewGroupDialog
        open
        freeIpaEnabled={props.freeIpaEnabled}
        linuxEnabled={props.linuxEnabled}
        close={(result) => {
          setOpen(false);
          document.body.dataset.closed = result ? "created" : "cancelled";
        }}
      />
    </Show>
  );
};
render(
  () => (
    <LocaleProvider locale={state.locale}>
      {state.screen === "group" ? (
        <GroupScreen {...state.props} />
      ) : state.screen === "groups" ? (
        <GroupsScreen
          state={parseGroupsAddress(groupsQuery(state.locale, "all"), new URLSearchParams("scope=all")).state}
          defaultScope="all"
          page={1}
          pages={1}
          total={groupList.length}
          groups={groupList}
          isAdmin
          freeIpaEnabled
          linuxEnabled
          pendingRequests={2}
          ignored={null}
        />
      ) : (
        <NewGroup freeIpaEnabled={state.freeIpaEnabled} linuxEnabled={state.linuxEnabled} />
      )}
    </LocaleProvider>
  ),
  host,
);
// rendering is synchronous: the screen with its rows stands now
document.documentElement.dataset.renderEnd = String(performance.now());
