import { z } from "zod";

const AccountIdSchema = z.uuid();

/** The account id from the page path, or null when it is not a UUID, so the page answers 404 without a database query. */
export const accountIdFromPath = (value: string | undefined): string | null => {
  const parsed = AccountIdSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
};
