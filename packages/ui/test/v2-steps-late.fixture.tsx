import { type Step, Steps } from "../src/v2/components";
import { Band, Pane, Workspace } from "../src/v2/layout";

export const StepsLateFixture = (props: { late?: boolean }) => {
  const reason = "14 days overdue; waiting for the customer's approval";
  const due: Step = props.late === false ? { label: "Due", state: "done", meta: reason } : { label: "Due", state: "late", reason };
  return (
    <Workspace>
      <Pane label="Invoice">
        <Band>
          <Steps
            label="Invoice progress"
            items={[
              { label: "Received", state: "done", meta: "1 November" },
              { label: "Checked", state: "now", meta: "Ada Renz" },
              due,
              { label: "Paid", state: "next" },
            ]}
          />
        </Band>
      </Pane>
    </Workspace>
  );
};
