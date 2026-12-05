import type { ConcurrentIndex } from "@k2b/cloud/services/concurrent-index";

// Keep the background queue index: its durable cursor uses id ASC. Direct batches use id DESC.
export const HYDRATION_PREFIX_INDEX: ConcurrentIndex = {
  name: "message_contents_hydration_prefix_idx",
  table: "mail.message_contents",
  definition:
    "(mailbox_id, hydration_status, internal_date DESC, id DESC) WHERE (hydration_status IN ('envelope', 'headers', 'body') OR (hydration_status = 'failed' AND hydration_attempt < 5))",
};
