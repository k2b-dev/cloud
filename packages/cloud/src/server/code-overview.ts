import type { z } from "zod";
import { readCapabilityResponse } from "../capabilities/response";
import { type CapabilityCaller, callerRequest } from "../capabilities/server-invoke";
import { CAPABILITY_MAX_RESULT_BYTES } from "../contracts/capabilities";
import { codeOverviewContracts } from "../contracts/code-overview";

type Caller = Pick<CapabilityCaller, "cookie" | "authorization" | "locale" | "signal" | "requestId" | "transport">;

/** Use only with a top-level viewer request, never an invocation or child-Query callback. Credentials go only to Core. */
async function read<I, O>(name: string, contract: { input: z.ZodType<I>; data: z.ZodType<O> }, input: I, caller: Caller): Promise<O> {
  const request = await callerRequest(caller, `/api/code/overview/${name}`);
  const headers = new Headers(request.headers);
  headers.set("content-type", "application/json");
  const response = await (caller.transport ?? fetch)(new Request(request, { headers, body: JSON.stringify(contract.input.parse(input)) }));
  if (!response.ok) throw new Error("Code overview unavailable. Retry the read.");
  const result = await readCapabilityResponse(response, contract.data, CAPABILITY_MAX_RESULT_BYTES, caller.signal);
  // The transport reader validates and bounds JSON before it reaches the host's initial snapshot.
  if (!result.ok) throw new Error("Code overview unavailable. Retry the read.");
  return result.data;
}

export const codeOverview = {
  managed: (input: z.input<typeof codeOverviewContracts.managed.input>, caller: Caller) =>
    read("managed", codeOverviewContracts.managed, input, caller),
  days: (input: z.input<typeof codeOverviewContracts.days.input>, caller: Caller) =>
    read("days", codeOverviewContracts.days, input, caller),
  failures: (input: z.input<typeof codeOverviewContracts.failures.input>, caller: Caller) =>
    read("failures", codeOverviewContracts.failures, input, caller),
};
