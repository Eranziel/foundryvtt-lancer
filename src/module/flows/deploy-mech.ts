import type { LancerActor } from "../actor/lancer-actor";
import { LANCER } from "../config";
import { deploymentOpen, deploymentRegions, regionContains } from "../canvas/deployment";
import { placeGhosts } from "./deploy";

const lp = LANCER.log_prefix;

type Point = { x: number; y: number };
type Offset = { i: number; j: number };

/**
 * Deployment (core p.267): before combat starts, players place their active mech anywhere inside
 * the scene's deployment zones. The panel (deploy-panel.ts) offers it; the active GM creates the
 * token, since players can't create tokens by default.
 */

/** The mechs the user deploys: their character's active mech, or the active mechs they own. */
export function deployableMechs(user: User): LancerActor[] {
  const mechs = new Set<LancerActor>();
  const character = (user as any).character as LancerActor | null;
  if (character?.is_mech()) mechs.add(character);
  else if (character?.is_pilot()) {
    const mech = character.system.active_mech?.value as LancerActor | undefined;
    if (mech) mechs.add(mech);
  }
  if (!mechs.size && !user.isGM) {
    for (const actor of (game.actors?.contents ?? []) as LancerActor[]) {
      if (!actor.is_mech() || !actor.testUserPermission(user, "OWNER")) continue;
      const pilot = actor.system.pilot?.value as LancerActor | undefined;
      if (!pilot || (pilot as any).system.active_mech?.value === actor) mechs.add(actor);
    }
  }
  return [...mechs].filter(m => m.testUserPermission(user, "OWNER"));
}

/** Whether the actor has a token on the scene. */
export function isDeployed(actor: LancerActor, scene: Scene): boolean {
  return scene.tokens.some(t => t.actorId === actor.id);
}

/** The mechs the user can still deploy onto the scene now. */
export function mechsToDeploy(user: User, scene: Scene | null | undefined): LancerActor[] {
  if (!scene || !deploymentOpen(scene)) return [];
  return deployableMechs(user).filter(m => !isDeployed(m, scene));
}

/** Rectangles overlap (gridless scenes). */
function overlaps(a: PIXI.Rectangle, b: PIXI.Rectangle): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/**
 * Why a token can't go at top-left `p` on the scene, or null if it can: every space it covers must
 * be inside a deployment zone, and no visible token may stand there.
 */
export function deployProblem(doc: any, p: Point, scene: Scene): string | null {
  const zones = deploymentRegions(scene);
  const grid = scene.grid as any;
  const inZone = (point: Point) => zones.some(z => regionContains(z, point));
  const visibleTokens = (scene.tokens.contents as any[]).filter(t => !t.hidden && t.id !== doc.id);
  if (grid.isGridless) {
    const rect = new PIXI.Rectangle(p.x, p.y, doc.width * grid.sizeX, doc.height * grid.sizeY);
    const inset = Math.min(rect.width, rect.height) * 0.05;
    const points = [
      { x: rect.x + inset, y: rect.y + inset },
      { x: rect.right - inset, y: rect.y + inset },
      { x: rect.x + inset, y: rect.bottom - inset },
      { x: rect.right - inset, y: rect.bottom - inset },
      { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 },
    ];
    if (!points.every(inZone)) return "lancer.deploy.mech.outsideZone";
    const taken = visibleTokens.some(t =>
      overlaps(rect, new PIXI.Rectangle(t.x, t.y, t.width * grid.sizeX, t.height * grid.sizeY))
    );
    return taken ? "lancer.deploy.mech.occupied" : null;
  }
  const cells = (doc.getOccupiedGridSpaceOffsets({ x: p.x, y: p.y }) ?? []) as Offset[];
  if (!cells.length || !cells.every(c => inZone(grid.getCenterPoint(c)))) return "lancer.deploy.mech.outsideZone";
  const key = (o: Offset) => `${o.i},${o.j}`;
  const ours = new Set(cells.map(key));
  const taken = visibleTokens.some(t =>
    ((t.getOccupiedGridSpaceOffsets() ?? []) as Offset[]).some(o => ours.has(key(o)))
  );
  return taken ? "lancer.deploy.mech.occupied" : null;
}

/**
 * An unplaced token for the mech, sized the way the token will be once created (with the token
 * size automation on, a token takes its actor's Size when created, not before).
 */
async function mechTokenDocument(mech: LancerActor, data: object, scene: Scene): Promise<any> {
  const doc = (await mech.getTokenDocument(data as any, { parent: scene } as any)) as any;
  const automation = game.settings.get(game.system.id, LANCER.setting_automation) as any;
  if (automation?.token_size && !doc.getFlag(game.system.id, "manual_token_size")) {
    const size = Math.max(1, (mech.system as any).size ?? 1);
    doc.updateSource({ width: size, height: size });
  }
  return doc;
}

let placing = false;

/** Whether the user is placing a mech now. */
export function isPlacingMech(): boolean {
  return placing;
}

/** Let the user place the mech inside a deployment zone on the viewed scene, then deploy it there. */
export async function deployMech(mech: LancerActor): Promise<void> {
  const scene = canvas?.ready ? canvas.scene : null;
  if (!scene) return void ui.notifications?.warn(game.i18n.localize("lancer.deploy.noScene"));
  if (!deploymentOpen(scene)) return void ui.notifications?.warn(game.i18n.localize("lancer.deploy.mech.closed"));
  if (isDeployed(mech, scene)) return;
  if (placing) return;
  if (!game.user!.isGM && !game.users?.activeGM) {
    return void ui.notifications?.error(game.i18n.localize("lancer.deploy.noGM"));
  }
  placing = true;
  try {
    const doc = await mechTokenDocument(mech, {}, scene);
    const texture = await foundry.canvas.loadTexture(doc.texture.src);
    canvas.tokens?.activate();
    const container = new PIXI.Container();
    canvas.tokens!.preview!.addChild(container);
    ui.notifications?.info(game.i18n.format("lancer.deploy.mech.hint", { name: mech.name ?? "" }));
    const picked = await placeGhosts({
      doc,
      texture,
      container,
      count: 1,
      problem: p => deployProblem(doc, p, scene),
      warn: why => ui.notifications?.warn(game.i18n.format(why, { name: mech.name ?? "" })),
      allowOverride: game.user!.isGM,
    });
    if (!picked) return;
    const request: MechDeployRequest = {
      userId: game.user!.id as string,
      actorUuid: mech.uuid as string,
      sceneId: scene.id!,
      x: picked[0].x,
      y: picked[0].y,
    };
    if (game.user!.isGM) await fulfillMechDeploy(request);
    else game.socket?.emit(`system.${game.system.id}`, { action: "deployMech", data: request });
  } finally {
    placing = false;
  }
}

interface MechDeployRequest {
  userId: string;
  actorUuid: string;
  sceneId: string;
  x: number;
  y: number;
}

/** Socket handler: the active GM deploys a player's mech, after checking they may. */
export async function handleMechDeployRequest(request: MechDeployRequest): Promise<void> {
  if (!game.users?.activeGM?.isSelf) return;
  await fulfillMechDeploy(request);
}

async function fulfillMechDeploy(request: MechDeployRequest): Promise<void> {
  const user = game.users?.get(request.userId);
  const scene = game.scenes?.get(request.sceneId);
  const mech = (await fromUuid(request.actorUuid)) as LancerActor | null;
  if (!user || !scene || !mech?.is_mech()) return;
  const refuse = (why: string) => console.warn(`${lp} Not deploying ${mech.name} for ${user.name}: ${why}`);
  if (!mech.testUserPermission(user, "OWNER")) return refuse("they don't own it");
  if (isDeployed(mech, scene)) return refuse("it is already on the scene");
  const doc = await mechTokenDocument(mech, { x: request.x, y: request.y }, scene);
  if (!user.isGM) {
    if (!deploymentOpen(scene)) return refuse("deployment is closed");
    const problem = deployProblem(doc, request, scene);
    if (problem) return refuse(game.i18n.format(problem, { name: mech.name ?? "" }));
  }
  console.log(`${lp} Deploying ${mech.name} for ${user.name} on ${scene.name}`);
  const [token] = (await scene.createEmbeddedDocuments("Token", [doc.toObject()])) as any[];
  if (!token) return;

  // Join the encounter the GM has set up on this scene but not started yet
  const combat = ((game.combats?.contents ?? []) as unknown as Combat[]).find(
    (c: Combat) => !c.started && (c as any).scene?.id === scene.id
  ) as Combat | undefined;
  if (combat && !combat.combatants.some((c: any) => c.tokenId === token.id)) {
    await (combat as any).createEmbeddedDocuments("Combatant", [
      { tokenId: token.id, sceneId: scene.id, actorId: mech.id, hidden: token.hidden } as any,
    ]);
  }
}
