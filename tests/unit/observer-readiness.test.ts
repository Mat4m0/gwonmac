import assert from "node:assert/strict";
import { test } from "node:test";
import {
  setSkillCooldownReadiness,
  setSkillGeometryReadiness,
} from "../../app/renderer/observer-readiness.ts";

test("observer readiness reports only a change", () => {
  assert.equal(setSkillGeometryReadiness({ status: "waiting", reason: "inactive" }), true);
  assert.equal(setSkillGeometryReadiness({ status: "waiting", reason: "inactive" }), false);
  assert.equal(setSkillGeometryReadiness({ status: "ready" }), true);
  assert.equal(setSkillCooldownReadiness("ready"), true);
  assert.equal(setSkillCooldownReadiness("ready"), false);
});
