import type { LancerActor } from "../actor/lancer-actor";
import { RangeType } from "../enums";
import type { LancerItem } from "../item/lancer-item";
import type { RangeData } from "../models/bits/range";
import type { LancerTokenDocument } from "../token";

type Point = { x: number; y: number };

function num(val: unknown): number | null {
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

/** The actor's Sensors, or a pilot's active mech's. */
export function sensorRange(actor: LancerActor | null | undefined): number | null {
  if (!actor) return null;
  if (actor.is_pilot()) {
    const mech = actor.system.active_mech?.value as LancerActor | undefined;
    if (mech?.is_mech()) return num(mech.system.sensor_range);
  }
  return num((actor.system as { sensor_range?: number }).sensor_range);
}

/** An item's ranges, with a mech weapon's bonus ranges (mods, talents, core bonuses) included. */
function itemRanges(item: LancerItem): RangeData[] {
  if (item.is_mech_weapon()) {
    const profile = item.system.active_profile as { all_range?: RangeData[]; range: RangeData[] } | undefined;
    return profile?.all_range?.length ? profile.all_range : (profile?.range ?? []);
  }
  return item.currentProfile().range;
}

/**
 * How far an attack reaches, in spaces, or null when it can't be told (no item, no ranges).
 *
 * - Tech attacks reach Sensors, unless the item gives its own Range.
 * - Melee attacks reach their Threat (1 by default), or their Thrown range when thrown.
 * - Other attacks reach their Range (plus a Blast centred at that range), Threat, or the length of
 *   a Line, Cone or Burst from the attacker.
 */
export function attackReach(
  item: LancerItem | null | undefined,
  actor: LancerActor | null | undefined,
  opts: { tech: boolean; melee: boolean; thrown: boolean }
): number | null {
  if (opts.tech) {
    if (item) {
      const range = item.currentProfile().range.find(r => r.type === RangeType.Range);
      if (range) return num(range.val);
    }
    return sensorRange(actor ?? (item?.actor as LancerActor | null));
  }
  if (!item) return null;
  const ranges = itemRanges(item);
  const of = (type: RangeType) => num(ranges.find(r => r.type === type)?.val);
  if (opts.thrown) {
    const thrown = of(RangeType.Thrown);
    if (thrown !== null) return thrown;
  }
  if (opts.melee) return of(RangeType.Threat) ?? 1;

  const blast = of(RangeType.Blast) ?? 0;
  let reach: number | null = null;
  for (const r of ranges) {
    const val = num(r.val);
    if (val === null) continue;
    let r_reach: number | null = null;
    switch (r.type) {
      case RangeType.Range:
        r_reach = val + blast;
        break;
      case RangeType.Threat:
      case RangeType.Line:
      case RangeType.Cone:
      case RangeType.Burst:
        r_reach = val;
        break;
    }
    if (r_reach !== null) reach = Math.max(reach ?? 0, r_reach);
  }
  return reach;
}

/** Points to look from or at: a token's centre and its corners, pulled in slightly. */
function samplePoints(token: Token): Point[] {
  const { x, y, width, height } = token.bounds;
  const inset = Math.min(width, height) * 0.05;
  return [
    token.center,
    { x: x + inset, y: y + inset },
    { x: x + width - inset, y: y + inset },
    { x: x + inset, y: y + height - inset },
    { x: x + width - inset, y: y + height - inset },
  ];
}

/**
 * Whether any part of `from` can see any part of `to` past walls that block sight. Null when the
 * canvas can't tell.
 */
export function hasLineOfSight(from: Token, to: Token): boolean | null {
  const backend = (CONFIG.Canvas.polygonBackends as any)?.sight;
  if (!backend?.testCollision) return null;
  try {
    for (const a of samplePoints(from)) {
      for (const b of samplePoints(to)) {
        if (!backend.testCollision(a, b, { type: "sight", mode: "any" })) return true;
      }
    }
    return false;
  } catch (e) {
    console.warn("Lancer | Line of sight check failed", e);
    return null;
  }
}

export interface TargetRangeCheck {
  targetUuid: string;
  name: string;
  /** Spaces between attacker and target */
  distance: number | null;
  reach: number | null;
  outOfRange: boolean;
  /** No line of sight (only checked when the attack needs it) */
  noSight: boolean;
}

/** Range and line of sight from the attacker's token to each target. */
export function checkTargets(
  attacker: Token | null | undefined,
  targets: Token[],
  reach: number | null,
  needsSight: boolean
): TargetRangeCheck[] {
  if (!attacker || !canvas?.ready) return [];
  return targets
    .filter(t => t && t !== attacker)
    .map(target => {
      let distance: number | null = null;
      try {
        distance = (attacker.document as LancerTokenDocument).computeRange(target.document as LancerTokenDocument);
      } catch {
        distance = null;
      }
      const outOfRange = reach !== null && distance !== null && distance > reach;
      const noSight = needsSight && hasLineOfSight(attacker, target) === false;
      return {
        targetUuid: target.document.uuid!,
        name: target.name ?? "",
        distance,
        reach,
        outOfRange,
        noSight,
      };
    });
}
