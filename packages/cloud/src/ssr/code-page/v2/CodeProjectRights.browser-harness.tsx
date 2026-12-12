import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
import type { CodePageData } from "../data";
import CodeProject from "./CodeProject";

const root = document.querySelector<HTMLElement>("[data-rights-root]")!;
const data: CodePageData = JSON.parse(document.querySelector("#rights-data")!.textContent!);
const before = root.querySelector(".cp-rx")!.textContent;
root.replaceChildren();
render(
  () => (
    <LocaleProvider locale={document.documentElement.lang}>
      <CodeProject data={data} />
    </LocaleProvider>
  ),
  root,
);
root.dataset.parity = String(before === root.querySelector(".cp-rx")!.textContent);
