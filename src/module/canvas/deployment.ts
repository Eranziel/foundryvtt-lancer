import fields = foundry.data.fields;

type RegionDocument = foundry.documents.RegionDocument;

/** Region behavior type id for a deployment zone. */
export const DEPLOYMENT_BEHAVIOR = "deployment";

/**
 * A Region behavior marking the region as a deployment zone (core p.267). Until combat starts on
 * its scene, everyone sees the region, players included, so they know where to set up. Once combat
 * starts it goes back to the region's own visibility setting (by default, hidden from players).
 */
export class DeploymentRegionBehaviorType extends (foundry.data.regionBehaviors.RegionBehaviorType as any) {
  static LOCALIZATION_PREFIXES = ["lancer.deployment.behavior"];

  static defineSchema() {
    return {
      hideInCombat: new fields.BooleanField({ required: true, initial: true }),
    };
  }
}

/** The region's enabled deployment behaviors. */
function deploymentBehaviors(region: RegionDocument): any[] {
  return ((region as any).behaviors?.contents ?? []).filter((b: any) => b.type === DEPLOYMENT_BEHAVIOR && !b.disabled);
}

/** The scene's deployment zones: regions with an enabled deployment behavior. */
export function deploymentRegions(scene: Scene | null | undefined): RegionDocument[] {
  if (!scene) return [];
  return ((scene as any).regions?.contents ?? []).filter((r: RegionDocument) => deploymentBehaviors(r).length > 0);
}

/** Whether players may deploy onto the scene now: it has a deployment zone and no combat has started. */
export function deploymentOpen(scene: Scene | null | undefined): boolean {
  return deploymentRegions(scene).length > 0 && !combatStartedOn(scene);
}

/** Whether a point is inside the region. */
export function regionContains(region: RegionDocument, p: { x: number; y: number }): boolean {
  const tree = (region as any).polygonTree;
  if (tree?.testPoint) return tree.testPoint(p);
  return (((region as any).polygons ?? []) as PIXI.Polygon[]).some(poly => poly.contains(p.x, p.y));
}

/** Whether a combat has started on the scene; a combat linked to no scene counts for every scene. */
export function combatStartedOn(scene: Scene | null | undefined): boolean {
  if (!scene) return false;
  return ((game.combats?.contents ?? []) as unknown as Combat[]).some((c: Combat) => {
    if (!c.started) return false;
    const combatScene = (c as any).scene as Scene | null;
    return !combatScene || combatScene.id === scene.id;
  });
}

/** Whether players should see this region now because it is a deployment zone. */
export function showsDeploymentZone(region: RegionDocument): boolean {
  const behaviors = deploymentBehaviors(region);
  if (!behaviors.length) return false;
  if (!combatStartedOn(region.parent as Scene | null)) return true;
  return behaviors.some(b => b.system?.hideInCombat === false);
}

function refreshRegions() {
  if (!canvas?.ready) return;
  for (const region of ((canvas as any).regions?.placeables ?? []) as any[]) {
    region.renderFlags.set({ refreshVisibility: true });
  }
}

export function registerDeploymentBehavior() {
  const config = CONFIG.RegionBehavior as any;
  config.dataModels[DEPLOYMENT_BEHAVIOR] = DeploymentRegionBehaviorType;
  config.typeIcons[DEPLOYMENT_BEHAVIOR] = "fas fa-flag";

  // Make deployment zones visible to everyone while no combat runs on the scene
  const Base = (CONFIG.Region as any).objectClass;
  class LancerRegion extends Base {
    get isVisible(): boolean {
      if (super.isVisible) return true;
      if ((this as any).isPreview || (this as any).hasPreview) return false;
      if (!(this as any).document.active && !game.user?.isGM) return false;
      if ((this as any).isFilteredOut) return false;
      return showsDeploymentZone((this as any).document);
    }
  }
  (CONFIG.Region as any).objectClass = LancerRegion;

  for (const hook of ["createCombat", "updateCombat", "deleteCombat"]) Hooks.on(hook as any, refreshRegions);
  for (const hook of ["createRegionBehavior", "updateRegionBehavior", "deleteRegionBehavior"]) {
    Hooks.on(hook as any, refreshRegions);
  }
}
