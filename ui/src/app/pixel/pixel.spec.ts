/**
 * The map's logic, tested away from the canvas.
 *
 * Rendering cannot be asserted here, but the three things that break a map
 * can: a camera that escapes the world, a layout that moves on its own, and a
 * click that lands on the wrong character.
 */
import { describe, expect, it } from 'vitest';
import { EDGE, centreOn, clamp, edgePush, step } from './camera';
import { agentAt, hash, layout } from './layout';
import { TILE } from './sprites';
import type { Manager, Society, Subagent } from '../protocol';

const VIEW = { width: 400, height: 300 };
const WORLD = { width: 1000, height: 800 };

describe('la caméra', () => {
  it('ne sort jamais du monde', () => {
    expect(clamp({ x: -50, y: -50 }, VIEW, WORLD)).toEqual({ x: 0, y: 0 });
    expect(clamp({ x: 9999, y: 9999 }, VIEW, WORLD)).toEqual({ x: 600, y: 500 });
  });

  it('centre quand le monde est plus petit que la fenêtre', () => {
    // Otherwise a one-society village sits in a corner with empty space beside
    // it, which reads as a bug rather than as a small village.
    const small = { width: 200, height: 100 };
    expect(clamp({ x: 0, y: 0 }, VIEW, small)).toEqual({ x: -100, y: -100 });
  });

  it('pousse d’autant plus fort qu’on approche du bord', () => {
    const near = edgePush({ x: 2, y: 150 }, VIEW);
    const far = edgePush({ x: EDGE - 2, y: 150 }, VIEW);
    expect(near.x).toBeLessThan(far.x);
    expect(near.x).toBeGreaterThanOrEqual(-1);
    expect(far.x).toBeLessThan(0);
  });

  it('ne pousse pas au centre', () => {
    expect(edgePush({ x: 200, y: 150 }, VIEW)).toEqual({ x: 0, y: 0 });
  });

  /*
   * Releasing the mouse over another window used to leave the map sliding for
   * ever, because the last known pointer was still pinned against an edge.
   */
  it('ne pousse pas quand le pointeur a quitté la fenêtre', () => {
    expect(edgePush(null, VIEW)).toEqual({ x: 0, y: 0 });
    expect(edgePush({ x: -20, y: 150 }, VIEW)).toEqual({ x: 0, y: 0 });
    expect(edgePush({ x: 200, y: 999 }, VIEW)).toEqual({ x: 0, y: 0 });
  });

  it('avance puis s’arrête net au bord', () => {
    const moved = step({ x: 100, y: 100 }, { x: 1, y: 0 }, 0.1, VIEW, WORLD, 600);
    expect(moved.x).toBeCloseTo(160);
    const pinned = step({ x: 590, y: 0 }, { x: 1, y: 0 }, 1, VIEW, WORLD, 600);
    expect(pinned.x).toBe(600);
  });

  it('centre sur un point', () => {
    expect(centreOn({ x: 500, y: 400 }, VIEW, WORLD)).toEqual({ x: 300, y: 250 });
  });
});

// ---------------------------------------------------------------- layout

function subagent(id: string): Subagent {
  return {
    id,
    name: `sub ${id}`,
    description: '',
    agentType: 'agent',
    model: 'opus',
    color: 'green',
    state: 'working',
    action: null,
    ageMs: 1,
    blocker: null,
  };
}

function manager(id: string, branch: string, subs: Subagent[] = []): Manager {
  return {
    id,
    sessionId: `s-${id}`,
    title: `mission ${id}`,
    mission: `mission ${id}`,
    branch,
    worktreePath: `C:/av/w/soc/${id}`,
    model: 'opus',
    state: 'working',
    action: null,
    ageMs: 1,
    blocker: null,
    color: 'blue',
    driveable: true,
    subagents: subs,
  };
}

function society(id: string, managers: Manager[]): Society {
  return {
    id,
    name: id,
    repoPath: `C:/Projets/${id}`,
    origin: null,
    defaultBranch: 'main',
    managed: true,
    managers,
  };
}

describe('la disposition du village', () => {
  /*
   * The daemon rebuilds and resends the world once a second. If placement
   * depended on anything but the data, the village would shuffle itself at
   * 1 Hz — which is worse than not moving at all.
   */
  it('est déterministe : deux calculs identiques donnent la même carte', () => {
    const build = () => layout([society('a', [manager('m1', 'village/x', [subagent('s1')])])]);
    expect(JSON.stringify(build())).toBe(JSON.stringify(build()));
  });

  it('le hash est stable et borné', () => {
    expect(hash('abc')).toBe(hash('abc'));
    expect(hash('abc')).not.toBe(hash('abd'));
    expect(hash('abc')).toBeGreaterThanOrEqual(0);
    expect(hash('abc')).toBeLessThanOrEqual(1);
  });

  it('donne un bureau par worktree, pas par manager', () => {
    const m1 = manager('m1', 'village/a');
    const m2 = manager('m2', 'village/b');
    // Two managers, same directory: one desk.
    m2.worktreePath = m1.worktreePath;
    const map = layout([society('s', [m1, m2])]);
    expect(map.offices[0].desks.length).toBe(1);
    expect(map.offices[0].agents.filter((a) => a.big).length).toBe(2);
  });

  /*
   * Everyone working on a repository is inside its office. A desk that landed
   * outside the walls would put an agent on the grass, which is exactly what
   * the room is meant to say cannot happen.
   */
  it('garde tous les postes et tous les agents à l’intérieur des murs', () => {
    const society4 = society(
      's',
      ['a', 'b', 'c', 'd', 'e'].map((n) => manager(`m${n}`, `village/${n}`, [subagent(`s${n}`)])),
    );
    const office = layout([society4]).offices[0];

    for (const desk of office.desks) {
      expect(desk.x).toBeGreaterThanOrEqual(office.x);
      expect(desk.y).toBeGreaterThanOrEqual(office.y);
      expect(desk.x).toBeLessThan(office.x + office.w);
      expect(desk.y).toBeLessThan(office.y + office.h);
    }
    for (const a of office.agents) {
      expect(a.x).toBeGreaterThanOrEqual(office.x);
      expect(a.y).toBeGreaterThanOrEqual(office.y);
      expect(a.x).toBeLessThan(office.x + office.w);
      expect(a.y).toBeLessThan(office.y + office.h);
    }
  });

  it('agrandit le bureau quand il y a plus de postes', () => {
    const small = layout([society('s', [manager('m1', 'village/a')])]).offices[0];
    const big = layout([
      society(
        's',
        ['a', 'b', 'c', 'd', 'e', 'f'].map((n) => manager(`m${n}`, `village/${n}`)),
      ),
    ]).offices[0];
    expect(big.h).toBeGreaterThan(small.h);
  });

  it('les bureaux ne se chevauchent jamais', () => {
    const map = layout(['a', 'b', 'c', 'd', 'e'].map((n) => society(n, [manager(`m${n}`, 'v/x')])));
    for (let i = 0; i < map.offices.length; i++) {
      for (let j = i + 1; j < map.offices.length; j++) {
        const A = map.offices[i];
        const B = map.offices[j];
        const apart =
          A.x + A.w <= B.x || B.x + B.w <= A.x || A.y + A.h <= B.y || B.y + B.h <= A.y;
        expect(apart).toBe(true);
      }
    }
  });

  it('un bureau vide reste une pièce', () => {
    const office = layout([society('vide', [])]).offices[0];
    expect(office.w).toBeGreaterThan(0);
    expect(office.h).toBeGreaterThan(0);
    expect(office.desks.length).toBe(0);
  });

  it('place les sous-agents autour de leur manager', () => {
    const map = layout([society('s', [manager('m1', 'village/a', [subagent('s1'), subagent('s2')])])]);
    const agents = map.offices[0].agents;
    expect(agents.length).toBe(3);
    expect(agents.filter((a) => !a.big).length).toBe(2);
    // A subagent belongs to its manager, and clicking it opens that terminal.
    expect(agents.filter((a) => !a.big).every((a) => a.managerId === 'm1')).toBe(true);
  });

  it('grandit le monde avec le nombre de sociétés', () => {
    const one = layout([society("a", [])]);
    const many = layout(['a', 'b', 'c', 'd'].map((n) => society(n, [])));
    expect(many.width).toBeGreaterThanOrEqual(one.width);
    expect(many.height).toBeGreaterThan(one.height);
  });

  it('marque la société bloquée quand un de ses agents l’est', () => {
    const m = manager('m1', 'village/a');
    m.blocker = { kind: 'permission', label: 'curl *', hash: 'h' };
    expect(layout([society('s', [m])]).offices[0].blocked).toBe(true);
    expect(layout([society('s', [manager('m2', 'village/b')])]).offices[0].blocked).toBe(false);
  });
});

describe('le clic sur un personnage', () => {
  const map = layout([society('s', [manager('m1', 'village/a', [subagent('s1')])])]);
  const mgr = map.offices[0].agents.find((a) => a.big)!;

  it('trouve le personnage sous le point', () => {
    expect(agentAt(map, { x: mgr.x + 2, y: mgr.y + 2 })?.id).toBe(mgr.id);
  });

  it('ne trouve rien sur le plancher vide', () => {
    expect(agentAt(map, { x: mgr.x - 200, y: mgr.y - 200 })).toBeNull();
  });

  it('respecte la taille : un manager a une zone plus large', () => {
    // Just past a subagent's width, still inside the manager's.
    expect(agentAt(map, { x: mgr.x + TILE * 1.4, y: mgr.y + TILE * 1.4 })?.id).toBe(mgr.id);
  });
});
