import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  redactDiagnosticText,
} from "../../app/main/diagnostics/text-scan.ts";

/**
 * One invariant, one owner. App-authored events are now closed by schema and
 * never pass through this vocabulary. `text-scan.ts` owns these stems for the
 * OS/Chromium documents and trace that still require pattern scanning.
 */
describe("the sensitive-key vocabulary", () => {
  // The complete intentionally broad scanner vocabulary.
  const dropped = [
    "pass",
    "auth",
    "cookie",
    "token",
    "secret",
    "credential",
    "username",
    "email",
    "account",
    // The word the two spellings disagreed about.
    "login",
  ];

  for (const word of dropped) {
    it(`treats a field named ${word} as sensitive in scanned text`, () => {
      const output = redactDiagnosticText(`${word}=alice.smith`);
      assert.equal(
        output.includes("alice.smith"),
        false,
        `${word} is not scanned in text: ${output}`,
      );
    });
  }
});
