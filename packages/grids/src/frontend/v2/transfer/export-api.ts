import { hc } from "hono/client";
import type v2TransfersApi from "../../../api/v2-transfers";
import { TransferSchema } from "../../../v2/transfer-contracts";

const client = hc<typeof v2TransfersApi>("/api/grids/v2/transfers");
export class ExportFailure extends Error {
  constructor(readonly status: number) {
    super("Export request failed");
  }
}
const read = async (response: { ok: boolean; status: number; json: () => Promise<unknown> }) => {
  if (!response.ok) throw new ExportFailure(response.status);
  return TransferSchema.parse(await response.json());
};
/** Small JSON requests only. The ready file is downloaded directly from the streaming route. */
export const exportApi = {
  start: async (baseId: string, key: string, signal: AbortSignal) =>
    read(await client.index.$post({ json: { kind: "export", baseId, key } }, { init: { signal } })),
  read: async (transfer: string, signal: AbortSignal) =>
    read(await client[":transfer"].$get({ param: { transfer } }, { init: { signal } })),
  retry: async (transfer: string, signal: AbortSignal) =>
    read(await client[":transfer"].retry.$post({ param: { transfer } }, { init: { signal } })),
  download: (transfer: string) => `/api/grids/v2/transfers/${encodeURIComponent(transfer)}/download`,
};
