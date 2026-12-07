import type { LancerActor } from "../actor/lancer-actor";
import { LANCER } from "../config";
import { NpcFeatureType } from "../enums";
import type { LancerItem } from "../item/lancer-item";

const lp = LANCER.log_prefix;

/** Something System Trauma can tear off: one weapon mount (all its weapons) or one system. */
export interface TearOffChoice {
  /** Stable key for the choice, unique within its kind */
  key: string;
  /** What the player sees, e.g. "Main mount: Assault Rifle" */
  label: string;
  /** Items destroyed if this is chosen */
  itemIds: string[];
}

export type TearOffKind = "weapons" | "systems";

/**
 * "LIMITED systems and weapons that are out of charges are not valid choices" -- and neither is
 * anything already destroyed.
 */
function isValidTarget(item: LancerItem | null | undefined): item is LancerItem {
  if (!item) return false;
  const system = item.system as { destroyed?: boolean; uses?: { value: number } };
  if (system.destroyed) return false;
  if (item.isLimited() && (system.uses?.value ?? 0) <= 0) return false;
  return true;
}

/**
 * The weapon mounts and systems System Trauma could destroy.
 *
 * Mechs lose all weapons on a mount, so a mount is a choice when it holds at least one valid weapon,
 * and destroying it takes every weapon on it. NPCs have no mounts: each WEAPON feature is its own
 * choice, and their SYSTEM and TECH features stand in for systems (traits and reactions are part of
 * the NPC rather than equipment, so they aren't torn off).
 */
export function tearOffChoices(actor: LancerActor): Record<TearOffKind, TearOffChoice[]> {
  const weapons: TearOffChoice[] = [];
  const systems: TearOffChoice[] = [];
  if (actor.is_mech()) {
    actor.system.loadout.weapon_mounts.forEach((mount, i) => {
      const onMount = mount.slots
        .map(slot => (slot.weapon?.status === "resolved" ? (slot.weapon.value as LancerItem) : null))
        .filter((w): w is LancerItem => !!w && !(w.system as { destroyed?: boolean }).destroyed);
      if (!onMount.some(isValidTarget)) return;
      weapons.push({
        key: `mount-${i}`,
        label: `${mount.type} mount: ${onMount.map(w => w.name).join(", ")}`,
        itemIds: onMount.map(w => w.id!),
      });
    });
    for (const ref of actor.system.loadout.systems) {
      const system = ref?.status === "resolved" ? (ref.value as LancerItem) : null;
      if (isValidTarget(system)) systems.push({ key: system.id!, label: system.name!, itemIds: [system.id!] });
    }
  } else if (actor.is_npc()) {
    for (const feature of actor.itemTypes.npc_feature as LancerItem[]) {
      if (!isValidTarget(feature)) continue;
      const type = (feature.system as { type?: string }).type;
      const choice = { key: feature.id!, label: feature.name!, itemIds: [feature.id!] };
      if (type === NpcFeatureType.Weapon) weapons.push(choice);
      else if (type === NpcFeatureType.System || type === NpcFeatureType.Tech) systems.push(choice);
    }
  }
  return { weapons, systems };
}

/**
 * Which kind the roll destroys, after the fallbacks: "If there are no valid choices remaining, it
 * becomes the other result. If there are no valid systems or weapons remaining, this result becomes a
 * DIRECT HIT instead." Returns null for the Direct Hit case.
 */
export function tearOffKind(roll: number, choices: Record<TearOffKind, TearOffChoice[]>): TearOffKind | null {
  const rolled: TearOffKind = roll <= 3 ? "weapons" : "systems";
  const other: TearOffKind = rolled === "weapons" ? "systems" : "weapons";
  if (choices[rolled].length) return rolled;
  if (choices[other].length) return other;
  return null;
}

/**
 * Ask whoever is resolving the roll which part is torn off. A single valid choice is taken without
 * asking. Returns null if the dialog is dismissed.
 */
export async function promptTearOff(
  actor: LancerActor,
  kind: TearOffKind,
  choices: TearOffChoice[]
): Promise<TearOffChoice | null> {
  if (choices.length === 1) return choices[0];
  const DialogV2 = foundry.applications.api.DialogV2 as any;
  const question = game.i18n.localize(`lancer.tables.tearOff.prompt.${kind}`);
  const options = choices.map(c => `<option value="${c.key}">${foundry.utils.escapeHTML(c.label)}</option>`).join("");
  const key = await DialogV2.wait({
    window: { title: `${game.i18n.localize("lancer.tables.tearOff.title")}: ${actor.name}` },
    content: `<p>${question}</p><div class="form-group"><select name="choice">${options}</select></div>`,
    buttons: [
      {
        action: "destroy",
        label: game.i18n.localize("lancer.tables.tearOff.destroy"),
        icon: "fas fa-burst",
        default: true,
        callback: (_event: Event, button: HTMLButtonElement) =>
          (button.form?.elements.namedItem("choice") as HTMLSelectElement | null)?.value ?? null,
      },
      { action: "cancel", label: game.i18n.localize("Cancel") },
    ],
    rejectClose: false,
  });
  return choices.find(c => c.key === key) ?? null;
}

/** Mark the chosen part's items destroyed. */
export async function destroyTornOffPart(actor: LancerActor, choice: TearOffChoice): Promise<void> {
  console.log(`${lp} Tearing off ${choice.label} from ${actor.name}`);
  await actor.updateEmbeddedDocuments(
    "Item",
    choice.itemIds.map(_id => ({ _id, "system.destroyed": true }))
  );
}
