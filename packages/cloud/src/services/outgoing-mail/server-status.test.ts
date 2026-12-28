import { expect, test } from "bun:test";
import { bounceStatus, smtpStatus, withoutServerWords } from "./server-status";

test("an SMTP answer keeps its status codes and nothing else", () => {
  expect(smtpStatus("250 2.0.0 Ok: queued as 4XyZ")).toBe("250 2.0.0");
  expect(smtpStatus("554-5.7.1 First line\r\n554 5.7.1 https://cloud.example.test/?token=1")).toBe("554 5.7.1");
  expect(smtpStatus("451 Try again")).toBe("451");
  expect(smtpStatus("550")).toBe("550");
  for (const answer of ["", "Rejected 554", "5541 Refused", "https://cloud.example.test"]) expect(smtpStatus(answer)).toBe("");
});

test("a reason from a delivery report keeps its status codes and nothing else", () => {
  expect(bounceStatus("5.1.1 smtp; 550 5.1.1 Unknown recipient")).toBe("5.1.1 550");
  expect(bounceStatus("5.2.2 smtp; Mailbox full")).toBe("5.2.2");
  expect(bounceStatus("5.7.1")).toBe("5.7.1");
  expect(bounceStatus("Refused https://cloud.example.test")).toBe("Delivery failed.");
});

test("an SMTP error keeps its own words and loses the server's", () => {
  const refused = (message: string, response?: string) => Object.assign(new Error(message), response === undefined ? {} : { response });
  expect(withoutServerWords(refused("Message failed: 554 5.7.1 Refused link", "554 5.7.1 Refused link"))).toEqual(
    new Error("Message failed: 554 5.7.1"),
  );
  expect(withoutServerWords(refused("Message failed: Refused link", "Refused link"))).toEqual(new Error("Message failed."));
  // The answer does not end the message, so the message itself may repeat it.
  expect(withoutServerWords(refused("Refused link, 554", "554 Refused link"))).toEqual(new Error("SMTP delivery failed: 554"));
  const own = refused("Connection closed unexpectedly");
  expect(withoutServerWords(own)).toBe(own);
  expect(withoutServerWords("text")).toBe("text");
});
