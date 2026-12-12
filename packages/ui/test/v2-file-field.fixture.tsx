import { createSignal, mergeProps, splitProps } from "solid-js";
import { Bar, Button, Field, FileDrop, type FileDropProps, Pane, Section, Workspace } from "../src/v2";
import { FieldContext, useField } from "../src/v2/controls";

declare global {
  interface Window {
    __setFileDisabled?: (disabled: boolean) => void;
    __setInheritedFileDisabled?: (disabled: boolean) => void;
    __setFileError?: (error: string | undefined) => void;
    __fileAsked?: number;
    __fileChosen?: string[];
    __fileAnswer?: () => void;
  }
}

// Exercise the shared lock carried by context independently of the Field disabled prop's separate feature PR.
const ContextLockedDrop = (incoming: FileDropProps & { fieldDisabled?: boolean }) => {
  const [lock, props] = splitProps(incoming, ["fieldDisabled"]);
  const field = useField();
  if (!field) throw new Error("Missing fixture field");
  return (
    <FieldContext.Provider
      value={mergeProps(field, {
        get disabled() {
          return lock.fieldDisabled ?? true;
        },
      })}
    >
      <FileDrop {...props} />
    </FieldContext.Provider>
  );
};

export const FileFieldFixture = () => {
  const [disabled, setDisabled] = createSignal(false);
  const [inheritedDisabled, setInheritedDisabled] = createSignal(true);
  const [error, setError] = createSignal<string>();
  if (typeof window !== "undefined") {
    window.__setFileDisabled = setDisabled;
    window.__setInheritedFileDisabled = setInheritedDisabled;
    window.__setFileError = setError;
    window.__fileAsked = 0;
    window.__fileChosen = [];
  }
  return (
    <Workspace>
      <Pane
        label="Project documents"
        head={
          <Bar
            start="Aurora · project documents"
            end={<Button onClick={() => setError(error() ? undefined : "Choose a PDF document.")}>Review documents</Button>}
          />
        }
      >
        <Section title="Attachments">
          <Field label="Documents" hint="Attach the project brief." error={error()}>
            <FileDrop
              disabled={disabled()}
              accept=".pdf"
              hint="PDF · up to 5 MB"
              maxSize={5_000_000}
              choose={() => {
                window.__fileAsked = (window.__fileAsked ?? 0) + 1;
                return new Promise((resolve) => {
                  window.__fileAnswer = () => resolve([new File(["Example"], "project-brief.pdf", { type: "application/pdf" })]);
                });
              }}
              onFiles={(files) => window.__fileChosen?.push(...files.map((file) => file.name))}
            />
          </Field>
          <Field label="Archived documents" hint="Documents can be added after reopening the project.">
            <ContextLockedDrop
              fieldDisabled={inheritedDisabled()}
              disabled={false}
              choose={() =>
                new Promise((resolve) => {
                  window.__fileAnswer = () => resolve([new File(["Example"], "inherited.pdf", { type: "application/pdf" })]);
                })
              }
              onFiles={(files) => window.__fileChosen?.push(...files.map((file) => file.name))}
            />
          </Field>
        </Section>
      </Pane>
    </Workspace>
  );
};
