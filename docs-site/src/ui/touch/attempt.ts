import { createSignal } from "solid-js";
import type { Outcome } from "./handover";

/**
 * In-memory server for the two receipt demos. A lost reply can still mean
 * that the server accepted the request. Look up that attempt before retrying.
 * The demo stores only the outcome, never a signature or contact details.
 */
export function receiptAttempt(outcome: Outcome) {
  const [status, setStatus] = createSignal<"ready" | "rejected" | "unknown" | "changed" | "saved">("ready");
  const [revision, setRevision] = createSignal(1);
  const results = new Map<number, boolean>();
  const [attempts, count] = createSignal(0);
  const send = () => {
    if (status() !== "ready" && status() !== "rejected") return;
    const reply = attempts() === 0 ? outcome : "saved";
    const attempt = count((n) => n + 1);
    results.set(attempt, reply === "saved" || reply === "unknown");
    if (reply === "changed") setRevision((v) => v + 1);
    setStatus(reply === "missing" ? "unknown" : reply);
  };
  const check = () => {
    if (status() === "unknown") setStatus(results.get(attempts()) ? "saved" : "rejected");
  };
  const read = () => {
    if (status() === "changed") setStatus("ready");
  };
  return { status, revision, send, read, check, attempts };
}
