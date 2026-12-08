// Import TypeScript modules
import { LANCER } from "../config";
import { LancerActor } from "../actor/lancer-actor";
import { resolveDotpath } from "../helpers/commons";
import { renderTemplateStep } from "./_render";
import { LancerFlowState } from "./interfaces";
import { LancerItem } from "../item/lancer-item";
import { AccDiffHudData, type AccDiffHudDataSerialized } from "../apps/acc_diff";
import { openSlidingHud } from "../apps/slidinghud";
import type { UUIDRef } from "../source-template";
import { Flow, type FlowState, type Step } from "./flow";
import { applyTableCondition, CHECK_OUTCOMES } from "./table-conditions";
import { MINE_SAVE_FLAG, resolveMineSave } from "./mines";
import { resolveEffectSave } from "./effect-actions";

const lp = LANCER.log_prefix;

export function registerStatSteps(flowSteps: Map<string, Step<any, any> | Flow<any>>) {
  flowSteps.set("initStatRollData", initStatRollData);
  flowSteps.set("showStatRollHUD", showStatRollHUD);
  flowSteps.set("rollCheck", rollCheck);
  flowSteps.set("applyCheckOutcome", applyCheckOutcome);
  flowSteps.set("printStatRollCard", printStatRollCard);
}

export class StatRollFlow extends Flow<LancerFlowState.StatRollData> {
  static steps = ["initStatRollData", "showStatRollHUD", "rollCheck", "applyCheckOutcome", "printStatRollCard"];

  constructor(uuid: UUIDRef | LancerItem | LancerActor, data: Partial<LancerFlowState.StatRollData>) {
    const state: LancerFlowState.StatRollData = {
      type: "stat",
      title: data?.title ?? "",
      path: data?.path ?? "system.hull", // We need to pick some kind of default
      bonus: data?.bonus ?? 0,
      acc_diff: data?.acc_diff ?? undefined,
      roll_str: data?.roll_str ?? "1d20",
      effect: data?.effect ?? undefined,
      outcome: data?.outcome,
      save: data?.save,
    };
    if (!state.title && uuid instanceof LancerItem) state.title = uuid.name!;

    super(uuid, state);
  }
}

async function initStatRollData(
  state: FlowState<LancerFlowState.StatRollData>,
  options?: { title?: string; acc_diff?: AccDiffHudDataSerialized }
): Promise<boolean> {
  if (!state.data) throw new TypeError(`Stat roll flow state missing!`);
  // If we only have an actor, it's a HASE roll
  if (!state.item) {
    let pathParts = state.data.path.split(".");
    state.data.title = options?.title || state.data.title || pathParts[pathParts.length - 1].toUpperCase();
    state.data.bonus = resolveDotpath(state.actor, state.data.path) as number;
    state.data.acc_diff = options?.acc_diff
      ? AccDiffHudData.fromObject(options.acc_diff)
      : AccDiffHudData.fromParams(state.actor, undefined, state.data.title);
    state.data.effect = undefined; // HASE rolls don't have effects
    return true;
  } else {
    // Otherwise, it's a pilot skill roll
    if (!state.item.is_skill()) throw new TypeError(`Invalid item for stat roll flow!`);
    if (!state.actor.is_pilot()) throw new TypeError(`Non-pilots can't roll skill triggers!`);
    state.data.title = options?.title || state.data.title || state.item.name!;
    state.data.path = "system.curr_rank";
    state.data.bonus = state.item.system.curr_rank * 2;
    state.data.acc_diff = options?.acc_diff
      ? AccDiffHudData.fromObject(options.acc_diff)
      : AccDiffHudData.fromParams(state.actor, undefined, state.data.title);
    // I guess we don't show skill descriptions in the chat cards.
    // state.data.effect = state.item.system.description;
    return true;
  }
}

async function showStatRollHUD(state: FlowState<LancerFlowState.StatRollData>): Promise<boolean> {
  if (!state.data) throw new TypeError(`Stat roll flow state missing!`);
  try {
    state.data.acc_diff = await openSlidingHud("hase", state.data.acc_diff!);
  } catch (_e) {
    // User hit cancel, abort the flow
    return false;
  }
  let acc_str = state.data.acc_diff.base.total != 0 ? ` + ${state.data.acc_diff.base.total}d6kh1` : "";
  state.data.roll_str = `1d20+${state.data.bonus || 0}${acc_str}`;
  return true;
}

async function rollCheck(state: FlowState<LancerFlowState.StatRollData>): Promise<boolean> {
  if (!state.data) throw new TypeError(`Stat roll flow state missing!`);
  if (!state.data.acc_diff) throw new TypeError(`Stat roll acc/diff data missing!`);
  // Do the roll, this really is async despite the warning
  let roll = await new Roll(state.data.roll_str).evaluate();
  state.data.result = {
    roll,
    tt: await roll.getTooltip(),
  };
  return true;
}

/**
 * Resolve the structure/overheat outcome this check was rolled for, if any: a HULL check after a
 * Direct Hit, or an ENGINEERING check after a Meltdown. A check succeeds on 10 or more. The result is
 * written into the card's effect text so the player sees what happened.
 */
async function applyCheckOutcome(state: FlowState<LancerFlowState.StatRollData>): Promise<boolean> {
  if (!state.data) throw new TypeError(`Stat roll flow state missing!`);
  if (state.data.save && state.data.result) {
    // A save (against a mine, or an attack's or system's effect): it passes on the save target, not 10
    const total = state.data.result.roll.total!;
    state.data.effect = state.data.save.mine
      ? await resolveMineSave(state.actor, state.data.save, total)
      : await resolveEffectSave(state.actor, state.data.save, total);
    return true;
  }
  const outcome = state.data.outcome ? CHECK_OUTCOMES[state.data.outcome] : undefined;
  const total = state.data.result?.roll.total;
  if (!outcome || total === undefined) return true;
  const result = total >= 10 ? outcome.success : outcome.failure;
  const actor = state.actor;
  if ("destroyed" in result && result.destroyed && (actor.is_mech() || actor.is_npc())) {
    await actor.update({ "system.structure.value": 0, "system.hp.value": 0 });
  }
  await applyTableCondition(actor, result.condition);
  state.data.effect = game.i18n.localize(result.text);
  if ("retry" in result && result.retry) {
    state.data.effect += ` <a class="flow-button lancer-button" data-flow-type="check" data-check-type="eng"
      data-check-outcome="${result.retry}" data-actor-id="${actor.uuid}">
      <i class="fas fa-dice-d20 i--3"></i> ${game.i18n.localize("lancer.tables.checkOutcome.retry")}</a>`;
  }
  return true;
}

async function printStatRollCard(state: FlowState<LancerFlowState.StatRollData>): Promise<boolean> {
  if (!state.data) throw new TypeError(`Stat roll flow state missing!`);
  const template = `systems/${game.system.id}/templates/chat/stat-roll-card.hbs`;
  const save = state.data.save;
  // Saves against a detonation are tagged, so its damage roll knows who passed
  const flags = save?.detonation
    ? { [MINE_SAVE_FLAG]: { detonation: save.detonation, actorUuid: state.actor.uuid, success: !!save.success } }
    : undefined;
  await renderTemplateStep(state.actor, template, state.data, flags);
  return true;
}
