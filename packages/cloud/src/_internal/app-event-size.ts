import type { z } from "zod";
import { APP_EVENT_MAX_BYTES, type AppEventEnvelopeSchema, splitAppEventAccount } from "../contracts/app-events";

type JsonValue = z.infer<ReturnType<typeof z.json>>;

const decimalNumber = (value: number): string => {
  const text = String(value);
  const match = /^(-?)(\d+)(?:\.(\d+))?e([+-]?\d+)$/.exec(text);
  if (!match) return text;
  const [, sign = "", whole = "", fraction = "", exponent = "0"] = match;
  const digits = whole + fraction;
  const point = whole.length + Number(exponent);
  return (
    sign +
    (point <= 0
      ? `0.${"0".repeat(-point)}${digits}`
      : point >= digits.length
        ? digits + "0".repeat(point - digits.length)
        : `${digits.slice(0, point)}.${digits.slice(point)}`)
  );
};

/** PostgreSQL jsonb::text uses spaces after separators and expands numeric exponents. */
export const appEventJsonbBytes = (value: JsonValue): number => {
  const text = (entry: JsonValue): string => {
    if (Array.isArray(entry)) return `[${entry.map(text).join(", ")}]`;
    if (entry !== null && typeof entry === "object")
      return `{${Object.entries(entry)
        .map(([key, child]) => `${JSON.stringify(key)}: ${text(child)}`)
        .join(", ")}}`;
    return typeof entry === "number" ? decimalNumber(entry) : JSON.stringify(entry);
  };
  return new TextEncoder().encode(text(value)).byteLength;
};

/** The one message for an event that is too large. The browser reads this file too, so it uses nothing of the server. */
export const APP_EVENT_TOO_LARGE = `App event exceeds ${APP_EVENT_MAX_BYTES} PostgreSQL jsonb-text bytes`;

type ParsedAppEvent = z.infer<typeof AppEventEnvelopeSchema>;

/** The one measure of an event: what the application published, without the account that Cloud added. */
export const appEventFits = (event: ParsedAppEvent): boolean =>
  appEventJsonbBytes(splitAppEventAccount(event).event) <= APP_EVENT_MAX_BYTES;

export const assertAppEventSize = (event: ParsedAppEvent): void => {
  if (!appEventFits(event)) throw new Error(APP_EVENT_TOO_LARGE);
};
