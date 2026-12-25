// The point of `app/shared/builds/diff.ts` is not that it can tell two builds
// apart — comparing two records is easy, and a diff that answers "slot 3
// changed" is easy and useless. The point is that every answer it gives is one
// a player can read: the skill that left and the skill that arrived, and a verb
// that agrees with what differs. Those are the claims worth pinning, because
// each one is a way the module could be plausibly wrong while still "working":
//
//   - dropping `from` and keeping only the changed position (the swap becomes
//     unnameable, and the compare view has nothing to render),
//   - counting one difference and saying "differ", or two and saying "differs",
//   - treating an unspent attribute as different from an absent one, so a build
//     that changed nothing reports "1 attribute differs".
//
// The failure paths here are the ones the stored file actually reaches: an
// empty slot on either end of a swap and an attribute written as an explicit 0.
// Neither may throw — a diff runs while the player types.
import assert from "node:assert/strict";
import test from "node:test";
import type {
  Build,
  SkillBar,
} from "../../app/shared/builds/library.ts";
import {
  buildId,
  skillId,
} from "../../app/shared/builds/library.ts";
import {
  diffBuilds,
  diffSummary,
} from "../../app/shared/builds/diff.ts";

/** Written out rather than mapped so the fixture helpers need no casts. */
type Eight<T> = readonly [T, T, T, T, T, T, T, T];

const bar = (ids: Eight<number | null>): SkillBar => {
  const one = (id: number | null) => (id === null ? null : skillId(id));
  return [
    one(ids[0]),
    one(ids[1]),
    one(ids[2]),
    one(ids[3]),
    one(ids[4]),
    one(ids[5]),
    one(ids[6]),
    one(ids[7]),
  ];
};

// The numbers stand in for the client's skill ids; nothing here depends on
// which number a skill really has, only on the names being distinguishable when
// an assertion fails.
const WOH = 1;
const PATIENT_SPIRIT = 2;
const INFUSE_HEALTH = 3;
const PROTECTIVE_SPIRIT = 4;
const AEGIS = 5;
const GLYPH_OF_LESSER_ENERGY = 6;
const RESURRECTION_SIGNET = 7;
const DWAYNAS_KISS = 8;

/** The build every case below is a small edit away from. */
const monk: Build = {
  id: buildId("b_woh"),
  name: "Word of Healing",
  professions: ["Mo", "Me"],
  skills: bar([
    WOH,
    DWAYNAS_KISS,
    PATIENT_SPIRIT,
    INFUSE_HEALTH,
    PROTECTIVE_SPIRIT,
    AEGIS,
    null,
    RESURRECTION_SIGNET,
  ]),
  attributes: { HealingPrayers: 12, DivineFavor: 9, ProtectionPrayers: 3 },
  tags: ["hero"],
  notes: "",
  favourite: false,
  lastUsed: null,
  parent: null,
  origin: null,
};

/** A distinct build that differs from `monk` only in the ways named. */
const variant = (id: string, changes: Partial<Build>): Build => ({
  ...monk,
  id: buildId(id),
  name: id,
  ...changes,
});

test("two builds with the same content are zero apart, however they were written", () => {
  const copy = variant("b_woh_copy", {});
  const diff = diffBuilds(monk, copy);

  assert.deepEqual(diff.skills, []);
  assert.deepEqual(diff.attributes, []);
  assert.equal(diff.professions, null);
  assert.equal(diff.total, 0);
  assert.equal(diffSummary(diff), "identical");

  // The same build spelled differently is still the same build: attributes in
  // another order, and an unspent attribute written out rather than omitted.
  // "Absent is rank 0" is the library's rule, so 0 and absent cannot be a
  // difference — otherwise saving a build twice would report a change.
  const respelled = variant("b_woh_respelled", {
    attributes: {
      ProtectionPrayers: 3,
      HealingPrayers: 12,
      DivineFavor: 9,
      SmitingPrayers: 0,
    },
  });
  assert.equal(diffBuilds(monk, respelled).total, 0);
  assert.equal(diffBuilds(respelled, monk).total, 0);
});

test("a single skill change is reported as a named swap, not as a slot number", () => {
  const swapped = variant("b_woh_glyph", {
    skills: bar([
      WOH,
      DWAYNAS_KISS,
      GLYPH_OF_LESSER_ENERGY,
      INFUSE_HEALTH,
      PROTECTIVE_SPIRIT,
      AEGIS,
      null,
      RESURRECTION_SIGNET,
    ]),
  });

  const diff = diffBuilds(monk, swapped);
  assert.equal(diff.total, 1);
  assert.equal(diff.skills.length, 1);

  const [change] = diff.skills;
  assert.ok(change);
  assert.equal(change.slot, 2);
  // Both ends present is the whole claim: with only `slot` a caller can say
  // "slot 3 changed" and nothing more.
  assert.equal(change.from, skillId(PATIENT_SPIRIT));
  assert.equal(change.to, skillId(GLYPH_OF_LESSER_ENERGY));
  assert.equal(diffSummary(diff), "1 skill differs");

  // Direction is a promise, not an accident: the first argument is the "from".
  const reversed = diffBuilds(swapped, monk);
  assert.deepEqual(reversed.skills, [
    { slot: 2, from: skillId(GLYPH_OF_LESSER_ENERGY), to: skillId(PATIENT_SPIRIT) },
  ]);

  // An empty position is a real value, so both ends of filling one in are
  // named: `null → skill` on the way in, `skill → null` on the way out.
  const filledIn = variant("b_woh_full", {
    skills: bar([
      WOH,
      DWAYNAS_KISS,
      PATIENT_SPIRIT,
      INFUSE_HEALTH,
      PROTECTIVE_SPIRIT,
      AEGIS,
      GLYPH_OF_LESSER_ENERGY,
      RESURRECTION_SIGNET,
    ]),
  });
  assert.deepEqual(diffBuilds(monk, filledIn).skills, [
    { slot: 6, from: null, to: skillId(GLYPH_OF_LESSER_ENERGY) },
  ]);
  assert.deepEqual(diffBuilds(filledIn, monk).skills, [
    { slot: 6, from: skillId(GLYPH_OF_LESSER_ENERGY), to: null },
  ]);
});

test("the summary's verb agrees with what differs, at none, one and two", () => {
  const summaryOf = (changes: Partial<Build>): string =>
    diffSummary(diffBuilds(monk, variant("b_probe", changes)));

  const oneSkill = bar([
    WOH,
    DWAYNAS_KISS,
    GLYPH_OF_LESSER_ENERGY,
    INFUSE_HEALTH,
    PROTECTIVE_SPIRIT,
    AEGIS,
    null,
    RESURRECTION_SIGNET,
  ]);
  const twoSkills = bar([
    WOH,
    DWAYNAS_KISS,
    GLYPH_OF_LESSER_ENERGY,
    INFUSE_HEALTH,
    PROTECTIVE_SPIRIT,
    AEGIS,
    GLYPH_OF_LESSER_ENERGY,
    RESURRECTION_SIGNET,
  ]);

  assert.equal(summaryOf({}), "identical");
  assert.equal(summaryOf({ skills: oneSkill }), "1 skill differs");
  assert.equal(summaryOf({ skills: twoSkills }), "2 skills differ");
  assert.equal(
    summaryOf({ attributes: { HealingPrayers: 11, DivineFavor: 9, ProtectionPrayers: 3 } }),
    "1 attribute differs",
  );
  assert.equal(
    summaryOf({ attributes: { HealingPrayers: 11, DivineFavor: 8, ProtectionPrayers: 3 } }),
    "2 attributes differ",
  );

  // Two singular things listed together still take the plural verb: the subject
  // is compound, so "1 skill, 1 attribute differs" is wrong even though both
  // counts are one.
  assert.equal(
    summaryOf({
      skills: oneSkill,
      attributes: { HealingPrayers: 11, DivineFavor: 9, ProtectionPrayers: 3 },
    }),
    "1 skill, 1 attribute differ",
  );
  assert.equal(
    summaryOf({
      skills: twoSkills,
      attributes: { HealingPrayers: 11, DivineFavor: 9, ProtectionPrayers: 3 },
    }),
    "2 skills, 1 attribute differ",
  );

  // A profession change is one difference but never a singular subject.
  assert.equal(summaryOf({ professions: ["Mo", "E"] }), "professions differ");
  assert.equal(
    summaryOf({
      skills: twoSkills,
      attributes: { HealingPrayers: 11, DivineFavor: 9, ProtectionPrayers: 3 },
      professions: ["Mo", null],
    }),
    "2 skills, 1 attribute, professions differ",
  );
});

test("a build that only re-spends its attributes still reports a difference", () => {
  const respent = variant("b_woh_prot", {
    attributes: { HealingPrayers: 11, DivineFavor: 9, SmitingPrayers: 4 },
  });

  const diff = diffBuilds(monk, respent);
  assert.deepEqual(diff.skills, []);
  assert.equal(diff.professions, null);
  assert.equal(diff.total, 3);

  // A rank moved, an attribute abandoned (to 0) and one taken up (from 0) are
  // all the same kind of change, and each carries both ranks.
  const byName = new Map(diff.attributes.map((a) => [a.attribute, a]));
  assert.deepEqual(byName.get("HealingPrayers"), {
    attribute: "HealingPrayers",
    from: 12,
    to: 11,
  });
  assert.deepEqual(byName.get("ProtectionPrayers"), {
    attribute: "ProtectionPrayers",
    from: 3,
    to: 0,
  });
  assert.deepEqual(byName.get("SmitingPrayers"), {
    attribute: "SmitingPrayers",
    from: 0,
    to: 4,
  });
  assert.equal(diffSummary(diff), "3 attributes differ");
});

test("a profession change is one difference and carries both pairs", () => {
  const monoclass = variant("b_woh_mono", { professions: ["Mo", null] });
  const diff = diffBuilds(monk, monoclass);

  assert.equal(diff.total, 1);
  assert.deepEqual(diff.professions, { from: ["Mo", "Me"], to: ["Mo", null] });
  assert.deepEqual(diff.skills, []);
});
