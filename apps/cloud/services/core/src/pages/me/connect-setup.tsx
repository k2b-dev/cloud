import { Bar, Button, Choice, Dialog, Facts, Field, Text } from "@k2b/ui/v2";
import { createSignal, type JSX } from "solid-js";
import { useAccountMessages } from "./AccountWorkspace";
import { createMcpSetupSnippets } from "./mcp-setup";

const MCP_GUIDE = "https://github.com/k2b-dev/cloud/blob/main/apps/cloud/docs/docs/en/platform/mcp.md";
type Tool = "terminal" | "codex" | "claude" | "other";

/**
 * How to connect the Cloud CLI and agents (MCP) to this Cloud: first what the person works with, then the two commands
 * for it. Other tools, and the way with an API key, stand behind one text button in the same place.
 */
export const useConnectSetup = (props: { mcpEndpoint: string; cloudUrl: string }) => {
  const t = useAccountMessages();
  const [open, setOpen] = createSignal(false);
  const [tool, setTool] = createSignal<Tool>("terminal");
  const mcp = createMcpSetupSnippets(props.mcpEndpoint);
  const fact = (label: string, value: string) => ({ label, value, copy: value, mono: true });
  const step = (title: string, command: string) => (
    <>
      <Text weight="medium">{title}</Text>
      <Facts items={[fact(t().command, command)]} />
    </>
  );
  /** Browser sign-in: the page that asks names the agent, what it may do and where the answer goes. */
  const agent = (commands: { connect: string; signIn: string }) => (
    <>
      {step(t().stepConnect, commands.connect)}
      {step(t().stepSignIn, commands.signIn)}
      <Text muted type="meta">
        {t().connectRights} {t().connectConsent}
      </Text>
    </>
  );
  const dialog = (): JSX.Element => (
    <Dialog
      wide
      title={t().connectTool}
      open={open()}
      onOpenChange={setOpen}
      foot={
        <Button variant="primary" onClick={() => setOpen(false)}>
          {t().done}
        </Button>
      }
    >
      <Choice
        cards
        name="tool"
        label={t().connectQuestion}
        value={tool()}
        onChange={(value) => setTool(value === "codex" || value === "claude" ? value : "terminal")}
        options={[
          { value: "terminal", label: t().terminal, meta: t().terminalEffect, mark: { icon: "terminal-2" } },
          { value: "codex", label: "Codex", meta: t().codexEffect, mark: { icon: "code" } },
          { value: "claude", label: "Claude Code", meta: t().claudeEffect, mark: { icon: "sparkles" } },
        ]}
      />
      <Field.Swap
        shown={tool()}
        versions={{
          terminal: (
            <>
              {step(t().stepInstall, `curl -fsSL ${props.cloudUrl}/cli | sh`)}
              {step(t().stepSignIn, `cld login --server ${props.cloudUrl}`)}
              <Text muted type="meta">
                {t().connectRights}
              </Text>
            </>
          ),
          codex: agent(mcp.codex),
          claude: agent(mcp.claude),
          other: (
            <>
              <Facts
                items={[
                  fact(t().endpoint, mcp.endpoint),
                  fact(t().codexApiKey, mcp.codex.withApiKey),
                  fact(t().claudeApiKey, mcp.claude.withApiKey),
                ]}
              />
              <Text muted type="meta">
                {t().mcpKeyNotice({ name: "CLOUD_API_KEY" })} <Text href={MCP_GUIDE}>{t().mcpGuide}</Text>
              </Text>
            </>
          ),
        }}
      />
      <Bar
        start={
          <Button variant="text" pressed={tool() === "other"} onClick={() => setTool("other")}>
            {t().otherTool}
          </Button>
        }
      />
    </Dialog>
  );
  return { open: () => setOpen(true), dialog };
};
