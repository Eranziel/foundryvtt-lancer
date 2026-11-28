import { expect, test } from "../fixtures";

const ACTOR_TYPES = ["pilot", "mech", "npc", "deployable"];
const ITEM_TYPES = [
  "bond",
  "core_bonus",
  "frame",
  "license",
  "mech_system",
  "mech_weapon",
  "npc_class",
  "npc_feature",
  "npc_template",
  "organization",
  "pilot_armor",
  "pilot_gear",
  "pilot_weapon",
  "reserve",
  "skill",
  "status",
  "talent",
  "weapon_mod",
];

/**
 * Create a document, render its sheet and close it again. Returns the sheet's class name and any
 * error thrown while rendering. Lancer's sheets are AppV1, whose `_render` is awaitable and throws.
 */
async function renderSheet(gm: import("@playwright/test").Page, documentName: "Actor" | "Item", type: string) {
  return gm.evaluate(
    async ({ documentName, type }) => {
      const cls = (globalThis as any).getDocumentClass(documentName);
      const doc = await cls.create({ name: `Smoke ${type}`, type });
      const sheet = doc.sheet;
      try {
        if (typeof sheet._render === "function" && !sheet.constructor.DEFAULT_OPTIONS) await sheet._render(true);
        else await sheet.render({ force: true });
        const el: HTMLElement | undefined = sheet.element?.[0] ?? sheet.element;
        return {
          sheet: sheet.constructor.name,
          rendered: !!sheet.rendered,
          text: (el?.textContent ?? "").replace(/\s+/g, " ").slice(0, 200),
          error: null as string | null,
        };
      } catch (e: any) {
        return { sheet: sheet.constructor.name, rendered: false, text: "", error: String(e?.stack ?? e) };
      } finally {
        await sheet.close?.();
      }
    },
    { documentName, type }
  );
}

for (const type of ACTOR_TYPES) {
  test(`${type} actor sheet renders`, async ({ gm, log }) => {
    const result = await renderSheet(gm, "Actor", type);
    expect(result.error).toBeNull();
    expect(result.rendered).toBe(true);
    expect(result.sheet).toMatch(/^Lancer/);
  });
}

for (const type of ITEM_TYPES) {
  test(`${type} item sheet renders`, async ({ gm, log }) => {
    // Licensed items look up their license in the content compendiums, which start empty
    log.allow(/^License pack not found$/);
    const result = await renderSheet(gm, "Item", type);
    expect(result.error).toBeNull();
    expect(result.rendered).toBe(true);
  });
}
