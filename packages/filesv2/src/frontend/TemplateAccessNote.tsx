import { Text } from "@k2b/ui/v2";

/** The note under a template's access list, in the shared v2 access dialog: what a grant alone does not give. */
export const TemplateAccessNote = (props: { text: string }) => <Text muted>{props.text}</Text>;
