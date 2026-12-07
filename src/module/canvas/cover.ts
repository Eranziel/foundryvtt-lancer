import { Cover } from "../apps/acc_diff/data.svelte";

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

interface CoverSource {
  region: RegionDocument;
  kind: "soft" | "hard";
  /** Largest size it can hide; null for any */
  size: number | null;
}

/** The enabled cover regions on a scene. */
export function coverSources(scene: Scene | null | undefined): CoverSource[] {
  if (!scene) return [];
  const sources: CoverSource[] = [];
  for (const region of (scene as any).regions.contents as RegionDocument[]) {
    for (const behavior of (region as any).behaviors.contents) {
      if (behavior.type !== COVER_BEHAVIOR || behavior.disabled) continue;
      sources.push({
        region,
        kind: behavior.system.cover === "soft" ? "soft" : "hard",
        size: behavior.system.size ?? null,
      });
    }
  }
  return sources;
}

// ===== Geometry =====

function polygons(region: RegionDocument): PIXI.Polygon[] {
  return ((region as any).polygons ?? []) as PIXI.Polygon[];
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

function containsPoint(region: RegionDocument, p: Point): boolean {
  const tree = (region as any).polygonTree;
  if (tree?.testPoint) return tree.testPoint(p);
  return polygons(region).some(poly => poly.contains(p.x, p.y));
}

function segmentsCross(a: Point, b: Point, c: Point, d: Point): boolean {
  return foundry.utils.lineSegmentIntersects(a, b, c, d);
}

/** Whether the segment a-b passes through any part of the region. */
function segmentHits(region: RegionDocument, a: Point, b: Point): boolean {
  if (containsPoint(region, a) || containsPoint(region, b)) return true;
  return polygons(region).some(poly => edges(poly).some(([c, d]) => segmentsCross(a, b, c, d)));
}

/** Whether any part of the region lies within the rectangle. */
function rectHits(region: RegionDocument, rect: PIXI.Rectangle): boolean {
  const corners = [
    { x: rect.left, y: rect.top },
    { x: rect.right, y: rect.top },
    { x: rect.right, y: rect.bottom },
    { x: rect.left, y: rect.bottom },
  ];
  if (corners.some(c => containsPoint(region, c))) return true;
  const rectEdges: [Point, Point][] = corners.map((c, i) => [c, corners[(i + 1) % 4]]);
  for (const poly of polygons(region)) {
    for (const [c, d] of edges(poly)) {
      if (rect.contains(c.x, c.y)) return true;
      if (rectEdges.some(([e, f]) => segmentsCross(c, d, e, f))) return true;
    }
  }
  return false;
}

/** Whether the region is in or next to a space the token occupies. */
function isAdjacent(region: RegionDocument, token: Token): boolean {
  const pad = (canvas.grid?.size ?? 100) * 0.5;
  const b = token.bounds;
  return rectHits(region, new PIXI.Rectangle(b.x - pad, b.y - pad, b.width + pad * 2, b.height + pad * 2));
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

/**
 * The cover the target has against a ranged attack from the attacker, from the scene's cover
 * regions (core p.66):
 *
 * - Hard cover: the target is adjacent to hard cover at least its SIZE, and isn't flanked -- no line
 *   from one of the attacker's spaces to one of the target's is totally clear of that cover.
 * - Soft cover: the centre-to-centre line passes through soft cover, or through hard cover the
 *   target doesn't get hard cover from.
 * - Cover next to the attacker that is its SIZE or smaller doesn't count: it can shoot over it.
 *
 * Only the better of the two applies; they don't stack.
 */
export function coverBetween(attacker: Token, target: Token): Cover {
  if (attacker === target) return Cover.None;
  const sources = coverSources(canvas.scene).filter(s => atElevation(s.region, target));
  if (!sources.length) return Cover.None;
  const attackerSize = tokenSize(attacker);
  const targetSize = tokenSize(target);
  const blocking = sources.filter(s => !(s.size !== null && s.size <= attackerSize && isAdjacent(s.region, attacker)));

  const from = spacePoints(attacker);
  const to = spacePoints(target);
  for (const source of blocking) {
    if (source.kind !== "hard") continue;
    if (source.size !== null && targetSize > source.size) continue;
    if (!isAdjacent(source.region, target)) continue;
    const flanked = from.some(a => to.some(b => !segmentHits(source.region, a, b)));
    if (!flanked) return Cover.Hard;
  }
  const centreLine = blocking.some(s => segmentHits(s.region, attacker.center, target.center));
  return centreLine ? Cover.Soft : Cover.None;
}
