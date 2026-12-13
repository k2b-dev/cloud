import type { Provider } from "@k2b/nessi";
import { isMalformedToolCallId } from "./malformed-tool-calls";

/** Provider IDs are unique only within a response; durable Cloud tool records span requests and restarts. */
export const scopeAiToolCallIds = (provider: Provider): Provider => ({
  ...provider,
  async *stream(request) {
    const requestId = crypto.randomUUID().replaceAll("-", "");
    const ids = new Map<string, string>();
    const callId = (id: string) => {
      // Scoping must not turn a missing or reserved provider ID into an executable call.
      if (!id.trim() || isMalformedToolCallId(id)) return id;
      let scoped = ids.get(id);
      if (!scoped) {
        scoped = `call_${requestId}_${ids.size}`;
        ids.set(id, scoped);
      }
      return scoped;
    };
    for await (const event of provider.stream(request)) {
      if (event.type === "block_start" && event.kind === "tool_call" && event.callId) yield { ...event, callId: callId(event.callId) };
      else if (event.type === "tool_args_delta") yield { ...event, callId: callId(event.callId) };
      else if (event.type === "block_end" && event.block.type === "tool_call")
        yield { ...event, block: { ...event.block, id: callId(event.block.id) } };
      else if (event.type === "issue" && "callId" in event.issue && typeof event.issue.callId === "string")
        yield { ...event, issue: { ...event.issue, callId: callId(event.issue.callId) } };
      else yield event;
    }
  },
});
