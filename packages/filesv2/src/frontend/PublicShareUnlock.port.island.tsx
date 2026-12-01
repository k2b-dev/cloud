import { Button, Field, Input } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { PublicPasswordForm } from "./public.port";
import { publicClient } from "./public-client";
import { usePublicMessages } from "./public-messages";
import { useSharePasswordMessages } from "./share-password-messages";

/** The password of a protected share: sent once, then the page loads again with the share's access cookie. */
export default function PublicShareUnlock(props: { token: string; kind: "download" | "inbox" }) {
  const t = useSharePasswordMessages();
  const p = usePublicMessages();
  const [password, setPassword] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (busy() || !password()) return;
    setBusy(true);
    setError("");
    try {
      const response = await publicClient[":kind"][":token"].api.unlock.$post({
        param: { kind: props.kind === "inbox" ? "inbox" : "s", token: props.token },
        json: { password: password() },
      });
      setPassword("");
      if (!response.ok) {
        setError(Number(response.status) === 429 ? t().limited : t().failed);
        return;
      }
      window.location.reload();
    } catch {
      setError(t().failed);
    } finally {
      setBusy(false);
    }
  };
  return (
    <PublicPasswordForm
      title={t().unlockTitle}
      lede={p().unlockLede}
      onSubmit={(event) => void submit(event)}
      field={
        <Field label={t().enterPassword} hint={p().passwordHint} error={error() || undefined} required>
          {/* k2b-ui gap: v2 Input has no autofocus; the field is the first stop after the top bar. */}
          <Input
            type="password"
            icon="lock"
            value={password()}
            onInput={setPassword}
            autocomplete="current-password"
            maxLength={256}
            spellcheck={false}
            autocapitalize="off"
            disabled={busy()}
          />
        </Field>
      }
      submit={
        <Button type="submit" variant="primary" icon="lock-open" busy={busy()}>
          {t().unlock}
        </Button>
      }
    />
  );
}
