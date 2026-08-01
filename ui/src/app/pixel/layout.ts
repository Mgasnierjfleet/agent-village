/**
 * Where everything stands on the map.
 *
 * Laid out from the world the daemon sends, and laid out *deterministically*:
 * the same fleet must produce the same map on every tick, or the village would
 * shuffle itself once a second. Nothing here is random — variation comes from
 * hashing an id, which is stable for the life of an agent.
 */
import { TILE } from './sprites';
import type { Manager, Society, Subagent } from '../protocol';

/** A society compound, in tiles. Wide enough for a house and a few huts. */
export const PLOT_W = 20;
export const PLOT_H = 15;
/** Compounds per row before wrapping down. */
export const PLOTS_PER_ROW = 3;

export interface AgentSpot {
  id: string;
  /** The manager this belongs to; subagents open their manager's terminal. */
  managerId: string;
  name: string;
  state: string;
  color: string;
  blocked: boolean;
  /** Manager characters are drawn larger than their subagents. */
  big: boolean;
  driveable: boolean;
  x: number;
  y: number;
}

export interface HutSpot {
  key: string;
  branch: string;
  x: number;
  y: number;
}

export interface Plot {
  id: string;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  huts: HutSpot[];
  agents: AgentSpot[];
  blocked: boolean;
}

export interface MapLayout {
  width: number;
  height: number;
  plots: Plot[];
}

/** Stable pseudo-random from a string, so decoration never moves. */
export function hash(key: string): number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967295;
}

const px = (tiles: number) => tiles * TILE;

/** Group a society's managers by the worktree they work in. */
function worktreesOf(society: Society): { key: string; branch: string; managers: Manager[] }[] {
  const groups = new Map<string, { key: string; branch: string; managers: Manager[] }>();
  for (const m of society.managers) {
    const key = (m.worktreePath ?? m.branch ?? m.id).toLowerCase();
    let g = groups.get(key);
    if (!g) {
      g = { key, branch: m.branch ?? 'sans branche', managers: [] };
      groups.set(key, g);
    }
    g.managers.push(m);
  }
  return [...groups.values()];
}

export function layout(societies: Society[]): MapLayout {
  const plots: Plot[] = [];
  const cols = Math.min(PLOTS_PER_ROW, Math.max(1, societies.length));
  const rows = Math.max(1, Math.ceil(societies.length / cols));

  societies.forEach((society, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const ox = px(col * PLOT_W);
    const oy = px(row * PLOT_H);

    const huts: HutSpot[] = [];
    const agents: AgentSpot[] = [];
    let blocked = false;

    worktreesOf(society).forEach((wt, wi) => {
      /*
       * Huts run along a row below the house and wrap. Three fit across a
       * compound; a fourth starts a second line rather than overflowing into
       * the neighbour's plot.
       */
      const hx = ox + px(2 + (wi % 3) * 6);
      const hy = oy + px(6 + Math.floor(wi / 3) * 5);
      huts.push({ key: wt.key, branch: wt.branch, x: hx, y: hy });

      wt.managers.forEach((m, mi) => {
        const isBlocked = Boolean(m.blocker);
        blocked ||= isBlocked;
        // The manager stands in front of its hut's door.
        agents.push({
          id: `m:${m.id}`,
          managerId: m.id,
          name: m.title ?? m.mission ?? m.sessionId.slice(0, 8),
          state: m.state,
          color: m.color,
          blocked: isBlocked,
          big: true,
          driveable: m.driveable,
          x: hx + px(1) + mi * px(2),
          y: hy + px(2.2),
        });

        m.subagents.forEach((a: Subagent, ai) => {
          const isSubBlocked = Boolean(a.blocker);
          blocked ||= isSubBlocked;
          // Fanned out beside the manager, wrapping every four.
          agents.push({
            id: `a:${m.id}:${a.id}`,
            managerId: m.id,
            name: a.name,
            state: a.state,
            color: a.color,
            blocked: isSubBlocked,
            big: false,
            driveable: false,
            x: hx + px(2.6) + (ai % 4) * px(1.1),
            y: hy + px(3.4) + Math.floor(ai / 4) * px(1.2),
          });
        });
      });
    });

    plots.push({
      id: society.id,
      name: society.name,
      x: ox,
      y: oy,
      w: px(PLOT_W),
      h: px(PLOT_H),
      huts,
      agents,
      blocked,
    });
  });

  return { width: px(cols * PLOT_W), height: px(rows * PLOT_H), plots };
}

/**
 * Which agent is under a world point.
 *
 * Later entries win, matching draw order: a character drawn on top of another
 * is the one the click belongs to.
 */
export function agentAt(
  map: MapLayout,
  point: { x: number; y: number },
  size = TILE,
): AgentSpot | null {
  let hit: AgentSpot | null = null;
  for (const plot of map.plots) {
    for (const a of plot.agents) {
      const w = a.big ? size * 1.5 : size;
      const h = a.big ? size * 1.5 : size;
      if (point.x >= a.x && point.x <= a.x + w && point.y >= a.y && point.y <= a.y + h) hit = a;
    }
  }
  return hit;
}
