import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
import ToolCatalog from "./ToolCatalog.island";

const params = new URL(location.href).searchParams;
const locale = params.get("lang") === "en" ? "en" : "de";
render(
  () => (
    <LocaleProvider locale={locale}>
      <ToolCatalog search={params.get("q") ?? ""} />
    </LocaleProvider>
  ),
  document.getElementById("root")!,
);
