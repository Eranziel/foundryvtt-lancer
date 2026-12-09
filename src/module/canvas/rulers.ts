// Lancer measures everything in grid spaces (hexes), not in the scene's distance units. These rulers
// relabel Foundry's measurements in spaces and colour a dragged token's path by how far it can go:
// green within its Speed, orange within a Boost (twice its Speed), red beyond that.

/** Highlight colours for the token drag ruler. */
const MOVE_COLOR = 0x2ecc40;
const BOOST_COLOR = 0xff8c00;
const OVER_COLOR = 0xe02020;

/** Converts a measurement in scene distance units to grid spaces. */
function toSpaces(value: number): number {
  const size = canvas?.grid?.distance || 1;
  return value / size;
}

function formatSpaces(value: number): string {
  return toSpaces(value).toNearest(0.01).toLocaleString(game.i18n!.lang);
}

function formatSignedSpaces(value: number): string {
  return toSpaces(value).toNearest(0.01).signedString();
}

/**
 * Rewrites a waypoint label context so every number is in grid spaces and no unit is shown.
 * The core context carries the scene's units (for example "ft") next to raw distances.
 */
function relabelInSpaces(context: any, waypoint: any, elevationBase: number, priorElevation: number | undefined) {
  if (!context) return context;
  const m = waypoint.measurement;
  context.units = "";
  if (context.distance) {
    context.distance.total = formatSpaces(m.distance);
    if (context.distance.delta !== undefined && m.backward) {
      context.distance.delta = formatSignedSpaces(m.backward.distance);
    }
  }
  if (context.cost) {
    context.cost.units = "";
    if (Number.isFinite(m.cost)) context.cost.total = formatSpaces(m.cost);
    if (context.cost.delta !== undefined && Number.isFinite(waypoint.cost)) {
      context.cost.delta = formatSignedSpaces(waypoint.cost);
    }
  }
  if (context.elevation) {
    const elevation = (waypoint.elevation ?? 0) - elevationBase;
    context.elevation.total = toSpaces(elevation).toNearest(0.01).signedString();
    if (context.elevation.delta !== undefined) {
      const prior = priorElevation ?? elevation;
      context.elevation.delta = toSpaces(elevation - prior)
        .toNearest(0.01)
        .signedString();
    }
  }
  return context;
}

/** The "Measure Distance" tool ruler, labelled in grid spaces. */
export function createLancerRuler() {
  const Ruler = foundry.canvas.interaction.Ruler as any;
  return class LancerRuler extends Ruler {
    _getWaypointLabelContext(waypoint: any, state: any) {
      // Core tracks the last labelled elevation in state.previousElevation; read it before it moves on
      const prior = state.initialized ? state.previousElevation : undefined;
      return relabelInSpaces(super._getWaypointLabelContext(waypoint, state), waypoint, 0, prior);
    }
  };
}

/** The token drag ruler: labelled in grid spaces and coloured by Speed and Boost range. */
export function createLancerTokenRuler() {
  const TokenRuler = foundry.canvas.placeables.tokens.TokenRuler as any;
  return class LancerTokenRuler extends TokenRuler {
    /** The token's Speed in spaces, or null if it has none to colour by. */
    get lancerSpeed(): number | null {
      const speed = Number((this as any).token?.actor?.system?.speed);
      return Number.isFinite(speed) && speed > 0 ? speed : null;
    }

    _getWaypointLabelContext(waypoint: any, state: any) {
      const base = (canvas as any)?.level?.elevation?.base ?? 0;
      let prior: number | undefined = state.initialized ? state.previousElevation : undefined;
      if (prior === undefined && waypoint.previous) prior = waypoint.previous.elevation - base;
      return relabelInSpaces(super._getWaypointLabelContext(waypoint, state), waypoint, base, prior);
    }

    _getGridHighlightStyle(waypoint: any, offset: any) {
      const style = super._getGridHighlightStyle(waypoint, offset);
      if (!(style.alpha > 0)) return style;
      const speed = this.lancerSpeed;
      if (speed === null) return style;
      // measurement.cost is cumulative along the whole ruler path, which starts with the token's
      // recorded movement history (kept for the whole turn in a started combat, cleared when its next
      // turn starts). So a move split into several drags still counts toward Speed and Boost.
      // It also includes difficult terrain.
      const moved = toSpaces(waypoint.measurement.cost);
      if (!Number.isFinite(moved)) return { ...style, color: OVER_COLOR };
      // Small tolerance so floating-point error never tips an exact move into the next band
      const eps = 1e-6;
      let color = OVER_COLOR;
      if (moved <= speed + eps) color = MOVE_COLOR;
      else if (moved <= speed * 2 + eps) color = BOOST_COLOR;
      return { ...style, color };
    }
  };
}
