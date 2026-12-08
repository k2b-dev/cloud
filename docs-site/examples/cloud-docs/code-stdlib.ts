/** The calculation from Code SDK's standard-library example; @sdk is installation-generated. */
import { money } from "@k2b/stdlib";
import { einvoice } from "@k2b/stdlib/finance";

export const invoicePreview = () => ({
  tax: money.taxFromNet(money.fromMinor(10000, "EUR"), { percent: "19", rounding: "half-up" }),
  invoice: einvoice.calculate([{ id: "1", name: "Service", quantity: "1", unitCode: "C62", unitPrice: "100.00", taxRate: "19" }]),
});
