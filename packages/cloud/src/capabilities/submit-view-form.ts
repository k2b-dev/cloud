import type { FormValues } from "../blocks/forms";
import { beginAppAction } from "../browser/app-actions";
import { CAPABILITY_MAX_RESULT_BYTES, CAPABILITY_MAX_REVIEW_RESPONSE_BYTES } from "../contracts/capability-calls";
import { CAPABILITY_VIEW_LEVEL, CAPABILITY_VIEW_LEVEL_HEADER } from "../contracts/capability-view-level";
import { type ViewFormReply, ViewFormReplySchema } from "../contracts/view-forms";
import { readCapabilityResponse } from "./response";

export async function submitViewForm(id: string, values: FormValues, confirmation?: string): Promise<ViewFormReply> {
  const finish = beginAppAction();
  try {
    const response = await fetch("/api/capabilities/v1/forms", {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        [CAPABILITY_VIEW_LEVEL_HEADER]: String(CAPABILITY_VIEW_LEVEL),
      },
      body: JSON.stringify({ id, values, confirmation }),
    });
    if (response.status === 401 || response.status === 403) return { status: "expired" };
    if (response.status === 400 || response.status === 413 || response.status === 415) return { status: "failed" };
    const result = await readCapabilityResponse(
      response,
      ViewFormReplySchema,
      CAPABILITY_MAX_REVIEW_RESPONSE_BYTES + CAPABILITY_MAX_RESULT_BYTES,
    );
    return result.ok ? result.data : { status: "unknown" };
  } catch {
    // The response can disappear after a write. Never submit again on a network failure.
    return { status: "unknown" };
  } finally {
    finish();
  }
}
