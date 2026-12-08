import type { LancerActor } from "../actor/lancer-actor";
import { LANCER } from "../config";
import type { LancerItem } from "../item/lancer-item";
import type { LancerFlowState } from "./interfaces";
import { StatRollFlow } from "./stat";
import { applyTableCondition } from "./table-conditions";

const lp = LANCER.log_prefix;

export type SaveStat = "agi" | "sys" | "hull" | "eng";

const STAT_PATH: Record<SaveStat, string> = {
  agi: "system.agi",
  sys: "system.sys",
  hull: "system.hull",
  eng: "system.eng",
};

/** Conditions an effect inflicts: status ids, and whether they last until the end of the target's next turn. */
export interface EffectCondition {
  statuses: string[];
  untilNextTurnEnd: boolean;
}

/** One thing an effect's text asks for: a save (with what failing it inflicts), or conditions outright. */
export interface ParsedEffect extends EffectCondition {
  save?: SaveStat;
}

// ===== Grunts =====

/**
 * Whether an NPC has the GRUNT template (core p.327): it takes no damage at all on a successful save,
 * and is destroyed by heat from anyone else.
 */
export function isGrunt(actor: LancerActor | null | undefined): boolean {
  if (!actor?.is_npc()) return false;
  if (actor.statuses.has("grunt")) return true;
  return actor.items.some(i => i.is_npc_template() && /^\s*grunt\s*$/i.test(i.name ?? ""));
}

// ===== Parsing =====

/** Condition names as effect text writes them, and their status ids. */
const STATUS_WORDS: [RegExp, string][] = [
  [/\bimpaired\b/i, "impaired"],
  [/\bslow(?:ed)?\b/i, "slow"],
  [/\bimmobili[sz]ed\b/i, "immobilized"],
  [/\bjammed\b/i, "jammed"],
  [/\bshredded\b/i, "shredded"],
  [/\bexposed\b/i, "exposed"],
  [/\bprone\b/i, "prone"],
  [/\bstunned\b/i, "stunned"],
  [/\block[\s-]?on\b/i, "lockon"],
];

const SAVE_STATS: Record<string, SaveStat> = { hull: "hull", agility: "agi", systems: "sys", engineering: "eng" };

const SAVE = /\b(?:succeed on|succeed at|pass|make|makes)\s+an?\s+(hull|agility|systems|engineering)\s+save\b/i;
// A verb that puts a condition on someone: "is Impaired", "becomes Slowed", "be knocked Prone", "gains Lock On"
const INFLICTS =
  /\b(?:is|are|be|becomes?|gains?|receives?|suffers?|knocked|knocks?\s+\w+)\b(?:\s+(?:also|then|immediately|knocked))*\s+(?:and\s+)?(?:lock[\s-]?on|impaired|slow(?:ed)?|immobili[sz]ed|jammed|shredded|exposed|prone|stunned)\b/i;
// The target's next turn, not the attacker's: anything else we leave for the GM to remove
const NEXT_TURN = /until the end of (?:their|its|his|her|the target'?s|the character'?s|that character'?s|each target'?s) next turn/i;
// Sentences about the user itself, not its target
const SELF = /\b(?:you|yourself|itself|this npc|the npc|this mech)\b/i;

function textOf(html: string | null | undefined): string {
  if (!html) return "";
  const div = document.createElement("div");
  div.innerHTML = html;
  return (div.textContent ?? "").replace(/\s+/g, " ").trim();
}

function statusesIn(text: string): string[] {
  const found: { at: number; id: string }[] = [];
  for (const [re, id] of STATUS_WORDS) {
    const m = text.match(re);
    if (m && m.index !== undefined) found.push({ at: m.index, id });
  }
  return found.sort((a, b) => a.at - b.at).map(f => f.id);
}

/**
 * What an effect's text asks for, sentence by sentence: "must succeed on a HULL save or be knocked
 * Prone" is a save, "the target is Impaired until the end of their next turn" a condition. Anything
 * it can't read (damage, movement, choices) is left out: the card still shows the text.
 *
 * `targetOnly` (for systems, whose text is about the user as often as its target) only takes
 * conditions from sentences that name a target or character.
 */
export function parseEffectText(html: string | null | undefined, opts: { targetOnly?: boolean } = {}): ParsedEffect[] {
  const text = textOf(html);
  if (!text) return [];
  const results: ParsedEffect[] = [];
  for (const sentence of text.split(/(?<=[.;!?])\s+|\n+/)) {
    const untilNextTurnEnd = NEXT_TURN.test(sentence);
    const save = sentence.match(SAVE);
    if (save && save.index !== undefined) {
      // What failing does comes after the save: "...save or be knocked Prone"
      const after = sentence.slice(save.index + save[0].length);
      const failure = after.match(/\bor\b(.*)$/i)?.[1] ?? "";
      results.push({ save: SAVE_STATS[save[1].toLowerCase()], statuses: statusesIn(failure), untilNextTurnEnd });
      continue;
    }
    if (!INFLICTS.test(sentence)) continue;
    if (SELF.test(sentence)) continue;
    if (opts.targetOnly && !/\b(?:target|targets|character|characters|hostile|they|them)\b/i.test(sentence)) continue;
    const statuses = statusesIn(sentence.slice(sentence.search(INFLICTS)));
    if (statuses.length) results.push({ statuses, untilNextTurnEnd });
  }
  return results;
}

// ===== Buttons =====

function attr(value: unknown): string {
  return foundry.utils.escapeHTML(JSON.stringify(value));
}

function statusLabel(id: string): string {
  const effect = CONFIG.statusEffects.find(e => e.id === id) as { name?: string; label?: string } | undefined;
  return game.i18n.localize(effect?.name ?? effect?.label ?? id);
}

function conditionLabel(c: EffectCondition): string {
  const names = c.statuses.map(statusLabel).join(", ");
  return c.untilNextTurnEnd ? game.i18n.format("lancer.effectActions.untilNextTurn", { names }) : names;
}

function saveTargetOf(actor: LancerActor): number {
  const n = Number((actor.system as { save?: number }).save);
  return Number.isFinite(n) && n > 0 ? n : 10;
}

function buttonsFor(source: LancerActor, token: Token, effects: ParsedEffect[]): string {
  const actor = token.actor as LancerActor | null;
  if (!actor) return "";
  const stats: Record<SaveStat, string> = {
    agi: game.i18n.localize("lancer.mines.stat.agi"),
    sys: game.i18n.localize("lancer.mines.stat.sys"),
    hull: game.i18n.localize("lancer.mines.stat.hull"),
    eng: game.i18n.localize("lancer.mines.stat.eng"),
  };
  return effects
    .map(e => {
      const condition: EffectCondition = { statuses: e.statuses, untilNextTurnEnd: e.untilNextTurnEnd };
      if (e.save) {
        const target = saveTargetOf(source);
        const fails = e.statuses.length ? ` → ${conditionLabel(condition)}` : "";
        return `<a class="flow-button lancer-button" data-flow-type="effectSave" data-actor-id="${actor.uuid}"
          data-check-type="${e.save}" data-save-target="${target}" data-condition="${attr(condition)}">
          <i class="cci cci-save i--3"></i> ${game.i18n.format("lancer.mines.saveButton", {
            stat: stats[e.save],
            target: String(target),
          })}${fails}</a>`;
      }
      return `<a class="flow-button lancer-button" data-flow-type="applyCondition" data-target-uuid="${token.document.uuid}"
        data-condition="${attr(condition)}">
        <i class="cci cci-condition-impaired i--3"></i> ${game.i18n.format("lancer.effectActions.apply", {
          names: conditionLabel(condition),
        })}</a>`;
    })
    .join(" ");
}

/**
 * The card section of buttons for an attack's or system's effects: per target, apply what the text
 * says it inflicts, or roll the save it calls for. Empty when the text asks for nothing we can do.
 *
 * - `onHit` applies to targets that were hit, `onCrit` to those critically hit (on top of `onHit`).
 * - `always` applies to every target, hit or not.
 * - With no hit results (a system), every target gets `always`.
 */
export function effectActionsHtml(args: {
  source: LancerActor;
  hitResults?: LancerFlowState.HitResult[];
  targets?: Token[];
  onHit?: string[];
  onCrit?: string[];
  always?: string[];
  targetOnly?: boolean;
}): string {
  const parse = (texts?: string[]) =>
    (texts ?? []).flatMap(t => parseEffectText(t, { targetOnly: args.targetOnly }));
  const onHit = parse(args.onHit);
  const onCrit = parse(args.onCrit);
  const always = parse(args.always);
  if (!onHit.length && !onCrit.length && !always.length) return "";

  const rows: string[] = [];
  const entries = args.hitResults?.length
    ? args.hitResults.map(hr => ({ token: hr.target, hit: hr.hit || hr.crit, crit: hr.crit }))
    : (args.targets ?? []).map(token => ({ token, hit: true, crit: false }));
  for (const { token, hit, crit } of entries) {
    if (!token?.actor) continue;
    const effects = [...always, ...(hit ? onHit : []), ...(crit ? onCrit : [])];
    const buttons = buttonsFor(args.source, token, effects);
    if (buttons) rows.push(`<li class="lancer-effect-target"><b>${token.name}</b> ${buttons}</li>`);
  }
  if (!rows.length) return "";
  return `<div class="card clipped lancer-effect-actions">
    <div class="lancer-mini-header">${game.i18n.localize("lancer.effectActions.title")}</div>
    <ul class="lancer-effect-targets">${rows.join("")}</ul>
  </div>`;
}

/** The effect texts of an NPC feature or mech weapon/system, by when they apply. */
export function itemEffectTexts(item: LancerItem | null | undefined): { onHit: string[]; onCrit: string[]; effect: string[] } {
  const sys = (item?.system ?? {}) as { on_hit?: string; on_crit?: string; effect?: string };
  return {
    onHit: sys.on_hit ? [sys.on_hit] : [],
    onCrit: sys.on_crit ? [sys.on_crit] : [],
    effect: sys.effect ? [sys.effect] : [],
  };
}

// ===== Handlers =====

function parseCondition(raw: string | undefined): EffectCondition | null {
  try {
    const c = JSON.parse(raw ?? "");
    if (!Array.isArray(c?.statuses)) return null;
    return { statuses: c.statuses.filter((s: unknown) => typeof s === "string"), untilNextTurnEnd: !!c.untilNextTurnEnd };
  } catch {
    return null;
  }
}

export async function applyEffectCondition(actor: LancerActor, condition: EffectCondition): Promise<void> {
  for (const status of condition.statuses) {
    await applyTableCondition(actor, { status, untilNextTurnEnd: condition.untilNextTurnEnd });
  }
}

interface ConditionRequest {
  tokenUuid: string;
  condition: EffectCondition;
  messageId: string | null;
  userId: string;
}

/**
 * Apply a card's condition to a target. Whoever doesn't own the target (a player hitting an NPC)
 * asks the active GM, who checks the card is theirs.
 */
export async function requestApplyCondition(element: HTMLElement): Promise<void> {
  const tokenUuid = element.dataset.targetUuid ?? "";
  const condition = parseCondition(element.dataset.condition);
  const token = fromUuidSync(tokenUuid) as TokenDocument | null;
  const actor = token?.actor as LancerActor | null;
  if (!condition || !actor) return;
  if (actor.isOwner) {
    await applyEffectCondition(actor, condition);
    return;
  }
  if (!game.users?.activeGM) {
    ui.notifications?.error(game.i18n.localize("lancer.deploy.noGM"));
    return;
  }
  const messageId = (element.closest("[data-message-id]") as HTMLElement | null)?.dataset.messageId ?? null;
  const request: ConditionRequest = { tokenUuid, condition, messageId, userId: game.user!.id! };
  game.socket?.emit(`system.${game.system.id}`, { action: "applyCondition", data: request });
}

/** Socket handler: the active GM applies a condition from a card the requesting user posted. */
export async function handleApplyCondition(request: ConditionRequest): Promise<void> {
  if (!game.users?.activeGM?.isSelf) return;
  const user = game.users.get(request.userId);
  const message = request.messageId ? game.messages?.get(request.messageId) : null;
  const token = (await fromUuid(request.tokenUuid)) as TokenDocument | null;
  const actor = token?.actor as LancerActor | null;
  if (!user || !actor || !message) return;
  const speaker = ChatMessage.getSpeakerActor(message.speaker) as LancerActor | null;
  const theirs = (message as any).author?.id === user.id || !!speaker?.testUserPermission(user, "OWNER");
  // Only what the card offers to this target
  const offered = (message.content ?? "").includes(request.tokenUuid);
  if (!theirs || !offered) {
    console.warn(`${lp} ${user.name} can't apply conditions from that card`);
    return;
  }
  await applyEffectCondition(actor, parseCondition(JSON.stringify(request.condition))!);
}

/** A save a card asks a target to make. */
export async function beginEffectSave(element: HTMLElement, actor: LancerActor): Promise<boolean> {
  const stat = (element.dataset.checkType ?? "hull") as SaveStat;
  const target = Number(element.dataset.saveTarget) || 10;
  const condition = parseCondition(element.dataset.condition) ?? { statuses: [], untilNextTurnEnd: false };
  const flow = new StatRollFlow(actor, {
    path: STAT_PATH[stat] ?? STAT_PATH.hull,
    title: game.i18n.format("lancer.mines.saveTitle", { stat: game.i18n.localize(`lancer.mines.stat.${stat}`) }),
    save: { target, fail: condition },
  });
  return flow.begin();
}

/** Once a card's save is rolled: on a failure, apply what it inflicts. Returns the card's text. */
export async function resolveEffectSave(
  actor: LancerActor,
  save: { target: number; fail?: EffectCondition; success?: boolean },
  total: number
): Promise<string> {
  const success = total >= save.target;
  save.success = success;
  if (!success && save.fail?.statuses.length) await applyEffectCondition(actor, save.fail);
  let text = game.i18n.format(success ? "lancer.mines.saved" : "lancer.mines.failed", { target: String(save.target) });
  if (!success && save.fail?.statuses.length) text += " " + conditionLabel(save.fail) + ".";
  if (success && isGrunt(actor)) text += " " + game.i18n.localize("lancer.effectActions.gruntSaved");
  return text;
}
