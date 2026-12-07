import { Cover } from "../apps/acc_diff/data.svelte";
import { slugify } from "../util/lid";
import type { LancerTokenDocument } from "../token";

import fields = foundry.data.fields;

type Point = { x: number; y: number };
type RegionDocument = foundry.documents.RegionDocument;

/** Region behavior type id for cover. */
export const COVER_BEHAVIOR = "cover";

/**
 * A Region behavior marking the region as soft or hard cover (core p.66). `size` is how big a
 * character it can hide; blank means any size.
 */
export class CoverRegionBehaviorType extends (foundry.data.regionBehaviors.RegionBehaviorType as any) {
  static LOCALIZATION_PREFIXES = ["lancer.cover.behavior"];

  static defineSchema() {
    return {
      cover: new fields.StringField({
        required: true,
        initial: "hard",
        choices: { soft: "lancer.cover.soft", hard: "lancer.cover.hard" },
      }),
      size: new fields.NumberField({
        required: false,
        nullable: true,
        initial: null,
        choices: { 0.5: "½", 1: "1", 2: "2", 3: "3" },
      }),
    };
  }
}

export function registerCoverBehavior() {
  const config = CONFIG.RegionBehavior as any;
  config.dataModels[COVER_BEHAVIOR] = CoverRegionBehaviorType;
  config.typeIcons[COVER_BEHAVIOR] = "fas fa-shield-halved";
}

// ===== Shapes =====

/** Something that blocks or hides: a region's polygons, or a token's footprint. */
interface Shape {
  polygons: PIXI.Polygon[];
  contains(p: Point): boolean;
}

function regionShape(region: RegionDocument): Shape {
  const polygons = ((region as any).polygons ?? []) as PIXI.Polygon[];
  return {
    polygons,
    contains: p => {
      const tree = (region as any).polygonTree;
      if (tree?.testPoint) return tree.testPoint(p);
      return polygons.some(poly => poly.contains(p.x, p.y));
    },
  };
}

/** A token's footprint, pulled in a little so lines along its edge don't count as passing through. */
function tokenShape(token: Token): Shape {
  const b = token.bounds;
  const inset = 2;
  const rect = new PIXI.Rectangle(b.x + inset, b.y + inset, b.width - inset * 2, b.height - inset * 2);
  const poly = new PIXI.Polygon([
    rect.left,
    rect.top,
    rect.right,
    rect.top,
    rect.right,
    rect.bottom,
    rect.left,
    rect.bottom,
  ]);
  return { polygons: [poly], contains: p => rect.contains(p.x, p.y) };
}

function edges(poly: PIXI.Polygon): [Point, Point][] {
  const pts = poly.points;
  const out: [Point, Point][] = [];
  for (let i = 0; i < pts.length; i += 2) {
    const j = (i + 2) % pts.length;
    out.push([
      { x: pts[i], y: pts[i + 1] },
      { x: pts[j], y: pts[j + 1] },
    ]);
  }
  return out;
}

function segmentsCross(a: Point, b: Point, c: Point, d: Point): boolean {
  return foundry.utils.lineSegmentIntersects(a, b, c, d);
}

/** Whether the segment a-b passes through any part of the shape. */
function segmentHits(shape: Shape, a: Point, b: Point): boolean {
  if (shape.contains(a) || shape.contains(b)) return true;
  return shape.polygons.some(poly => edges(poly).some(([c, d]) => segmentsCross(a, b, c, d)));
}

/** Whether any part of the shape lies within the rectangle. */
function rectHits(shape: Shape, rect: PIXI.Rectangle): boolean {
  const corners = [
    { x: rect.left, y: rect.top },
    { x: rect.right, y: rect.top },
    { x: rect.right, y: rect.bottom },
    { x: rect.left, y: rect.bottom },
  ];
  if (corners.some(c => shape.contains(c))) return true;
  const rectEdges: [Point, Point][] = corners.map((c, i) => [c, corners[(i + 1) % 4]]);
  for (const poly of shape.polygons) {
    for (const [c, d] of edges(poly)) {
      if (rect.contains(c.x, c.y)) return true;
      if (rectEdges.some(([e, f]) => segmentsCross(c, d, e, f))) return true;
    }
  }
  return false;
}

/** Whether the shape is in or next to a space the token occupies. */
function isAdjacent(shape: Shape, token: Token): boolean {
  const pad = (canvas.grid?.size ?? 100) * 0.5;
  const b = token.bounds;
  return rectHits(shape, new PIXI.Rectangle(b.x - pad, b.y - pad, b.width + pad * 2, b.height + pad * 2));
}

/** Whether the region spans the token's elevation. */
function atElevation(region: RegionDocument, token: Token): boolean {
  const elevation = (region as any).elevation ?? {};
  const z = token.document.elevation ?? 0;
  const bottom = Number.isFinite(elevation.bottom) ? elevation.bottom : -Infinity;
  const top = Number.isFinite(elevation.top) ? elevation.top : Infinity;
  return z >= bottom && z <= top;
}

/** The centres of the spaces a token occupies; for gridless scenes its centre and corners. */
function spacePoints(token: Token): Point[] {
  const grid = canvas.grid!;
  if (!grid.isGridless) {
    const offsets = ((token.document as any).getOccupiedGridSpaceOffsets?.() ?? []) as { i: number; j: number }[];
    if (offsets.length) return offsets.map(o => grid.getCenterPoint(o));
  }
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

function tokenSize(token: Token): number {
  const size = Number((token.actor?.system as { size?: number } | undefined)?.size);
  // An NPC without a class has no size yet: go by the token's footprint
  return Number.isFinite(size) && size > 0 ? size : (token.document.width ?? 1);
}

// ===== Tokens as cover =====

/**
 * How a token provides cover. "Unless specified, characters never grant cover to objects or other
 * characters" (core p.66), so only these do:
 *
 * - `object`: the token is itself an obstruction, like a region of cover. `allies` limits it to
 *   characters on the token's side (GUARDIAN: "Adjacent allied characters can use the mech for hard
 *   cover").
 * - `burst`: characters within `radius` of it have this cover, whatever the attacker's position
 *   (Deployable Shield, Hive Drone).
 * - `inside`: characters completely inside its footprint have it against attacks from outside
 *   (Portable Bunker).
 *
 * An actor can set its own with the `lancer.cover` flag, e.g. `{ kind: "hard", shape: "object" }`.
 */
export interface TokenCover {
  kind: "soft" | "hard";
  shape: "object" | "burst" | "inside";
  radius?: number;
  allies?: boolean;
  /** SIZE of an `object`, if not the token's own */
  size?: number;
}

/** Core deployables that are or give cover, by name. */
const CORE_DEPLOYABLE_COVER: Record<string, TokenCover> = {
  // "Deploy two sections of Size 1 hard cover"
  "Jericho Deployable Cover": { kind: "hard", shape: "object", size: 1 },
  // "a line 4 barrier 4 spaces high ... provides soft cover"
  "Stasis Barrier": { kind: "soft", shape: "object", size: 4 },
  // "All characters completely within the bunker's 4x4 area gain hard cover against all attacks from outside"
  "Portable Bunker": { kind: "hard", shape: "inside" },
  // "Grants soft cover to all friendly characters in a BURST 2 radius"
  "Deployable Shield (Reserve)": { kind: "soft", shape: "burst", radius: 2, allies: true },
  // "Allied characters at least partially within the affected area gain soft cover, as does the hive drone"
  "Hive Drone": { kind: "soft", shape: "burst", radius: 2, allies: true },
};
let coreCoverByLid: Map<string, TokenCover> | null = null;

function isDefeated(token: Token): boolean {
  return !!token.actor?.statuses.has(CONFIG.specialStatusEffects.DEFEATED as string);
}

function hasGuardian(token: Token): boolean {
  const actor = token.actor as any;
  if (actor?.is_mech?.()) {
    const traits = (actor.system.loadout?.frame?.value?.system.traits ?? []) as { name?: string }[];
    return traits.some(t => t.name?.trim().toLowerCase() === "guardian");
  }
  if (actor?.is_npc?.()) {
    return actor.items.some((i: any) => i.type === "npc_feature" && i.name?.trim().toLowerCase() === "guardian");
  }
  return false;
}

/** The cover a token provides, if any. */
export function tokenCover(token: Token): TokenCover | null {
  const actor = token.actor as any;
  if (!actor) return null;
  const flagged = actor.getFlag?.(game.system.id, "cover") as TokenCover | undefined;
  if (actor.is_deployable?.()) {
    // A destroyed deployable doesn't cover anything
    if (isDefeated(token)) return null;
    if (flagged) return flagged;
    coreCoverByLid ??= new Map(
      Object.entries(CORE_DEPLOYABLE_COVER).map(([name, cover]) => [`dep_${slugify(name)}`, cover])
    );
    return coreCoverByLid.get(actor.system.lid) ?? null;
  }
  if (flagged) return flagged;
  if (actor.is_mech?.() || actor.is_npc?.()) {
    // "destroyed mechs and vehicles" are hard cover
    if (isDefeated(token)) return { kind: "hard", shape: "object" };
    if (hasGuardian(token)) return { kind: "hard", shape: "object", allies: true };
  }
  return null;
}

// ===== Working out cover =====

interface CoverSource {
  shape: Shape;
  kind: "soft" | "hard";
  /** Largest size it can hide; null for any */
  size: number | null;
}

/** The enabled cover regions on a scene. */
export function regionSources(scene: Scene | null | undefined, target: Token): CoverSource[] {
  if (!scene) return [];
  const sources: CoverSource[] = [];
  for (const region of (scene as any).regions.contents as RegionDocument[]) {
    if (!atElevation(region, target)) continue;
    for (const behavior of (region as any).behaviors.contents) {
      if (behavior.type !== COVER_BEHAVIOR || behavior.disabled) continue;
      sources.push({
        shape: regionShape(region),
        kind: behavior.system.cover === "soft" ? "soft" : "hard",
        size: behavior.system.size ?? null,
      });
    }
  }
  return sources;
}

const allied = (a: Token, b: Token) => a.document.disposition === b.document.disposition;

function better(a: Cover, b: Cover): Cover {
  return Math.max(a, b) as Cover;
}

/**
 * Cover from tokens that cover an area: a Burst around them, or the inside of their footprint.
 * These don't depend on where the attack comes from, beyond coming from outside.
 */
function areaCover(attacker: Token, target: Token, covers: [Token, TokenCover][]): Cover {
  let result = Cover.None;
  for (const [token, cover] of covers) {
    if (cover.allies && !allied(token, target)) continue;
    const value = cover.kind === "hard" ? Cover.Hard : Cover.Soft;
    if (cover.shape === "burst") {
      let distance: number;
      try {
        distance =
          token === target
            ? 0
            : (token.document as LancerTokenDocument).computeRange(target.document as LancerTokenDocument);
      } catch {
        continue;
      }
      if (distance <= (cover.radius ?? 0)) result = better(result, value);
    } else if (cover.shape === "inside") {
      const area = token.bounds.clone().pad(1);
      const t = target.bounds;
      const inside = area.contains(t.left, t.top) && area.contains(t.right, t.bottom);
      if (inside && !area.contains(attacker.center.x, attacker.center.y)) result = better(result, value);
    }
  }
  return result;
}

/**
 * The cover the target has against a ranged attack from the attacker (core p.66), from the scene's
 * cover regions and from tokens that give cover:
 *
 * - Hard cover: the target is adjacent to hard cover at least its SIZE, and isn't flanked -- no line
 *   from one of the attacker's spaces to one of the target's is totally clear of that cover.
 * - Soft cover: the centre-to-centre line passes through soft cover, or through hard cover the
 *   target doesn't get hard cover from.
 * - Cover next to the attacker that is its SIZE or smaller doesn't count: it can shoot over it.
 * - Area cover from tokens (a Burst around a Deployable Shield, inside a Portable Bunker) applies
 *   regardless of the line.
 *
 * Only the best applies; they don't stack.
 */
export function coverBetween(attacker: Token, target: Token): Cover {
  if (attacker === target) return Cover.None;
  const scene = canvas.scene;
  const tokenCovers: [Token, TokenCover][] = [];
  for (const token of (canvas.tokens?.placeables ?? []) as Token[]) {
    if (token === attacker || !token.actor) continue;
    const cover = tokenCover(token);
    if (cover) tokenCovers.push([token, cover]);
  }

  const sources = regionSources(scene, target);
  for (const [token, cover] of tokenCovers) {
    if (cover.shape !== "object" || token === target) continue;
    if (cover.allies && !allied(token, target)) continue;
    sources.push({ shape: tokenShape(token), kind: cover.kind, size: cover.size ?? tokenSize(token) });
  }

  const area = areaCover(attacker, target, tokenCovers);
  if (!sources.length) return area;

  const attackerSize = tokenSize(attacker);
  const targetSize = tokenSize(target);
  const blocking = sources.filter(s => !(s.size !== null && s.size <= attackerSize && isAdjacent(s.shape, attacker)));

  const from = spacePoints(attacker);
  const to = spacePoints(target);
  for (const source of blocking) {
    if (source.kind !== "hard") continue;
    if (source.size !== null && targetSize > source.size) continue;
    if (!isAdjacent(source.shape, target)) continue;
    const flanked = from.some(a => to.some(b => !segmentHits(source.shape, a, b)));
    if (!flanked) return Cover.Hard;
  }
  const centreLine = blocking.some(s => segmentHits(s.shape, attacker.center, target.center));
  return better(area, centreLine ? Cover.Soft : Cover.None);
}
