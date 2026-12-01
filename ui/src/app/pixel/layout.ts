/**
 * Where everything stands on the map.
 *
 * A society is an OFFICE, and everyone who works on that repository is inside
 * it: one desk per worktree, the manager at it, its subagents at the small
 * desks beside. Outdoors is only what lies between offices.
 *
 * Laid out *deterministically*: the daemon rebuilds and resends the world
 * every second, so anything that depended on chance would reshuffle the
 * village at 1 Hz. Variation comes from hashing an id, which is stable for the
 * life of an agent.
 */
import { TILE } from './sprites';
import type { Manager, Society, Subagent } from '../protocol';

/** Interior geometry, in tiles. */
export const WALL = 1;
/** How much room one worktree's desk cluster takes. */
export const POD_W = 7;
export const POD_H = 6;
/** Desks per row before the office grows downwards instead of sideways. */
export const PODS_PER_ROW = 3;
/** An empty office still needs to look like a room. */
export const MIN_PODS_W = 2;
export const MIN_PODS_H = 1;
/** Space between offices, so they read as separate buildings. */
export const GAP = 3;
export const OFFICES_PER_ROW = 2;

export interface AgentSpot {
  id: string;
  /** The manager this belongs to; subagents open their manager's terminal. */
  managerId: string;
  name: string;
  state: string;
  color: string;
  blocked: boolean;
  big: boolean;
  driveable: boolean;
  x: number;
  y: number;
}

export interface DeskSpot {
  key: string;
  branch: string;
  x: number;
  y: number;
  /** Small desks for the subagents working under this manager. */
  side: { x: number; y: number }[];
}

/**
 * A screen you can look at the project on.
 *
 * There are two kinds and the difference is the whole point: the one standing
 * in front of an office runs the REPOSITORY as it is on disk, and the one at a
 * desk runs THAT WORKTREE — what this manager has built, which is the thing
 * you actually want to compare.
 */
export interface ScreenSpot {
  /** The preview key the daemon uses: a manager id, or `soc:<societyId>`. */
  key: string;
  kind: 'society' | 'desk';
  managerId: string | null;
  societyId: string | null;
  label: string;
  x: number;
  y: number;
}

export interface Office {
  id: string;
  name: string;
  /** Outer bounds including walls, in world pixels. */
  x: number;
  y: number;
  w: number;
  h: number;
  desks: DeskSpot[];
  agents: AgentSpot[];
  blocked: boolean;
}

export interface MapLayout {
  width: number;
  height: number;
  offices: Office[];
  /** Every screen on the map, flat: hit-testing walks this once. */
  screens: ScreenSpot[];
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
export function worktreesOf(society: Society): { key: string; branch: string; managers: Manager[] }[] {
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

/** Interior size in tiles, grown to fit the desks it must hold. */
export function officeTiles(podCount: number): { w: number; h: number } {
  const cols = Math.max(MIN_PODS_W, Math.min(PODS_PER_ROW, Math.max(1, podCount)));
  const rows = Math.max(MIN_PODS_H, Math.ceil(Math.max(1, podCount) / PODS_PER_ROW));
  return { w: cols * POD_W + WALL * 2, h: rows * POD_H + WALL * 2 + 2 };
}

export function layout(societies: Society[]): MapLayout {
  const offices: Office[] = [];
  const screens: ScreenSpot[] = [];

  // Every office in a row shares that row's height, so the map stays a grid.
  const sized = societies.map((s) => ({ society: s, pods: worktreesOf(s), }));
  const rowsOf: { society: Society; pods: ReturnType<typeof worktreesOf> }[][] = [];
  for (let i = 0; i < sized.length; i += OFFICES_PER_ROW) {
    rowsOf.push(sized.slice(i, i + OFFICES_PER_ROW));
  }

  let cursorY = GAP;
  let widest = 0;

  for (const row of rowsOf) {
    const dims = row.map((r) => officeTiles(r.pods.length));
    const rowH = Math.max(...dims.map((d) => d.h));
    let cursorX = GAP;

    row.forEach(({ society, pods }, i) => {
      const dim = dims[i];
      const ox = px(cursorX);
      const oy = px(cursorY);

      const desks: DeskSpot[] = [];
      const agents: AgentSpot[] = [];
      let blocked = false;

      pods.forEach((wt, pi) => {
        const col = pi % PODS_PER_ROW;
        const prow = Math.floor(pi / PODS_PER_ROW);
        // +2 vertically: the back wall band sits above the usable floor.
        const dx = ox + px(WALL + col * POD_W + 0.5);
        const dy = oy + px(WALL + 2 + prow * POD_H + 0.5);

        const side = [0, 1, 2, 3].map((n) => ({
          x: dx + px(0.3 + (n % 2) * 1.8),
          y: dy + px(2.4 + Math.floor(n / 2) * 1.6),
        }));
        desks.push({ key: wt.key, branch: wt.branch, x: dx, y: dy, side });

        /*
         * One screen per pod, on the free right-hand side of it — never over
         * the desk or the four subagent seats, which are all on the left.
         * A worktree can hold several managers; the first one owns the screen,
         * because what the preview really runs is the DIRECTORY they share.
         */
        const owner = wt.managers[0] ?? null;
        if (owner) {
          screens.push({
            key: owner.id,
            kind: 'desk',
            managerId: owner.id,
            societyId: society.id,
            label: wt.branch,
            x: dx + px(4.4),
            y: dy + px(2.1),
          });
        }

        wt.managers.forEach((m, mi) => {
          const isBlocked = Boolean(m.blocker);
          blocked ||= isBlocked;
          // Standing at the desk, just below the monitor.
          agents.push({
            id: `m:${m.id}`,
            managerId: m.id,
            name: m.title ?? m.mission ?? m.sessionId.slice(0, 8),
            state: m.state,
            color: m.color,
            blocked: isBlocked,
            big: true,
            driveable: m.driveable,
            x: dx + px(0.6) + mi * px(1.6),
            y: dy + px(0.9),
          });

          m.subagents.forEach((a: Subagent, ai) => {
            const isSubBlocked = Boolean(a.blocker);
            blocked ||= isSubBlocked;
            const seat = side[ai % side.length];
            // Past four subagents they stack slightly rather than leave the pod.
            const overflow = Math.floor(ai / side.length);
            agents.push({
              id: `a:${m.id}:${a.id}`,
              managerId: m.id,
              name: a.name,
              state: a.state,
              color: a.color,
              blocked: isSubBlocked,
              big: false,
              driveable: false,
              x: seat.x + overflow * px(0.35),
              y: seat.y - px(0.3) + overflow * px(0.2),
            });
          });
        });
      });

      offices.push({
        id: society.id,
        name: society.name,
        x: ox,
        y: oy,
        w: px(dim.w),
        h: px(rowH),
        desks,
        agents,
        blocked,
      });

      // The society's own screen stands at the front of the office, beside the
      // signpost that names it: it runs the repository itself, which belongs
      // to no worktree in particular.
      screens.push({
        key: `soc:${society.id}`,
        kind: 'society',
        managerId: null,
        societyId: society.id,
        label: society.name,
        x: ox + px(dim.w) / 2 + px(1.4),
        y: oy + px(rowH) - px(1.6),
      });

      cursorX += dim.w + GAP;
      widest = Math.max(widest, cursorX);
    });

    cursorY += rowH + GAP;
  }

  return { width: px(Math.max(widest, 1) + GAP), height: px(cursorY + GAP), offices, screens };
}

/**
 * Which screen is under a world point.
 *
 * Checked BEFORE agents and offices by the canvas: a screen standing in a room
 * is on top of the floor, and clicking the glass has to mean the screen rather
 * than the society behind it.
 */
export function screenAt(
  map: MapLayout,
  point: { x: number; y: number },
  size = TILE,
): ScreenSpot | null {
  for (const s of map.screens) {
    if (point.x >= s.x && point.x <= s.x + size && point.y >= s.y && point.y <= s.y + size) {
      return s;
    }
  }
  return null;
}

/**
 * Which agent is under a world point.
 *
 * Later entries win, matching draw order: a character drawn on top of another
 * is the one the click belongs to.
 */
export function officeAt(map: MapLayout, point: { x: number; y: number }): Office | null {
  for (const office of map.offices) {
    if (
      point.x >= office.x &&
      point.x <= office.x + office.w &&
      point.y >= office.y &&
      point.y <= office.y + office.h
    ) {
      return office;
    }
  }
  return null;
}

export function agentAt(
  map: MapLayout,
  point: { x: number; y: number },
  size = TILE,
): AgentSpot | null {
  let hit: AgentSpot | null = null;
  for (const office of map.offices) {
    for (const a of office.agents) {
      const w = a.big ? size * 1.5 : size;
      const h = a.big ? size * 1.5 : size;
      if (point.x >= a.x && point.x <= a.x + w && point.y >= a.y && point.y <= a.y + h) hit = a;
    }
  }
  return hit;
}
