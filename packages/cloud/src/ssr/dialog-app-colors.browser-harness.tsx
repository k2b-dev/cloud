import { createNavigation, DataTable, Navigation, prompts } from "@k2b/ui";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";

const host = document.createElement("div");
document.querySelector(".cloud-app-canvas")!.append(host);

function FileDialog() {
  const [section, setSection] = createSignal("General");
  const navigation = createNavigation({
    items: () => ["General", "Files"].map((label) => ({ id: label, label, action: label, active: section() === label })),
    onAction: (action) => {
      setSection(action);
    },
  });
  return (
    <>
      <Navigation navigation={navigation} label="Sections" />
      <DataTable
        rows={[{ id: "selected", name: `${section()} selection` }]}
        columns={[{ id: "name", header: "Name", value: "name" }]}
        getRowId={(row) => row.id}
        selectedRowId="selected"
        surface="plain"
      />
    </>
  );
}

render(
  () => (
    <button type="button" onClick={() => void prompts.dialog<void>(() => <FileDialog />, { title: "File browser", size: "large" })}>
      Open file browser
    </button>
  ),
  host,
);
