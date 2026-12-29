import { changeStorageAccess, grantStorageAccess, listStorageAccess } from "./access";
import { handOverStorage, listAllStorages, nameManager, storageUsage } from "./administration";
import { changeEntry, copyEntry, createFolder, getEntry, listEntries, previewMove } from "./entries";
import { createFile, openFile, replaceFile } from "./files";
import { createStorage, deleteStorage, getPersonalStorage, getStorage, listStorages, renameStorage, restoreStorage } from "./storages";

export const storagesService = {
  list: listStorages,
  create: createStorage,
  personal: getPersonalStorage,
  get: getStorage,
  rename: renameStorage,
  delete: deleteStorage,
  restore: restoreStorage,
  access: { list: listStorageAccess, grant: grantStorageAccess, change: changeStorageAccess },
  administration: { list: listAllStorages, usage: storageUsage, nameManager, handOver: handOverStorage },
};

export const entriesService = {
  get: getEntry,
  list: listEntries,
  createFolder,
  createFile,
  open: openFile,
  replace: replaceFile,
  change: changeEntry,
  copy: copyEntry,
  previewMove,
};
