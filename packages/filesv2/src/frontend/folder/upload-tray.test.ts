import { expect, test } from "bun:test";
import { LocaleProvider } from "@k2b/ui";
import { createComponent, createRoot } from "solid-js";
import { appendFiles, createBatch, finishRow, reportProgress, startRow } from "../upload-batch";
import { useUploadMessages } from "../upload-messages";
import { TRAY_FILES, uploadTray } from "./upload-tray";

const words = () =>
  createRoot((dispose) => {
    let resolved: ReturnType<ReturnType<typeof useUploadMessages>> | undefined;
    createComponent(LocaleProvider, {
      locale: "de",
      get children() {
        resolved = useUploadMessages()();
        return null;
      },
    });
    dispose();
    return resolved!;
  });
const bytes = (value: number) => `${(value / 1_000_000).toFixed(1).replace(".", ",")} MB`;

test("the tray of an upload shows what failed and what runs first, then the next waiting, and counts the rest", () => {
  const batch = createBatch();
  appendFiles(
    batch,
    { key: "werkstatt:Fotos Baustelle", label: "Fotos Baustelle" },
    0,
    Array.from({ length: 23 }, (_, index) => ({ path: `IMG_${4471 + index}.jpg`, size: 5_100_000 })),
  );
  // the first fails, the next 13 come, the 15th runs
  startRow(batch, 0);
  finishRow(batch, 0, { status: "failed", reason: "Keine Antwort vom Dateiserver" });
  for (let id = 1; id <= 13; id++) {
    startRow(batch, id);
    finishRow(batch, id, { status: "success" });
  }
  startRow(batch, 14);
  reportProgress(batch, 14, 3_800_000);
  const said = words();
  const view = uploadTray(batch, said, bytes, "ca. 2 Min.");
  expect(view.title).toBe("Hochladen nach „Fotos Baustelle“");
  expect(view.summary).toBe(["13 von 23 Dateien", said.percent(Math.round(view.progress * 100)), "ca. 2 Min."].join(" · "));
  expect(view.files.map((file) => [file.label, file.state, file.detail ?? file.error])).toEqual([
    ["IMG_4471.jpg", "failed", "Keine Antwort vom Dateiserver"],
    ["IMG_4485.jpg", "running", "3,8 MB von 5,1 MB"],
    ...Array.from({ length: TRAY_FILES - 2 }, (_, index) => [`IMG_${4486 + index}.jpg`, "waiting", "Wartet"]),
  ]);
  expect(view.files).toHaveLength(TRAY_FILES);
  expect({ failed: view.failed, waiting: view.waiting }).toEqual({ failed: 1, waiting: 8 });
});

test("thousands of failures keep the list at its few rows, and the foot's numbers say how many", () => {
  const batch = createBatch();
  appendFiles(
    batch,
    { key: "werkstatt:Archiv", label: "Archiv" },
    0,
    Array.from({ length: 2_000 }, (_, index) => ({ path: `Scan ${index + 1}.pdf`, size: 1_000 })),
  );
  for (let id = 0; id < 1_500; id++) {
    startRow(batch, id);
    finishRow(batch, id, { status: "failed", reason: "Kein Platz mehr in der Ablage" });
  }
  const view = uploadTray(batch, words(), bytes);
  expect(view.files).toHaveLength(TRAY_FILES);
  expect(view.files.every((file) => file.state === "failed")).toBe(true);
  expect({ failed: view.failed, waiting: view.waiting }).toEqual({ failed: 1_500, waiting: 500 });
});
