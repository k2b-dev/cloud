import { LocaleProvider } from "@k2b/ui";
import type { ComponentProps } from "solid-js";
import { render } from "solid-js/web";
import ServiceAccountsScreen from "./ServiceAccountsScreen.island";

/** The page "Service accounts" for a browser test. `#props` holds what the server would send; the test answers the API. */
const host = document.getElementById("root");
const data = document.getElementById("props")?.textContent;
if (host && data) {
  const props: Omit<ComponentProps<typeof ServiceAccountsScreen>, "user"> = JSON.parse(data);
  render(
    () => (
      <LocaleProvider locale={document.documentElement.lang}>
        <ServiceAccountsScreen {...props} user={{ name: props.person.name, uid: "aberger", image: undefined, kinds: [] }} />
      </LocaleProvider>
    ),
    host,
  );
}
