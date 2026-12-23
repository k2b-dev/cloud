import { createSignal, For, onCleanup } from "solid-js";
import { render } from "solid-js/web";
import {
  Button,
  createDraft,
  createSettings,
  describeChanges,
  Field,
  Input,
  openDialog,
  SettingsDialog,
  useSettingsDialog,
} from "../src/v2";

function AccessLink() {
  const dialog = useSettingsDialog();
  return <Button onClick={() => dialog?.openTab("access")}>Open access</Button>;
}

function Settings(props: { close: () => void }) {
  const settings = createSettings();
  const draft = createDraft({ name: "North" });
  const limited = document.getElementById("root")!.hasAttribute("data-limited");
  const [canShare, setCanShare] = createSignal(!limited);
  const changeAccess = () => setCanShare((allowed) => !allowed);
  window.addEventListener("change-access", changeAccess);
  onCleanup(() => window.removeEventListener("change-access", changeAccess));
  let conflict = true;
  settings.add({
    changes: () => describeChanges(draft, { name: "Name" }),
    invalid: () => !draft.value().name,
    discard: draft.discard,
    verify: async () => {
      if (conflict) {
        conflict = false;
        throw new Error("Access changed");
      }
    },
    save: async () => draft.saved(draft.value()),
  });
  function Access() {
    const invite = createDraft({ name: "" });
    settings.add({
      changes: () => describeChanges(invite, { name: "Invite" }),
      discard: invite.discard,
      save: async () => invite.saved(invite.value()),
    });
    return (
      <>
        <Field label="Owner">
          <Input disabled value="Mia" />
        </Field>
        <Field label="Invite">
          <Input value={invite.value().name} onInput={(name) => invite.set("name", name)} />
        </Field>
      </>
    );
  }
  return (
    <SettingsDialog
      title="Project settings"
      meta="North"
      settings={settings}
      onClose={props.close}
      initialTab={limited ? undefined : "general"}
      tabs={[
        ...(canShare()
          ? [
              {
                id: "access",
                label: "Access",
                heading: "Project access",
                icon: "shield",
                group: "WorkspaceAdministrationPermissions",
                content: Access,
              },
            ]
          : []),
        {
          id: "general",
          label: "General",
          icon: "settings",
          group: "Project",
          content: () => (
            <>
              <For each={Array.from({ length: 18 }, (_, i) => i + 1)}>
                {(index) => (
                  <Field label={`Preference ${index}`}>
                    <Input value="Default" />
                  </Field>
                )}
              </For>
              <Button onClick={() => void settings.openDetail((close) => <Button onClick={() => close()}>Back</Button>)}>Details</Button>
              <AccessLink />
              <Field name="name" label="Name" required>
                <Input value={draft.value().name} onInput={(name) => draft.set("name", name)} />
              </Field>
            </>
          ),
        },
      ]}
    />
  );
}

render(
  () => <Button onClick={() => void openDialog<void>((close) => <Settings close={close} />)}>Open settings</Button>,
  document.getElementById("root")!,
);
