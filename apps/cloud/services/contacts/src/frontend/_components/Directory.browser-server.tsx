import { LocaleProvider } from "@k2b/ui";
import type { ComponentProps } from "solid-js";
import { renderToString } from "solid-js/web";
import Directory from "./Directory.island";

export const render = (props: ComponentProps<typeof Directory>) => ({
  html: renderToString(() => (
    <LocaleProvider locale="de">
      <Directory {...props} />
    </LocaleProvider>
  )),
});
