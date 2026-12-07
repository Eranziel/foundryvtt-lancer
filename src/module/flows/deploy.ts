import type { LancerActor, LancerDEPLOYABLE } from "../actor/lancer-actor";
import { LANCER } from "../config";
import type { LancerItem } from "../item/lancer-item";

const lp = LANCER.log_prefix;

/** Flag on a placed deployable token: the uuid of the actor that deployed it. */
export const DEPLOYER_FLAG = "deployer";

type Point = { x: number; y: number };

/** The actor a deployable belongs to (the mech, pilot or NPC that deploys it), if it resolves. */
export function deployableOwner(dep: LancerDEPLOYABLE): LancerActor | null {
  const uuid = dep.system.owner?.id;
  if (!uuid) return null;
  return (fromUuidSync(uuid) as LancerActor | null) ?? null;
}

/**
 * The owner's item that grants this deployable: a system, weapon, talent, core bonus or the frame
 * (core system and traits), matched by the deployable's LID.
 */
export function grantingItem(dep: LancerDEPLOYABLE): LancerItem | null {
  const owner = deployableOwner(dep);
  const lid = dep.system.lid;
  if (!owner || !lid) return null;
  for (const item of owner.items.contents as LancerItem[]) {
    const sys = item.system as any;
    const lists: string[][] = [sys.deployables ?? [], sys.core_system?.deployables ?? []];
    for (const trait of sys.traits ?? []) lists.push(trait.deployables ?? []);
    if (lists.some(l => l.includes(lid))) return item;
  }
  return null;
}

/** The owner's token on the scene, which deployed tokens take their disposition from. */
function deployerToken(dep: LancerDEPLOYABLE, scene: Scene): TokenDocument | null {
  const owner = deployableOwner(dep);
  if (!owner) return null;
  return (scene.tokens.find(t => t.actor === owner || t.actorId === owner.id) as TokenDocument | undefined) ?? null;
}

/** Tokens of this deployable on a scene. */
export function deployedTokens(dep: LancerDEPLOYABLE, scene: Scene | null | undefined): TokenDocument[] {
  const baseId = dep.isToken ? dep.token?.actorId : dep.id;
  return (scene?.tokens.filter(t => t.actorId === baseId) ?? []) as TokenDocument[];
}

/**
 * Let the user pick where `count` copies of the deployable go: a ghost of its token follows the
 * cursor, snapped to the grid, and each left click places one. Right click or Escape cancels.
 * Resolves with the top-left positions picked, or null if cancelled before all were placed.
 */
export async function pickDeployPositions(dep: LancerDEPLOYABLE, count = 1): Promise<Point[] | null> {
  if (!canvas?.ready || !canvas.scene) {
    ui.notifications?.warn(game.i18n.localize("lancer.deploy.noScene"));
    return null;
  }
  const scene = canvas.scene;
  const doc = (await dep.getTokenDocument({}, { parent: scene } as any)) as any;
  const grid = scene.grid;
  const width = doc.width * grid.sizeX;
  const height = doc.height * grid.sizeY;
  const texture = await foundry.canvas.loadTexture(doc.texture.src);
  canvas.tokens?.activate();

  const container = new PIXI.Container();
  canvas.tokens!.preview!.addChild(container);
  const ghost = (): PIXI.Sprite => {
    const sprite = new PIXI.Sprite(texture as any);
    sprite.width = width;
    sprite.height = height;
    sprite.alpha = 0.6;
    container.addChild(sprite);
    return sprite;
  };
  let cursor = ghost();
  const view = canvas.app!.view as HTMLCanvasElement;
  const placed: Point[] = [];

  const snap = (e: PointerEvent): Point => {
    const p = canvas.canvasCoordinatesFromClient({ x: e.clientX, y: e.clientY });
    const { x, y } = doc.getSnappedPosition({ x: p.x - width / 2, y: p.y - height / 2 });
    return { x, y };
  };

  ui.notifications?.info(game.i18n.format("lancer.deploy.placeHint", { name: dep.name ?? "", count: String(count) }));
  return new Promise(resolve => {
    const finish = (result: Point[] | null) => {
      view.removeEventListener("pointermove", onMove);
      view.removeEventListener("pointerdown", onDown, true);
      view.removeEventListener("contextmenu", onContext, true);
      document.removeEventListener("keydown", onKey, true);
      container.destroy({ children: true });
      resolve(result);
    };
    const onMove = (e: PointerEvent) => {
      const { x, y } = snap(e);
      cursor.position.set(x, y);
    };
    const onDown = (e: PointerEvent) => {
      // Keep the canvas from also treating the click as a selection or drag
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.button === 2) return finish(null);
      if (e.button !== 0) return;
      const point = snap(e);
      cursor.position.set(point.x, point.y);
      placed.push(point);
      if (placed.length >= count) return finish(placed);
      cursor = ghost();
      cursor.position.set(point.x, point.y);
    };
    const onContext = (e: Event) => e.preventDefault();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      finish(null);
    };
    view.addEventListener("pointermove", onMove);
    view.addEventListener("pointerdown", onDown, true);
    view.addEventListener("contextmenu", onContext, true);
    document.addEventListener("keydown", onKey, true);
  });
}

interface DeployRequest {
  userId: string;
  actorUuid: string;
  sceneId: string;
  /** Tokens to place */
  positions?: Point[];
  /** Tokens of this deployable to remove (recall, or the old spot on a redeploy) */
  removeIds?: string[];
}

/**
 * Place and/or remove a deployable's tokens. Players can't create or delete tokens by default, so
 * whoever lacks the permission asks the active GM, who checks they own the deployable first.
 */
export async function changeDeployedTokens(request: Omit<DeployRequest, "userId">): Promise<void> {
  const canDoIt =
    game.user!.can("TOKEN_CREATE" as any) && (!request.removeIds?.length || game.user!.can("TOKEN_DELETE" as any));
  if (canDoIt) {
    await fulfillDeployRequest({ ...request, userId: game.user!.id });
    return;
  }
  if (!game.users?.activeGM) {
    ui.notifications?.error(game.i18n.localize("lancer.deploy.noGM"));
    return;
  }
  game.socket?.emit(`system.${game.system.id}`, {
    action: "deployTokens",
    data: { ...request, userId: game.user!.id },
  });
}

/** Socket handler: the active GM places/removes tokens for a player who owns the deployable. */
export async function handleDeployRequest(request: DeployRequest): Promise<void> {
  if (!game.users?.activeGM?.isSelf) return;
  await fulfillDeployRequest(request);
}

async function fulfillDeployRequest(request: DeployRequest): Promise<void> {
  const user = game.users?.get(request.userId);
  const scene = game.scenes?.get(request.sceneId);
  const dep = (await fromUuid(request.actorUuid)) as LancerActor | null;
  if (!user || !scene || !dep?.is_deployable()) return;
  if (!dep.testUserPermission(user, "OWNER")) {
    console.warn(`${lp} ${user.name} does not own ${dep.name}; not deploying it`);
    return;
  }
  const ours = new Set(deployedTokens(dep, scene).map(t => t.id));
  const removeIds = (request.removeIds ?? []).filter(id => ours.has(id));
  if (removeIds.length) await scene.deleteEmbeddedDocuments("Token", removeIds);
  if (!request.positions?.length) return;

  const owner = deployableOwner(dep);
  const disposition = deployerToken(dep, scene)?.disposition ?? owner?.prototypeToken.disposition;
  const base = dep.isToken ? (dep.token!.baseActor as LancerActor) : dep;
  const tokens = await Promise.all(
    request.positions.map(async ({ x, y }) => {
      const doc = await base.getTokenDocument(
        {
          x,
          y,
          actorLink: false,
          ...(disposition !== undefined ? { disposition } : {}),
          flags: { [game.system.id]: { [DEPLOYER_FLAG]: owner?.uuid ?? null } },
        } as any,
        { parent: scene } as any
      );
      return doc.toObject();
    })
  );
  console.log(`${lp} Deploying ${tokens.length} ${dep.name} on ${scene.name}`);
  await scene.createEmbeddedDocuments("Token", tokens as any);
}

/**
 * LIMITED systems spend a charge to deploy. Returns false (and says so) when none are left. The
 * charge is checked before placement and spent only once the deployable is placed.
 */
export function hasDeployCharge(item: LancerItem | null): boolean {
  if (!item?.isLimited()) return true;
  if (item.system.uses.value > 0) return true;
  ui.notifications?.warn(game.i18n.format("lancer.deploy.noCharges", { name: item.name ?? "" }));
  return false;
}

export async function spendDeployCharge(item: LancerItem | null): Promise<void> {
  if (!item?.isLimited()) return;
  await item.update({ "system.uses.value": Math.max(0, item.system.uses.value - 1) });
}

/**
 * Deploy, recall or redeploy from a deployable's chips. Placement comes first, so cancelling it
 * costs nothing; then `post` posts the action card (and spends the action), and only after that
 * are tokens placed and the charge spent.
 */
export async function runDeployableAction(
  dep: LancerDEPLOYABLE,
  field: string,
  post: () => Promise<boolean>
): Promise<boolean> {
  const scene = canvas?.ready ? canvas.scene : null;
  // No map to put it on: just the action card, as before
  if (!scene) return post();
  if (field === "activation") {
    const item = grantingItem(dep);
    if (!hasDeployCharge(item)) return false;
    const positions = await pickDeployPositions(dep, Math.max(1, dep.system.instances ?? 1));
    if (!positions) return false;
    if (!(await post())) return false;
    await changeDeployedTokens({ actorUuid: dep.uuid!, sceneId: scene!.id!, positions });
    await spendDeployCharge(item);
    return true;
  }
  if (field === "redeploy") {
    // Pick it up from where it is and put it somewhere else
    const old = deployedTokens(dep, scene);
    const positions = await pickDeployPositions(dep, Math.max(1, old.length));
    if (!positions) return false;
    if (!(await post())) return false;
    await changeDeployedTokens({
      actorUuid: dep.uuid!,
      sceneId: scene!.id!,
      positions,
      removeIds: old.map(t => t.id!),
    });
    return true;
  }
  if (field === "recall") {
    if (!(await post())) return false;
    const old = deployedTokens(dep, scene);
    if (old.length && scene) {
      await changeDeployedTokens({ actorUuid: dep.uuid!, sceneId: scene.id!, removeIds: old.map(t => t.id!) });
    }
    return true;
  }
  return post();
}

/**
 * A deployable at 0 HP is destroyed: mark its token defeated, and clear the mark if it's repaired.
 * Run by the user who made the change.
 */
export async function markDeployableDestroyed(actor: LancerActor, changed: any): Promise<void> {
  if (!actor.is_deployable()) return;
  const hp = changed?.system?.hp?.value;
  if (hp === undefined) return;
  const status = CONFIG.specialStatusEffects.DEFEATED as string;
  const destroyed = actor.system.hp.value <= 0;
  if (destroyed === actor.statuses.has(status)) return;
  await actor.toggleStatusEffect(status, { active: destroyed, overlay: true } as any);
}
