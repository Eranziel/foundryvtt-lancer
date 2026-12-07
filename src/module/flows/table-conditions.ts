import type { LancerActor } from "../actor/lancer-actor";
import type { LancerCombatant } from "../combat/lancer-combat";
import { LANCER } from "../config";
import { startMeltdown, stopMeltdown } from "./meltdown";

const lp = LANCER.log_prefix;

/** A condition a structure/overheat outcome (or its follow-up check) inflicts. */
export interface TableCondition {
  /** Status id */
  status?: string;
  /** Lasts until the end of the affected mech's next turn, rather than until removed */
  untilNextTurnEnd?: boolean;
  /** Starts a reactor meltdown after this many of the mech's turns ("1d6" is rolled by the GM) */
  meltdown?: number | "1d6";
  /** Stops a running meltdown countdown */
  endsMeltdown?: boolean;
}

/** Flag marking a status this module applied from a table outcome, so its duration is ours to manage. */
export const TABLE_CONDITION_FLAG = "tableCondition";

const NEXT_TURN = true;

/**
 * The condition each structure/overheat outcome inflicts, keyed by the same i18n description key the
 * chat card shows the player. Keeping the two in one place is the point: the card and the applied
 * status can only disagree if this table is edited without reading the text next to it.
 *
 * Outcomes that destroy the mech inflict nothing and are absent.
 * So are the two that hang on a follow-up check -- overheat "meltdown.2" (ENGINEERING) and structure
 * "direct.2" (HULL): those are resolved by CHECK_OUTCOMES once the check is rolled.
 */
const CONDITION_BY_OUTCOME: Record<string, TableCondition> = {
  // Overheat. EXPOSED lasts until cleared (Stabilize clears it).
  "lancer.tables.overheat.description.meltdown.3plus": { status: "exposed" },
  "lancer.tables.overheat.description.destabilized": { status: "exposed" },
  "lancer.tables.overheat.description.shunt": { status: "impaired", untilNextTurnEnd: NEXT_TURN },
  // "...suffers a reactor meltdown at the end of your next turn."
  "lancer.tables.overheat.description.irreversible": { meltdown: 1 },
  "lancer.tables.overheat.description.meltdown.1": { meltdown: 1 },
  // Structure
  "lancer.tables.structure.description.direct.3plus": { status: "stunned", untilNextTurnEnd: NEXT_TURN },
  "lancer.tables.structure.description.glancing": { status: "impaired", untilNextTurnEnd: NEXT_TURN },
  // Structure, unique physiology (Monstrosity). SLOW is for the rest of the scene and PRONE until it
  // stands up, so neither is timed.
  "lancer.tables.structureMonstrosity.description.direct.3plus": { status: "stunned", untilNextTurnEnd: NEXT_TURN },
  "lancer.tables.structureMonstrosity.description.dismember": { status: "slow" },
  "lancer.tables.structureMonstrosity.description.powerful": { status: "prone" },
  "lancer.tables.structureMonstrosity.description.glancing": { status: "impaired", untilNextTurnEnd: NEXT_TURN },
};

/** The condition an outcome inflicts, or null. Takes the description key, before it is localized. */
export function conditionForOutcome(descriptionKey: string): TableCondition | null {
  return CONDITION_BY_OUTCOME[descriptionKey] ?? null;
}

/**
 * Follow-up checks a table outcome asks for, and what passing or failing them does. The chat card's
 * check button names one of these, so the check flow can resolve it once rolled.
 */
export type CheckOutcomeId = "structureDirectHit" | "monstrosityDirectHit" | "meltdownEngineering" | "preventMeltdown";

interface CheckOutcome {
  /** Description i18n key whose check this resolves (for reference) */
  table: string;
  success: { text: string; condition?: TableCondition };
  // retry: a check the card offers again after a failure
  failure: { text: string; condition?: TableCondition; destroyed?: boolean; retry?: CheckOutcomeId };
}

export const CHECK_OUTCOMES: Record<CheckOutcomeId, CheckOutcome> = {
  structureDirectHit: {
    table: "lancer.tables.structure.description.direct.2",
    success: {
      text: "lancer.tables.checkOutcome.directHit.success",
      condition: { status: "stunned", untilNextTurnEnd: NEXT_TURN },
    },
    failure: { text: "lancer.tables.checkOutcome.directHit.failure", destroyed: true },
  },
  monstrosityDirectHit: {
    table: "lancer.tables.structureMonstrosity.description.direct.2",
    success: { text: "lancer.tables.checkOutcome.monstrosityDirectHit.success" },
    failure: { text: "lancer.tables.checkOutcome.monstrosityDirectHit.failure", destroyed: true },
  },
  meltdownEngineering: {
    table: "lancer.tables.overheat.description.meltdown.2",
    success: { text: "lancer.tables.checkOutcome.meltdown.success", condition: { status: "exposed" } },
    failure: {
      text: "lancer.tables.checkOutcome.meltdown.failure",
      condition: { meltdown: "1d6" },
      retry: "preventMeltdown",
    },
  },
  // "A reactor meltdown can be prevented by retrying the ENGINEERING check as a full action."
  preventMeltdown: {
    table: "lancer.tables.overheat.description.meltdown.2",
    success: { text: "lancer.tables.checkOutcome.preventMeltdown.success", condition: { endsMeltdown: true } },
    failure: { text: "lancer.tables.checkOutcome.preventMeltdown.failure", retry: "preventMeltdown" },
  },
};

export function isCheckOutcomeId(id: unknown): id is CheckOutcomeId {
  return typeof id === "string" && Object.hasOwn(CHECK_OUTCOMES, id);
}

/**
 * Duration and start data that make an effect last until the end of the actor's next turn, or null
 * when the actor is not in a running combat (the condition is then applied without an end).
 *
 * Core counts "turns" by position in a fixed turn order, which Lancer's activations don't have, so
 * this uses rounds with a turnEnd expiry on the actor's own combatant: the effect ends at the first
 * end of that combatant's turn once the rounds have run down. "Your next turn" is later this round if
 * the mech hasn't acted yet, and next round if it has or is acting now.
 */
export function nextTurnEndTiming(actor: LancerActor): { duration: object; start: object } | null {
  const combat = game.combat;
  if (!combat?.started) return null;
  const combatant = combat.getCombatantsByActor(actor as any)[0] as LancerCombatant | undefined;
  if (!combatant) return null;
  const actingNow = combat.combatant?.id === combatant.id;
  const hasActed = !((combatant.activations?.value ?? 0) > 0);
  const rounds = actingNow || hasActed ? 1 : 0;
  const ActiveEffect = foundry.documents.ActiveEffect as any;
  return {
    duration: { value: rounds, units: "rounds", expiry: "turnEnd", expired: false },
    start: { ...ActiveEffect.getEffectStart(combat), combatant: combatant.id },
  };
}

/**
 * Apply the condition an outcome inflicted. Shared by the structure and overheat flows and the
 * follow-up checks.
 *
 * Deliberately not gated on the `structure` automation setting: that one only governs whether the
 * system *prompts* for the roll ("Automatically prompt for a structure or stress roll when a mech
 * reaches 0 hp or exceeds its heat cap"). Someone who turns the prompt off and rolls from the sheet
 * still rolled the outcome, and the flow already spends their stress and heat either way -- skipping
 * the condition there would just lose it silently.
 */
export async function applyTableCondition(
  actor: LancerActor,
  condition: TableCondition | null | undefined
): Promise<void> {
  if (!condition) return;
  if (condition.endsMeltdown) await stopMeltdown(actor);
  if (condition.meltdown) await startMeltdown(actor, condition.meltdown);
  const { status } = condition;
  if (!status) return;
  const timing = condition.untilNextTurnEnd ? nextTurnEndTiming(actor) : null;
  const existing = actor.effects.find(e => e.statuses.has(status));
  if (existing) {
    const ours = !!existing.getFlag(game.system.id as any, TABLE_CONDITION_FLAG as any);
    // Applied some other way (by hand, a talent...): how long it lasts is not ours to decide.
    if (!ours) return;
    // An earlier outcome's condition that already ran out: replace it rather than revive it.
    if (existing.duration.expired) {
      await existing.delete();
    } else {
      // Still running: a new outcome restarts it, or makes it last until removed if this one does.
      await existing.update(
        timing
          ? { duration: timing.duration, start: timing.start }
          : { duration: { value: null, units: "seconds", expiry: null, expired: false } }
      );
      return;
    }
  }
  console.log(
    `${lp} Applying ${status}${timing ? " until the end of its next turn" : ""} from a structure/overheat outcome to ${actor.name}`
  );
  const ActiveEffect = foundry.documents.ActiveEffect as any;
  const effect = await ActiveEffect.fromStatusEffect(status, { parent: actor });
  effect.updateSource({
    [`flags.${game.system.id}.${TABLE_CONDITION_FLAG}`]: true,
    ...(timing ?? {}),
  });
  await ActiveEffect.create(effect.toObject(), { parent: actor, keepId: true });
}

/**
 * Core marks a timed effect expired instead of deleting it, which leaves it on the token as a
 * switched-off status. Remove the ones we applied when that happens. Runs on the active GM, which is
 * the client that performs core's expiry update.
 */
export function registerTableConditionHooks() {
  Hooks.on("updateActiveEffect", (effect: ActiveEffect, changed: any) => {
    if (changed?.duration?.expired !== true) return;
    if (!game.users?.activeGM?.isSelf) return;
    if (!effect.getFlag(game.system.id as any, TABLE_CONDITION_FLAG as any)) return;
    effect.delete().catch(e => console.error(`${lp} Could not remove expired ${effect.name}`, e));
  });
}
