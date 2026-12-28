import { changeStorageAccess, grantStorageAccess, listStorageAccess } from "./access";
import { handOverStorage, listAllStorages, nameManager } from "./administration";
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
  administration: { list: listAllStorages, nameManager, handOver: handOverStorage },
};
