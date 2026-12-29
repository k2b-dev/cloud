import { Field, Icon, Input } from "@k2b/ui/v2";

const NAME_MAX = 120;
/** A name that is missing, or longer than the server takes. Nothing of a pasted one is cut. */
export const nameProblem = (name: string, words: { nameRequired: string; nameTooLong: (params: { max: number }) => string }) => {
  const { length } = name.trim();
  return length > NAME_MAX ? words.nameTooLong({ max: NAME_MAX }) : length === 0 ? words.nameRequired : undefined;
};

/** The robot of an account with its pencil, beside the name. */
export function AccountFace(props: {
  image: string | undefined;
  name: string;
  words: { name: string; namePlaceholder: string; changeRobot: string };
  error?: string;
  disabled?: boolean;
  onName: (name: string) => void;
  onRobot: () => void;
  input?: (input: HTMLInputElement | HTMLTextAreaElement) => void;
}) {
  return (
    <div class="cloud-account-face" data-port>
      <div class="cloud-account-face__robot">
        <img src={props.image} alt="" />
        <button
          type="button"
          class="cloud-account-face__edit"
          aria-label={props.words.changeRobot}
          disabled={props.disabled}
          onClick={() => props.onRobot()}
        >
          <Icon name="pencil" />
        </button>
      </div>
      <Field label={props.words.name} name="service-account-name" error={props.error} required>
        <Input
          value={props.name}
          autocomplete="off"
          placeholder={props.words.namePlaceholder}
          disabled={props.disabled}
          onInput={(value) => props.onName(value)}
          ref={(input) => props.input?.(input)}
        />
      </Field>
    </div>
  );
}

/** The robot alone, in the middle, above the key that is ready. */
export const AccountPortrait = (props: { image: string | undefined }) => (
  <div class="cloud-account-portrait" data-port>
    <img src={props.image} alt="" />
  </div>
);
