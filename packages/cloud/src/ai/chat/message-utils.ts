import type { DoneReason, Message, Usage } from "@k2b/nessi";
import { fileIcons } from "@k2b/stdlib";
import { formatBytes as sharedFormatBytes } from "../../shared/format";
import { type AiAttachmentRef, parseAiAttachmentMarkers } from "../attachments";
import { AI_AUDIO_EXTENSIONS } from "../audio-format";
import { CODE_RUNTIME_TOOL_NAMES } from "../browser-code-contracts";
import { normalizeAiUploadMediaType } from "../file-media-type";
import { aiSkillFilePathFromMount } from "../file-mount";
import { AI_IMAGE_INPUT_MAX_BYTES, AI_TURN_ATTACHMENT_MAX_ITEMS } from "../limits";
import { type AiMessageQuote, aiNeutralizeQuoteMarkers, aiQuoteModelTexts } from "../quote-markers";
import { AI_RESOURCE_MARKER_PREFIX, type AiResourceMarker, parseAiResourceMarker } from "../resource-markers";
import { assistantVisibleTextFromMessage } from "../timeline";
import type { AiStoredMessage, AiUserContentPart } from "../types";
import { AI_IMAGE_MEDIA_TYPES, isAiImageMediaType } from "../types";
import { aiUploadId, ownUpload } from "../upload-id";
import { aiChatMessages } from "./messages";
import { aiBuiltinToolName } from "./tool-names";

type AssistantToolResultMessage = Extract<Message, { role: "tool_result" }>;

export type AiRetryMessageInput = {
  mode?: "retry" | "details" | "concise";
  content?: AiUserContentPart[];
  /** What `AiChatActions.newestMessageId` said when the person agreed to what the retry deletes. */
  newestMessageId?: string;
};

export type AiForkMessageInput = {
  title?: string;
};

export type AiComposerAttachment =
  | {
      kind: "image";
      id: string;
      name: string;
      size: number;
      mediaType: string;
      data: string;
      file: File;
    }
  | {
      // Any non-image file: uploaded with the draft and referenced by its path once the
      // message is sent — never inlined into the model context.
      kind: "file";
      id: string;
      name: string;
      size: number;
      mediaType: string;
      file: File;
      icon: string;
    }
  | {
      // A file of the draft that is on the server. Its ID is that of the upload.
      kind: "upload";
      id: string;
      name: string;
      size: number;
      mediaType: string;
      icon: string;
    }
  | {
      // A file that is in the chat already.
      kind: "stored-file";
      id: string;
      name: string;
      size: number;
      mediaType: string;
      path: string;
      version: number;
      icon: string;
    }
  | {
      kind: "resource";
      id: string;
      name: string;
      ref: { type: string; id: string };
      icon: string;
      href?: string;
    };

export type PendingAiImage = Extract<AiComposerAttachment, { kind: "image" }>;
export type PendingAiVfsFile = Extract<AiComposerAttachment, { kind: "file" }>;
export type PendingAiAttachment = AiComposerAttachment;

export const MAX_ATTACHMENTS = AI_TURN_ATTACHMENT_MAX_ITEMS;
export const IMAGE_MAX_BYTES = AI_IMAGE_INPUT_MAX_BYTES;
export const VFS_FILE_MAX_BYTES = 50 * 1024 * 1024;
export const ATTACHMENT_CONTEXT_PREFIX = "Attached files for this message:";
export const TEXT_ATTACHMENT_EXTENSIONS = [
  "txt",
  "md",
  "markdown",
  "json",
  "csv",
  "ts",
  "tsx",
  "js",
  "jsx",
  "py",
  "html",
  "css",
  "yaml",
  "yml",
  "xml",
  "log",
] as const;
export const DOCUMENT_ATTACHMENT_EXTENSIONS = [
  "pdf",
  "doc",
  "docx",
  "odt",
  "ppt",
  "pptx",
  "odp",
  "xlsx",
  "ods",
  "rtf",
  "epub",
  "csv",
] as const;
export const TEXT_ATTACHMENT_MEDIA_TYPES = new Set([
  "application/json",
  "application/ld+json",
  "application/xml",
  "application/yaml",
  "application/x-yaml",
  "text/csv",
  "text/markdown",
  "text/plain",
]);
export const FILE_INPUT_ACCEPT = [
  ...AI_IMAGE_MEDIA_TYPES,
  "audio/*",
  "application/zip",
  "application/x-zip-compressed",
  ".zip",
  ...AI_AUDIO_EXTENSIONS.map((extension) => `.${extension}`),
  "text/*",
  ...Array.from(TEXT_ATTACHMENT_MEDIA_TYPES),
  ...Array.from(new Set([...TEXT_ATTACHMENT_EXTENSIONS, ...DOCUMENT_ATTACHMENT_EXTENSIONS]), (extension) => `.${extension}`),
].join(",");

/** Seconds-granular work duration ("8s", "2m 14s") — stdlib's dates.formatDuration is deliberately minute-granular. */
/**
 * How a response ended, in words: the run's end, plus the last message's own stop when it adds something, such as a
 * cut-off answer. A stop code the list does not know stays as the provider sent it.
 */
export const describeResponseEnd = (entry: Pick<AiStoredMessage, "loopDoneReason" | "stopReason">, locale: string): string => {
  const t = aiChatMessages(locale);
  const run: Record<DoneReason, string> = {
    stop: t.infoEndCompleted,
    aborted: t.infoEndStopped,
    error: t.infoEndFailed,
    blocked: t.infoEndBlocked,
    max_turns: t.infoEndStepLimit,
    context_overflow: t.infoEndContextFull,
  };
  const message: Record<string, string | null> = {
    stop: entry.loopDoneReason ? null : t.infoEndCompleted,
    tool_use: null,
    max_tokens: t.infoEndLengthLimit,
    aborted: t.infoEndStopped,
    interrupted: t.infoEndInterrupted,
    error: t.infoEndFailed,
    blocked: t.infoEndBlocked,
  };
  const stopped = entry.stopReason && ["error", "aborted", "interrupted", "blocked"].includes(entry.stopReason);
  const parts = [
    entry.loopDoneReason && !(entry.loopDoneReason === "stop" && stopped) ? run[entry.loopDoneReason] : null,
    entry.stopReason ? (Object.hasOwn(message, entry.stopReason) ? message[entry.stopReason] : entry.stopReason) : null,
  ].filter((part): part is string => Boolean(part));
  return [...new Set(parts)].join(" · ") || t.infoUnknown;
};

export const formatWorkedDuration = (ms: number): string => {
  const totalSeconds = Math.max(1, Math.round(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
  return `${seconds}s`;
};

export const formatTokens = (tokens: number): string => {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(tokens);
};

export const textFromMessage = (message: Message): string => {
  if (message.role === "tool_result") return typeof message.result === "string" ? message.result : JSON.stringify(message.result, null, 2);
  return message.content
    .map((part) => {
      if (typeof part === "string") return part;
      if (part.type === "text") return part.text;
      if (part.type === "thinking") return part.thinking;
      return "";
    })
    .join("")
    .trim();
};

/** The person's own words in a user message; its checked quotes (`meta.quotes`) and attached items are left out. */
export const userVisibleTextFromMessage = (message: Message, quotes?: readonly AiMessageQuote[]): string => {
  if (message.role !== "user") return textFromMessage(message);
  const quoted = aiQuoteModelTexts(quotes);
  return message.content
    .map((part) => {
      const text = typeof part === "string" ? part : part.type === "text" ? part.text : "";
      if (text.startsWith(ATTACHMENT_CONTEXT_PREFIX) || quoted.has(text)) return "";
      if (parseAiResourceMarker(text)) return "";
      return parseAiAttachmentMarkers(text).text;
    })
    .join("")
    .trim();
};

/**
 * The person's own words of a stored user message as a model reads them in a transcript (titles, search summaries,
 * memory learning), part by part: a checked quote, an attached-files note, and an attached Cloud item in any form
 * (also one no parser reads any more) are left out as whole parts, attachment markers are cut out, and any other quote
 * marker is broken. Parts stay apart by a blank line, so words of two parts never run together. Quoted words are never
 * the person's own evidence.
 */
export const aiUserWordsForModel = (entry: Pick<AiStoredMessage, "message" | "meta">): string => {
  if (entry.message.role !== "user") return "";
  const quoted = aiQuoteModelTexts(entry.meta?.quotes);
  return entry.message.content
    .flatMap((part) => {
      const text = typeof part === "string" ? part : part.type === "text" ? part.text : "";
      if (quoted.has(text) || text.startsWith(ATTACHMENT_CONTEXT_PREFIX) || text.trimStart().startsWith(AI_RESOURCE_MARKER_PREFIX))
        return [];
      const words = parseAiAttachmentMarkers(text).text.trim();
      return words ? [aiNeutralizeQuoteMarkers(words)] : [];
    })
    .join("\n\n");
};

/** VFS attachments referenced by this user message (rendered as chips). */
export const vfsAttachmentsFromMessage = (message: Message): (AiAttachmentRef & { name: string; icon: string })[] => {
  if (message.role !== "user") return [];
  return message.content.flatMap((part) => {
    const text = typeof part === "string" ? part : part.type === "text" ? part.text : "";
    return parseAiAttachmentMarkers(text).attachments.map((attachment) => {
      const name = attachment.path.slice(attachment.path.lastIndexOf("/") + 1);
      return { ...attachment, name, icon: fileIcons.getFileIcon({ name, type: "file", mimeType: attachment.mediaType }) };
    });
  });
};

export const resourcesFromMessage = (message: Message): AiResourceMarker[] => {
  if (message.role !== "user") return [];
  return message.content.flatMap((part) => {
    const text = typeof part === "string" ? part : part.type === "text" ? part.text : "";
    const resource = parseAiResourceMarker(text);
    return resource ? [resource] : [];
  });
};

export const isAttachmentContextPart = (part: AiUserContentPart): boolean => {
  const text = typeof part === "string" ? part : part.type === "text" ? part.text : "";
  if (text.startsWith(ATTACHMENT_CONTEXT_PREFIX)) return true;
  if (parseAiResourceMarker(text)) return true;
  return parseAiAttachmentMarkers(text).attachments.length > 0 && !parseAiAttachmentMarkers(text).text;
};

export const userContentWithEditedVisibleText = (message: Message, text: string): AiUserContentPart[] => {
  if (message.role !== "user") return text.trim() ? [{ type: "text", text: text.trim() }] : [];
  const preserved = message.content.filter((part) => {
    if (typeof part === "string") return isAttachmentContextPart(part);
    return isAttachmentContextPart(part);
  });
  const visible = text.trim();
  return visible ? [{ type: "text", text: visible }, ...preserved] : preserved;
};

export const imageSrc = (part: { mediaType: string; data: string }) => `data:${part.mediaType};base64,${part.data}`;

export const cleanFileName = (name: string): string => name.replace(/[\r\n]+/g, " ").trim() || "untitled";

export const textAttachmentSummariesFromMessage = (message: Message) => {
  if (message.role !== "user") return [];
  return message.content.flatMap((part) => {
    const text = typeof part === "string" ? part : part.type === "text" ? part.text : "";
    if (!text.startsWith(ATTACHMENT_CONTEXT_PREFIX)) return [];
    return text
      .split("\n")
      .map((line) => /^--- file: (.+?) \((.+?), (.+?)\) ---$/.exec(line))
      .filter((match): match is RegExpExecArray => Boolean(match))
      .map((match) => ({
        name: match[1] ?? "file",
        mediaType: match[2] ?? "text/plain",
        size: match[3] ?? "",
        icon: fileIcons.getFileIcon({ name: match[1] ?? "file", type: "file", mimeType: match[2] ?? "text/plain" }),
      }));
  });
};

export type AiLatestUsageSnapshot = {
  request: Usage;
  loop: Usage;
  modelId: string | null;
};

export const latestUsageSnapshot = (messages: AiStoredMessage[]): AiLatestUsageSnapshot | null => {
  for (let i = messages.length - 1; i >= 0; i--) {
    const entry = messages[i];
    if (entry?.message.role !== "assistant") continue;
    const request = entry?.loopAggregate?.turns.at(-1)?.usage ?? entry?.usage;
    if (request) {
      return {
        request,
        loop:
          entry?.loopAggregate?.usage ??
          (entry?.loopId
            ? messages
                .filter((message) => message.loopId === entry.loopId && message.message.role === "assistant")
                .reduce<Usage>(
                  (sum, message) => ({
                    input: sum.input + (message.usage?.input ?? 0),
                    output: sum.output + (message.usage?.output ?? 0),
                    total: sum.total + (message.usage?.total ?? 0),
                    ...(sum.cacheRead !== undefined || message.usage?.cacheRead !== undefined
                      ? { cacheRead: (sum.cacheRead ?? 0) + (message.usage?.cacheRead ?? 0) }
                      : {}),
                    ...(sum.cacheWrite !== undefined || message.usage?.cacheWrite !== undefined
                      ? { cacheWrite: (sum.cacheWrite ?? 0) + (message.usage?.cacheWrite ?? 0) }
                      : {}),
                    ...((sum.estimated || message.usage?.estimated) && { estimated: true }),
                  }),
                  { input: 0, output: 0, total: 0 },
                )
            : request),
        modelId: entry?.modelId ?? null,
      };
    }
    // A provider without usage must not inherit a previous request's numbers.
    return null;
  }
  return null;
};

export const latestUsage = (messages: AiStoredMessage[]): Usage | null => latestUsageSnapshot(messages)?.request ?? null;

export const latestLoopUsage = (messages: AiStoredMessage[]): Usage | null => latestUsageSnapshot(messages)?.loop ?? null;

export const copyTextFromMessage = (message: Message): string => {
  if (message.role === "user") return userVisibleTextFromMessage(message);
  if (message.role === "assistant") return assistantVisibleTextFromMessage(message);
  return textFromMessage(message);
};

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === "object" && !Array.isArray(value));

export const isCardToolName = (name: string) => name === "card" || name === "cloud_card";

export const isChartToolName = (name: string) => name === "chart";
/** Gustav's own views, drawn under his head: a chart, key figure, `show` view or presented view file. */
export const isGustavViewTool = (name: string) => isChartToolName(name) || isCardToolName(name) || name === "show" || name === "present";

export const isSurveyToolName = (name: string) => name === "survey" || name === "cloud_survey";

export const isTextEditorToolName = (name: string) => name === "text_editor" || name === "cloud_text_editor";

/** A tool's name for people: the localized name of a built-in tool, otherwise its name in words. */
export const displayToolName = (name: string, locale: string) => {
  const builtin = aiBuiltinToolName(name, locale);
  if (builtin) return builtin;
  const words = name.split("_").filter(Boolean).join(" ");
  return `${words.slice(0, 1).toUpperCase()}${words.slice(1)}`;
};

const BUILT_IN_TOOL_ICONS = new Map<string, string>([
  ["card", "ti ti-layout-cards"],
  ["map", "ti ti-map-search"],
  ["cloud_card", "ti ti-layout-cards"],
  ["chart", "ti ti-chart-bar"],
  ["show", "ti ti-layout-cards"],
  ["survey", "ti ti-forms"],
  ["cloud_survey", "ti ti-forms"],
  ["text_editor", "ti ti-edit"],
  ["cloud_text_editor", "ti ti-edit"],
  ["local_bash", "ti ti-terminal-2"],
  ["local_list", "ti ti-folder"],
  ["local_read", "ti ti-file-text"],
  ["local_upload", "ti ti-upload"],
  ["local_download", "ti ti-download"],
  ["local_write", "ti ti-file-pencil"],
  ["local_move", "ti ti-arrows-move"],
  ["load_local_skill", "ti ti-book"],
  ["list_files", "ti ti-file-spark"],
  ["read_file", "ti ti-file-spark"],
  ["write_file", "ti ti-file-spark"],
  ["fetch_file", "ti ti-world-download"],
  ["markdown_to_pdf", "ti ti-file-type-pdf"],
  ["html_to_pdf", "ti ti-file-type-pdf"],
  ["present", "ti ti-file-spark"],
  ["calculate", "ti ti-calculator"],
  ["web_search", "ti ti-search"],
  ["web_extract", "ti ti-world-download"],
  ["view_image", "ti ti-photo-spark"],
  ["code_check", "ti ti-checklist"],
  ["memory", "ti ti-brain"],
  ["search_project", "ti ti-folder-search"],
  ["read_project_knowledge", "ti ti-notebook"],
  ["search_tools", "ti ti-ai-gateway"],
  ["load_tools", "ti ti-ai-gateway"],
  ["load_skill", "ti ti-sparkles"],
  ["todo_write", "ti ti-list-check"],
  ["list_apps", "ti ti-apps"],
  ["current_view", "ti ti-layout-sidebar-right"],
  ["read_cloud_resource", "ti ti-ai-gateway"],
]);

/** What a Code check found: any diagnostic stops it from passing. */
export type AiCodeCheckOutcome = { passed: boolean; errors: number };

/** Reads Core's check result `{ result: { ok, diagnostics } }`; a failed command has no `result` and reads as a failed step. */
export const codeCheckOutcome = (name: string, result: unknown): AiCodeCheckOutcome | null => {
  if (name !== "code_check" || !isRecord(result) || !isRecord(result.result) || typeof result.result.ok !== "boolean") return null;
  const diagnostics = Array.isArray(result.result.diagnostics) ? result.result.diagnostics : [];
  return { passed: result.result.ok, errors: diagnostics.length };
};

/** The chat image a view_image call looked at. Skill files are no chat files and have no preview here. */
export const viewedChatImage = (name: string, result: unknown): { path: string; description: string } | null => {
  if (name !== "view_image" || !isRecord(result)) return null;
  const { path, mediaType, description } = result;
  if (typeof path !== "string" || typeof mediaType !== "string" || !isAiImageMediaType(mediaType)) return null;
  if (aiSkillFilePathFromMount(path) !== null) return null;
  return { path, description: typeof description === "string" ? description.trim() : "" };
};

/**
 * Chat Code runs and lasting Code authoring show the feat/code sign where a row can draw one.
 * Chat file tools keep their semantic icons despite the common `code_` prefix.
 */
const FEAT_CODE_TOOLS: ReadonlySet<string> = new Set([
  ...CODE_RUNTIME_TOOL_NAMES,
  "code_init",
  "code_pull",
  "code_sdk",
  "code_test",
  "code_simulate",
  "code_submit",
  "code_diff",
  "code_review",
  "code_read",
  "code_write",
  "code_check",
]);
export const isFeatCodeTool = (name: string): boolean => FEAT_CODE_TOOLS.has(name);

export const aiToolIcon = (name: string, appIcon?: string | null): string => {
  if (appIcon) return appIcon;
  return BUILT_IN_TOOL_ICONS.get(name) ?? (/__(?:query|action)__/.test(name) ? "ti ti-ai-gateway" : "ti ti-tool");
};

export const jsonPreview = (value: unknown) => {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
};

const isWebSearchResultList = (value: unknown): value is { title?: unknown; url?: unknown; snippet?: unknown }[] =>
  Array.isArray(value) && value.length > 0 && value.every((item) => isRecord(item) && "url" in item);

const stringOf = (value: unknown): string => (typeof value === "string" ? value : "");

/** Human-readable tool detail text: search results as a numbered list, page extracts as labeled fields, flat objects as key/value lines, JSON only as the fallback. */
export const formatToolDetailText = (toolName: string, value: unknown): string => {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;

  if (toolName === "web_search" && isWebSearchResultList(value)) {
    return value
      .map(
        (item, index) =>
          `${index + 1}. ${stringOf(item.title) || "Untitled"}\n   Url: ${stringOf(item.url)}\n   Snippet: ${stringOf(item.snippet)}`,
      )
      .join("\n\n");
  }

  if (toolName === "web_extract" && isRecord(value) && typeof value.content === "string") {
    const lines = [
      `Url: ${stringOf(value.url)}`,
      ...(value.title ? [`Title: ${stringOf(value.title)}`] : []),
      ...(value.description ? [`Description: ${stringOf(value.description)}`] : []),
    ];
    return `${lines.join("\n")}\n\n${value.content}${value.truncated === true ? " (truncated)" : ""}`;
  }

  // Flat objects read better as key/value lines than as JSON.
  if (isRecord(value) && Object.values(value).every((entry) => entry === null || typeof entry !== "object")) {
    return Object.entries(value)
      .map(([key, entry]) => `${key}: ${typeof entry === "string" ? entry : JSON.stringify(entry)}`)
      .join("\n");
  }

  return jsonPreview(value);
};

/** Short row description for a finished tool call. */
export const toolBlockSummary = (result: unknown): string => {
  if (Array.isArray(result)) return `${result.length} result${result.length === 1 ? "" : "s"}`;
  if (typeof result === "string") return result.slice(0, 80);
  if (isRecord(result)) {
    if (typeof result.message === "string" && result.message.trim()) return result.message.slice(0, 80);
    return Object.keys(result).slice(0, 4).join(", ");
  }
  return "";
};

export type MemoryToolPresentation = {
  label: string;
  description: string;
  failed: boolean;
};

export type FetchFileErrorPresentation = {
  label: string;
  description: string;
};

const boundedErrorText = (value: string): string => {
  const compact = value.replace(/\s+/g, " ").trim();
  return compact.length > 500 ? `${compact.slice(0, 497)}...` : compact;
};

/**
 * Canonical capability failure text for the compact chat row, or "" when the result carries none and the row
 * shows its localized fallback. Raw input and output remain in the audit trail.
 */
export const capabilityErrorDescription = (result: unknown): string => {
  if (typeof result === "string") return boundedErrorText(result);
  if (isRecord(result)) {
    const message = typeof result.message === "string" ? result.message : typeof result.error === "string" ? result.error : "";
    const code = typeof result.code === "string" ? result.code : "";
    const text = code && message && !message.startsWith(code) ? `${code}: ${message}` : message || code;
    if (text) return boundedErrorText(text);
  }
  return "";
};

/** Compact user-facing copy for fetch_file failures; the full response remains in the disclosure and audit trail. */
export const fetchFileErrorPresentation = (result: unknown, locale = "en"): FetchFileErrorPresentation => {
  const message =
    typeof result === "string"
      ? result.trim()
      : isRecord(result) && typeof (result.error ?? result.message) === "string"
        ? String(result.error ?? result.message).trim()
        : "";
  const separator = message.indexOf(" — ");
  if (separator > 0) {
    return { label: message.slice(0, separator), description: message.slice(separator + 3) };
  }
  const t = aiChatMessages(locale);
  return { label: t.fileDownloadFailed, description: message || t.fileNotImported };
};

/** End-user copy for memory updates; full tool input/result remains available in persisted audit data. */
export const memoryToolPresentation = (args: unknown, result: unknown, locale = "en"): MemoryToolPresentation | null => {
  if (!isRecord(args) || !["list", "search", "add", "update", "delete"].includes(String(args.action))) return null;
  if (!isRecord(result) || typeof result.ok !== "boolean" || typeof result.message !== "string") return null;
  const t = aiChatMessages(locale);

  if (!result.ok) return { label: t.memoryNotUpdated, description: result.message, failed: true };
  if (args.action === "add")
    return { label: t.remembered, description: typeof args.content === "string" ? args.content.trim() : result.message, failed: false };
  if (args.action === "update")
    return { label: t.memoryUpdated, description: result.message.replace(/^Updated memory:\s*/, ""), failed: false };
  if (args.action === "delete")
    return { label: t.memoryForgotten, description: result.message.replace(/^Forgot memory:\s*/, ""), failed: false };
  return { label: args.action === "search" ? t.memoriesSearched : t.memoriesListed, description: result.message, failed: false };
};

export const toolResultSummary = (message: AssistantToolResultMessage | null | undefined): string => {
  if (!message) return "Tool result";
  const content = textFromMessage(message);
  const firstIssue = /Issues:\s*\n1\.\s*([^\n]+)/.exec(content)?.[1];
  if (firstIssue) return firstIssue;
  const firstLine = content.split("\n").find((line) => line.trim());
  if (firstLine) {
    const line = firstLine.trim();
    if (line.startsWith("{") || line.startsWith("[")) return message.isError ? "Tool failed" : "Tool result";
    return line.slice(0, 160);
  }
  return message.isError ? "Tool failed" : "Tool result";
};

export const readImageFile = (selected: File): Promise<PendingAiImage> => {
  const file = ownUpload(selected);
  if (!isAiImageMediaType(file.type)) throw new Error(`${file.name} must be PNG, JPEG, WebP, or GIF.`);
  if (file.size > IMAGE_MAX_BYTES) throw new Error(`${file.name} is larger than ${formatBytes(IMAGE_MAX_BYTES)}.`);

  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error(`Failed to read ${file.name}.`));
    reader.onload = () => {
      const result = String(reader.result ?? "");
      const comma = result.indexOf(",");
      const data = comma >= 0 ? result.slice(comma + 1) : result;
      resolve({
        kind: "image",
        id: aiUploadId(file),
        name: file.name,
        size: file.size,
        mediaType: file.type,
        data,
        file,
      });
    };
    reader.readAsDataURL(file);
  });
};

/** Wrap any non-image file for its upload with the draft. */
export const readVfsFile = (selected: File): PendingAiVfsFile => {
  const file = ownUpload(selected);
  if (file.size > VFS_FILE_MAX_BYTES) throw new Error(`${file.name} is larger than ${formatBytes(VFS_FILE_MAX_BYTES)}.`);
  const mediaType = normalizeAiUploadMediaType(file.name, file.type || "application/octet-stream");
  return {
    kind: "file",
    id: aiUploadId(file),
    name: cleanFileName(file.name),
    size: file.size,
    mediaType,
    file,
    icon: fileIcons.getFileIcon({ name: file.name, type: "file", mimeType: mediaType }),
  };
};

/** Re-exported for existing callers; the implementation is shared. */
export const formatBytes = (bytes: number): string => sharedFormatBytes(bytes);
