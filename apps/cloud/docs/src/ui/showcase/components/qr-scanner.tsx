import { Button, Field, Inline, Input, QrScanner, type QrScannerError } from "@k2b/ui/v2";
import { createSignal, Show } from "solid-js";
import { showcase } from "../showcase";

const problems: Record<QrScannerError, string> = {
  denied: "The camera is blocked. Allow it in the browser, or type the number.",
  "no-camera": "This device has no camera. Type the number.",
  "in-use": "Another app is using the camera. Close it, or type the number.",
  unavailable: "The scanner did not start. Try again, or type the number.",
};
const explain = (problem?: QrScannerError) => problem && problems[problem];
const isTicket = (text: string) => /^E-\d{4}$/.test(text);

export default showcase(QrScanner, {
  lead: "Reads a QR code with the camera of the device.",
  start: { instructions: "Point the camera at a ticket.", problem: "none" },
  options: [
    "instructions",
    {
      name: "problem",
      label: "The camera",
      values: { none: "Starts", denied: "Is blocked", "no-camera": "Is missing", "in-use": "Is busy" },
    },
  ],
  variants: {
    "Before the scan": {},
    Blocked: { problem: "denied" },
    "No camera": { problem: "no-camera" },
    Busy: { problem: "in-use" },
  },
  place: "field",
  height: 480,
  example: (p) => {
    const [ticket, setTicket] = createSignal("");
    const [scanning, setScanning] = createSignal(false);
    const [wrongCode, setWrongCode] = createSignal(false);
    const [problem, setProblem] = createSignal<QrScannerError | undefined>(
      p.problem === "denied" ? "denied" : p.problem === "no-camera" ? "no-camera" : p.problem === "in-use" ? "in-use" : undefined,
    );
    return (
      <>
        <Field label="Ticket number" error={explain(problem())}>
          <Input value={ticket()} onInput={setTicket} placeholder="E-1264" />
        </Field>
        <Show
          when={scanning()}
          fallback={
            <Inline>
              <Button
                icon="qrcode"
                onClick={() => {
                  setProblem(undefined);
                  setWrongCode(false);
                  setScanning(true);
                }}
              >
                Scan ticket
              </Button>
            </Inline>
          }
        >
          <QrScanner
            instructions={p.instructions}
            error={wrongCode() ? "This is not a ticket. Scan another code." : undefined}
            onResult={(text) => {
              if (!isTicket(text)) {
                setWrongCode(true);
                return false;
              }
              setTicket(text);
              setScanning(false);
              return true;
            }}
            onStop={() => setScanning(false)}
            onError={(reason) => {
              setProblem(reason);
              setScanning(false);
            }}
          />
        </Show>
      </>
    );
  },
});
