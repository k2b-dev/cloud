import { expect, test } from "bun:test";
import { receiptAttempt } from "./attempt";

test("a lost response never sends a second receipt, even if the guest taps twice", () => {
  const attempt = receiptAttempt("unknown");
  attempt.send();
  attempt.send();
  expect(attempt.status()).toBe("unknown");
  attempt.check();
  attempt.check();
  attempt.send();
  expect(attempt.status()).toBe("saved");
  expect(attempt.attempts()).toBe(1);
});

test("after a lost response only a confirmed failure allows a second submission", () => {
  const attempt = receiptAttempt("missing");
  attempt.send();
  attempt.send();
  expect(attempt.attempts()).toBe(1);
  attempt.check();
  expect(attempt.status()).toBe("rejected");
  attempt.send();
  expect(attempt.status()).toBe("saved");
  expect(attempt.attempts()).toBe(2);
});

test("a receipt revision must be read before the next submission", () => {
  const attempt = receiptAttempt("changed");
  attempt.send();
  attempt.send();
  expect(attempt.status()).toBe("changed");
  expect(attempt.revision()).toBe(2);
  expect(attempt.attempts()).toBe(1);
  attempt.read();
  attempt.send();
  expect(attempt.status()).toBe("saved");
});
