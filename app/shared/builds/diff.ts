/**
 * What changed between two builds, said precisely enough to show a player.
 *
 * The parent link stored in `library.ts` is decoration until something can
 * answer "what did I actually change?".
 *
 * Two decisions make the comparison useful:
 *
 * 1. A changed slot carries *both* skills, not the slot number. "Slot 3
 * changed" is a diff a machine is satisfied by; "Aegis → Protective Spirit"
 * is the sentence the player came for, and the from/to pair is what lets a
 * caller render it. The same record covers the two ends of a bar being
 * filled in, because an empty slot is a real value: `null → Aegis` and
 * `Aegis → null` are both named swaps.
 * 2. Distance is a single integer — one per changed slot, one per changed
 * attribute, one for a changed profession pair — because a consumer of a
 * diff is really asking "how far apart are these?". Weighting an elite swap
 * above a rank change would be a better model of the *game* and a worse
 * model of the question.
 *
 * Where this departs from the prototype, and why:
 * - The empty summary is `"identical"`, not the prototype's "identical to its
 * parent". A function that names a relationship it was not told about is one
 * the next caller has to work around.
 *
 * Pure and total: no I/O, no throwing, no Electron. Main and the renderer both
 * import this, and a diff runs while the player types.
 */
import type {
  Attribute,
  AttributeRank,
  Build,
  ProfessionPair,
  SkillSlot,
  SkillSlotIndex,
} from "./library.js";
import { SKILL_SLOTS } from "./library.js";

/** One changed position, with the skill that left and the skill that arrived. */
export interface SkillChange {
  readonly slot: SkillSlotIndex;
  /** `null` when this position was empty before the change. */
  readonly from: SkillSlot;
  /** `null` when the change emptied this position. */
  readonly to: SkillSlot;
}

/** One changed rank. An attribute absent from a build is rank 0 on both sides. */
export interface AttributeChange {
  readonly attribute: Attribute;
  readonly from: AttributeRank;
  readonly to: AttributeRank;
}

/** Both pairs in full: a secondary swap and a primary swap read differently. */
export interface ProfessionChange {
  readonly from: ProfessionPair;
  readonly to: ProfessionPair;
}

export interface BuildDiff {
  readonly skills: readonly SkillChange[];
  readonly attributes: readonly AttributeChange[];
  /** `null` when both builds are the same primary/secondary pair. */
  readonly professions: ProfessionChange | null;
  /** Distance: one per changed slot, one per changed attribute, one for the pair. */
  readonly total: number;
}

/**
 * The attributes either build mentions, in the order they are stored: the
 * left-hand build's first, then whatever the right-hand one adds. `Object.keys`
 * has to be re-typed because it answers in `string`; the value is a
 * `Partial<Record<Attribute, …>>`, so an unexpected key can only come from a
 * record that lied about its own type, and such a key compares 0 against 0 and
 * drops out below rather than becoming a change.
 */
const mentionedAttributes = (
  from: Pick<Build, "attributes">,
  to: Pick<Build, "attributes">,
): ReadonlySet<Attribute> =>
  new Set([
    ...(Object.keys(from.attributes) as readonly Attribute[]),
    ...(Object.keys(to.attributes) as readonly Attribute[]),
  ]);

/**
 * What `to` changed relative to `from`. Direction matters: every field reads
 * "from the first build, to the second", so a caller rendering "variant vs
 * parent" passes the parent first.
 */
export function diffBuilds(from: Pick<Build, "skills" | "attributes" | "professions">, to: Pick<Build, "skills" | "attributes" | "professions">): BuildDiff {
  const skills: SkillChange[] = [];
  for (const slot of SKILL_SLOTS) {
    // `?? null` rather than a bare read: a record parsed from a stored file can
    // be short despite the tuple type, and a missing position is an empty one,
    // not an `undefined` to hand back to a renderer.
    const before = from.skills[slot] ?? null;
    const after = to.skills[slot] ?? null;
    if (before !== after) skills.push({ slot, from: before, to: after });
  }

  const attributes: AttributeChange[] = [];
  for (const attribute of mentionedAttributes(from, to)) {
    // Absent is rank 0, so investing nothing and storing an explicit 0 are the
    // same build. Reporting that pair as a change would put "0 → 0" in front of
    // a player who changed nothing.
    const before = from.attributes[attribute] ?? 0;
    const after = to.attributes[attribute] ?? 0;
    if (before !== after) attributes.push({ attribute, from: before, to: after });
  }

  const professions: ProfessionChange | null =
    from.professions[0] === to.professions[0] &&
    from.professions[1] === to.professions[1]
      ? null
      : { from: from.professions, to: to.professions };

  return {
    skills,
    attributes,
    professions,
    total: skills.length + attributes.length + (professions === null ? 0 : 1),
  };
}

/**
 * The diff as one line of English. The verb is the whole difficulty: a single
 * countable thing takes "differs", and anything else — a plural count, or two
 * things listed together — takes "differ". "1 skill differs", "2 skills differ",
 * "1 skill, 1 attribute differ", "2 skills, 1 attribute differ".
 */
export function diffSummary(diff: BuildDiff): string {
  const parts: string[] = [];
  let plural = false;

  if (diff.skills.length > 0) {
    parts.push(`${diff.skills.length} skill${diff.skills.length === 1 ? "" : "s"}`);
    if (diff.skills.length > 1) plural = true;
  }
  if (diff.attributes.length > 0) {
    parts.push(
      `${diff.attributes.length} attribute${diff.attributes.length === 1 ? "" : "s"}`,
    );
    if (diff.attributes.length > 1) plural = true;
  }
  if (diff.professions !== null) {
    parts.push("professions");
    plural = true;
  }

  if (parts.length === 0) return "identical";
  return `${parts.join(", ")} ${parts.length === 1 && !plural ? "differs" : "differ"}`;
}
