import { createSignal } from "solid-js";
import { generateHydrationScript, hydrate, isServer, renderToString } from "solid-js/web";
import { List, type MarkProps, Row } from "../src/v2";

declare global {
  interface Window {
    __clip: string;
    __replaceMark: (mark: MarkProps) => void;
    __rowOpens: number;
  }
}

const Rows = (props: { video: string }) => {
  const [mark, setMark] = createSignal<MarkProps>({ icon: "player-play", video: props.video });
  if (!isServer) window.__replaceMark = setMark;
  return (
    <List label="Dateien">
      <Row lines={["Rundgang"]} href="#tour" mark={mark()} onOpen={() => window.__rowOpens++} />
      <Row lines={["Archiv"]} href="#archive" mark={{ icon: "folder" }} />
    </List>
  );
};

export const render = (video: string) => ({ html: renderToString(() => <Rows video={video} />), script: generateHydrationScript() });

if (!isServer) {
  window.__rowOpens = 0;
  hydrate(() => <Rows video={window.__clip} />, document.getElementById("root")!);
}
