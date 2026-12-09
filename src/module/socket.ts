import { LancerActor } from "./actor/lancer-actor";
import { handleDeployRequest } from "./flows/deploy";
import { handleMechDeployRequest } from "./flows/deploy-mech";
import { handleMineRequest } from "./flows/mines";
import { handleApplyCondition } from "./flows/effect-actions";
import { tokenScrollText, type TokenScrollTextOptions, userOwnsActor } from "./util/misc";

function socketScrollText(msg: { action: string; data: Partial<TokenScrollTextOptions> }) {
  tokenScrollText(msg.data);
}

async function socketBurnCheck(msg: { action: string; data: { actorUuid: string } }) {
  const actor = await LancerActor.fromUuid(msg.data.actorUuid);
  if (actor && userOwnsActor(actor)) {
    actor.beginBurnFlow();
  }
}

export default function handleSocketMessage(msg: { action: string; data: any }) {
  switch (msg.action) {
    case "scrollText":
      socketScrollText(msg);
      break;
    case "burnCheck":
      socketBurnCheck(msg);
      break;
    case "deployTokens":
      handleDeployRequest(msg.data);
      break;
    case "deployMech":
      handleMechDeployRequest(msg.data);
      break;
    case "mine":
      handleMineRequest(msg.data);
      break;
    case "applyCondition":
      handleApplyCondition(msg.data);
      break;
    default:
      console.warn(`Lancer | Unhandled socket message action: ${msg.action}`);
      break;
  }
}
