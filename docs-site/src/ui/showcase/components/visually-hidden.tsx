import { Icon, Text, VisuallyHidden } from "@k2b/ui/v2";
import { showcase } from "../showcase";

export default showcase(VisuallyHidden, {
  lead: "Words that only a screen reader reads.",
  start: { hidden: "open receipts" },
  options: [{ name: "hidden", label: "Hidden words" }],
  variants: {
    "After a number": {},
    Overdue: { hidden: "overdue receipts" },
  },
  height: 200,
  example: (p) => (
    <Text>
      <Icon name="receipt" /> 12 <VisuallyHidden>{p.hidden}</VisuallyHidden>
    </Text>
  ),
});
