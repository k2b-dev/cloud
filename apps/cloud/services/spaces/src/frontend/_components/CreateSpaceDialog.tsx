import { swapPage } from "@k2b/ssr/nav";
import { useLocale } from "@k2b/ui";
import { Button, Choice, ColorInput, Dialog, Field, Input, Mark, Picture, Text } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { setLastSpaceId, writeSpaceSettings } from "../[id]/_components/settings/SpaceSettingsStore";
import { createSpaceRequest, type SpaceStarter, spaceStarters, starterView } from "../create-space-dialog";
import { overviewMessages } from "../overview-messages";
import { SPACE_SWATCHES } from "./space-colors";
import { SPACE_MARK_ICON } from "./space-mark";

/**
 * "New space" on v2: a starter as a picture of the view it opens with, the name, a description and the colour. It stays
 * open until the server answers; a refusal shows in its foot with the input kept.
 */
export default function CreateSpaceDialog(props: { open: boolean; onClose: () => void }) {
  const locale = useLocale();
  const t = () => overviewMessages.resolve([locale()]).t;
  const starters = () => spaceStarters(t());
  const [starter, setStarter] = createSignal<SpaceStarter>(spaceStarters(t())[0]!);
  const [name, setName] = createSignal("");
  const [description, setDescription] = createSignal("");
  const [color, setColor] = createSignal(starter().color);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [missing, setMissing] = createSignal(false);
  let nameField: HTMLElement | undefined;
  const chooseStarter = (id: string) => {
    const selected = starters().find((entry) => entry.id === id);
    if (!selected) return;
    // A starter fills only what still shows the previous starter's text, so typed input stays.
    const previous = starter();
    const filled = (value: string, text: string) => value === "" || value === (previous.id === "blank" ? "" : text);
    if (filled(name(), previous.name)) setName(selected.id === "blank" ? "" : selected.name);
    if (filled(description(), previous.description)) setDescription(selected.id === "blank" ? "" : selected.description);
    if (color() === previous.color) setColor(selected.color);
    setStarter(selected);
  };
  const close = () => {
    if (!busy()) props.onClose();
  };
  const submit = async () => {
    if (busy()) return;
    if (!name().trim()) {
      setMissing(true);
      nameField?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const chosen = starter();
      const space = await createSpaceRequest(
        { name: name().trim(), description: description().trim(), color: color(), starter: chosen },
        t(),
      );
      setLastSpaceId(space.id);
      writeSpaceSettings(space.id, { view: starterView[chosen.id] });
      // Opening the new Space is the confirmation.
      void swapPage(`/app/spaces/${space.id}`);
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : t().createFailed);
      setBusy(false);
    }
  };
  // the statuses and the view that `starterColumns` of the service and `starterView` give each starter
  const cards = () => [
    { value: "blank", label: t().blankCard, meta: t().blankCardMeta, picture: <Picture.View kind="list" /> },
    { value: "tasks", label: t().tasksCard, meta: t().tasksCardMeta, picture: <Picture.View kind="board" /> },
    { value: "calendar", label: t().calendarCard, meta: t().calendarCardMeta, picture: <Picture.View kind="calendar" /> },
    { value: "project", label: t().projectCard, meta: t().projectCardMeta, picture: <Picture.View kind="table" /> },
  ];
  return (
    <Dialog
      title={t().newSpace}
      wide
      open={props.open}
      onOpenChange={(open) => !open && close()}
      firstFocus={() => nameField}
      status={error() ? <Text tone="bad">{error()}</Text> : t().adminNotice}
      foot={
        <>
          <Button onClick={close} disabled={busy()}>
            {t().cancel}
          </Button>
          <Button variant="primary" icon="plus" type="submit" form="new-space" busy={busy()}>
            {t().create}
          </Button>
        </>
      }
    >
      <form
        id="new-space"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
        onKeyDown={(event) => {
          // Enter on a card goes on to the name; in a field it creates the space, as it did before
          if (event.key !== "Enter" || !(event.target instanceof HTMLInputElement) || event.target.type !== "radio") return;
          event.preventDefault();
          nameField?.focus();
        }}
      >
        {/* the title says it already, so the question is only heard */}
        <Field>
          <Choice
            name="starter"
            label={t().starterQuestion}
            cards
            value={starter().id}
            options={cards()}
            disabled={busy()}
            onChange={chooseStarter}
          />
        </Field>
        <Field.Row>
          <Field label={t().name} name="name" hint={t().nameDescription} error={missing() ? t().nameRequired : undefined} required>
            <Input
              ref={(element) => {
                nameField = element;
              }}
              value={name()}
              placeholder={starter().id === "blank" ? t().namePlaceholder : starter().name}
              maxLength={100}
              disabled={busy()}
              onInput={(value) => {
                setName(value);
                setMissing(false);
              }}
            />
          </Field>
          <Field label={t().description} name="description" hint={t().descriptionDescription} optional={t().optional}>
            <Input multiline rows={2} still value={description()} maxLength={500} disabled={busy()} onInput={setDescription} />
          </Field>
        </Field.Row>
        <Field label={t().color} name="color" hint={t().colorDescription}>
          <ColorInput
            disabled={busy()}
            value={color()}
            onChange={setColor}
            swatches={SPACE_SWATCHES}
            custom={false}
            preview={<Mark icon={SPACE_MARK_ICON} color={color()} />}
          />
        </Field>
      </form>
    </Dialog>
  );
}
