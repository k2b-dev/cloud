import { createMemo, createSignal } from "solid-js";
import { apiClient } from "../../api/client";
import type { AdminBrowseResult, AdminResult, ArchivePage } from "../../contracts";
import { read } from "./actions";
import { createAdminPages, lostAdminAccess } from "./admin-pages";
import type { MachinesData } from "./Machines";
import type { StoragesData } from "./Storages";

// Each view continues the result it received from the server with the same scope and filters.
export function createStoragePages(props: StoragesData, failed: () => string) {
  const [denied, setDenied] = createSignal(false);
  const readPage = <T>(response: Parameters<typeof read>[0] & { status: number }, signal: AbortSignal) => {
    if (lostAdminAccess(response, signal)) setDenied(true);
    return read<T>(response, failed());
  };
  const directories = createMemo(() => {
    if (props.location.view !== "directories" || props.browse) return;
    const { area, kind, status, q, after } = props.location;
    return createAdminPages(props.result, after, async (cursor, signal) => {
      // Only the initial overview needs the separate provisioning counters.
      const response = await apiClient.admin.$get(
        { query: { view: "directories", area, kind, status, q, after: cursor || undefined } },
        { init: { signal } },
      );
      const page = await readPage<AdminResult>(response, signal);
      // Rows that arrived before a storage backend failed stay. The next page then fails without rows and offers a retry.
      if (page.issue && page.items.length === 0) throw new Error(failed());
      return page;
    });
  });
  const archivePages = createMemo(() => {
    if (!props.archives) return;
    const { area, q, after } = props.location;
    return createAdminPages(props.archives, after, async (cursor, signal) => {
      const response = await apiClient.admin.archives.$get({ query: { area, q, after: cursor } }, { init: { signal } });
      return readPage<ArchivePage>(response, signal);
    });
  });
  const entryPages = createMemo(() => {
    if (!props.browse) return;
    const { area, kind, name, archiveId, path, after } = props.location;
    return createAdminPages(props.browse, after, async (cursor, signal) => {
      const response = await apiClient.admin.entries.$get(
        { query: { area, kind, name, archiveId, path, after: cursor } },
        { init: { signal } },
      );
      return readPage<AdminBrowseResult>(response, signal);
    });
  });
  const machinePages = createMemo(
    () =>
      props.machines &&
      createAdminPages(props.machines.storages, props.location.after, async (after, signal) => {
        const response = await apiClient.admin["machine-storage"].$get({ query: { after } }, { init: { signal } });
        return readPage<MachinesData["storages"]>(response, signal);
      }),
  );
  return { denied, directories, archivePages, entryPages, machinePages };
}
