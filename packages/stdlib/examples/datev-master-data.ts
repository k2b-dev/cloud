import { type DatevAccountLabelsBatch, type DatevMasterDataBatch, type DatevMasterDataHeader, datev } from "../src/finance";
import { unwrap } from "../src/result";

const header: DatevMasterDataHeader = {
  consultantNumber: "29098",
  clientNumber: "55003",
  fiscalYearStart: "2026-01-01",
  accountLength: 4,
  createdAt: "2026-11-29T12:34:56.789Z", // Persist the caller's timestamp for repeatable exports.
  chartOfAccounts: "04",
};

export const datevMasterDataExample: DatevMasterDataBatch = {
  header,
  rows: [
    {
      account: "10001",
      accountType: "debtor",
      recipientType: "2",
      companyName: "Example GmbH",
      shortName: "Example",
      street: "Beispielstraße 1",
      postalCode: "01234",
      city: "Dresden",
      country: "DE",
      euCountry: "DE",
      vatId: "123456789",
      email: "info@example.com",
      customerNumber: "K-1",
      diverseAccount: false,
    },
    { account: "70001", accountType: "creditor", recipientType: "1", lastName: "Example", firstName: "Anna" },
  ],
};

export const datevAccountLabelsExample: DatevAccountLabelsBatch = {
  header,
  rows: [{ account: "4400", label: "Office supplies", languageId: "de-DE", longLabel: "Office supplies and equipment" }],
};

/** Pure JS in browsers and servers. Applications decide how to display issues or persist bytes. */
export function datevMasterDataRoundTrip() {
  const checked = unwrap(datev.masterData.validate(datevMasterDataExample));
  const masterFile = unwrap(datev.masterData.serialize(checked));
  const labelsFile = unwrap(datev.accountLabels.serialize(datevAccountLabelsExample));
  return {
    masterFile,
    labelsFile,
    masterData: datev.masterData.parse(masterFile.bytes),
    accountLabels: datev.accountLabels.parse(labelsFile.bytes),
  };
}
