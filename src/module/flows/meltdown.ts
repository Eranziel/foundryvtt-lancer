import type { LancerActor } from "../actor/lancer-actor";
import { LANCER } from "../config";
import { DamageType } from "../enums";
import { DamageRollFlow } from "./damage";

const lp = LANCER.log_prefix;

const STATUS = "reactor_meltdown";

/**
 * Reactor meltdowns, counted on the actor's `meltdown_timer`: the number of its turns left before the
 * reactor goes. The count drops at the start of each of its turns, and the meltdown happens at the end
 * of the turn that brings it to 0. So a timer of 1 means "at the end of your next turn" whether it is
 * set during that mech's own turn or someone else's, and 1d6 means "after 1d6 of your turns".
 *
 * The turn hooks only run in combat; out of combat the GM counts turns.
 */

function hasStatusIcon(): boolean {
  return CONFIG.statusEffects.some(s => s.id === STATUS);
}

/** Only the active GM drives the countdown, so it isn't counted once per GM. */
function isDriver(): boolean {
  return !!game.users?.activeGM?.isSelf;
}

/**
 * Start a meltdown countdown. With "1d6", the GM rolls it in secret ("rolled by the GM"). If one is
 * already running, the sooner of the two stands.
 */
export async function startMeltdown(actor: LancerActor, turns: number | "1d6"): Promise<void> {
  if (!actor.is_mech() && !actor.is_npc()) return;
  let count: number;
  if (turns === "1d6") {
    const roll = await new Roll("1d6").evaluate();
    await roll.toMessage(
      {
        speaker: ChatMessage.getSpeaker({ actor: actor as any }),
        flavor: game.i18n.format("lancer.tables.meltdown.secretRoll", { name: actor.name ?? "" }),
      },
      { messageMode: "blind" } as any
    );
    count = roll.total ?? 1;
  } else {
    count = turns;
  }
  const current = actor.system.meltdown_timer;
  if (current !== null && current !== undefined && current <= count) return;
  console.log(`${lp} Reactor meltdown for ${actor.name} in ${count} of its turns`);
  await actor.update({ "system.meltdown_timer": count });
  if (hasStatusIcon() && !actor.statuses.has(STATUS)) await actor.toggleStatusEffect(STATUS, { active: true });
}

/** Stop a countdown, as passing the retried ENGINEERING check does. */
export async function stopMeltdown(actor: LancerActor): Promise<void> {
  if (!actor.is_mech() && !actor.is_npc()) return;
  if (actor.system.meltdown_timer === null || actor.system.meltdown_timer === undefined) return;
  await actor.update({ "system.meltdown_timer": null });
  if (actor.statuses.has(STATUS)) await actor.toggleStatusEffect(STATUS, { active: false });
}

/** Start of one of the actor's turns: one turn closer. */
export async function meltdownTurnStart(actor: LancerActor): Promise<void> {
  if (!isDriver() || (!actor.is_mech() && !actor.is_npc())) return;
  const timer = actor.system.meltdown_timer;
  if (typeof timer === "number" && timer > 0) await actor.update({ "system.meltdown_timer": timer - 1 });
}

/** End of one of the actor's turns: the reactor goes if the count has run out. */
export async function meltdownTurnEnd(actor: LancerActor): Promise<void> {
  if (!isDriver() || (!actor.is_mech() && !actor.is_npc())) return;
  if (actor.system.meltdown_timer === 0) await reactorMeltdown(actor);
}

/**
 * The reactor melts down: "The explosion annihilates your mech, killing anyone inside and causing a
 * BURST 2 explosion that deals 4d6 explosive damage. Characters caught in the explosion that succeed
 * on an AGILITY save take half of this damage." (Self Destruct, which works "as though it suffered a
 * reactor meltdown".)
 */
export async function reactorMeltdown(actor: LancerActor): Promise<void> {
  if (!actor.is_mech() && !actor.is_npc()) return;
  console.log(`${lp} Reactor meltdown: ${actor.name}`);
  await actor.update({
    "system.meltdown_timer": null,
    "system.structure.value": 0,
    "system.stress.value": 0,
    "system.hp.value": 0,
  });
  if (actor.statuses.has(STATUS)) await actor.toggleStatusEffect(STATUS, { active: false });
  const description = `${game.i18n.localize("lancer.tables.meltdown.explosion")}
    <a class="flow-button lancer-button" data-flow-type="meltdownDamage" data-actor-id="${actor.uuid}">
      <i class="cci cci-explosive i--3"></i> ${game.i18n.localize("lancer.tables.meltdown.rollDamage")}
    </a>`;
  const render = foundry.applications.handlebars.renderTemplate;
  const content = await render(`systems/${game.system.id}/templates/chat/generic-card.hbs`, {
    title: game.i18n.format("lancer.tables.meltdown.title", { name: actor.name ?? "" }),
    description,
  });
  await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor: actor as any }), content });
}

/**
 * Roll the explosion's 4d6 explosive damage against everything within BURST 2 of the mech. Each
 * target's AGILITY save for half is theirs to make.
 */
export async function beginMeltdownDamageFlow(actor: LancerActor): Promise<void> {
  const origin = actor.getActiveTokens()[0]?.document as any;
  const targets = origin
    ? (canvas.tokens?.placeables ?? []).filter(t => {
        if (t.document === origin || !t.actor) return false;
        try {
          return origin.computeRange(t.document) <= 2;
        } catch {
          return false;
        }
      })
    : [];
  const flow = new DamageRollFlow(actor, {
    title: game.i18n.localize("lancer.tables.meltdown.damageTitle"),
    damage: [{ type: DamageType.Explosive, val: "4d6" }],
    configurable: false,
    add_burn: false,
    tags: [],
    hit_results: targets.map(target => ({ target, total: "0", usedLockOn: false, hit: true, crit: false })) as any,
    has_normal_hit: true,
    has_crit_hit: false,
    use_hit_targets: true,
  });
  await flow.begin();
}
