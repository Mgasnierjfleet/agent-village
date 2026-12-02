/**
 * Where everything stands on the map (rfc-societes-multi-projets §5).
 *
 * A society is a DISTRICT. Each of its projects is a BUILDING in it, and the
 * devs work inside the building of their project, one desk each. The
 * managers who coordinate a mission stand on the district's PLAZA, below the
 * buildings: they belong to no project in particular — that is their job.
 *
 * A legacy manager (migrated from the one-repository model) codes in its one
 * project, so it sits at a desk in that building like a dev.
 *
 * Laid out *deterministically*: the daemon rebuilds and resends the world
 * every second, so anything that depended on chance would reshuffle the
 * village at 1 Hz. Variation comes from hashing an id, which is stable for the
 * life of an agent.
 */
import { TILE } from './sprites';
import type { Manager, Project, Society, Subagent } from '../protocol';

/** Interior geometry, in tiles. */
export const WALL = 1;
/** How much room one desk cluster takes. */
export const POD_W = 7;
export const POD_H = 6;
/** Desks per row before a building grows downwards instead of sideways. */
export const PODS_PER_ROW = 3;
/** An empty building still needs to look like a room. */
export const MIN_PODS_W = 1;
export const MIN_PODS_H = 1;
/** Buildings side by side in a district before a new row starts. */
export const BUILDINGS_PER_ROW = 3;
/** Between two buildings of one district. */
export const BUILDING_GAP = 1;
/** District border, in tiles, around its buildings and plaza. */
export const PAD = 1;
/** Manager pods side by side on a plaza before a new row starts. */
export const PLAZA_PER_ROW = 4;
/** Space between districts, so they read as separate quarters. */
export const GAP = 3;
export const DISTRICTS_PER_ROW = 2;
/** Kept for callers of the previous layout: a district is the old office. */
export const OFFICES_PER_ROW = DISTRICTS_PER_ROW;

export interface AgentSpot {
  id: string;
  /** The member this belongs to; subagents open their member's terminal. */
  managerId: string;
  /** The mission: hovering one member draws its whole team. */
  missionId: string | null;
  role: 'manager' | 'dev' | 'sub';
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
  /** Small desks for the subagents working under this member. */
  side: { x: number; y: number }[];
}

/**
 * A screen you can look at a project on.
 *
 * The one standing in front of a building runs the REPOSITORY as it is on
 * disk; the one at a desk runs THAT WORKTREE — what this dev has built, which
 * is the thing you actually want to compare.
 */
export interface ScreenSpot {
  /** The preview key the daemon uses: a member id, or `proj:<projectId>`. */
  key: string;
  kind: 'project' | 'desk';
  managerId: string | null;
  projectId: string | null;
  societyId: string | null;
  label: string;
  x: number;
  y: number;
}

/** A project's building. */
export interface Office {
  /** The project id. */
  id: string;
  societyId: string;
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

/** A society's quarter: its buildings, and the plaza its managers stand on. */
export interface District {
  /** The society id. */
  id: string;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  plaza: { x: number; y: number; w: number; h: number };
  /** Coordinating managers' desks, on the plaza. */
  desks: DeskSpot[];
  agents: AgentSpot[];
  blocked: boolean;
}

export interface MapLayout {
  width: number;
  height: number;
  districts: District[];
  /** Every building, flat: drawing and hit-testing walk this once. */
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

/** What a member is called on the map. A dev is known by its project. */
export function memberName(m: Manager): string {
  if (m.role === 'dev') return `dev ${m.projectName ?? m.folder ?? ''}`.trim();
  return m.title ?? m.mission ?? m.sessionId.slice(0, 8);
}

/** Who sits in a project's building: its devs, and legacy managers coding in it. */
export function membersIn(society: Society, project: Project): Manager[] {
  return society.managers.filter((m) => m.projectId === project.id);
}

/** Who stands on the plaza: managers coordinating a mission. */
export function coordinatorsOf(society: Society): Manager[] {
  return society.managers.filter((m) => m.role === 'manager' && !m.projectId);
}

/**
 * Members whose project is no longer listed (removed while they worked) would
 * otherwise vanish from the map. They wait on the plaza instead.
 */
function strays(society: Society): Manager[] {
  const ids = new Set((society.projects ?? []).map((p) => p.id));
  return society.managers.filter((m) => m.projectId && !ids.has(m.projectId));
}

/** Interior size in tiles, grown to fit the desks it must hold. */
export function officeTiles(podCount: number): { w: number; h: number } {
  const cols = Math.max(MIN_PODS_W, Math.min(PODS_PER_ROW, Math.max(1, podCount)));
  const rows = Math.max(MIN_PODS_H, Math.ceil(Math.max(1, podCount) / PODS_PER_ROW));
  return { w: cols * POD_W + WALL * 2, h: rows * POD_H + WALL * 2 + 2 };
}

/**
 * One desk and everyone at it: the member standing at the desk, its subagents
 * at the small desks beside, and — for a member working in a worktree — a
 * screen on the free right-hand side.
 */
function pod(
  m: Manager,
  dx: number,
  dy: number,
  societyId: string,
  withScreen: boolean,
): { desk: DeskSpot; agents: AgentSpot[]; screen: ScreenSpot | null; blocked: boolean } {
  const side = [0, 1, 2, 3].map((n) => ({
    x: dx + px(0.3 + (n % 2) * 1.8),
    y: dy + px(2.4 + Math.floor(n / 2) * 1.6),
  }));
  const desk: DeskSpot = { key: m.id, branch: m.branch ?? 'sans branche', x: dx, y: dy, side };
  let blocked = Boolean(m.blocker);
  const agents: AgentSpot[] = [
    {
      id: `m:${m.id}`,
      managerId: m.id,
      missionId: m.missionId ?? null,
      role: m.role === 'dev' ? 'dev' : 'manager',
      name: memberName(m),
      state: m.state,
      color: m.color,
      blocked: Boolean(m.blocker),
      big: true,
      driveable: m.driveable,
      x: dx + px(0.6),
      y: dy + px(0.9),
    },
  ];

  m.subagents.forEach((a: Subagent, ai) => {
    blocked ||= Boolean(a.blocker);
    const seat = side[ai % side.length];
    // Past four subagents they stack slightly rather than leave the pod.
    const overflow = Math.floor(ai / side.length);
    agents.push({
      id: `a:${m.id}:${a.id}`,
      managerId: m.id,
      missionId: m.missionId ?? null,
      role: 'sub',
      name: a.name,
      state: a.state,
      color: a.color,
      blocked: Boolean(a.blocker),
      big: false,
      driveable: false,
      x: seat.x + overflow * px(0.35),
      y: seat.y - px(0.3) + overflow * px(0.2),
    });
  });

  const screen: ScreenSpot | null = withScreen
    ? {
        key: m.id,
        kind: 'desk',
        managerId: m.id,
        projectId: m.projectId,
        societyId,
        label: m.role === 'dev' ? memberName(m) : (m.branch ?? m.id),
        x: dx + px(4.4),
        y: dy + px(2.1),
      }
    : null;

  return { desk, agents, screen, blocked };
}

/** A district's size before placement: buildings in rows, plaza below. */
function measure(society: Society) {
  const projects = society.projects ?? [];
  const buildings = projects.map((p) => {
    const members = membersIn(society, p);
    return { project: p, members, dim: officeTiles(members.length) };
  });

  const rows: (typeof buildings)[] = [];
  for (let i = 0; i < buildings.length; i += BUILDINGS_PER_ROW) {
    rows.push(buildings.slice(i, i + BUILDINGS_PER_ROW));
  }
  const rowDims = rows.map((r) => ({
    w: r.reduce((n, b) => n + b.dim.w, 0) + BUILDING_GAP * Math.max(0, r.length - 1),
    h: Math.max(...r.map((b) => b.dim.h)),
  }));
  const buildingsW = Math.max(0, ...rowDims.map((d) => d.w));
  const buildingsH =
    rowDims.reduce((n, d) => n + d.h, 0) + BUILDING_GAP * Math.max(0, rowDims.length - 1);

  const onPlaza = [...coordinatorsOf(society), ...strays(society)];
  const perRow = Math.max(
    1,
    Math.min(PLAZA_PER_ROW, Math.max(onPlaza.length, Math.floor(buildingsW / POD_W) || 1)),
  );
  const plazaRows = Math.max(1, Math.ceil(onPlaza.length / perRow));
  const plazaW = Math.max(buildingsW, perRow * POD_W, 2 * POD_W);
  // +2: room below the pods for the district's signpost and its name.
  const plazaH = plazaRows * POD_H + 2;

  const innerW = Math.max(buildingsW, plazaW);
  return {
    buildings,
    rows,
    rowDims,
    onPlaza,
    perRow,
    plazaW: innerW,
    plazaH,
    buildingsH,
    w: innerW + PAD * 2,
    h: PAD + buildingsH + (buildingsH ? BUILDING_GAP : 0) + plazaH + PAD,
  };
}

export function layout(societies: Society[]): MapLayout {
  const districts: District[] = [];
  const offices: Office[] = [];
  const screens: ScreenSpot[] = [];

  const sized = societies.map((s) => ({ society: s, m: measure(s) }));
  const gridRows: (typeof sized)[] = [];
  for (let i = 0; i < sized.length; i += DISTRICTS_PER_ROW) {
    gridRows.push(sized.slice(i, i + DISTRICTS_PER_ROW));
  }

  let cursorY = GAP;
  let widest = 0;

  for (const row of gridRows) {
    // Every district in a row shares that row's height, so the map stays a grid.
    const rowH = Math.max(...row.map((r) => r.m.h));
    let cursorX = GAP;

    for (const { society, m } of row) {
      const ox = px(cursorX);
      const oy = px(cursorY);
      let districtBlocked = false;

      // ------------------------------------------------------- buildings
      let by = cursorY + PAD;
      m.rows.forEach((buildingRow, ri) => {
        let bx = cursorX + PAD;
        for (const b of buildingRow) {
          const bxPx = px(bx);
          const byPx = px(by);
          const desks: DeskSpot[] = [];
          const agents: AgentSpot[] = [];
          let blocked = false;

          b.members.forEach((member, pi) => {
            const col = pi % PODS_PER_ROW;
            const prow = Math.floor(pi / PODS_PER_ROW);
            // +2 vertically: the back wall band sits above the usable floor.
            const dx = bxPx + px(WALL + col * POD_W + 0.5);
            const dy = byPx + px(WALL + 2 + prow * POD_H + 0.5);
            const p = pod(member, dx, dy, society.id, true);
            desks.push(p.desk);
            agents.push(...p.agents);
            if (p.screen) screens.push(p.screen);
            blocked ||= p.blocked;
          });

          const h = m.rowDims[ri].h;
          offices.push({
            id: b.project.id,
            societyId: society.id,
            name: b.project.name,
            x: bxPx,
            y: byPx,
            w: px(b.dim.w),
            h: px(h),
            desks,
            agents,
            blocked,
          });
          districtBlocked ||= blocked;

          // The repository's own screen stands at the front of its building,
          // beside the signpost that names it.
          screens.push({
            key: `proj:${b.project.id}`,
            kind: 'project',
            managerId: null,
            projectId: b.project.id,
            societyId: society.id,
            label: b.project.name,
            x: bxPx + px(b.dim.w) / 2 + px(1.4),
            y: byPx + px(h) - px(1.6),
          });

          bx += b.dim.w + BUILDING_GAP;
        }
        by += m.rowDims[ri].h + BUILDING_GAP;
      });

      // ----------------------------------------------------------- plaza
      const plazaTop = cursorY + PAD + m.buildingsH + (m.buildingsH ? BUILDING_GAP : 0);
      const plaza = {
        x: px(cursorX + PAD),
        y: px(plazaTop),
        w: px(m.plazaW),
        h: px(m.plazaH),
      };
      const desks: DeskSpot[] = [];
      const agents: AgentSpot[] = [];
      m.onPlaza.forEach((member, i) => {
        const col = i % m.perRow;
        const prow = Math.floor(i / m.perRow);
        const dx = plaza.x + px(col * POD_W + 0.5);
        const dy = plaza.y + px(prow * POD_H + 0.5);
        // A coordinator's directory holds every project: no single app to run.
        const p = pod(member, dx, dy, society.id, false);
        desks.push(p.desk);
        agents.push(...p.agents);
        districtBlocked ||= p.blocked;
      });

      districts.push({
        id: society.id,
        name: society.name,
        x: ox,
        y: oy,
        w: px(m.w),
        h: px(rowH),
        plaza,
        desks,
        agents,
        blocked: districtBlocked,
      });

      cursorX += m.w + GAP;
      widest = Math.max(widest, cursorX);
    }

    cursorY += rowH + GAP;
  }

  return {
    width: px(Math.max(widest, 1) + GAP),
    height: px(cursorY + GAP),
    districts,
    offices,
    screens,
  };
}

/**
 * Which screen is under a world point.
 *
 * Checked BEFORE agents and buildings by the canvas: a screen standing in a
 * room is on top of the floor, and clicking the glass has to mean the screen
 * rather than the project behind it.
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

const inside = (r: { x: number; y: number; w: number; h: number }, p: { x: number; y: number }) =>
  p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;

/** Which building is under a world point. */
export function officeAt(map: MapLayout, point: { x: number; y: number }): Office | null {
  return map.offices.find((o) => inside(o, point)) ?? null;
}

/** Which district — building, plaza or the pavement between — is under a point. */
export function districtAt(map: MapLayout, point: { x: number; y: number }): District | null {
  return map.districts.find((d) => inside(d, point)) ?? null;
}

/** Every character on the map, buildings and plazas alike, in draw order. */
export function allAgents(map: MapLayout): AgentSpot[] {
  return [...map.offices.flatMap((o) => o.agents), ...map.districts.flatMap((d) => d.agents)];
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
  for (const a of allAgents(map)) {
    const w = a.big ? size * 1.5 : size;
    const h = a.big ? size * 1.5 : size;
    if (point.x >= a.x && point.x <= a.x + w && point.y >= a.y && point.y <= a.y + h) hit = a;
  }
  return hit;
}

/** The members of one mission, for drawing the team when one is hovered. */
export function teamOf(map: MapLayout, missionId: string | null): AgentSpot[] {
  if (!missionId) return [];
  return allAgents(map).filter((a) => a.big && a.missionId === missionId);
}
