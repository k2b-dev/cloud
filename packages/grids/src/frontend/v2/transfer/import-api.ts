import { hc } from "hono/client";
import type v2TransfersApi from "../../../api/v2-transfers";
import type { Transfer } from "../../../v2/transfer-contracts";

/** A call of the transfers API that did not answer with the transfer: its HTTP status, 0 when no answer came. */
export class TransferCallFailed extends Error {
  constructor(readonly status: number) {
    super(`transfer call failed (${status})`);
  }
}

const PATH = "/api/grids/v2/transfers";
const client = hc<typeof v2TransfersApi>(PATH);

/** The answer of a call; an abort stays an abort, anything else that brings no answer fails with status 0. */
const sent = async <R>(call: Promise<R>): Promise<R> => {
  try {
    return await call;
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new TransferCallFailed(0);
  }
};

/**
 * The calls of a new base from a file in the browser: start an import, send its chunks in order, finish it, read its
 * progress, stop it or run it again. Every call answers the transfer as it now stands.
 */
export const importApi = {
  /** Starts the import of `file` as a base called `name`; the same `key` answers the same transfer again. */
  start: async (key: string, name: string, file: { name: string; bytes: number }) => {
    const response = await sent(client.index.$post({ json: { kind: "import", key, name, fileName: file.name, bytes: file.bytes } }));
    if (!response.ok) throw new TransferCallFailed(response.status);
    return response.json();
  },
  /** Sends part `part` of the file as raw bytes; sending the same bytes again is safe. */
  chunk: async (id: string, part: number, bytes: Blob, signal?: AbortSignal): Promise<Transfer> => {
    const response = await sent(
      fetch(`${PATH}/${id}/chunks/${part}`, {
        method: "PUT",
        headers: { "Content-Type": "application/octet-stream" },
        body: bytes,
        signal,
      }),
    );
    if (!response.ok) throw new TransferCallFailed(response.status);
    return response.json();
  },
  finish: async (id: string) => {
    const response = await sent(client[":transfer"].finish.$post({ param: { transfer: id } }));
    if (!response.ok) throw new TransferCallFailed(response.status);
    return response.json();
  },
  read: async (id: string) => {
    const response = await sent(client[":transfer"].$get({ param: { transfer: id } }));
    if (!response.ok) throw new TransferCallFailed(response.status);
    return response.json();
  },
  cancel: async (id: string) => {
    const response = await sent(client[":transfer"].cancel.$post({ param: { transfer: id } }));
    if (!response.ok) throw new TransferCallFailed(response.status);
    return response.json();
  },
  retry: async (id: string) => {
    const response = await sent(client[":transfer"].retry.$post({ param: { transfer: id } }));
    if (!response.ok) throw new TransferCallFailed(response.status);
    return response.json();
  },
};
