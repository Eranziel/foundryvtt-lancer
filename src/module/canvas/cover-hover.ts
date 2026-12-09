import { LANCER } from "../config";
import { COVER_BEHAVIOR } from "./cover";

type Point = { x: number; y: number };
type RegionDocument = foundry.documents.RegionDocument;

/**
 * Shows the cover regions under the cursor to everyone, players included: their outline and a
 * short label, H1/H2/... for hard cover of that size, S for soft cover. Players can't see regions
 * otherwise, and the cover behavior's size isn't visible anywhere on the map.
 */

/** The label for one cover behavior: "H2" for hard cover of size 2, "H" for any size, "S" for soft. */
export function coverLabel(cover: string, size: number | null | undefined): string {
  const kind = cover === "soft" ? "S" : "H";
  if (size === null || size === undefined || !Number.isFinite(size)) return kind;
  return kind + (size === 0.5 ? "½" : String(size));
}

/** The labels of a region's enabled cover behaviors; empty if it gives no cover. */
export function regionCoverLabels(region: RegionDocument): string[] {
  const labels: string[] = [];
  for (const behavior of (region as any).behaviors?.contents ?? []) {
    if (behavior.type !== COVER_BEHAVIOR || behavior.disabled) continue;
    labels.push(coverLabel(behavior.system?.cover, behavior.system?.size));
  }
  return [...new Set(labels)];
}

/** Whether the region is on the level being viewed; regions on no level count as everywhere. */
function onViewedLevel(region: RegionDocument): boolean {
  const level = (canvas as any).level;
  const levels = (region as any).levels as Set<string> | undefined;
  if (!level || !levels?.size) return true;
  return levels.has(level.id);
}

function containsPoint(region: RegionDocument, p: Point): boolean {
  const tree = (region as any).polygonTree;
  if (tree?.testPoint) return tree.testPoint(p);
  return (((region as any).polygons ?? []) as PIXI.Polygon[]).some(poly => poly.contains(p.x, p.y));
}

/** The cover regions on the scene under a point, with their labels. */
export function coverRegionsAt(scene: Scene | null | undefined, p: Point): [RegionDocument, string[]][] {
  if (!scene) return [];
  const found: [RegionDocument, string[]][] = [];
  for (const region of (scene as any).regions.contents as RegionDocument[]) {
    const labels = regionCoverLabels(region);
    if (!labels.length || !onViewedLevel(region) || !containsPoint(region, p)) continue;
    found.push([region, labels]);
  }
  return found;
}

function enabled(): boolean {
  try {
    return game.settings.get(game.system.id, LANCER.setting_cover_hover as any) !== false;
  } catch {
    return true;
  }
}

let layer: PIXI.Container | null = null;
/** Ids of the regions drawn now, so the overlay is only redrawn when they change */
let shown = "";
let frame: number | null = null;

function clear() {
  shown = "";
  if (!layer) return;
  for (const child of layer.removeChildren()) child.destroy({ children: true });
}

function draw(regions: [RegionDocument, string[]][]) {
  if (!layer) return;
  clear();
  shown = regions.map(([r]) => r.id).join(",");
  const grid = canvas.grid?.size ?? 100;
  const width = Math.max(2, grid / 25);
  for (const [region, labels] of regions) {
    const polygons = ((region as any).polygons ?? []) as PIXI.Polygon[];
    if (!polygons.length) continue;
    const color = Number((region as any).color ?? 0xffffff);
    const outline = new PIXI.Graphics();
    outline.lineStyle({ width: width + 2, color: 0x000000, alpha: 0.6, join: PIXI.LINE_JOIN.ROUND });
    for (const poly of polygons) outline.drawPolygon(poly);
    outline.lineStyle({
      width,
      color: Number.isFinite(color) ? color : 0xffffff,
      alpha: 1,
      join: PIXI.LINE_JOIN.ROUND,
    });
    for (const poly of polygons) outline.drawPolygon(poly);
    layer.addChild(outline);

    const bounds = polygons.reduce((b, poly) => b.enlarge(poly.getBounds()), polygons[0].getBounds().clone());
    const style = (CONFIG.canvasTextStyle as PIXI.TextStyle).clone();
    style.fontSize = Math.max(18, Math.round(grid * 0.4));
    style.fontWeight = "bold";
    style.fill = 0xffffff;
    style.stroke = 0x000000;
    style.strokeThickness = Math.max(4, Math.round(grid / 16));
    const text = new (foundry.canvas.containers.PreciseText as any)(labels.join(" "), style) as PIXI.Text;
    text.anchor.set(0.5);
    text.position.set(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    layer.addChild(text);
  }
}

function update() {
  frame = null;
  if (!layer || !canvas.ready || !enabled()) return clear();
  const p = (canvas as any).mousePosition as Point | undefined;
  const regions = p ? coverRegionsAt(canvas.scene, p) : [];
  const ids = regions.map(([r]) => r.id).join(",");
  if (ids === shown) return;
  if (!regions.length) return clear();
  draw(regions);
}

function schedule() {
  if (frame === null) frame = requestAnimationFrame(update);
}

/** Redraw if a region or its behaviors changed while shown. */
function refresh() {
  shown = "\u0000";
  schedule();
}

export function registerCoverHover() {
  Hooks.on("canvasReady", () => {
    clear();
    layer?.destroy({ children: true });
    layer = new PIXI.Container();
    layer.eventMode = "none";
    const parent = ((canvas as any).controls ?? (canvas as any).interface) as PIXI.Container;
    parent.addChild(layer);
    canvas.stage.off("pointermove", schedule);
    canvas.stage.on("pointermove", schedule);
    // The same function, so adding it again on each scene doesn't stack
    (canvas.app?.view as HTMLCanvasElement | undefined)?.addEventListener?.("pointerleave", clear);
  });
  Hooks.on("canvasTearDown", () => {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    layer = null;
    shown = "";
  });
  for (const hook of [
    "updateRegion",
    "deleteRegion",
    "createRegionBehavior",
    "updateRegionBehavior",
    "deleteRegionBehavior",
  ]) {
    Hooks.on(hook, refresh);
  }
  Hooks.on("canvasPan", schedule);
}
