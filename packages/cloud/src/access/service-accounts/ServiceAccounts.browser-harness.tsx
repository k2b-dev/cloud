import { LocaleProvider } from "@k2b/ui";
import { Bar, Nav, Pane, Section, Text, Workspace } from "@k2b/ui/v2";
import { render } from "solid-js/web";
import { ServiceAccounts } from "../v2";

/** The section where an application puts it: in a pane, below something of its own. The test answers its requests. */
const page = () => (
  <LocaleProvider locale={document.documentElement.lang}>
    <Workspace sidebar={<Nav title="Shelves" icon="books" groups={[]} />}>
      <Pane label="Shelf" head={<Bar start={<Text type="lead">Harbour shelf</Text>} />}>
        <Section title="Shelf">
          <Text>12 boxes</Text>
        </Section>
        <ServiceAccounts type="shelves.shelf" id="harbour 1" />
      </Pane>
    </Workspace>
  </LocaleProvider>
);
const root = document.createElement("div");
root.className = "k2-ui";
document.body.append(root);
render(page, root);
