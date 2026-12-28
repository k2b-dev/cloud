/** The exact commands that connect an agent to the MCP endpoint, one command each. */
export const createMcpSetupSnippets = (endpoint: string) => ({
  endpoint,
  codex: {
    connect: `codex mcp add cloud --url ${endpoint}`,
    signIn: "codex mcp login cloud --scopes read,write,offline_access",
    withApiKey: `codex mcp add cloud --url ${endpoint} --bearer-token-env-var CLOUD_API_KEY`,
  },
  claude: {
    connect: `claude mcp add --transport http --scope user cloud ${endpoint}`,
    signIn: "claude mcp login cloud",
    withApiKey: `claude mcp add --transport http --scope user cloud ${endpoint} --header "Authorization: Bearer $CLOUD_API_KEY"`,
  },
});
