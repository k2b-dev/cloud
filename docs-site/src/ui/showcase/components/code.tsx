import { Code } from "@k2b/ui/v2";
import { showcase } from "../showcase";

const config = `[server]
address = "0.0.0.0:8080"
storage = "/srv/files"
max_upload = "500MB"`;

const output = `$ backup run --target nightly
Checking 1,284 files
Copied   invoices/2026-11.pdf
Copied   invoices/2026-12.pdf
Copied   photos/front-view.jpg
Skipped  tmp/cache.bin
Copied   notes/meeting.md
Done in 4.2 s, 3 files changed`;

export default showcase(Code, {
  lead: "A command, a few lines of code or a program's output, with a button that copies it.",
  start: { content: "command", text: "docker compose up --build -d", label: "Command", copy: "with", rows: 6 },
  options: [
    { name: "content", values: { command: "Your text", config: "Several lines", output: "Terminal" } },
    { name: "text", label: "Text" },
    "label",
    { name: "copy", label: "Copy button", values: { with: "Shown", without: "None" } },
    { name: "rows", label: "Rows of the terminal", min: 2, max: 9 },
  ],
  variants: {
    Command: {},
    "Long command": {
      text: "docker run --name files --restart unless-stopped --publish 8080:8080 --volume /srv/files:/data example.org/files:7.1",
    },
    "Several lines": { content: "config", label: "Configuration" },
    Terminal: { content: "output", label: "Output of the backup" },
    "Without copying": { text: "node --version", copy: "without" },
  },
  defaults: { copy: "with" },
  place: "field",
  height: 260,
  example: (p) =>
    p.content === "output" ? (
      <Code label={p.label} terminal={{ rows: p.rows }} copy={{ text: "backup run --target nightly", label: "Command" }}>
        {output}
      </Code>
    ) : (
      <Code label={p.label} copy={p.copy === "without" ? false : undefined}>
        {p.content === "config" ? config : p.text}
      </Code>
    ),
});
