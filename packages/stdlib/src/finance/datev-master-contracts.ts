import { z } from "zod";
import { datevText, datevTimestamp } from "./datev-contracts";
import { datevHeaderFields } from "./datev-csv";

/** Category and version are selected by the namespace, not supplied as caller data. */
export const DatevParsedHeaderSchema = z
  .object({
    ...datevHeaderFields,
    label: datevText(30).optional(),
  })
  .strict();

export const DatevMasterDataHeaderSchema = DatevParsedHeaderSchema.extend({
  createdAt: datevTimestamp,
  label: datevText(30)
    .regex(/^[\p{L}\p{N}_.\-/ ]*$/u)
    .optional(),
});

// Field numbers, lengths and recipient types follow the official category 16/5 table:
// https://developer.datev.de/de/file-formats/details/datev-format/format-description/debitorskreditors
export const DatevMasterDataReadRowSchema = z
  .object({
    account: z.string().regex(/^[1-9]\d{4,8}$/),
    accountType: z.enum(["debtor", "creditor"]),
    companyName: datevText(50).optional(),
    lastName: datevText(30).optional(),
    firstName: datevText(30).optional(),
    unspecifiedName: datevText(50).optional(),
    /** Omission uses DATEV's company default; no name is inferred or copied. */
    recipientType: z.enum(["0", "1", "2"]).optional(),
    shortName: datevText(15).optional(),
    euCountry: z
      .string()
      .regex(/^[A-Z]{2}$/)
      .optional(),
    vatId: datevText(13).optional(),
    street: datevText(36).optional(),
    postalCode: datevText(10).optional(),
    city: datevText(30).optional(),
    country: z
      .string()
      .regex(/^[A-Z]{2}$/)
      .optional(),
    email: datevText(60).optional(),
    iban: datevText(34).optional(),
    customerNumber: datevText(15).optional(),
    taxNumber: datevText(20).optional(),
    diverseAccount: z.boolean().optional(),
  })
  .strict()
  .superRefine((row, ctx) => {
    if (!(row.accountType === "debtor" ? /^[1-6]/ : /^[7-9]/).test(row.account))
      ctx.addIssue({ code: "custom", path: ["account"], message: "Debtor accounts start with 1–6; creditor accounts start with 7–9." });
  });

export const DatevMasterDataRowSchema = DatevMasterDataReadRowSchema.superRefine((row, ctx) => {
  // DATEV stores mismatching names. Preserve them on read; prevent new mismatches on write.
  for (const [key, type] of [
    ["companyName", "2"],
    ["lastName", "1"],
    ["firstName", "1"],
    ["unspecifiedName", "0"],
  ] as const) {
    if (row[key] && (row.recipientType ?? "2") !== type)
      ctx.addIssue({ code: "custom", path: [key], message: "The name must match the recipient type." });
  }
});

// Category 20/3. The portal's English-language expression and description disagree;
// this API supports the unambiguous German language ID required by the consumer.
// https://developer.datev.de/de/file-formats/details/datev-format/format-description/gl-account-description
export const DatevAccountLabelSchema = z
  .object({
    account: z.string().regex(/^(?!0+$)\d{1,9}$/),
    label: datevText(40),
    languageId: z.literal("de-DE"),
    longLabel: datevText(300).optional(),
  })
  .strict();

export function masterAccountIssue(row: DatevMasterDataRow, header: DatevParsedHeader): string | undefined {
  if (row.account.length !== header.accountLength + 1) return "Person accounts must have exactly accountLength + 1 digits.";
}

export function labelAccountIssue(row: DatevAccountLabel, header: DatevParsedHeader): string | undefined {
  if (row.account.length > header.accountLength + 1) return "Account exceeds the configured account length plus one person-account digit.";
}

export const DatevMasterDataBatchSchema = z
  .object({
    header: DatevMasterDataHeaderSchema,
    rows: z.array(DatevMasterDataRowSchema).min(1),
  })
  .strict()
  .superRefine((input, ctx) => {
    input.rows.forEach((row, index) => {
      const message = masterAccountIssue(row, input.header);
      if (message) ctx.addIssue({ code: "custom", path: ["rows", index, "account"], message });
    });
  });

export const DatevAccountLabelsBatchSchema = z
  .object({
    header: DatevMasterDataHeaderSchema,
    rows: z.array(DatevAccountLabelSchema).min(1),
  })
  .strict()
  .superRefine((input, ctx) => {
    input.rows.forEach((row, index) => {
      const message = labelAccountIssue(row, input.header);
      if (message) ctx.addIssue({ code: "custom", path: ["rows", index, "account"], message });
    });
  });

export type DatevMasterDataHeader = z.infer<typeof DatevMasterDataHeaderSchema>;
export type DatevParsedHeader = z.infer<typeof DatevParsedHeaderSchema>;
export type DatevMasterDataRow = z.infer<typeof DatevMasterDataRowSchema>;
export type DatevMasterDataBatch = z.infer<typeof DatevMasterDataBatchSchema>;
export type DatevAccountLabel = z.infer<typeof DatevAccountLabelSchema>;
export type DatevAccountLabelsBatch = z.infer<typeof DatevAccountLabelsBatchSchema>;
