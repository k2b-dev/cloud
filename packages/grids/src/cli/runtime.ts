import type { CliInputFlagValue, CloudCliContext } from "@k2b/cloud/cli";
import { flag, readCliInput } from "@k2b/cloud/cli";

export const JSON_BODY_INPUT = flag.input({
  name: "body",
  fileName: "body-file",
  fileAliases: ["f"],
  stdinName: "stdin",
  valueLabel: "json",
});

export const queryString = (params: Record<string, string | number | boolean | null | undefined>): string => {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") query.set(key, String(value));
  }
  const encoded = query.toString();
  return encoded ? `?${encoded}` : "";
};

export const jsonRequest = (method: string, body?: unknown, headers: Record<string, string> = {}): RequestInit => ({
  method,
  headers: body === undefined ? headers : { "Content-Type": "application/json", ...headers },
  body: body === undefined ? undefined : JSON.stringify(body),
});

export const readApi = async <T>(ctx: CloudCliContext, path: string, init?: RequestInit): Promise<T> =>
  ctx.readJson<T>(await ctx.fetch(`/api/grids${path}`, init));

export const printJsonOrTable = <TRow extends Record<string, unknown>>(
  ctx: CloudCliContext,
  value: unknown,
  rows: TRow[],
  columns: Parameters<CloudCliContext["table"]>[1],
) => {
  if (ctx.options.output === "json") ctx.json(value);
  else if (ctx.options.output === "jsonl") rows.forEach((row) => ctx.jsonLine(row));
  else ctx.table(rows, columns);
};

export const printJsonOrMessage = (ctx: CloudCliContext, value: unknown, message: string) => {
  if (ctx.options.output === "json") ctx.json(value);
  else if (ctx.options.output === "jsonl") ctx.jsonLine(value);
  else ctx.print(message);
};

export const printCliStructured = (ctx: CloudCliContext, value: unknown): boolean => {
  if (ctx.options.output === "json") {
    ctx.json(value);
    return true;
  }
  if (ctx.options.output === "jsonl") {
    ctx.jsonLine(value);
    return true;
  }
  return false;
};

export const readJsonInput = async <T>(input: CliInputFlagValue, label: string, required = true): Promise<T | undefined> => {
  const text = await readCliInput(input, { label, required, trimFinalNewline: true });
  if (required && !text?.trim()) throw new Error(`Missing ${label}.`);
  if (text === undefined || text.trim() === "") return undefined;
  try {
    return JSON.parse(text) as T;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid ${label}: ${message}`);
  }
};
