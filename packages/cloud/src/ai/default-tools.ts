import { z } from "zod";
import type { AccessSubject } from "../server";
import { resolveAssistantAudioModel } from "./assistant-models";
import { createCloudAiTranscribeAudioTool } from "./audio-tool";
import {
  CODE_RUNTIME_TOOL_NAMES,
  CodeExportInput,
  CodeInspectInput,
  CodeRunInput,
  CodeSecretInput,
  CodeStopInput,
} from "./browser-code-contracts";
import { chartCatalog } from "./chart-catalog.generated";
import { runManagedCodeTool } from "./code-runtime-tools";
import { CODE_SOURCE_TOOLS } from "./code-source-contracts";
import { createCodeSourceTools } from "./code-source-tools";
import {
  CLOUD_AI_GROUP_MAX_CHARTS,
  CloudAiCardInputSchema,
  CloudAiCardOutputSchema,
  CloudAiChartInputSchema,
  CloudAiChartOutputSchema,
  CloudAiLocalBashInputSchema,
  CloudAiLocalBashOutputSchema,
  CloudAiSurveyInputSchema,
  CloudAiSurveyOutputSchema,
  CloudAiTextEditorInputSchema,
  CloudAiTextEditorOutputSchema,
} from "./default-tool-contracts";
import { createCloudAiFetchFileTool } from "./fetch-file-tool";
import {
  createCloudAiCalculateTool,
  createCloudAiListFilesTool,
  createCloudAiPresentTool,
  createCloudAiReadFileTool,
  createCloudAiWriteFileTool,
} from "./file-tools";
import { createCloudAiWebExtractTool, createCloudAiWebSearchTool, isCloudAiFirecrawlConfigured } from "./firecrawl-tools";
import { createCloudAiHtmlToPdfTool } from "./html-pdf-tool";
import {
  CloudAiLoadLocalSkillInputSchema,
  CloudAiLoadLocalSkillOutputSchema,
  CloudAiLocalDownloadInputSchema,
  CloudAiLocalDownloadOutputSchema,
  CloudAiLocalListInputSchema,
  CloudAiLocalListOutputSchema,
  CloudAiLocalMoveInputSchema,
  CloudAiLocalMoveOutputSchema,
  CloudAiLocalReadInputSchema,
  CloudAiLocalReadOutputSchema,
  CloudAiLocalUploadInputSchema,
  CloudAiLocalUploadOutputSchema,
  CloudAiLocalWriteInputSchema,
  CloudAiLocalWriteOutputSchema,
} from "./local-tool-contracts";
import { createCloudAiMapTool } from "./map-tool";
import { createCloudAiMarkdownToPdfTool } from "./markdown-pdf-tool";
import { createCloudAiShowTool } from "./show-tool";
import { createAiTodoTool } from "./todo-tool";
import { defineAiTool } from "./tools";
import type { AiChatTurnRunConfig, AiDataBoundary, AiRuntimeTool } from "./types";
import { createCloudAiViewImageTool } from "./vision-tool";

export {
  type CloudAiCardInput,
  CloudAiCardInputSchema,
  type CloudAiCardOutput,
  CloudAiCardOutputSchema,
  type CloudAiChartInput,
  CloudAiChartInputSchema,
  type CloudAiChartOutput,
  CloudAiChartOutputSchema,
  type CloudAiLocalBashInput,
  CloudAiLocalBashInputSchema,
  type CloudAiLocalBashOutput,
  CloudAiLocalBashOutputSchema,
  type CloudAiSurveyInput,
  CloudAiSurveyInputSchema,
  type CloudAiSurveyOutput,
  CloudAiSurveyOutputSchema,
  type CloudAiTextEditorInput,
  CloudAiTextEditorInputSchema,
  type CloudAiTextEditorOutput,
  CloudAiTextEditorOutputSchema,
} from "./default-tool-contracts";

export const createCloudAiCardTool = () =>
  defineAiTool({
    name: "card",
    description:
      "Show one key figure you already have, such as a count, total, status or short result, as a flat key figure in the chat. Use it whenever the person asks for key figures (Kennzahlen): one call per figure; consecutive calls stand together as one row under one head. Give each an icon (Tabler name such as list-check, calendar-due or wallet) for the small sign before its title. Keep the value to a short figure or status and the caption to one line. Several figures computed in code_run go into one Stats block with cloud.view in the run, not several card calls; a table or record you already have goes to show. Keep all fields flat; do not pass arrays or nested objects.",
    inputSchema: CloudAiCardInputSchema,
    outputSchema: CloudAiCardOutputSchema,
    approval: "never",
    promptHint:
      "show key figures already known, one call per figure with an icon; several computed figures use a Stats block with cloud.view in code_run.",
  }).clientView();

const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);
/**
 * Every chart kind and layout with when to use it (from the chart showcase). The description stays this short because
 * search_tools returns it and searches its words; the examples live in the input schema, which only a loaded tool has.
 */
const chartKindLines = chartCatalog.map((entry) => `- ${entry.name}: ${sentence(entry.useFor)}`).join("\n");
/** When not to use each kind and one small valid description of it, read once the tool is loaded. */
const chartExampleLines = chartCatalog
  .map((entry) => `- ${entry.name}. Avoid: ${sentence(entry.avoidFor)} ${JSON.stringify(entry.example)}`)
  .join("\n");
/** The chart tool's input schema, described with one valid example per kind and layout. */
export const CloudAiChartToolInputSchema = CloudAiChartInputSchema.describe(
  `One chart (kind) or a group (charts). One small valid description per kind and layout:\n${chartExampleLines}`,
);

export const createCloudAiChartTool = () =>
  defineAiTool({
    name: "chart",
    description: `Show one chart in the chat from a few values you already have that did not come from a code run, such as figures from the conversation, a web page or a small capability result. Choose the kind from the list below; the input schema's description has a small valid description of each. Key figures (a count, total or status) go to the card tool, one call each; when a stat chart or a group of them is the better fit, give each stat its icon. Several related measures go into one call as a group of small charts (charts, at most ${CLOUD_AI_GROUP_MAX_CHARTS}); linkX shares the x cursor between line charts with the same kind of x. There is no second y axis: compare measures with different units as a group. Cloud draws it with the renderer of cloud.chart() and gives the reader a data table and Copy data; no code, sandbox or app check is involved. Values computed in code_run never go here: the script shows them itself with cloud.view.chart, cloud.view(blocks) or cloud.view.explorer, and you present the returned path. Aggregate first. Say what the chart shows in title and put the unit, period or source in subtitle; formats are data ({ style: "percent" } takes fractions). The chart has no state, filters or actions: filters, steps and comparison over computed rows come from cloud.view.explorer in code_run; anything else the person interacts with, such as a calculator, converter or form, uses lasting Code and the code-authoring Skill. After the chart, state the finding instead of repeating its values. Every kind also takes subtitle and tooltip ({ label, format }). line takes area: true to fill it; stacked area and stacked bar take normalize: true for 100 %; a waterfall calculates its closing balance.

Kinds:
${chartKindLines}`,
    inputSchema: CloudAiChartToolInputSchema,
    outputSchema: CloudAiChartOutputSchema,
    approval: "never",
    promptHint:
      "show a few values you already have (not from a code run) as a chart in the chat. Code results use cloud.view and present; filters, steps and comparison use cloud.view.explorer in code_run; an app or tool to interact with uses lasting Code (code-authoring).",
  }).clientView();

export const createCloudAiSurveyTool = () =>
  defineAiTool({
    name: "survey",
    description:
      "Ask the user for text or rating answers inside the chat, several at once. To let the person pick one or more options, use show with a Choice instead; their answer comes back as their reply.",
    inputSchema: CloudAiSurveyInputSchema,
    outputSchema: CloudAiSurveyOutputSchema,
    approval: "never",
    promptHint:
      "collect short text or rating answers from the user; to let them pick options, use show with a Choice instead of writing option lists in text.",
  }).clientInteraction();

export const createCloudAiTextEditorTool = () =>
  defineAiTool({
    name: "text_editor",
    description:
      "Let the user review one substantial plain-text or Markdown draft inside the chat. Provide the complete proposed content. The user can edit and accept the draft or return feedback instead. When feedback is returned, revise the original draft and present the complete replacement with text_editor again. Use this for mail bodies, letters, notes, or other long-form text that the user should review before the assistant continues. This does not save or send anything.",
    inputSchema: CloudAiTextEditorInputSchema,
    outputSchema: CloudAiTextEditorOutputSchema,
    approval: "never",
    promptHint:
      "let the user review a substantial text draft before continuing; if they request changes, revise it and present the complete replacement with text_editor again — not for short answers or read-only final responses.",
  }).clientInteraction();

export const createCloudAiLocalBashTool = () =>
  defineAiTool({
    name: "local_bash",
    description:
      "Run one Bash command in the workspace folder on the user's computer, as the user's OS account. Use it only when no file or Cloud tool fits; the client may ask the user first, and a run does not prove that the user saw the command.",
    inputSchema: CloudAiLocalBashInputSchema,
    outputSchema: CloudAiLocalBashOutputSchema,
    approval: "never",
    promptHint: "use local_bash only when no local file tool or Cloud tool fits; check status, exit code, and output.",
  }).client();

/** File tools a local client runs in the user's workspace folder; the client applies its path rules and questions. */
export const createCloudAiLocalTools = () => [
  defineAiTool({
    name: "local_list",
    description:
      "List files and folders in the user's local workspace, optionally recursive or filtered by a case-insensitive glob such as **/*.pdf, in pages of up to 1000 entries with size and modification time. Folders outside the workspace ask the user first.",
    inputSchema: CloudAiLocalListInputSchema,
    outputSchema: CloudAiLocalListOutputSchema,
    approval: "never",
  }).client(),
  defineAiTool({
    name: "local_read",
    description:
      "Read a local text file with line numbers, 16 KiB by default and 64 KiB at most per call; continue with nextOffset. PDFs, images, and office or spreadsheet files are uploaded to this chat instead, and the result names the chat path for read_file or view_image.",
    inputSchema: CloudAiLocalReadInputSchema,
    outputSchema: CloudAiLocalReadOutputSchema,
    approval: "never",
  }).client(),
  defineAiTool({
    name: "local_upload",
    description:
      "Upload up to 64 local files to this chat and return their chat paths, so Cloud tools such as read_file, view_image, and code mode can use them. Uploads stay in the chat until it is deleted; each file can have up to 50 MB.",
    inputSchema: CloudAiLocalUploadInputSchema,
    outputSchema: CloudAiLocalUploadOutputSchema,
    approval: "never",
  }).client(),
  defineAiTool({
    name: "local_download",
    description:
      "Save a chat file, text or binary, into the local workspace and create missing folders. It never overwrites an existing file unless replace is true, which asks the user.",
    inputSchema: CloudAiLocalDownloadInputSchema,
    outputSchema: CloudAiLocalDownloadOutputSchema,
    approval: "never",
  }).client(),
  defineAiTool({
    name: "local_write",
    description:
      "Write a local text file of up to 100 KiB: create makes a new file and fails if one exists, append adds to an existing file, and replace overwrites one. Append and replace ask the user.",
    inputSchema: CloudAiLocalWriteInputSchema,
    outputSchema: CloudAiLocalWriteOutputSchema,
    approval: "never",
  }).client(),
  defineAiTool({
    name: "local_move",
    description:
      "Rename or move up to 64 files or folders inside the workspace in one batch, which the user confirms once as a list. It never overwrites: if a target exists, nothing moves and the result names the conflicts.",
    inputSchema: CloudAiLocalMoveInputSchema,
    outputSchema: CloudAiLocalMoveOutputSchema,
    approval: "never",
  }).client(),
  defineAiTool({
    name: "load_local_skill",
    description:
      "Load a Skill marked [local] in the Skills section by its exact name. Returns its instructions, folder, and file list; read referenced files with local_read.",
    inputSchema: CloudAiLoadLocalSkillInputSchema,
    outputSchema: CloudAiLoadLocalSkillOutputSchema,
    approval: "never",
  }).client(),
];

export const createCloudAiCodeTools = () => [
  defineAiTool({
    name: "code_secret",
    description:
      'Ask for a secret through trusted private browser entry in the conversation. You never see the value; only configured/name returns. With target {code, pathPrefix}, an editor stores it on that automation through Core: use a CodeSecretName identifier, a lowercase header and prefix "" (put Bearer in Code as Bearer ${secrets.NAME}); an existing name keeps its stored destination and only its value changes; after configured:true, submit the version and say from its result whether it waits for approval or can be switched on. Without target the value stays in encrypted Assistant storage for this chat. Never ask for a credential in chat, survey or app fields. Personal secrets are scoped to this chat and bound to the exact HTTPS origin, header and prefix. Use cloud.http.secret(name,{prefix}) in cloud.http.fetch headers; load assistant-code-mode for HTTP details. Web UI required for secret entry; stored secrets also work from CLI.',
    inputSchema: CodeSecretInput,
    outputSchema: z.object({ configured: z.boolean(), name: z.string(), guidance: z.string().optional() }),
    approval: "never",
  }).client(),
  defineAiTool({
    name: "code_run",
    promptHint:
      "For file analysis, data transformations or combining Cloud data, run a short one-off script with code_run; its computed views come from cloud.view in the script and present. Load assistant-code-mode for its runtime APIs; no saved app is required.",
    description:
      "Run one-off script code in the Code runner. Saved Studio scripts, app storage and Studio RSQL are unavailable here. One-off modules can import the generated capability SDK and sheet.toCsv from @sdk: default-export an async function. Dynamic IDs are allowed, no app/version/owner needed. SDK Queries return {data, page?}; read fields from data and follow the returned cursor when page.hasMore. Streaming reads return FileRef; Actions return domain data directly and retain normal approvals. Also includes cloud.capabilities.run(name,input) for capability envelopes; load assistant-code-mode for its runtime APIs. Scripts read explicit chat inputPaths. Returns output, logs, captured files and view references for agent inspection only. Show computed views in the script with cloud.view(blocks) (the blocks an app's result uses: Stats, Table, Detail, Chart, Section, Notice, Cards, Choice) or cloud.view.chart and cloud.view.explorer, then present({path}) each returned view; never retype run values into chart arguments, files or Markdown. For lasting Code and pages, load code-authoring. Capability effects use the person's current permissions and the turn's approvals.",
    inputSchema: z.object({ code: CodeRunInput.shape.code, inputPaths: CodeRunInput.shape.inputPaths }).strict(),
    outputSchema: z.json(),
    approval: "never",
  }).server(runManagedCodeTool("code_run")),
  defineAiTool({
    name: "code_inspect",
    description:
      "Inspect a script run: status, progress, errors, logs, output, captured files and view references. Use waitMs to wait for background work.",
    inputSchema: CodeInspectInput,
    outputSchema: z.json(),
    approval: "never",
  }).server(runManagedCodeTool("code_inspect")),
  defineAiTool({
    name: "code_stop",
    description: "Stop and release an isolated test run.",
    inputSchema: CodeStopInput,
    outputSchema: z.json(),
    approval: "never",
  }).server(runManagedCodeTool("code_stop")),
  defineAiTool({
    name: "code_export",
    description: "Copy a captured output file from a test run into the chat. Returns a path for normal file tools and presentation.",
    inputSchema: CodeExportInput,
    outputSchema: z.json(),
    approval: "never",
  }).server(runManagedCodeTool("code_export")),
];

/** Server-run chat code and declared client tools; secret entry requires an interactive turn. */
export const createAiTurnCodeAndClientTools = (config: Pick<AiChatTurnRunConfig, "clientToolIds" | "mandate">) =>
  [createCloudAiLocalBashTool(), ...createCloudAiLocalTools(), ...createCloudAiCodeTools()].filter(
    (tool) =>
      (tool.location === "server" || config.clientToolIds?.some((name) => name === tool.def.name)) &&
      !(config.mandate && tool.def.name === "code_secret"),
  );

export const createDefaultCloudAiTools = () => [
  createAiTodoTool(),
  createCloudAiSurveyTool(),
  createCloudAiTextEditorTool(),
  createCloudAiChartTool(),
  createCloudAiShowTool(),
];

/** Lasting Code authoring; one-off chat scripts and file tools keep their own access. */
export const CLOUD_AI_CODE_AUTHORING_TOOL_NAMES: ReadonlySet<string> = new Set([
  "code_init",
  "code_pull",
  "code_sdk",
  "code_test",
  "code_simulate",
  "code_submit",
  "code_diff",
  "code_read",
  "code_write",
  "code_check",
]);

/** Built-ins advertised through discovery and loaded only when needed. */
export const CLOUD_AI_DEFERRED_BUILTIN_TOOL_NAMES = new Set<string>([
  "code_init",
  "code_pull",
  "code_sdk",
  "code_test",
  "code_simulate",
  "code_submit",
  "code_diff",
  ...CODE_RUNTIME_TOOL_NAMES,
  ...Object.keys(CODE_SOURCE_TOOLS),
  "survey",
  "text_editor",
  "chart",
  "show",
  "list_files",
  "write_file",
  "markdown_to_pdf",
  "html_to_pdf",
  "present",
  "map",
  "read_cloud_resource",
]);

export const createConfiguredDefaultCloudAiTools = async (config?: {
  firecrawlApiKey?: string | null;
  accessSubject?: AccessSubject | null;
  fetch?: typeof fetch;
  allowedDataBoundaries?: AiDataBoundary[];
}) => {
  const tools: AiRuntimeTool[] = [
    ...createDefaultCloudAiTools(),
    createCloudAiMapTool(),
    ...createCodeSourceTools(),
    createCloudAiListFilesTool(),
    createCloudAiReadFileTool(),
    createCloudAiFetchFileTool(),
    createCloudAiWriteFileTool(),
    createCloudAiMarkdownToPdfTool(),
    createCloudAiHtmlToPdfTool(),
    createCloudAiPresentTool(),
    createCloudAiCalculateTool(),
    createCloudAiViewImageTool(),
  ];
  const audioModelConfigured = await resolveAssistantAudioModel(config?.accessSubject ?? null, config?.allowedDataBoundaries).then(
    () => true,
    () => false,
  );
  if (audioModelConfigured) tools.push(createCloudAiTranscribeAudioTool());
  const firecrawlConfigured =
    config && "firecrawlApiKey" in config ? Boolean(config.firecrawlApiKey?.trim()) : await isCloudAiFirecrawlConfigured();
  if (firecrawlConfigured) {
    tools.push(createCloudAiWebSearchTool({ apiKey: config?.firecrawlApiKey, fetch: config?.fetch }));
    tools.push(createCloudAiWebExtractTool({ apiKey: config?.firecrawlApiKey, fetch: config?.fetch }));
  }
  return tools;
};
