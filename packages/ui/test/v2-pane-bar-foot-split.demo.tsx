import { Pane, Text, Workspace } from "../src/v2";
import { QueryPane } from "./v2-pane-bar-foot.demo";

export const Demo = () => (
  <Workspace>
    <Pane.Split>
      <QueryPane sideButton />
      <Pane side={{ from: 1340 }} width={{ fixed: 360 }} label="Schema">
        <Text>Aufträge</Text>
      </Pane>
    </Pane.Split>
  </Workspace>
);
