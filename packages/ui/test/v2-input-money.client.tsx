import { hydrate } from "solid-js/web";
import { InputMoneyFixture } from "./v2-input-money.fixture";

declare global {
  interface Window {
    __moneyValue?: (value: string) => void;
    __moneyDisabled?: (disabled: boolean) => void;
    __moneyCommits?: string[];
    __plainCommit?: string;
    __moneySubmits?: number;
    __moneySent?: Record<string, FormDataEntryValue>;
  }
}
const root = document.getElementById("root");
if (!root) throw new Error("Missing fixture root");
hydrate(() => <InputMoneyFixture locale={document.documentElement.lang} initialValue={root.dataset.moneyInitial} />, root);
