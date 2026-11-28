import { expect, test } from "../fixtures";

/**
 * Lancer uses an activation model instead of initiative: no one acts until a combatant is activated,
 * and `turn` is null between activations. These tests cover the v14 turn-event dispatch that the
 * fork overrides, plus area attack templates, which v14 turned into Regions.
 */
test.describe
  .serial("combat on a scene", () => {
    test("a scene with tokens can be created and viewed", async ({ gm, log }) => {
      const result = await gm.evaluate(async () => {
        const g = globalThis as any;
        const Actor = g.getDocumentClass("Actor");
        const [a, b] = await Actor.create([
          { name: "Smoke Ally", type: "npc" },
          { name: "Smoke Foe", type: "npc" },
        ]);
        const scene = await g.getDocumentClass("Scene").create({
          name: "Smoke Scene",
          width: 2000,
          height: 1500,
          grid: { size: 100 },
        });
        await scene.view();
        await new Promise(r => setTimeout(r, 1_000));
        const tokens = await Promise.all(
          [
            [a, 500, 500, 1],
            [b, 900, 500, -1],
          ].map(async ([actor, x, y, disposition]: any[]) => {
            const doc = await actor.getTokenDocument({ x, y, disposition });
            return doc.toObject();
          })
        );
        await scene.createEmbeddedDocuments("Token", tokens);
        return {
          tokens: scene.tokens.size,
          fogMode: scene.fog?.mode ?? null,
          tokenVision: scene.tokenVision,
          active: g.canvas.scene?.id === scene.id,
        };
      });
      expect(result.tokens).toBe(2);
      expect(result.active).toBe(true);
      // Lancer turns token vision off for new scenes
      expect(result.tokenVision).toBe(false);
    });

    test("activations start and end turns", async ({ gm, log }) => {
      const result = await gm.evaluate(async () => {
        const g = globalThis as any;
        const scene = g.canvas.scene;
        const events: string[] = [];
        const hooks = ["combatStart", "combatTurnChange", "combatRound"].map(name => [
          name,
          g.Hooks.on(name, () => events.push(name)),
        ]);
        try {
          const combat = await g.getDocumentClass("Combat").create({ scene: scene.id, active: true });
          await combat.createEmbeddedDocuments(
            "Combatant",
            scene.tokens.map((t: any) => ({ tokenId: t.id, sceneId: scene.id, actorId: t.actorId }))
          );
          await combat.startCombat();
          const first = combat.combatants.contents[0];
          await combat.activateCombatant(first.id);
          const activeTurn = combat.turn;
          const activations = first.activations?.value ?? null;
          await combat.deactivateCombatant(first.id);
          const afterTurn = combat.turn;
          await combat.nextRound();
          return {
            started: combat.started,
            round: combat.round,
            activeTurn,
            afterTurn,
            activations,
            events,
          };
        } finally {
          for (const [name, id] of hooks) g.Hooks.off(name, id);
        }
      });
      expect(result.started).toBe(true);
      expect(result.activeTurn).not.toBeNull();
      expect(result.afterTurn).toBeNull();
      expect(result.round).toBe(2);
      expect(result.events).toContain("combatTurnChange");
    });

    for (const type of ["Blast", "Burst", "Cone", "Line"]) {
      test(`a ${type} attack area is a v14 Region and targets tokens inside it`, async ({ gm, log }) => {
        const result = await gm.evaluate(async type => {
          const g = globalThis as any;
          const scene = g.canvas.scene;
          const foe = scene.tokens.find((t: any) => t.name === "Smoke Foe").object;
          const ally = scene.tokens.find((t: any) => t.name === "Smoke Ally").object;
          const template = g.game.lancer.canvas.WeaponRangeTemplate.fromRange(
            // Long enough to reach the foe four spaces away from the ally
            { type, val: type === "Blast" ? "1" : "5" },
            type === "Burst" ? ally : undefined
          );
          if (!template) return { error: "fromRange returned null" };
          // Place it on the foe without the interactive mouse placement. Cones and lines start at
          // the ally and point at the foe.
          const data = template.document.toObject();
          const shape = data.shapes[0];
          if (type === "Blast") Object.assign(shape, { x: foe.center.x, y: foe.center.y });
          // An emanation grows from its base, here the ally's own square
          else if (type === "Burst") Object.assign(shape.base, { x: ally.document.x, y: ally.document.y });
          else Object.assign(shape, { x: ally.center.x, y: ally.center.y, rotation: 0 });
          const [region] = await scene.createEmbeddedDocuments("Region", [data]);
          await new Promise(r => setTimeout(r, 300));
          const targets = await g.game.lancer.targetsFromTemplate(region.id);
          const targeted = [...g.game.user.targets].map((t: any) => t.name);
          await region.delete();
          g.game.user.targets.forEach((t: any) => t.setTarget(false, { releaseOthers: false }));
          return {
            documentName: region.documentName,
            shapeType: region.shapes[0]?.type,
            targeted,
            returned: Array.isArray(targets) ? targets.length : targets,
            error: null,
          };
        }, type);
        expect(result.error).toBeNull();
        expect(result.documentName).toBe("Region");
        expect(result.targeted).toContain("Smoke Foe");
      });
    }
  });
