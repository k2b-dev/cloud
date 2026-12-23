// Recipe: a form beside a list. Creating stands as the Nav's "+" ("New appointment"), which opened the form, and floats on
// the phone while the list is the page. The open form's main action is the page's one primary, in the pane's `foot`:
// at the form's end beside the list, fixed at the bottom of the phone's window, where the form is the page with one
// way back and the floating "New appointment" gives way to it.
import {
  Band,
  Bar,
  Button,
  Check,
  Choice,
  DateInput,
  Field,
  Input,
  List,
  Nav,
  Pane,
  Row,
  Select,
  StatusRow,
  Text,
  Workspace,
} from "@k2b/ui/v2";

type Appointment = { id: string; customer: string; work: string; day: string };

const appointments: Appointment[] = [
  { id: "t1", customer: "Aaltonen Joinery", work: "Collect circular saw", day: "Thu 26 Nov" },
  { id: "t2", customer: "Dr Lindner's practice", work: "Test backup power", day: "Mon 30 Nov" },
  { id: "t3", customer: "Meadowvale Utilities", work: "Install pump P3", day: "Thu 3 Dec" },
];
const customers = ["Oswald family", "Dr Lindner's practice", "Meadowvale Utilities", "Aaltonen Joinery"];

type Values = { customer: string; day: string; time: string; length: string; fitter: string; note: string };
type Errors = Partial<Record<keyof Values, string>>;

const draft: Values = {
  customer: "Oswald family",
  day: "2026-11-27",
  time: "09:30",
  length: "2 hours",
  fitter: "Jonas Wehrle",
  note: "",
};

type Props = { values?: Values; errors?: Errors; saving?: boolean };

export default function NewAppointment(props: Props) {
  const values = props.values ?? draft;
  const errors = props.errors ?? {};
  return (
    <Workspace
      detail
      // no head: it only named the place (the Nav's current entry does) and held the main action, now the Nav's "+"
      sidebar={
        <Nav
          title="Workshop"
          icon="hammer"
          primary={{ label: "New appointment", icon: "plus", href: "#new" }}
          groups={[
            {
              items: [
                { label: "Appointments", icon: "calendar", current: true, count: 3 },
                { label: "Customers", icon: "users" },
              ],
            },
          ]}
        />
      }
      primary={{ label: "New appointment", icon: "plus", href: "#new" }}
    >
      <Pane.Split>
        <Pane label="Appointments" width={{ min: 320, default: 400 }} status={<StatusRow lead="3 this week" />}>
          <List label="Appointments">
            {appointments.map((appointment) => (
              <Row icon="calendar" lines={[appointment.customer, appointment.work]} time={appointment.day} href={`#${appointment.id}`} />
            ))}
          </List>
        </Pane>
        {/* The form beside the list keeps the list in view while it is filled in; a form over the page is a `Dialog`. */}
        <Pane
          detail
          label="New appointment"
          back={{ label: "Appointments", href: "#appointments" }}
          footFixed
          foot={
            <>
              <Button href="#appointments">Cancel</Button>
              <Button variant="primary" type="submit" icon="check" busy={props.saving}>
                Create appointment
              </Button>
            </>
          }
          head={
            <Bar
              start={<Text type="lead">New appointment</Text>}
              end={<Button variant="ghost" icon="x" label="Close" href="#appointments" closes />}
            />
          }
        >
          <Band>
            <Field name="customer" label="Customer" required error={errors.customer}>
              <Select options={customers} value={values.customer || undefined} placeholder="Choose a customer" />
            </Field>
            <Field.Row>
              <Field name="day" label="Day" required hint="DD/MM/YYYY" error={errors.day}>
                <DateInput value={values.day} placeholder="27/11/2026" />
              </Field>
              <Field name="time" label="Start" optional="24-hour" error={errors.time}>
                <Input value={values.time} placeholder="09:00" />
              </Field>
            </Field.Row>
            <Field name="length" label="Duration">
              <Select options={["1 hour", "2 hours", "Half a day", "Full day"]} value={values.length} />
            </Field>
            <Field name="fitter" label="Technician">
              <Choice name="fitter" options={["Jonas Wehrle", "Mira Kaya", "Who is free"]} value={values.fitter} />
            </Field>
            <Field name="note" label="Note" optional="optional">
              <Input multiline value={values.note} placeholder="What the technician needs to know on site" />
            </Field>
          </Band>
          <Band>
            <Check name="remind-mail" label="Remind the customer by email the day before" checked />
            {/* a choice that cannot be taken now is dimmed, and its words say why */}
            <Check name="remind-sms" label="Remind by text message (no mobile number on file)" disabled />
          </Band>
        </Pane>
      </Pane.Split>
    </Workspace>
  );
}

// The states that Fibel's Example offers beside the default; the recipe test renders each one as well.
export const states = {
  // sent without a customer and with a closed day: each error stands at its field
  errors: () => (
    <NewAppointment
      values={{ ...draft, customer: "", day: "2026-11-28" }}
      errors={{ customer: "Required.", day: "The workshop is closed on Saturdays." }}
    />
  ),
  saving: () => <NewAppointment saving />,
};
