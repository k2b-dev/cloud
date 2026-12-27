import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { machineStorageTests } from "../../test/machine-storage-tests";

suiteFor(
  "s3",
  "database",
  "nats",
  "valkey",
)("Files machine storage through actual API tokens, with only a Filegate", () => machineStorageTests("filegate"));
