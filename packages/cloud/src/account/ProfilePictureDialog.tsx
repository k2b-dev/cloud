import { query } from "@k2b/stdlib/solid";
import {
  Avatar,
  announce,
  Button,
  ColorChoices,
  dialogCore,
  FileDropzone,
  IconButton,
  ImageCropper,
  type ImageCropState,
  PanelDialog,
  panelDialogWorkspaceOptions,
  panelDialogWorkspacePanelClass,
  prompts,
  Tabs,
  useLocale,
} from "@k2b/ui";
import { TileButton } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, createUniqueId, For, type JSX, Match, on, Show, Switch } from "solid-js";
import { chooseFiles } from "../browser/files";
import {
  type AvatarConfig,
  AvatarConfigSchema,
  type AvatarKind,
  canonicalAvatarConfig,
  PERSON_BEARDS,
  PERSON_BROWS,
  PERSON_EXTRAS,
  PERSON_EYES,
  PERSON_FACES,
  PERSON_GLASSES,
  PERSON_HAIRSTYLES,
  PERSON_HEADWEAR,
  PERSON_MOUTHS,
  type PersonAvatar,
  ROBOT_ANTENNAS,
  ROBOT_BODIES,
  ROBOT_EYES,
  ROBOT_HEADS,
  ROBOT_MOUTHS,
  type RobotAvatar,
  randomizePersonAvatar,
  randomRobotAvatar,
  startPersonAvatar,
} from "../contracts/avatar";
import { type AvatarCrop, avatarHairCovered, avatarSwatches, personClothes, renderAvatarSvg } from "../shared/avatar-art";
import { AvatarUploadError, createAvatarDataUrlFromFile, validateAvatarSourceFile } from "./avatar-upload";
import { profilePictureMessages } from "./profile-picture-messages";

/** What the dialog reads and writes: the shape of `GET/PUT /api/me/avatar` and the service-account routes. */
export type ProfilePictureState = {
  kind: AvatarKind;
  built: AvatarConfig | null;
  hasPhoto: boolean;
  photo: string | null;
  avatarHash: string | null;
};

export type ProfilePictureChange = { dataUrl: string } | { built: AvatarConfig } | { use: AvatarKind };

export type ProfilePictureDialogOptions = {
  /** A person picks photo, avatar, or initials; a service account has a photo or robot. */
  subject: "person" | "service_account";
  /** The account's name; initials come from it. */
  name: string;
  load: () => Promise<ProfilePictureState>;
  save: (change: ProfilePictureChange) => Promise<ProfilePictureState>;
  deletePhoto: () => Promise<ProfilePictureState>;
  /** Closes the dialog without a change when the account it is about leaves the screen. */
  signal?: AbortSignal;
};

/** What the choice of a picture asks before something is lost. */
type PictureQuestion = { title: string; description: string; confirm: string; cancel: string; danger: true };

type Way = "photo" | "built" | "initials";
type Messages = ReturnType<typeof profilePictureMessages.resolve>["t"];
type Part = { key: keyof PersonAvatar | keyof RobotAvatar; label: string; options: readonly string[]; labels?: string; crop?: AvatarCrop };
type Category = { id: string; label: string; parts: Part[] };

const PHOTO_TYPES = "image/png,image/jpeg,image/webp";
const templateBase: PersonAvatar = {
  v: 1,
  kind: "person",
  face: "oval",
  skin: "s2",
  hair: "short",
  hairColor: "dark",
  eyes: "dots",
  brows: "arched",
  mouth: "smile",
  beard: "none",
  glasses: "none",
  head: "none",
  extra: "none",
  bg: "sky",
  shirt: "blue",
  headColor: "sapphire",
};
const templates: PersonAvatar[] = [
  { ...templateBase, beard: "stubble", glasses: "round" },
  {
    ...templateBase,
    hair: "curly",
    hairColor: "black",
    skin: "s5",
    eyes: "happy",
    mouth: "grin",
    head: "hijab",
    headColor: "plum",
    bg: "peach",
    shirt: "berry",
  },
  { ...templateBase, hair: "bob", hairColor: "red", skin: "s1", glasses: "square", bg: "mint", shirt: "teal" },
  {
    ...templateBase,
    hair: "buzz",
    hairColor: "black",
    skin: "s6",
    mouth: "soft",
    beard: "full",
    head: "cap",
    headColor: "jade",
    bg: "lilac",
    shirt: "navy",
  },
  {
    ...templateBase,
    hair: "long",
    hairColor: "blond",
    skin: "s1",
    eyes: "happy",
    mouth: "grin",
    extra: "earrings",
    bg: "rose",
    shirt: "purple",
  },
  { ...templateBase, hair: "none", hairColor: "white", skin: "s3", beard: "moustache", glasses: "round", bg: "sand", shirt: "red" },
];

// A legacy colour derived from the background and the same explicit swatch look identical.
const appearance = (config: AvatarConfig | null | undefined) =>
  config && canonicalAvatarConfig(config.kind === "person" ? { ...config, ...personClothes(config) } : config);

const partValue = (config: AvatarConfig, key: string): string => {
  if (config.kind === "person" && (key === "shirt" || key === "headColor")) return personClothes(config)[key];
  const record: Record<string, unknown> = config;
  return String(record[key] ?? "");
};

/** Render the same change in the tile that choosing it will make. */
function withPart(config: AvatarConfig, key: string, value: string): AvatarConfig {
  const uncover = key === "hair" && avatarHairCovered(config);
  if (!uncover && partValue(config, key) === value) return config;
  // Freeze legacy colours when the person starts choosing a background independently.
  const colours = key === "bg" && config.kind === "person" ? personClothes(config) : {};
  return AvatarConfigSchema.parse({ ...config, ...colours, ...(uncover ? { head: "none" } : {}), [key]: value });
}

function Drawing(props: { config: AvatarConfig; crop?: AvatarCrop; label?: string; title?: string }): JSX.Element {
  return (
    <span
      class="cloud-profile-picture__drawing"
      data-shape={props.config.kind === "robot" ? "square" : props.crop && props.crop !== "full" ? "detail" : "circle"}
      role="img"
      aria-label={props.label}
      title={props.title}
      aria-hidden={props.label ? undefined : "true"}
      innerHTML={renderAvatarSvg(props.config, props.crop)}
    />
  );
}

const personCategories = (t: Messages): Category[] => [
  { id: "hair", label: t.hair, parts: [{ key: "hair", label: t.hairstyle, options: PERSON_HAIRSTYLES }] },
  { id: "eyes", label: t.eyes, parts: [{ key: "eyes", label: t.eyes, options: PERSON_EYES, crop: "eyes" }] },
  { id: "mouth", label: t.mouth, parts: [{ key: "mouth", label: t.mouth, options: PERSON_MOUTHS, crop: "mouth" }] },
  { id: "beard", label: t.beard, parts: [{ key: "beard", label: t.beard, options: PERSON_BEARDS, crop: "beard" }] },
  { id: "glasses", label: t.glasses, parts: [{ key: "glasses", label: t.glasses, options: PERSON_GLASSES, crop: "glasses" }] },
  {
    id: "extra",
    label: t.extra,
    parts: [
      { key: "head", label: t.headwear, options: PERSON_HEADWEAR },
      { key: "extra", label: t.extra, options: PERSON_EXTRAS },
    ],
  },
  {
    id: "face",
    label: t.face,
    parts: [
      { key: "face", label: t.faceShape, options: PERSON_FACES },
      { key: "brows", label: t.eyebrows, options: PERSON_BROWS, crop: "eyes" },
    ],
  },
];
const robotCategories = (t: Messages): Category[] => [
  { id: "head", label: t.head, parts: [{ key: "head", label: t.head, options: ROBOT_HEADS, labels: "robotHead" }] },
  { id: "antenna", label: t.antenna, parts: [{ key: "antenna", label: t.antenna, options: ROBOT_ANTENNAS }] },
  { id: "eyes", label: t.eyes, parts: [{ key: "eyes", label: t.eyes, options: ROBOT_EYES, labels: "robotEyes" }] },
  { id: "mouth", label: t.mouth, parts: [{ key: "mouth", label: t.mouth, options: ROBOT_MOUTHS, labels: "robotMouth" }] },
  { id: "body", label: t.body, parts: [{ key: "body", label: t.body, options: ROBOT_BODIES }] },
];

function Builder(props: {
  subject: "person" | "service_account";
  draft: AvatarConfig;
  onChange: (config: AvatarConfig, label: string) => void;
  onRandom: () => void;
  t: Messages;
}): JSX.Element {
  const person = props.subject === "person";
  const categories = createMemo(() => (person ? personCategories(props.t) : robotCategories(props.t)));
  const [category, setCategory] = createSignal(person ? (avatarHairCovered(props.draft) ? "extra" : "hair") : "head");
  const active = () => categories().find((item) => item.id === category());
  const selectedTemplate = createMemo(() => {
    const current = appearance(props.draft);
    return String(templates.findIndex((template) => appearance(template) === current));
  });
  const label = (part: Part, id: string) => props.t.option({ part: part.labels ?? part.key, id });
  const value = (key: string) => partValue(props.draft, key);
  const caption = () => {
    if (category() === "hair" && avatarHairCovered(props.draft)) return props.t.option({ part: "head", id: value("head") });
    return active()
      ?.parts.filter((part) => part.key !== "extra" || value("extra") !== "none")
      .map((part) => label(part, value(part.key)))
      .join(" · ");
  };
  const partsId = createUniqueId();
  const tiles = (part: Part) => (
    <div class="k2-ui cloud-profile-picture__options" role="radiogroup" aria-label={part.label}>
      <For each={part.options}>
        {(id) => (
          <TileButton
            type="radio"
            name={partsId + part.key}
            value={id}
            label={label(part, id)}
            labelHidden
            checked={!(part.key === "hair" && avatarHairCovered(props.draft)) && value(part.key) === id}
            visual={<Drawing config={withPart(props.draft, part.key, id)} crop={part.crop} title={label(part, id)} />}
            onChange={() => props.onChange(withPart(props.draft, part.key, id), label(part, id))}
          />
        )}
      </For>
    </div>
  );
  const palette = (key: string, title: string, swatches: typeof avatarSwatches.skin) => (
    <ColorChoices
      label={title}
      value={value(key)}
      options={swatches.map(({ id, color }) => ({ value: id, color, label: props.t.option({ part: key, id }) }))}
      onValueChange={(id) => props.onChange(withPart(props.draft, key, id), props.t.option({ part: key, id }))}
    />
  );
  return (
    <div class="cloud-profile-picture__builder">
      <div class="cloud-profile-picture__preview">
        <span class="cloud-profile-picture__big">
          <Drawing config={props.draft} label={props.t.preview} />
        </span>
        <div class="cloud-profile-picture__tools">
          <div class="cloud-profile-picture__caption">
            <span>{active()?.label}</span> {caption()}
          </div>
          <Button type="button" variant="secondary" size="md" onClick={props.onRandom} aria-label={props.t.random} title={props.t.random}>
            <i class="ti ti-dice" aria-hidden="true" />
            <span>{props.t.random}</span>
          </Button>
        </div>
      </div>
      <div class="cloud-profile-picture__parts">
        <Show when={person}>
          <div class="cloud-profile-picture__templates">
            <div>
              <strong>{props.t.templates}</strong>
              <small>{props.t.customize}</small>
            </div>
            <div class="k2-ui cloud-profile-picture__options" role="radiogroup" aria-label={props.t.templates}>
              <For each={templates}>
                {(template, index) => (
                  <TileButton
                    type="radio"
                    name={partsId + "template"}
                    value={String(index())}
                    label={props.t.template({ number: index() + 1 })}
                    labelHidden
                    visual={<Drawing config={template} title={props.t.template({ number: index() + 1 })} />}
                    checked={selectedTemplate() === String(index())}
                    onChange={() => props.onChange(template, props.t.template({ number: index() + 1 }))}
                  />
                )}
              </For>
            </div>
          </div>
        </Show>
        <Tabs
          ariaLabel={props.t.parts}
          value={category()}
          onValueChange={setCategory}
          options={categories().map((item) => ({
            value: item.id,
            label: item.label,
            panel: (
              <Show when={category() === item.id}>
                <div class="cloud-profile-picture__panel">
                  <For each={item.parts}>
                    {(part) => (
                      <div class="cloud-profile-picture__choices">
                        <Show when={item.parts.length > 1}>
                          <span>{part.label}</span>
                        </Show>
                        {tiles(part)}
                      </div>
                    )}
                  </For>
                </div>
              </Show>
            ),
          }))}
        />
        <div class="cloud-profile-picture__colours">
          <Show when={person} fallback={palette("color", props.t.casing, avatarSwatches.robotColor)}>
            <Show when={value("head") !== "none"}>
              {palette("headColor", props.t.option({ part: "head", id: value("head") }), avatarSwatches.headColor)}
            </Show>
            {palette("hairColor", props.t.hairColor, avatarSwatches.hairColor)}
            {palette("skin", props.t.skin, avatarSwatches.skin)}
            {palette("shirt", props.t.shirt, avatarSwatches.shirt)}
          </Show>
          {palette("bg", props.t.background, person ? avatarSwatches.personBg : avatarSwatches.bg)}
        </div>
      </div>
    </div>
  );
}

/**
 * The choice of a picture without a window of its own: its content, and what the buttons around it do. A dialog that has a
 * task of its own shows it as one of its steps, so no second window opens above the first. `close` gets the new state
 * when something changed on the server.
 */
export const createProfilePicture = (
  props: Omit<ProfilePictureDialogOptions, "signal"> & {
    close: (state?: ProfilePictureState) => void;
    ask: (question: PictureQuestion) => Promise<boolean | undefined>;
  },
) => {
  const locale = useLocale();
  const t = createMemo(() => profilePictureMessages.resolve([locale()]).t);
  // The dialog opens on demand. A confirmed deletion replaces the initial picture even when the user cancels.
  const [changedOnServer, setChangedOnServer] = createSignal<ProfilePictureState>();
  const state = query.create({
    source: () => props.subject,
    enabled: () => !changedOnServer(),
    load: () => props.load(),
  });
  const loaded = () => changedOnServer() ?? state.data();
  const [way, setWay] = createSignal<Way | null>(null);
  const [openWay, setOpenWay] = createSignal<Way>("built");
  const [draft, setDraft] = createSignal<AvatarConfig | null>(null);
  const [base, setBase] = createSignal<AvatarConfig | null>(null);
  const [history, setHistory] = createSignal<AvatarConfig[]>([]);
  const [photoSource, setPhotoSource] = createSignal<File | null>(null);
  const [crop, setCrop] = createSignal<ImageCropState | null>(null);
  const [photoError, setPhotoError] = createSignal<string | null>(null);
  const [saving, setSaving] = createSignal(false);
  const [deleting, setDeleting] = createSignal(false);
  const [saveError, setSaveError] = createSignal(false);
  const square = props.subject === "service_account";

  // The first load decides where the dialog opens: a person without a built avatar starts on a random first draft.
  createEffect(
    on(loaded, (current) => {
      if (!current || draft()) return;
      const first = current.built ?? (props.subject === "person" ? startPersonAvatar() : randomRobotAvatar());
      setDraft(first);
      setBase(first);
      const opening: Way = current.kind === "initials" && !current.built ? "built" : current.kind;
      setOpenWay(opening);
      setWay(opening);
    }),
  );
  const ready = () => Boolean(loaded()) && draft() !== null;

  const current = () => way() ?? openWay();
  const photoReachable = () => current() !== "photo" || Boolean(loaded()?.hasPhoto) || photoSource() !== null;
  const same = (a: AvatarConfig | null | undefined, b: AvatarConfig | null | undefined) => appearance(a) === appearance(b);
  // Changed by the person in this dialog: closing asks first, and the footer says it is not saved yet.
  const touched = () => photoSource() !== null || (current() !== openWay() && photoReachable()) || !same(draft(), base());
  // Different from what is stored: only then does Save send anything. A first draft of a new avatar counts.
  const differsFromStored = () => {
    const stored = loaded();
    if (!stored) return false;
    if (current() === "photo" && photoSource()) return true;
    if (current() === "built") return stored.kind !== "built" || !same(draft(), stored.built);
    return current() !== stored.kind && photoReachable();
  };
  const busy = () => saving() || deleting();
  const canSave = () =>
    ready() &&
    !busy() &&
    // A new photo needs its crop; without a stored photo there is nothing else to show.
    (current() !== "photo" || (photoSource() ? crop() !== null : Boolean(loaded()?.hasPhoto)));

  const requestClose = async () => {
    if (busy()) return;
    if (touched()) {
      const discard = await props.ask({
        title: t().discardTitle,
        description: t().discardBody,
        confirm: t().discardConfirm,
        cancel: t().discardCancel,
        danger: true,
      });
      if (!discard || busy()) return;
    }
    props.close(changedOnServer());
  };

  const change = (next: AvatarConfig, label: string) => {
    const before = draft();
    if (!before || same(before, next)) return;
    setHistory((list) => [...list, before]);
    setDraft(next);
    setSaveError(false);
    announce(t().chosen({ name: label }));
  };
  const randomize = () => {
    const before = draft();
    if (!before) return;
    setHistory((list) => [...list, before]);
    setDraft(before.kind === "person" ? randomizePersonAvatar(before) : randomRobotAvatar());
    setSaveError(false);
    announce(t().randomized);
  };
  const undo = () => {
    const list = history();
    const previous = list.at(-1);
    if (!previous) return;
    setHistory(list.slice(0, -1));
    setDraft(previous);
    setSaveError(false);
    announce(t().undone);
  };
  const reset = () => {
    const before = draft();
    const original = base();
    if (!before || !original) return;
    setHistory((list) => [...list, before]);
    setDraft(original);
    setSaveError(false);
    announce(t().resetDone);
  };

  const choosePhoto = async (files: File[]) => {
    const file = files[0];
    if (!file) return;
    setPhotoError(null);
    setSaveError(false);
    try {
      validateAvatarSourceFile(file);
      setPhotoSource(file);
      setCrop(null);
    } catch (error) {
      setPhotoError(uploadErrorMessage(error));
    }
  };

  const uploadErrorMessage = (error: unknown) => {
    if (!(error instanceof AvatarUploadError)) return t().photoProcessFailed;
    if (error.code === "type_invalid") return t().photoTypeInvalid;
    if (error.code === "too_large") return t().photoTooLarge;
    if (error.code === "empty") return t().photoEmpty;
    if (error.code === "unsupported") return t().photoUnsupported;
    return t().photoProcessFailed;
  };

  const save = async () => {
    if (!loaded() || !canSave()) return;
    if (!differsFromStored()) {
      props.close(changedOnServer());
      return;
    }
    setSaving(true);
    setSaveError(false);
    try {
      const target = current();
      const file = photoSource();
      const area = crop();
      const built = draft();
      // A new photo is saved only with its crop; it never falls back to showing the stored one.
      if (target === "photo" && file && !area) return;
      const next =
        target === "photo" && file && area
          ? await props.save({ dataUrl: await createAvatarDataUrlFromFile(file, area) })
          : target === "built" && built
            ? await props.save({ built })
            : await props.save({ use: target });
      props.close(next);
    } catch (error) {
      if (error instanceof AvatarUploadError) setPhotoError(uploadErrorMessage(error));
      setSaveError(true);
    } finally {
      setSaving(false);
    }
  };

  const deletePhoto = async () => {
    if (busy()) return;
    const confirmed = await props.ask({
      title: t().photoDelete,
      description: t().deleteQuestion,
      confirm: t().photoDelete,
      cancel: t().cancel,
      danger: true,
    });
    if (!confirmed || busy()) return;
    setDeleting(true);
    setSaveError(false);
    setPhotoError(null);
    try {
      const next = await props.deletePhoto();
      setChangedOnServer(next);
      setPhotoSource(null);
      setCrop(null);
      if (openWay() === "photo") setOpenWay(next.kind);
      announce(t().photoDeleted);
    } catch {
      setPhotoError(t().photoDeleteFailed);
    } finally {
      setDeleting(false);
    }
  };

  const ways: Way[] = props.subject === "person" ? ["built", "photo", "initials"] : ["built", "photo"];
  const wayId = createUniqueId();

  const photoPane = () => (
    <div class="cloud-profile-picture__pane">
      <Show
        when={photoSource() || loaded()?.photo}
        fallback={
          <FileDropzone
            accept={PHOTO_TYPES}
            multiple={false}
            choose={() => chooseFiles({ accept: PHOTO_TYPES })}
            error={photoError}
            icon="ti ti-photo-plus"
            title={t().photoDrop}
            subtitle={t().photoFormats}
            hint={t().photoChoose}
            onDrop={choosePhoto}
          />
        }
      >
        <div class="cloud-profile-picture__builder">
          <div class="cloud-profile-picture__preview">
            <Show
              when={photoSource()}
              fallback={
                <img
                  class="cloud-profile-picture__big"
                  data-shape={square ? "square" : "circle"}
                  src={loaded()?.photo ?? ""}
                  alt={t().preview}
                />
              }
            >
              {(file) => (
                <div class="cloud-profile-picture__cropper">
                  <ImageCropper
                    source={file()}
                    aspect={{ width: 1, height: 1 }}
                    previewShape={square ? "rect" : "circle"}
                    onValueChange={setCrop}
                  />
                </div>
              )}
            </Show>
          </div>
          <div class="cloud-profile-picture__parts">
            <strong>{photoSource() ? t().crop : t().photo}</strong>
            <p>{photoSource() ? t().photoNew : loaded()?.kind === "photo" ? t().photoActive : t().photoHidden}</p>
            <Show when={photoError()}>
              <p role="alert">{photoError()}</p>
            </Show>
            <div class="cloud-profile-picture__row">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() =>
                  void chooseFiles({ accept: PHOTO_TYPES })
                    .then(choosePhoto)
                    .catch(() => setPhotoError(t().photoProcessFailed))
                }
              >
                <i class="ti ti-upload" aria-hidden="true" />
                {t().photoOther}
              </Button>
              <Show
                when={photoSource()}
                fallback={
                  <Button
                    type="button"
                    variant="danger"
                    size="sm"
                    onClick={deletePhoto}
                    loading={deleting()}
                    loadingLabel={t().photoDelete}
                  >
                    <i class="ti ti-trash" aria-hidden="true" />
                    {t().photoDelete}
                  </Button>
                }
              >
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setPhotoSource(null);
                    setCrop(null);
                    setPhotoError(null);
                    setSaveError(false);
                  }}
                >
                  {t().discardPhoto}
                </Button>
              </Show>
            </div>
          </div>
        </div>
      </Show>
    </div>
  );

  // While a save or a deletion runs, the choices hold still, so the saved picture is the one on screen.
  const content = (): JSX.Element => (
    <div class="cloud-profile-picture" inert={busy() ? true : undefined} aria-busy={busy() ? "true" : undefined}>
      <Switch>
        <Match when={state.error()}>
          <div class="cloud-profile-picture__pane" role="alert">
            <p>{t().loadFailed}</p>
            <Button type="button" variant="secondary" size="sm" onClick={() => void state.refresh()}>
              {t().retry}
            </Button>
          </div>
        </Match>
        <Match when={!ready()}>
          <div class="cloud-profile-picture__pane" role="status" aria-label={t().loading}>
            <span class="cloud-profile-picture__placeholder" />
          </div>
        </Match>
        <Match when={ready()}>
          <div class="k2-ui cloud-profile-picture__ways" role="radiogroup" aria-label={t().ways}>
            <For each={ways}>
              {(kind) => (
                <TileButton
                  type="radio"
                  name={wayId}
                  value={kind}
                  label={
                    kind === "photo" ? t().photo : kind === "built" ? (props.subject === "person" ? t().avatar : t().robot) : t().initials
                  }
                  description={loaded()?.kind === kind ? t().active : undefined}
                  icon={kind === "photo" ? "photo" : kind === "initials" ? "abc" : square ? "robot" : "user-circle"}
                  checked={current() === kind}
                  onChange={(next) => {
                    setWay(next);
                    setSaveError(false);
                  }}
                />
              )}
            </For>
          </div>
          {/* Every kind stays mounted, so a crop or a draft survives a look at another kind. */}
          <div class="cloud-profile-picture__body">
            <div hidden={current() !== "photo"}>{photoPane()}</div>
            <div hidden={current() !== "built"}>
              <Show when={draft()}>
                {(config) => <Builder subject={props.subject} draft={config()} onChange={change} onRandom={randomize} t={t()} />}
              </Show>
            </div>
            <div hidden={current() !== "initials"}>
              <div class="cloud-profile-picture__pane">
                <div class="cloud-profile-picture__builder">
                  <div class="cloud-profile-picture__preview">
                    <span class="cloud-profile-picture__big">
                      <Avatar name={props.name} style={{ width: "100%", height: "100%", "font-size": "0.38em" }} />
                    </span>
                  </div>
                  <div class="cloud-profile-picture__parts">
                    <strong>{t().yourInitials}</strong>
                    <p>{t().initialsInfo}</p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </Match>
      </Switch>
    </div>
  );
  /** Takes the last choices of a built picture back. Belongs near the picture or its buttons. */
  const historyButtons = (): JSX.Element => (
    <div class="cloud-profile-picture__history">
      <Show when={current() === "built" && ready()}>
        <IconButton type="button" size="sm" label={t().undo} onClick={undo} disabled={busy() || !history().length}>
          <i class="ti ti-arrow-back-up" aria-hidden="true" />
        </IconButton>
        <IconButton type="button" size="sm" label={t().reset} onClick={reset} disabled={busy() || same(draft(), base())}>
          <i class="ti ti-restore" aria-hidden="true" />
        </IconButton>
      </Show>
    </div>
  );
  return {
    words: t,
    content,
    historyButtons,
    busy,
    saving,
    saveFailed: saveError,
    canSave,
    touched,
    save,
    /** Goes back without the choice, after a question when the person chose something. */
    leave: requestClose,
  };
};

function ProfilePictureDialog(
  props: ProfilePictureDialogOptions & {
    close: (state?: ProfilePictureState) => void;
    setDismissHandler: (handler: () => void | Promise<void>) => void;
  },
): JSX.Element {
  const picture = createProfilePicture({
    ...props,
    ask: (question) =>
      prompts.confirm(question.description, {
        title: question.title,
        variant: "danger",
        confirmText: question.confirm,
        cancelText: question.cancel,
      }),
  });
  const t = picture.words;
  props.setDismissHandler(picture.leave);
  return (
    <PanelDialog>
      <PanelDialog.Header title={t().title} close={picture.leave} />
      <PanelDialog.Body>{picture.content()}</PanelDialog.Body>
      <PanelDialog.Footer>
        {picture.historyButtons()}
        <div
          class="cloud-profile-picture__status"
          role={picture.saveFailed() ? "alert" : "status"}
          data-error={picture.saveFailed() ? "true" : undefined}
        >
          <Show
            when={picture.saveFailed()}
            fallback={picture.touched() ? t().unsaved : props.subject === "person" ? t().visiblePerson : t().visibleServiceAccount}
          >
            <i class="ti ti-alert-circle" aria-hidden="true" />
            <span>{t().saveFailed}</span>
            <button type="button" class="cloud-profile-picture__retry" onClick={() => void picture.save()}>
              {t().retry}
            </button>
          </Show>
        </div>
        <div class="cloud-profile-picture__actions">
          <Button type="button" variant="ghost" size="md" onClick={picture.leave} disabled={picture.busy()}>
            {t().cancel}
          </Button>
          <Button
            type="button"
            variant="primary"
            size="md"
            class="cloud-profile-picture__save"
            onClick={() => void picture.save()}
            disabled={!picture.canSave()}
            loading={picture.saving()}
            loadingLabel={t().saving}
          >
            <i class="ti ti-check" aria-hidden="true" />
            {t().save}
          </Button>
        </div>
      </PanelDialog.Footer>
    </PanelDialog>
  );
}

/**
 * Opens "Change profile picture": a person picks a photo, a built avatar, or initials; a service account has a photo or its
 * robot. Resolves with the new state when something changed on the server, or `undefined` when nothing did.
 */
export const openProfilePictureDialog = (options: ProfilePictureDialogOptions): Promise<ProfilePictureState | undefined> => {
  // The account can leave the screen while the caller still loads this dialog.
  if (options.signal?.aborted) return Promise.resolve(undefined);
  return dialogCore.open<ProfilePictureState | undefined>(
    (close, context) => {
      options.signal?.addEventListener("abort", () => close(undefined), { once: true });
      return <ProfilePictureDialog {...options} close={close} setDismissHandler={context.setDismissHandler} />;
    },
    { ...panelDialogWorkspaceOptions, panelClassName: `${panelDialogWorkspacePanelClass} cloud-profile-picture-dialog`, history: true },
  );
};
