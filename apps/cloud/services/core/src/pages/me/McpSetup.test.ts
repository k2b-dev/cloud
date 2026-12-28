import { describe, expect, test } from "bun:test";
import { createMcpSetupSnippets } from "./mcp-setup";

describe("Developer MCP setup", () => {
  test("builds exact API-key and URL-only browser-login setup commands", () => {
    expect(createMcpSetupSnippets("https://cloud.example/api/mcp/v1")).toEqual({
      endpoint: "https://cloud.example/api/mcp/v1",
      codex: {
        connect: "codex mcp add cloud --url https://cloud.example/api/mcp/v1",
        signIn: "codex mcp login cloud --scopes read,write,offline_access",
        withApiKey: "codex mcp add cloud --url https://cloud.example/api/mcp/v1 --bearer-token-env-var CLOUD_API_KEY",
      },
      claude: {
        connect: "claude mcp add --transport http --scope user cloud https://cloud.example/api/mcp/v1",
        signIn: "claude mcp login cloud",
        withApiKey:
          'claude mcp add --transport http --scope user cloud https://cloud.example/api/mcp/v1 --header "Authorization: Bearer $CLOUD_API_KEY"',
      },
    });
  });
});
