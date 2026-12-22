import { Bar, Chip, Inline, List, Pane, Path, Row } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

const short = ["Projects", "Website", "Images", "2026", "December"];
const long = [
  "Projects and customer orders",
  "Relaunch of the public website",
  "Photographs for the landing pages",
  "Winter campaign 2026",
  "Selected for the front page",
];

export default showcase(Path, {
  lead: "Shows where a page stands and leads back to every place above it.",
  start: { depth: 3, long: false, shared: false },
  options: [
    { name: "depth", label: "Places", min: 1, max: 5 },
    { name: "long", label: "Long names" },
    { name: "shared", label: "State after it" },
  ],
  variants: {
    "Three places": {},
    "Two places": { depth: 2 },
    "Five places": { depth: 5 },
    "Long names": { depth: 5, long: true },
    "With a state": { shared: true },
  },
  place: "pane",
  height: 240,
  example: (p) => {
    const folders = p.long ? long : short;
    const [depth, setDepth] = createSignal(p.depth);
    const path = () => (
      <Path
        label="Location"
        items={folders.slice(0, depth()).map((name, index) => ({
          label: name,
          href: `#${index}`,
          onNavigate: () => void setDepth(index + 1),
        }))}
      />
    );
    return (
      <Pane
        label={folders[depth() - 1]}
        head={
          <Bar
            start={
              p.shared ? (
                <Inline>
                  {path()}
                  <Chip status="neutral">Shared</Chip>
                </Inline>
              ) : (
                path()
              )
            }
          />
        }
      >
        <List label="Content">
          {folders.slice(depth(), depth() + 1).map((name) => (
            <Row icon="folder" lines={[name]} href={`#${name}`} onNavigate={() => void setDepth(depth() + 1)} />
          ))}
          <Row icon="file" lines={["Read me first.txt"]} time="9 Dec" />
          <Row icon="photo" lines={["Harbour at dawn.jpg"]} time="4 Dec" />
        </List>
      </Pane>
    );
  },
});
