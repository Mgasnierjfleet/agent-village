/**
 * The map's logic, tested away from the canvas.
 *
 * Rendering cannot be asserted here, but the three things that break a map
 * can: a camera that escapes the world, a layout that moves on its own, and a
 * click that lands on the wrong character.
 */
import { describe, expect, it } from 'vitest';
import {
  MAX_SCALE,
  MIN_SCALE,
  centreOn,
  clamp,
  clampScale,
  fitScale,
  viewAt,
  zoomTo,
} from './camera';
import { agentAt, hash, layout, officeAt, screenAt } from './layout';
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

  it('centre sur un point', () => {
    expect(centreOn({ x: 500, y: 400 }, VIEW, WORLD)).toEqual({ x: 300, y: 250 });
  });
});

// ----------------------------------------------------------------- zoom

/** The camera works in world pixels; the zoom takes the screen rectangle. */
const SCREEN = { width: 1200, height: 900 };

describe('le zoom', () => {
  it('reste entre les bornes', () => {
    expect(clampScale(999)).toBe(MAX_SCALE);
    expect(clampScale(0.0001)).toBe(MIN_SCALE);
    expect(clampScale(2)).toBe(2);
  });

  it('un zoom couvre moins de monde', () => {
    expect(viewAt(SCREEN, 3)).toEqual({ width: 400, height: 300 });
    expect(viewAt(SCREEN, 1).width).toBeGreaterThan(viewAt(SCREEN, 3).width);
  });

  /*
   * The whole point of anchoring: zoom around the centre instead and whatever
   * you pointed at slides away as you close in on it.
   */
  it('laisse le point sous le curseur exactement où il est', () => {
    const world = { width: 4000, height: 3000 };
    const cam = { x: 500, y: 400 };
    const anchor = { x: 300, y: 200 };
    const before = { x: cam.x + anchor.x / 2, y: cam.y + anchor.y / 2 };

    const after = zoomTo(cam, 2, 4, anchor, SCREEN, world);
    expect(after.scale).toBe(4);
    expect(after.cam.x + anchor.x / after.scale).toBeCloseTo(before.x);
    expect(after.cam.y + anchor.y / after.scale).toBeCloseTo(before.y);
  });

  it('ne laisse pas le zoom arrière sortir du monde', () => {
    const world = { width: 900, height: 700 };
    const out = zoomTo({ x: 0, y: 0 }, 3, 0.5, { x: 0, y: 0 }, SCREEN, world);
    // Zoomed out past the world's size, the camera centres it rather than
    // leaving the village pinned in a corner.
    expect(out.cam).toEqual(clamp(out.cam, viewAt(SCREEN, out.scale), world));
  });

  it('borne aussi le zoom demandé', () => {
    expect(zoomTo({ x: 0, y: 0 }, 3, 50, { x: 0, y: 0 }, SCREEN, WORLD).scale).toBe(MAX_SCALE);
    expect(zoomTo({ x: 0, y: 0 }, 3, 0, { x: 0, y: 0 }, SCREEN, WORLD).scale).toBe(MIN_SCALE);
  });

  it('cadre le village entier', () => {
    // A world twice as wide as the screen has to be halved to fit.
    const wide = { width: 2400, height: 900 };
    expect(fitScale(SCREEN, wide, 0)).toBeCloseTo(0.5);
    // And the tighter of the two axes is the one that decides.
    const tall = { width: 1200, height: 1800 };
    expect(fitScale(SCREEN, tall, 0)).toBeCloseTo(0.5);
  });

  /*
   * The floor wins over the fit. A village too large to show at MIN_SCALE is
   * shown at MIN_SCALE and panned, rather than at a zoom where a character is
   * a single pixel — at which point "seeing the whole village" is a lie.
   */
  it('ne descend pas sous la borne pour cadrer un monde énorme', () => {
    expect(fitScale(SCREEN, { width: 40000, height: 30000 })).toBe(MIN_SCALE);
  });

  it('un monde cadré tient dans la fenêtre', () => {
    const world = { width: 3000, height: 2000 };
    const scale = fitScale(SCREEN, world);
    expect(world.width * scale).toBeLessThanOrEqual(SCREEN.width);
    expect(world.height * scale).toBeLessThanOrEqual(SCREEN.height);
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

describe('les écrans du village', () => {
  /*
   * Two kinds, and the difference is the point: the one in front of an office
   * runs the repository, the one at a desk runs THAT worktree — what this
   * manager built, which is the thing worth comparing.
   */
  it('donne un écran à chaque société et un à chaque poste', () => {
    const map = layout([
      society('s', [manager('m1', 'village/a'), manager('m2', 'village/b')]),
      society('vide', []),
    ]);

    const shopfronts = map.screens.filter((s) => s.kind === 'society');
    const desks = map.screens.filter((s) => s.kind === 'desk');
    // Even a society with nobody in it gets one: there is still a repo to run.
    expect(shopfronts.length).toBe(2);
    expect(desks.map((d) => d.managerId).sort()).toEqual(['m1', 'm2']);
  });

  it('la clé est celle que le daemon utilise', () => {
    const map = layout([society('s', [manager('m1', 'village/a')])]);
    expect(map.screens.find((s) => s.kind === 'desk')!.key).toBe('m1');
    expect(map.screens.find((s) => s.kind === 'society')!.key).toBe('soc:s');
  });

  /*
   * A worktree can hold several managers; the preview runs the DIRECTORY they
   * share, so one screen serves the pod rather than one per person.
   */
  it('un poste partagé n’a qu’un écran', () => {
    const m1 = manager('m1', 'village/a');
    const m2 = manager('m2', 'village/b');
    m2.worktreePath = m1.worktreePath;
    const map = layout([society('s', [m1, m2])]);
    expect(map.screens.filter((s) => s.kind === 'desk').length).toBe(1);
  });

  it('les écrans de poste restent dans les murs', () => {
    const office = layout([
      society('s', ['a', 'b', 'c', 'd'].map((n) => manager(`m${n}`, `village/${n}`))),
    ]).offices[0];
    const map = layout([
      society('s', ['a', 'b', 'c', 'd'].map((n) => manager(`m${n}`, `village/${n}`))),
    ]);
    for (const s of map.screens.filter((x) => x.kind === 'desk')) {
      expect(s.x).toBeGreaterThanOrEqual(office.x);
      expect(s.y).toBeGreaterThanOrEqual(office.y);
      expect(s.x + TILE).toBeLessThanOrEqual(office.x + office.w);
      expect(s.y + TILE).toBeLessThanOrEqual(office.y + office.h);
    }
  });

  it('ne recouvre ni un poste ni un siège de sous-agent', () => {
    const map = layout([society('s', [manager('m1', 'village/a', [subagent('s1'), subagent('s2')])])]);
    const screen = map.screens.find((s) => s.kind === 'desk')!;
    // Nothing else may answer where the glass is.
    expect(agentAt(map, { x: screen.x + 2, y: screen.y + 2 })).toBeNull();
  });

  it('trouve l’écran sous le point, et rien ailleurs', () => {
    const map = layout([society('s', [manager('m1', 'village/a')])]);
    const screen = map.screens.find((s) => s.kind === 'desk')!;
    expect(screenAt(map, { x: screen.x + 3, y: screen.y + 3 })?.key).toBe('m1');
    expect(screenAt(map, { x: screen.x - 40, y: screen.y - 40 })).toBeNull();
  });

  /*
   * The society screen sits inside the office rectangle, so both hit tests
   * answer for that point — the canvas asks the screen first, and this is the
   * shape that makes the order matter rather than a detail of the renderer.
   */
  it('l’écran d’une société est bien devant elle, pas ailleurs', () => {
    const map = layout([society('s', [manager('m1', 'village/a')])]);
    const screen = map.screens.find((x) => x.kind === 'society')!;
    expect(officeAt(map, { x: screen.x + 3, y: screen.y + 3 })?.id).toBe('s');
    expect(screenAt(map, { x: screen.x + 3, y: screen.y + 3 })?.key).toBe('soc:s');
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
