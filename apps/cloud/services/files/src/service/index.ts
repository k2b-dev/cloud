import { changeStorageAccess, grantStorageAccess, listStorageAccess } from "./access";
import { handOverStorage, listAllStorages, nameManager, storageUsage } from "./administration";
import { createBlankFile } from "./blank-files";
import { changeEntry, copyEntry, createFolder, getEntry, listEntries, previewMove } from "./entries";
import { createFile, openFile, replaceFile } from "./files";
import { readFolder, suggestName } from "./folder";
import {
  createStorage,
  deleteStorage,
  getPersonalStorage,
  getStorage,
  listEveryStorage,
  listStorages,
  previewDeletion,
  restoreStorage,
  updateStorage,
} from "./storages";

export const storagesService = {
  list: listStorages,
  all: listEveryStorage,
  create: createStorage,
  personal: getPersonalStorage,
  get: getStorage,
  update: updateStorage,
  previewDeletion,
  delete: deleteStorage,
  restore: restoreStorage,
  access: { list: listStorageAccess, grant: grantStorageAccess, change: changeStorageAccess },
  administration: { list: listAllStorages, usage: storageUsage, nameManager, handOver: handOverStorage },
};

export const entriesService = {
  get: getEntry,
  list: listEntries,
  view: readFolder,
  freeName: suggestName,
  createFolder,
  createFile,
  createBlankFile,
  open: openFile,
  replace: replaceFile,
  change: changeEntry,
  copy: copyEntry,
  previewMove,
};
