import { generateHydrationScript, renderToString } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { checkPeriodMessages } from "../src/v2/period-messages";
import { PeriodPicker, type PeriodPickerProps } from "../src/v2/period-picker";
import { PeriodForm } from "./v2-period.fixture";

export const render = (locale: string) => ({
  messages: checkPeriodMessages(),
  html: renderToString(() => <PeriodForm locale={locale} />),
  script: generateHydrationScript(),
});

export const renderPicker = (props: PeriodPickerProps) =>
  renderToString(() => (
    <LocaleProvider locale="de-DE">
      <PeriodPicker {...props} />
    </LocaleProvider>
  ));
