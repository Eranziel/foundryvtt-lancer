import type { LancerActor, LancerDEPLOYABLE } from "../actor/lancer-actor";
import { COVER_BEHAVIOR } from "../canvas/cover";
import { LANCER } from "../config";
import { DamageType, DeployableType } from "../enums";
import { slugify } from "../util/lid";
import { DamageRollFlow } from "./damage";
import { deployableOwner, DEPLOYER_FLAG } from "./deploy";
import { StatRollFlow } from "./stat";
import { isGrunt } from "./effect-actions";
import { applyTableCondition, type TableCondition } from "./table-conditions";

import fields = foundry.data.fields;

const lp = LANCER.log_prefix;

type Point = { x: number; y: number };
type Offset = { i: number; j: number };
type RegionDocument = foundry.documents.RegionDocument;

/** Token flag on a planted mine: `{ armed, armOnLeave }` (out of combat, arms once the deployer steps away). */
export const MINE_FLAG = "mine";
/** Region flag: the id of the mine token whose trigger area this is. */
export const MINE_REGION_FLAG = "mineToken";
/** Region flag on a Smoke Mine's cloud: `{ actorUuid, turnEnds }`, when it disperses. */
export const SMOKE_FLAG = "smoke";
/** Chat message flag on a detonation card. */
export const DETONATION_FLAG = "mineDetonation";
/** Chat message flag on a save rolled against a detonation: `{ detonation, actorUuid, success }`. */
export const MINE_SAVE_FLAG = "mineSave";
/** Region behavior type id for a mine's trigger area. */
export const MINE_BEHAVIOR = "mine";

export type SaveStat = "agi" | "sys" | "hull" | "eng";

const STAT_PATH: Record<SaveStat, string> = {
  agi: "system.agi",
  sys: "system.sys",
  hull: "system.hull",
  eng: "system.eng",
};

/** What a mine does when it goes off. */
export interface MineEffect {
  /**
   * What sets it off: any character moving over or adjacent, only allied ones, only flying ones, or
   * nothing (it must be detonated remotely).
   */
  trigger: "any" | "allied" | "flying" | "remote";
  /** The affected area: a Burst around the mine, a Line toward the character who set it off, or one character in range */
  area: { burst: number } | { line: number } | { single: number };
  save?: SaveStat;
  damage?: { type: DamageType; val: string; ap?: boolean };
  /** Damage on a successful save: half, or none */
  onSave?: "half" | "none";
  /** What failing the save does, on top of the damage */
  fail?: TableCondition & { removesStatus?: string };
  /** Leaves soft cover over a Burst this big, until the end of the detonating character's next turn */
  smoke?: number;
  /** i18n key: what the card says happens (anything not automated) */
  text: string;
}

/** The core book's mines, keyed by the slug of their name (their LID is "dep_" + this). */
export const CORE_MINES: Record<string, MineEffect> = {
  smoke_mine: { trigger: "allied", area: { burst: 3 }, smoke: 3, text: "lancer.mines.effect.smoke" },
  explosive_mine: {
    trigger: "any",
    area: { burst: 1 },
    save: "agi",
    damage: { type: DamageType.Explosive, val: "2d6" },
    onSave: "half",
    text: "lancer.mines.effect.explosive",
  },
  breaching_charge: {
    trigger: "remote",
    area: { burst: 1 },
    save: "agi",
    damage: { type: DamageType.Explosive, val: "2d6", ap: true },
    onSave: "half",
    text: "lancer.mines.effect.breaching",
  },
  flash_mine: { trigger: "any", area: { burst: 1 }, save: "agi", text: "lancer.mines.effect.flash" },
  mesmer_mine: {
    trigger: "any",
    area: { burst: 2 },
    save: "sys",
    fail: { status: "immobilized", untilNextTurnEnd: true },
    text: "lancer.mines.effect.mesmer",
  },
  bouncing_mine: {
    trigger: "flying",
    area: { burst: 1 },
    save: "sys",
    damage: { type: DamageType.Explosive, val: "2d6" },
    onSave: "half",
    fail: { removesStatus: "flying" },
    text: "lancer.mines.effect.bouncing",
  },
  havok_mine: {
    trigger: "any",
    area: { line: 5 },
    save: "agi",
    damage: { type: DamageType.Burn, val: "4" },
    onSave: "half",
    text: "lancer.mines.effect.havok",
  },
  grounding_mine: {
    trigger: "remote",
    area: { single: 5 },
    save: "hull",
    fail: { status: "prone" },
    text: "lancer.mines.effect.grounding",
  },
};

/** A mine nobody wrote an entry for: it goes off in a Burst 1 and the card shows its own text. */
const UNKNOWN_MINE: MineEffect = { trigger: "any", area: { burst: 1 }, text: "" };

export function isMine(actor: LancerActor | null | undefined): actor is LancerDEPLOYABLE {
  return !!actor?.is_deployable() && actor.system.type === DeployableType.Mine;
}

export function mineKey(dep: LancerDEPLOYABLE): string {
  const lid = dep.system.lid ?? "";
  return lid.startsWith("dep_") ? lid.slice(4) : slugify(dep.name ?? "");
}

export function mineEffect(dep: LancerDEPLOYABLE): MineEffect {
  return CORE_MINES[mineKey(dep)] ?? CORE_MINES[slugify(dep.name ?? "")] ?? UNKNOWN_MINE;
}

function isMineToken(token: TokenDocument | null | undefined): boolean {
  return !!token && isMine(token.actor as LancerActor | null);
}

/** Mechs, pilots and NPCs: what sets off mines and gets hit by them. Deployables don't. */
function isCharacter(token: TokenDocument): boolean {
  const actor = token.actor as LancerActor | null;
  return !!actor && (actor.is_mech() || actor.is_pilot() || actor.is_npc());
}

/** The deployer's save target, which its deployables use; the mine's own if there's no deployer. */
export function mineSaveTarget(dep: LancerDEPLOYABLE): number {
  const owner = deployableOwner(dep);
  const n = Number((owner?.system as { save?: number } | undefined)?.save ?? dep.system.save);
  return Number.isFinite(n) && n > 0 ? n : 10;
}

// ===== Grid =====

/** Spaces between two tokens, measured from their nearest occupied spaces (as Lancer measures range). */
export function tokenDistance(a: TokenDocument, b: TokenDocument, aData: object = {}): number {
  const scene = a.parent as Scene;
  const grid = (scene as any).grid;
  if (grid.isGridless) {
    const ca = (a as any).getCenterPoint(aData) as Point;
    const cb = (b as any).getCenterPoint() as Point;
    const d = grid.measurePath([ca, cb]).distance / grid.distance;
    return Math.max(0, Math.round(d - ((a.width ?? 1) + (b.width ?? 1)) / 2 + 1));
  }
  const as = (a as any).getOccupiedGridSpaceOffsets(aData) as Offset[];
  const bs = (b as any).getOccupiedGridSpaceOffsets() as Offset[];
  return Math.min(...as.flatMap(s => bs.map(t => grid.measurePath([s, t]).spaces as number)));
}

/** The grid spaces within `range` of a token, the ones it stands in included. */
function spacesAround(token: TokenDocument, range: number): Offset[] {
  const grid = (token.parent as any).grid;
  const occupied = (token as any).getOccupiedGridSpaceOffsets() as Offset[];
  const is = occupied.map(o => o.i);
  const js = occupied.map(o => o.j);
  const cells: Offset[] = [];
  for (let i = Math.min(...is) - range - 1; i <= Math.max(...is) + range + 1; i++) {
    for (let j = Math.min(...js) - range - 1; j <= Math.max(...js) + range + 1; j++) {
      const d = Math.min(...occupied.map(o => grid.measurePath([o, { i, j }]).spaces as number));
      if (d <= range) cells.push({ i, j });
    }
  }
  return cells;
}

/** A region shape covering everything within `range` spaces of the token. */
function areaShape(token: TokenDocument, range: number): object {
  const grid = (token.parent as any).grid;
  if (grid.isGridless) {
    const c = (token as any).getCenterPoint() as Point;
    return { type: "circle", x: c.x, y: c.y, radius: (range + (token.width ?? 1) / 2) * grid.size };
  }
  return { type: "grid", offsets: spacesAround(token, range) };
}

// ===== Trigger regions =====

/**
 * A mine's trigger area. When a character it reacts to moves into (or within) the area while the
 * mine is armed, the move stops there and the mine goes off.
 */
export class MineRegionBehaviorType extends (foundry.data.regionBehaviors.RegionBehaviorType as any) {
  static LOCALIZATION_PREFIXES = ["lancer.mines.behavior"];

  static defineSchema() {
    return {
      // Unused, but a behavior needs a schema
      note: new fields.StringField({ required: false, blank: true, initial: "" }),
    };
  }

  static async onTokenMove(this: any, event: any) {
    const token = event.data.token as TokenDocument;
    const region = this.parent?.parent as RegionDocument | undefined;
    const scene = region?.parent as Scene | undefined;
    const mineId = region?.getFlag(game.system.id as any, MINE_REGION_FLAG as any) as string | undefined;
    const mine = mineId ? (scene?.tokens.get(mineId) as TokenDocument | undefined) : undefined;
    if (!mine || !triggers(mine, token)) return;
    // Being put somewhere (including settling below) isn't moving there
    if (event.data.movement?.passed?.waypoints?.at(-1)?.action === "displace") return;
    if (event.user.isSelf) {
      (token as any).stopMovement?.();
      await settleInto(token, region!);
    }
    if (!game.users?.activeGM?.isSelf) return;
    // Let the token arrive before the blast
    const animation = (token as any).object?.movementAnimationPromise;
    if (animation) await (game as any).raceWithWindowHidden?.(animation);
    await detonateMine(mine, { trigger: token });
  }

  static events = {
    tokenMoveIn: MineRegionBehaviorType.onTokenMove,
    tokenMoveWithin: MineRegionBehaviorType.onTokenMove,
  };
}

/**
 * A stopped move leaves the token where it crossed into the area, between spaces. Put it in the
 * nearest space it entered.
 */
async function settleInto(token: TokenDocument, region: RegionDocument): Promise<void> {
  const grid = (token.parent as any).grid;
  if (grid.isGridless) return;
  const animation = (token as any).object?.movementAnimationPromise;
  if (animation) await (game as any).raceWithWindowHidden?.(animation);
  const x = token._source.x;
  const y = token._source.y;
  const doc = token as any;
  const here = doc.getSnappedPosition({ x, y });
  if (here.x === x && here.y === y) return;
  const half = grid.size / 2;
  const candidates = [-half, half]
    .flatMap(dx => [-half, half].map(dy => doc.getSnappedPosition({ x: x + dx, y: y + dy }) as Point))
    .filter(p => doc.testInsideRegion(region, { x: p.x, y: p.y }))
    .sort((a, b) => Math.hypot(a.x - x, a.y - y) - Math.hypot(b.x - x, b.y - y));
  const to = candidates[0] ?? here;
  await doc.move({ x: to.x, y: to.y, action: "displace" });
}

export function registerMineBehavior() {
  const config = CONFIG.RegionBehavior as any;
  config.dataModels[MINE_BEHAVIOR] = MineRegionBehaviorType;
  config.typeIcons[MINE_BEHAVIOR] = "cci cci-mine";
}

/** Whether `token` moving near this mine sets it off. */
function triggers(mine: TokenDocument, token: TokenDocument): boolean {
  if (token === mine || !isCharacter(token)) return false;
  if (!mine.getFlag(game.system.id as any, MINE_FLAG as any)?.armed) return false;
  if (detonating.has(mine.uuid!)) return false;
  const effect = mineEffect(mine.actor as LancerDEPLOYABLE);
  switch (effect.trigger) {
    case "remote":
      return false;
    case "allied":
      return token.disposition === mine.disposition;
    case "flying":
      return isFlying(token);
    default:
      return true;
  }
}

function isFlying(token: TokenDocument): boolean {
  return !!(token.actor as LancerActor | null)?.statuses.has("flying") || (token.elevation ?? 0) > 0;
}

/** Whether the deployer is in a running combat, so the mine waits for the end of its turn to arm. */
function deployerInCombat(ownerUuid: string | null): boolean {
  const combat = game.combat;
  if (!ownerUuid || !combat?.started) return false;
  return combat.combatants.some(c => actorMatches(c.actor as LancerActor | null, ownerUuid));
}

/** Whether an actor is the one a uuid names, or an unlinked token of it. */
function actorMatches(actor: LancerActor | null | undefined, uuid: string): boolean {
  if (!actor) return false;
  return actor.uuid === uuid || (actor.isToken && (actor.token as any)?.baseActor?.uuid === uuid);
}

/**
 * Called by the active GM once a mine's tokens are on the map: arm them (now, out of combat; at the
 * end of the deployer's turn, in it), draw their trigger areas, and tell the deployer's side where
 * they are, with Detonate and Disarm buttons.
 */
export async function plantMines(dep: LancerDEPLOYABLE, tokens: TokenDocument[]): Promise<void> {
  if (!tokens.length) return;
  const scene = tokens[0].parent as Scene;
  const ownerUuid = (tokens[0].getFlag(game.system.id as any, DEPLOYER_FLAG as any) as string | null) ?? null;
  // In combat, mines arm at the end of the deployer's turn. Out of it there are no turns, so they arm
  // once the deployer has stepped away: arming at once would let its first step set them off.
  const inCombat = deployerInCombat(ownerUuid);
  const deployer = ownerUuid ? deployerTokenOf(scene, ownerUuid) : null;
  const states = tokens.map(t => {
    const armed = !inCombat && (!deployer || tokenDistance(t, deployer) > 1);
    return { armed, armOnLeave: !inCombat && !armed };
  });
  await scene.updateEmbeddedDocuments(
    "Token",
    tokens.map((t, n) => ({ _id: t.id, [`flags.${game.system.id}.${MINE_FLAG}`]: states[n] })) as any
  );
  const armed = states.every(st => st.armed);
  const onLeave = states.some(st => st.armOnLeave);
  const effect = mineEffect(dep);
  if (effect.trigger !== "remote") {
    await scene.createEmbeddedDocuments(
      "Region",
      tokens.map(t => ({
        name: game.i18n.format("lancer.mines.triggerArea", { name: dep.name ?? "" }),
        color: "#ff6a00",
        shapes: [areaShape(t, 1)],
        behaviors: [{ type: MINE_BEHAVIOR, name: dep.name ?? "", system: {} }],
        flags: { [game.system.id]: { [MINE_REGION_FLAG]: t.id } },
      })) as any
    );
  }
  await postPlantedCard(dep, tokens, armed, onLeave);
}

/** The deployer's token on a scene. */
function deployerTokenOf(scene: Scene, ownerUuid: string): TokenDocument | null {
  return (
    (scene.tokens.contents as TokenDocument[]).find(t => actorMatches(t.actor as LancerActor | null, ownerUuid)) ?? null
  );
}

/**
 * Out of combat, a deployer's mines that wait for it to step away arm once it's more than 1 space
 * from them. Active GM only.
 */
async function armMinesOnLeave(token: TokenDocument): Promise<void> {
  const scene = token.parent as Scene | null;
  const actor = token.actor as LancerActor | null;
  if (!scene || !actor || isMineToken(token)) return;
  const updates = (scene.tokens.contents as TokenDocument[])
    .filter(t => {
      if (!isMineToken(t)) return false;
      const state = t.getFlag(game.system.id as any, MINE_FLAG as any) as
        | { armed?: boolean; armOnLeave?: boolean }
        | undefined;
      if (!state?.armOnLeave || state.armed) return false;
      const deployer = t.getFlag(game.system.id as any, DEPLOYER_FLAG as any) as string | null;
      return !!deployer && actorMatches(actor, deployer) && tokenDistance(t, token) > 1;
    })
    .map(t => ({ _id: t.id, [`flags.${game.system.id}.${MINE_FLAG}`]: { armed: true, armOnLeave: false } }));
  if (!updates.length) return;
  console.log(`${lp} ${actor.name} stepped away: arming ${updates.length} mine(s)`);
  await scene.updateEmbeddedDocuments("Token", updates as any);
}

async function postPlantedCard(dep: LancerDEPLOYABLE, tokens: TokenDocument[], armed: boolean, onLeave: boolean) {
  const owner = deployableOwner(dep);
  const buttons = tokens
    .map(
      (t, n) => `<div class="lancer-mine-controls">
      ${tokens.length > 1 ? `<span>#${n + 1}</span>` : ""}
      <a class="flow-button lancer-button" data-flow-type="mineDetonate" data-token-uuid="${t.uuid}">
        <i class="cci cci-explosive i--3"></i> ${game.i18n.localize("lancer.mines.detonate")}</a>
      <a class="flow-button lancer-button" data-flow-type="mineDisarm" data-token-uuid="${t.uuid}">
        <i class="fas fa-screwdriver-wrench i--3"></i> ${game.i18n.localize("lancer.mines.disarm")}</a>
    </div>`
    )
    .join("");
  const effect = mineEffect(dep);
  const when = armed
    ? game.i18n.localize("lancer.mines.armedNow")
    : game.i18n.format(onLeave ? "lancer.mines.armsOnLeave" : "lancer.mines.armsLater", {
        name: owner?.name ?? "",
      });
  const how =
    effect.trigger === "remote"
      ? game.i18n.localize("lancer.mines.remoteOnly")
      : game.i18n.localize(`lancer.mines.trigger.${effect.trigger}`);
  const description = `<p>${when} ${how}</p>${buttons}`;
  const content = await foundry.applications.handlebars.renderTemplate(
    `systems/${game.system.id}/templates/chat/generic-card.hbs`,
    { title: game.i18n.format("lancer.mines.plantedTitle", { name: dep.name ?? "" }), description }
  );
  // Mines are hidden from the other side: only whoever owns the mine (and the GMs) see where it is
  const whisper = (game.users?.contents ?? [])
    .filter(u => u.isGM || dep.testUserPermission(u, "OWNER"))
    .map(u => u.id!);
  await ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ actor: (owner ?? dep) as any }),
    content,
    whisper,
  } as any);
}

/** At the end of an actor's turn, the mines it planted arm. Active GM only. */
export async function armMinesTurnEnd(actor: LancerActor): Promise<void> {
  if (!game.users?.activeGM?.isSelf) return;
  for (const scene of game.scenes?.contents ?? []) {
    const updates = (scene.tokens.contents as TokenDocument[])
      .filter(t => {
        if (!isMineToken(t as TokenDocument)) return false;
        const state = t.getFlag(game.system.id as any, MINE_FLAG as any) as { armed?: boolean } | undefined;
        if (!state || state.armed) return false;
        const deployer = t.getFlag(game.system.id as any, DEPLOYER_FLAG as any) as string | null;
        return !!deployer && actorMatches(actor, deployer);
      })
      .map(t => ({ _id: t.id, [`flags.${game.system.id}.${MINE_FLAG}.armed`]: true }));
    if (!updates.length) continue;
    console.log(`${lp} Arming ${updates.length} mine(s) planted by ${actor.name}`);
    await scene.updateEmbeddedDocuments("Token", updates as any);
  }
}

/** A Smoke Mine's cloud disperses at the end of the detonating character's next turn. Active GM only. */
export async function smokeTurnEnd(actor: LancerActor): Promise<void> {
  if (!game.users?.activeGM?.isSelf) return;
  for (const scene of game.scenes?.contents ?? []) {
    for (const region of (scene as any).regions.contents as RegionDocument[]) {
      const smoke = region.getFlag(game.system.id as any, SMOKE_FLAG as any) as
        | { actorUuid: string; turnEnds: number }
        | undefined;
      if (!smoke || !actorMatches(actor, smoke.actorUuid)) continue;
      if (smoke.turnEnds <= 1) await region.delete();
      else await region.setFlag(game.system.id as any, SMOKE_FLAG as any, { ...smoke, turnEnds: smoke.turnEnds - 1 });
    }
  }
}

/**
 * When a mine token goes (detonated, disarmed, deleted by hand), its trigger area goes with it. And
 * out of combat, a deployer moving away arms its mines.
 */
export function registerMineHooks() {
  Hooks.on("updateToken", (token: TokenDocument, changes: any) => {
    if (!game.users?.activeGM?.isSelf) return;
    if (!("x" in changes || "y" in changes)) return;
    armMinesOnLeave(token);
  });
  Hooks.on("deleteToken", (token: TokenDocument) => {
    if (!game.users?.activeGM?.isSelf) return;
    const scene = token.parent as any;
    const ids = (scene?.regions?.contents ?? [])
      .filter((r: RegionDocument) => r.getFlag(game.system.id as any, MINE_REGION_FLAG as any) === token.id)
      .map((r: RegionDocument) => r.id);
    if (ids.length) scene.deleteEmbeddedDocuments("Region", ids);
  });
}

// ===== Detonation =====

/** Mines going off right now, so one moving token can't set the same mine off twice. */
const detonating = new Set<string>();

/** The characters a mine's blast reaches. */
function affectedTokens(mine: TokenDocument, effect: MineEffect, trigger?: TokenDocument | null, chosen: TokenDocument[] = []) {
  const scene = mine.parent as Scene;
  const characters = (scene.tokens.contents as TokenDocument[]).filter(t => t !== mine && isCharacter(t));
  const area = effect.area;
  if ("single" in area) {
    const pick = chosen.find(t => characters.includes(t) && tokenDistance(mine, t) <= area.single);
    return pick ? [pick] : [];
  }
  if ("line" in area && trigger) return inLine(mine, trigger, area.line, characters);
  const radius = "burst" in area ? area.burst : 1;
  let hit = characters.filter(t => tokenDistance(mine, t) <= radius);
  // A Bouncing Mine goes off in the air: only what flies is up there with it
  if (effect.trigger === "flying") hit = hit.filter(t => isFlying(t) || t === trigger);
  return hit;
}

/** Characters in a Line `length` spaces long from the mine toward `toward`. */
function inLine(mine: TokenDocument, toward: TokenDocument, length: number, characters: TokenDocument[]) {
  const grid = (mine.parent as any).grid;
  const from = (mine as any).getCenterPoint() as Point;
  const to = (toward as any).getCenterPoint() as Point;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy);
  if (!len) return [toward];
  const ux = dx / len;
  const uy = dy / len;
  const reach = (length + 0.5) * grid.size;
  const halfWidth = grid.size / 2;
  return characters.filter(t => {
    if (t === toward) return true;
    const points: Point[] = grid.isGridless
      ? [(t as any).getCenterPoint()]
      : ((t as any).getOccupiedGridSpaceOffsets() as Offset[]).map(o => grid.getCenterPoint(o));
    return points.some(p => {
      const px = p.x - from.x;
      const py = p.y - from.y;
      const along = px * ux + py * uy;
      const across = Math.abs(px * uy - py * ux);
      return along > 0 && along <= reach && across < halfWidth;
    });
  });
}

export interface DetonationData {
  id: string;
  name: string;
  key: string;
  /** The deployer, or the mine's world actor: who the damage roll is from */
  sourceUuid: string;
  save?: SaveStat;
  saveTarget: number;
  targets: { tokenUuid: string; actorUuid: string; name: string }[];
}

/**
 * Set off a mine: work out who's caught in it, leave smoke if it's a Smoke Mine, remove it from the
 * map, and post a card with each target's save and the damage roll. Active GM only (it deletes the
 * token); others ask through the socket.
 */
export async function detonateMine(
  mine: TokenDocument,
  opts: { trigger?: TokenDocument | null; chosen?: TokenDocument[] } = {}
): Promise<void> {
  const dep = mine.actor as LancerDEPLOYABLE | null;
  if (!dep || !isMine(dep) || detonating.has(mine.uuid!)) return;
  detonating.add(mine.uuid!);
  try {
    const scene = mine.parent as Scene;
    const effect = mineEffect(dep);
    const targets = affectedTokens(mine, effect, opts.trigger, opts.chosen);
    const smokeShape = effect.smoke ? areaShape(mine, effect.smoke) : null;
    console.log(`${lp} ${dep.name} detonates on ${scene.name}, catching ${targets.length} character(s)`);

    const owner = deployableOwner(dep);
    const base = (dep.isToken ? (mine as any).baseActor : dep) as LancerActor | null;
    const data: DetonationData = {
      id: foundry.utils.randomID(),
      name: dep.name ?? "",
      key: mineKey(dep),
      sourceUuid: (owner ?? base ?? dep).uuid!,
      save: effect.save,
      saveTarget: mineSaveTarget(dep),
      targets: targets.map(t => ({
        tokenUuid: t.uuid!,
        actorUuid: (t.actor as LancerActor).uuid!,
        name: t.name ?? "",
      })),
    };
    const detail = effect.text ? game.i18n.localize(effect.text) : (dep.system.detail ?? "");
    // Gone before the smoke goes down: creating a region updates the tokens in it, which would race the deletion
    await mine.delete();
    if (smokeShape) {
      const detonator = opts.trigger ?? null;
      const actorUuid = (detonator?.actor as LancerActor | null)?.uuid ?? null;
      const actingNow = !!detonator && game.combat?.combatant?.tokenId === detonator.id;
      await scene.createEmbeddedDocuments("Region", [
        {
          name: game.i18n.format("lancer.mines.smokeCloud", { name: dep.name ?? "" }),
          color: "#9a9a9a",
          shapes: [smokeShape],
          behaviors: [{ type: COVER_BEHAVIOR, name: dep.name ?? "", system: { cover: "soft", size: null } }],
          flags: actorUuid ? { [game.system.id]: { [SMOKE_FLAG]: { actorUuid, turnEnds: actingNow ? 2 : 1 } } } : {},
        },
      ] as any);
    }

    await postDetonationCard(data, effect, detail, owner ?? base);
  } finally {
    detonating.delete(mine.uuid!);
  }
}

async function postDetonationCard(data: DetonationData, effect: MineEffect, detail: string, speaker: LancerActor | null) {
  const statName = data.save ? game.i18n.localize(`lancer.mines.stat.${data.save}`) : "";
  const rows = data.targets
    .map(t => {
      const save = data.save
        ? `<a class="flow-button lancer-button" data-flow-type="mineSave" data-actor-id="${t.actorUuid}"
            data-check-type="${data.save}" data-save-target="${data.saveTarget}"
            data-mine="${data.key}" data-detonation="${data.id}">
            <i class="cci cci-save i--3"></i> ${game.i18n.format("lancer.mines.saveButton", {
              stat: statName,
              target: String(data.saveTarget),
            })}</a>`
        : "";
      return `<li class="lancer-mine-target" data-uuid="${t.tokenUuid}"><b>${t.name}</b> ${save}</li>`;
    })
    .join("");
  const targets = data.targets.length
    ? `<ul class="lancer-mine-targets">${rows}</ul>`
    : `<p>${game.i18n.localize("lancer.mines.noTargets")}</p>`;
  const damage =
    effect.damage && data.targets.length
      ? `<a class="flow-button lancer-button" data-flow-type="mineDamage" data-detonation="${data.id}">
          <i class="cci cci-${effect.damage.type.toLowerCase()} i--3"></i> ${game.i18n.format(
            "lancer.mines.damageButton",
            { damage: `${effect.damage.val} ${effect.damage.type}` }
          )}</a>`
      : "";
  const description = `<p>${detail}</p>${targets}${damage}`;
  const content = await foundry.applications.handlebars.renderTemplate(
    `systems/${game.system.id}/templates/chat/generic-card.hbs`,
    { title: game.i18n.format("lancer.mines.detonatedTitle", { name: data.name }), description }
  );
  await ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ actor: speaker as any, alias: data.name } as any),
    content,
    flags: { [game.system.id]: { [DETONATION_FLAG]: data } },
  } as any);
}

// ===== Buttons =====

interface MineRequest {
  op: "detonate" | "disarm";
  tokenUuid: string;
  /** Characters the user targeted, for mines that affect one chosen character */
  chosen?: string[];
  userId: string;
}

/** Detonate or disarm from the card's buttons. Only the active GM can remove tokens, so others ask it. */
export async function requestMineAction(op: MineRequest["op"], tokenUuid: string): Promise<void> {
  const chosen = Array.from((game.user?.targets ?? []) as Set<Token>).map(t => t.document.uuid!);
  const request: MineRequest = { op, tokenUuid, chosen, userId: game.user!.id! };
  const mine = fromUuidSync(tokenUuid) as TokenDocument | null;
  if (!mine) {
    ui.notifications?.warn(game.i18n.localize("lancer.mines.gone"));
    return;
  }
  if (game.users?.activeGM?.isSelf) return handleMineRequest(request);
  if (!game.users?.activeGM) {
    ui.notifications?.error(game.i18n.localize("lancer.deploy.noGM"));
    return;
  }
  game.socket?.emit(`system.${game.system.id}`, { action: "mine", data: request });
}

/** Socket handler: the active GM detonates or removes a mine for a user who owns it. */
export async function handleMineRequest(request: MineRequest): Promise<void> {
  if (!game.users?.activeGM?.isSelf) return;
  const user = game.users.get(request.userId);
  const mine = (await fromUuid(request.tokenUuid)) as TokenDocument | null;
  if (!user || !mine || !isMineToken(mine)) return;
  if (!user.isGM && !(mine.actor as LancerActor).testUserPermission(user, "OWNER")) {
    console.warn(`${lp} ${user.name} does not own ${mine.name}; not touching it`);
    return;
  }
  if (request.op === "disarm") {
    console.log(`${lp} ${mine.name} disarmed`);
    await mine.delete();
    return;
  }
  const chosen = (request.chosen ?? [])
    .map(uuid => fromUuidSync(uuid) as TokenDocument | null)
    .filter((t): t is TokenDocument => !!t && t.parent === mine.parent);
  await detonateMine(mine, { chosen });
}

/** A save against a detonation, from the card. */
export async function beginMineSave(
  actor: LancerActor,
  stat: SaveStat,
  target: number,
  key: string,
  detonation: string
): Promise<boolean> {
  const statName = game.i18n.localize(`lancer.mines.stat.${stat}`);
  const flow = new StatRollFlow(actor, {
    path: STAT_PATH[stat] ?? STAT_PATH.agi,
    title: game.i18n.format("lancer.mines.saveTitle", { stat: statName }),
    save: { target, mine: key, detonation },
  });
  return flow.begin();
}

/**
 * Once a save against a mine is rolled: apply what failing it does, and say what happened.
 * Returns the card's effect text.
 */
export async function resolveMineSave(
  actor: LancerActor,
  save: { target: number; mine?: string; success?: boolean },
  total: number
): Promise<string> {
  const success = total >= save.target;
  save.success = success;
  const effect = save.mine ? CORE_MINES[save.mine] : undefined;
  if (!success && effect?.fail) {
    await applyTableCondition(actor, effect.fail);
    const removes = effect.fail.removesStatus;
    if (removes && actor.statuses.has(removes)) {
      await actor.toggleStatusEffect(removes, { active: false } as any);
    }
  }
  let text = game.i18n.format(success ? "lancer.mines.saved" : "lancer.mines.failed", { target: String(save.target) });
  if (effect?.damage && success) {
    text += " " + game.i18n.localize(effect.onSave === "none" ? "lancer.mines.noDamage" : "lancer.mines.halfDamage");
  }
  return text;
}

/**
 * Roll a detonation's damage against the characters caught in it. Those who passed their save take
 * half (or none), as the saves already rolled against this card say; the HUD can still change it.
 */
export async function beginMineDamage(detonationId: string): Promise<void> {
  const message = game.messages?.find(
    m => (m.getFlag(game.system.id as any, DETONATION_FLAG as any) as DetonationData | undefined)?.id === detonationId
  );
  const data = message?.getFlag(game.system.id as any, DETONATION_FLAG as any) as DetonationData | undefined;
  if (!data) return;
  const effect = CORE_MINES[data.key];
  if (!effect?.damage) return;
  const saved = new Map<string, boolean>();
  for (const m of game.messages?.contents ?? []) {
    const s = m.getFlag(game.system.id as any, MINE_SAVE_FLAG as any) as
      | { detonation: string; actorUuid: string; success: boolean }
      | undefined;
    if (s?.detonation === detonationId) saved.set(s.actorUuid, s.success);
  }
  // A Grunt that saves takes no damage at all (core p.327)
  const grunt = (t: DetonationData["targets"][number]) =>
    isGrunt((fromUuidSync(t.tokenUuid) as TokenDocument | null)?.actor as LancerActor | null);
  const caught = data.targets
    .filter(t => !(saved.get(t.actorUuid) && (effect.onSave === "none" || grunt(t))))
    .map(t => ({ t, token: (fromUuidSync(t.tokenUuid) as TokenDocument | null)?.object as Token | null }))
    .filter((x): x is { t: DetonationData["targets"][number]; token: Token } => !!x.token);
  const half = caught.filter(x => effect.onSave === "half" && saved.get(x.t.actorUuid)).map(x => x.token.document.uuid!);
  console.log(`${lp} ${data.name} damage: ${half.length} of ${caught.length} take half`);
  const source = (fromUuidSync(data.sourceUuid) as LancerActor | null) ?? (caught[0]?.token.actor as LancerActor);
  if (!source) return;
  const flow = new DamageRollFlow(source, {
    title: game.i18n.format("lancer.mines.damageTitle", { name: data.name }),
    damage: [{ type: effect.damage.type, val: effect.damage.val }],
    ap: !!effect.damage.ap,
    configurable: false,
    add_burn: effect.damage.type === DamageType.Burn,
    tags: [],
    hit_results: caught.map(x => ({ target: x.token, total: "0", usedLockOn: false, hit: true, crit: false })) as any,
    has_normal_hit: true,
    has_crit_hit: false,
    use_hit_targets: true,
    half_damage_targets: half,
  });
  await flow.begin();
}

// ===== Placement =====

/**
 * Why a mine can't go at `position` (top-left, for the token `doc`), or null if it can: it needs a
 * free space, not adjacent to another mine (`extra` are mines being placed in the same go).
 */
export function minePlacementProblem(doc: TokenDocument, position: Point, scene: Scene, extra: Point[] = []): string | null {
  const grid = (scene as any).grid;
  if (grid.isGridless) return null;
  const cells = (doc as any).getOccupiedGridSpaceOffsets(position) as Offset[];
  const near = (others: Offset[], range: number) =>
    cells.some(c => others.some(o => (grid.measurePath([c, o]).spaces as number) <= range));
  for (const token of scene.tokens.contents as TokenDocument[]) {
    const theirs = (token as any).getOccupiedGridSpaceOffsets() as Offset[];
    if (isMineToken(token) && near(theirs, 1)) return "lancer.mines.tooClose";
    if (near(theirs, 0)) return "lancer.mines.occupied";
  }
  for (const p of extra) {
    if (near((doc as any).getOccupiedGridSpaceOffsets(p) as Offset[], 1)) return "lancer.mines.tooClose";
  }
  return null;
}
