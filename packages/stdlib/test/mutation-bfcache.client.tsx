import { type MutationOutcome, mutation } from "@k2b/stdlib/solid";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Button } from "../../ui/src/v2/button";

declare global {
  interface Window {
    __mutationBfcache: {
      persisted: boolean;
      outcome?: MutationOutcome;
      aborts: number;
      errors: number;
      status: () => string;
    };
  }
}

const Form = () => {
  const [name, setName] = createSignal("");
  const leave = mutation.create({
    now: () => 1_798_761_600_000,
    mutation: async () => {
      location.assign("/other");
      await new Promise<never>(() => {});
    },
    onAbort: () => window.__mutationBfcache.aborts++,
    onError: () => window.__mutationBfcache.errors++,
  });
  window.__mutationBfcache = { persisted: false, aborts: 0, errors: 0, status: leave.status };
  window.addEventListener("pageshow", (event) => {
    window.__mutationBfcache.persisted = event.persisted;
  });
  return (
    <>
      <label>
        Name <input value={name()} onInput={(event) => setName(event.currentTarget.value)} />
      </label>
      <Button
        mutation={leave}
        action={() =>
          leave.mutate(undefined).then((outcome) => {
            window.__mutationBfcache.outcome = outcome;
          })
        }
      >
        Leave
      </Button>
      <Button disabled={leave.loading()} action={() => setName("")}>
        Cancel
      </Button>
    </>
  );
};

render(() => <Form />, document.getElementById("root")!);
