import { useControlMessages } from "./control-messages";
import type { DataColor } from "./palette";

/** The colour names of the data palette in the inherited locale ("Smaragd", "Emerald"), for a picker, a select or a swatch. */
export const useDataColorNames = (): ((name: DataColor) => string) => {
  const t = useControlMessages();
  return (name) => t().dataColor({ color: name });
};
