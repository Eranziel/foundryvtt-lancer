import type { LancerActor } from "../actor/lancer-actor";
import { deployMech, isPlacingMech, mechsToDeploy } from "../flows/deploy-mech";

/**
 * A bar at the top of the screen, for players, while their mech still has to be deployed onto the
 * viewed scene: one button per mech. It goes away once every mech is placed or combat starts.
 */

const PANEL_ID = "lancer-deploy-panel";
let frame: number | null = null;

function remove() {
  document.getElementById(PANEL_ID)?.remove();
}

function render() {
  frame = null;
  const scene = canvas?.ready ? canvas.scene : null;
  const user = game.user;
  const mechs = user && !user.isGM ? mechsToDeploy(user, scene) : [];
  if (!mechs.length) return remove();

  let panel = document.getElementById(PANEL_ID);
  if (!panel) {
    panel = document.createElement("section");
    panel.id = PANEL_ID;
    panel.className = "lancer";
    document.body.append(panel);
  }
  const title = document.createElement("header");
  title.textContent = game.i18n.localize("lancer.deploy.mech.panelTitle");
  const buttons = mechs.map((mech: LancerActor) => {
    const button = document.createElement("button");
    button.type = "button";
    button.disabled = isPlacingMech();
    const img = document.createElement("img");
    img.src = (mech as any).prototypeToken?.texture?.src || mech.img || "";
    img.alt = "";
    const label = document.createElement("span");
    label.textContent = game.i18n.format("lancer.deploy.mech.button", { name: mech.name ?? "" });
    button.append(img, label);
    button.addEventListener("click", async () => {
      const promise = deployMech(mech);
      schedule();
      await promise;
      schedule();
    });
    return button;
  });
  panel.replaceChildren(title, ...buttons);
}

function schedule() {
  if (frame === null) frame = requestAnimationFrame(render);
}

export function registerDeployPanel() {
  Hooks.on("canvasReady", schedule);
  Hooks.on("canvasTearDown", remove);
  for (const hook of [
    "createToken",
    "deleteToken",
    "createCombat",
    "updateCombat",
    "deleteCombat",
    "createRegion",
    "deleteRegion",
    "createRegionBehavior",
    "updateRegionBehavior",
    "deleteRegionBehavior",
    "updateActor",
    "updateUser",
  ]) {
    Hooks.on(hook as any, schedule);
  }
}
