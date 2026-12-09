import { expect, test } from "../fixtures";

/**
 * Rulers measure in hexes, whatever the scene's distance units, and a dragged token's path is green
 * within its Speed, orange within a Boost and red beyond. Movement already taken this turn counts,
 * so a move split into several drags is coloured by its running total.
 */
test("token ruler colours Speed / Boost and both rulers measure in hexes", async ({ gm }) => {
  test.setTimeout(180_000);
  const sceneId = await gm.evaluate(async () => {
    const g = globalThis as any;
    // A 5 ft hex grid: the labels must still read in hexes, without "ft"
    const scene = await g.Scene.create({
      name: "Ruler smoke",
      width: 2000,
      height: 1500,
      grid: { type: g.CONST.GRID_TYPES.HEXODDR, size: 100, distance: 5, units: "ft" },
    });
    await scene.activate();
    return scene.id;
  });
  await gm.waitForFunction(
    id => (globalThis as any).canvas.scene?.id === id && (globalThis as any).canvas.ready,
    sceneId
  );

  const result = await gm.evaluate(async () => {
    const g = globalThis as any;
    const canvas = g.canvas;
    const actor = await g.Actor.create({ name: "Ruler Drone", type: "deployable", system: { speed: 3 } });
    const start = canvas.grid.getTopLeftPoint({ i: 5, j: 5 });
    const [tokenDoc] = await canvas.scene.createEmbeddedDocuments("Token", [
      { actorId: actor.id, name: "Ruler Drone", x: start.x, y: start.y, actorLink: true },
    ]);
    const combat = await g.Combat.create({ scene: canvas.scene.id, active: true });
    await combat.createEmbeddedDocuments("Combatant", [{ tokenId: tokenDoc.id, sceneId: canvas.scene.id }]);
    await combat.startCombat();
    await combat.activateCombatant(combat.combatants.contents[0].id);
    await new Promise(r => setTimeout(r, 500));

    const token = tokenDoc.object;
    const ruler = token.ruler;
    const user = g.game.user.id;
    const at = (j: number) => ({ ...canvas.grid.getTopLeftPoint({ i: 5, j }), elevation: 0 });

    // First drag: 2 hexes, recorded in the turn's movement history
    await tokenDoc.move([{ ...at(7), action: "walk" }], { showRuler: false });
    await new Promise(r => setTimeout(r, 1500));
    const historyLength = tokenDoc.movementHistory.length;

    // Plan a second drag of 5 more hexes on top of that history: totals 3 (green), 4-6 (orange), 7+ (red)
    const history = tokenDoc.movementHistory.map((w: any) => ({ ...w }));
    const planned = [8, 9, 10, 11, 12].map(j => ({ ...at(j), action: "walk", explicit: true }));
    const path = [...history, ...planned];
    const measurement = token.measureMovementPath(path);
    const colours = planned.map((_, k) => {
      const i = history.length + k;
      const waypoint = {
        ...path[i],
        measurement: measurement.waypoints[i],
        stage: "planned",
        previous: { stage: "planned" },
        actionConfig: g.CONFIG.Token.movement.actions.walk,
        userId: user,
      };
      return ruler._getGridHighlightStyle(waypoint, { i: 5, j: 8 + k }).color;
    });

    // Measure Distance tool label: 3 hexes on a 5 ft grid
    const a = canvas.grid.getCenterPoint({ i: 2, j: 2 });
    const b = canvas.grid.getCenterPoint({ i: 2, j: 5 });
    const m = canvas.grid.measurePath([a, b]);
    const measureRuler = canvas.controls.ruler;
    const label = measureRuler._getWaypointLabelContext(
      {
        index: 1,
        elevation: 0,
        previous: { elevation: 0 },
        next: null,
        ray: { distance: 300, B: b },
        measurement: m.waypoints[1],
      },
      {}
    );

    await combat.delete();
    return {
      tokenRuler: ruler.constructor.name,
      measureRuler: measureRuler.constructor.name,
      historyLength,
      colours,
      label: { total: label?.distance?.total, units: label?.units },
    };
  });

  expect(result.tokenRuler).toBe("LancerTokenRuler");
  expect(result.measureRuler).toBe("LancerRuler");
  expect(result.historyLength).toBeGreaterThan(0);
  // Running totals 3..7 hexes with Speed 3: Speed, Boost, then over
  expect(result.colours).toEqual([0x2ecc40, 0xff8c00, 0xff8c00, 0xff8c00, 0xe02020]);
  expect(result.label).toEqual({ total: "3", units: "" });
});
