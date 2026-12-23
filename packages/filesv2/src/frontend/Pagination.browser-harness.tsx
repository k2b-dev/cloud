import { layout } from "@k2b/cloud/ssr/layout-runtime";
import { installPageSwap } from "@k2b/ssr/nav";
import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
import Workspace from "./Workspace.island";
import type { WorkspaceSnapshot } from "./workspace-state";

const host = document.getElementById("root");
const data = document.getElementById("snapshot");
if (!host || !data) throw new Error("Missing pagination fixture");
const initial: WorkspaceSnapshot = JSON.parse(data.textContent!);
// Cloud's shell answers links, Back and Forward before the islands of the page.
installPageSwap();
layout.update({ breadcrumbs: [{ title: "Dateien", href: "/app/filesv2" }, { title: "Projektatelier" }] });
render(
  () => (
    <LocaleProvider locale="de">
      <Workspace initial={initial} />
    </LocaleProvider>
  ),
  host,
);
