/**
 * Pixel art, drawn in code.
 *
 * No sprite sheet ships with this: the daemon serves only what it builds, and
 * a binary asset would be one more thing to keep in sync with a palette that
 * already lives in the stylesheet. Sprites are written as rows of characters,
 * one per pixel, and baked once into offscreen canvases at boot — after that
 * every frame is a `drawImage`, which is what keeps the render loop cheap.
 *
 * `imageSmoothingEnabled = false` everywhere. Scaling pixel art with
 * interpolation is what makes it look like a blurry photograph of pixel art.
 */

export const TILE = 16;

/** Lighten a hex colour towards white, for the lit side of a shirt. */
function lighten(hex: string, amount = 0.35): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  const mix = (c: number) => Math.round(c + (255 - c) * amount);
  return `rgb(${mix((n >> 16) & 255)},${mix((n >> 8) & 255)},${mix(n & 255)})`;
}

/** Darken and desaturate, for an agent that is finished or asleep. */
function dim(hex: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  const grey = (r + g + b) / 3;
  const mix = (c: number) => Math.round((c * 0.35 + grey * 0.65) * 0.62);
  return `rgb(${mix(r)},${mix(g)},${mix(b)})`;
}

/** `.` is transparent; every other key is a colour. */
const PALETTE: Record<string, string> = {
  '.': 'transparent',
  // ground
  g: '#3f8f4f',
  G: '#4aa35c',
  h: '#357a43',
  d: '#b9915a',
  D: '#a37f4c',
  w: '#3a6fb0',
  W: '#4a86cf',
  // structures
  r: '#8c3b3b', // roof
  R: '#a84a4a',
  b: '#6b4a35', // beam
  B: '#8a6247',
  s: '#c9b48f', // wall
  S: '#e0cfae',
  k: '#2a2f3a', // dark outline
  y: '#e6c34a',
  // interior
  f: '#7a5a3c', // floor plank
  F: '#8a6845',
  p: '#3a4152', // painted wall
  P: '#464e62',
  // character
  o: '#f0c9a0', // skin
  O: '#d9a97c',
  // accents
  a: '#f5a524',
  n: '#2b3242',
  l: '#d7dee8',
  x: '#1a1f2a',
};

export type Sprite = HTMLCanvasElement;

/**
 * Bake rows of characters into a canvas, one pixel per character.
 *
 * `c` and `C` are the tint slots — the agent's colour and its lit side — so
 * one definition serves every colour. `faded` bakes the whole sprite darker
 * and greyer rather than drawing it at low alpha: a translucent character
 * looks like a rendering fault, a dim one looks asleep.
 */
export function bake(rows: string[], tint?: string, faded = false): Sprite {
  const h = rows.length;
  const w = rows[0]?.length ?? 0;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (!ctx) return c;

  const base = tint ?? '#5b9dff';
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const key = rows[y][x];
      if (key === '.' || key === undefined) continue;
      let colour =
        key === 'c' ? base : key === 'C' ? lighten(base) : (PALETTE[key] ?? 'transparent');
      if (faded && colour !== 'transparent') colour = dim(colour);
      ctx.fillStyle = colour;
      ctx.fillRect(x, y, 1, 1);
    }
  }
  return c;
}

// --------------------------------------------------------------- ground

const GRASS_A = [
  'gggggggggggggggg',
  'gGggggggggggggGg',
  'gggggggghggggggg',
  'ggggGgggggggggGg',
  'gggggggggggggggg',
  'ghgggggggGgggggg',
  'gggggggggggggggg',
  'ggggggGggggggggh',
  'gggggggggggggggg',
  'gGgggghgggggGggg',
  'gggggggggggggggg',
  'ggggggggGggggggg',
  'ghgggggggggggggg',
  'gggggGgggggggGgg',
  'gggggggggggggggg',
  'gggggggggggggggg',
];

const GRASS_B = [
  'gggggggggggggggg',
  'ggggggghggggggGg',
  'gGgggggggggggggg',
  'gggggggggGgggggg',
  'gggghggggggggggg',
  'gggggggggggggGgg',
  'gGgggggggggggggg',
  'ggggggggghgggggg',
  'gggggGgggggggggg',
  'gggggggggggggggg',
  'ghggggggggggGggg',
  'gggggggggggggggg',
  'ggggGggggggggggg',
  'gggggggggghggggg',
  'gGgggggggggggggg',
  'gggggggggggggggg',
];

const PATH = [
  'dddddddddddddddd',
  'dDdddddddddddDdd',
  'dddddddDdddddddd',
  'ddDddddddddddddd',
  'ddddddddddDddddd',
  'dddDdddddddddddd',
  'dddddddddddddDdd',
  'dDddddddDddddddd',
  'dddddddddddddddd',
  'ddddDdddddddddDd',
  'dddddddddDdddddd',
  'dDdddddddddddddd',
  'ddddddDddddddddd',
  'dddddddddddDdddd',
  'ddDdddddddddddDd',
  'dddddddddddddddd',
];

const WATER = [
  'wwwwwwwwwwwwwwww',
  'wWwwwwwwwWwwwwww',
  'wwwwwWwwwwwwwwWw',
  'wwwwwwwwwwwwwwww',
  'wwWwwwwwwwwWwwww',
  'wwwwwwwWwwwwwwww',
  'wwwwwwwwwwwwwwww',
  'wWwwwwwwwwwwWwww',
  'wwwwwwwwwwwwwwww',
  'wwwwWwwwwWwwwwww',
  'wwwwwwwwwwwwwwWw',
  'wWwwwwwwwwwwwwww',
  'wwwwwwwWwwwwwwww',
  'wwwWwwwwwwwWwwww',
  'wwwwwwwwwwwwwwww',
  'wwwwwwwwwwwwwwww',
];

// -------------------------------------------------------------- interior

/** Office floor: planks, two variants so a large room does not tile visibly. */
const FLOOR_A = [
  'ffffffffffffffff',
  'fFFFFFFFFFFFFFFf',
  'ffffffffffffffff',
  'fFFFFFFFFFFFFFFf',
  'ffffffffffffffff',
  'ffffffffffffffff',
  'fFFFFFFFFFFFFFFf',
  'ffffffffffffffff',
  'fFFFFFFFFFFFFFFf',
  'ffffffffffffffff',
  'ffffffffffffffff',
  'fFFFFFFFFFFFFFFf',
  'ffffffffffffffff',
  'fFFFFFFFFFFFFFFf',
  'ffffffffffffffff',
  'ffffffffffffffff',
];

const FLOOR_B = [
  'ffffffffffffffff',
  'ffffffffffffffff',
  'fFFFFFFFFFFFFFFf',
  'ffffffffffffffff',
  'fFFFFFFFFFFFFFFf',
  'ffffffffffffffff',
  'ffffffffffffffff',
  'fFFFFFFFFFFFFFFf',
  'ffffffffffffffff',
  'fFFFFFFFFFFFFFFf',
  'ffffffffffffffff',
  'ffffffffffffffff',
  'fFFFFFFFFFFFFFFf',
  'ffffffffffffffff',
  'fFFFFFFFFFFFFFFf',
  'ffffffffffffffff',
];

/** The back wall, seen face-on the way a top-down RPG draws interiors. */
const WALL_BACK = [
  'pppppppppppppppp',
  'pPPPPPPPPPPPPPPp',
  'pPPPPPPPPPPPPPPp',
  'pPPPPPPPPPPPPPPp',
  'pppppppppppppppp',
  'pPPPPPPPPPPPPPPp',
  'pPPPPPPPPPPPPPPp',
  'pPPPPPPPPPPPPPPp',
  'pppppppppppppppp',
  'pPPPPPPPPPPPPPPp',
  'pPPPPPPPPPPPPPPp',
  'pPPPPPPPPPPPPPPp',
  'pppppppppppppppp',
  'kkkkkkkkkkkkkkkk',
  'bbbbbbbbbbbbbbbb',
  'kkkkkkkkkkkkkkkk',
];

/** Side and front walls: a thin band, so the room reads as enclosed. */
const WALL_SIDE = [
  'kbbbbbbbbbbbbbbk',
  'kbbbbbbbbbbbbbbk',
  'kbbbbbbbbbbbbbbk',
  'kbbbbbbbbbbbbbbk',
  'kbbbbbbbbbbbbbbk',
  'kbbbbbbbbbbbbbbk',
  'kbbbbbbbbbbbbbbk',
  'kbbbbbbbbbbbbbbk',
  'kbbbbbbbbbbbbbbk',
  'kbbbbbbbbbbbbbbk',
  'kbbbbbbbbbbbbbbk',
  'kbbbbbbbbbbbbbbk',
  'kbbbbbbbbbbbbbbk',
  'kbbbbbbbbbbbbbbk',
  'kbbbbbbbbbbbbbbk',
  'kbbbbbbbbbbbbbbk',
];

/** A window on the back wall, so a room is not a windowless box. */
const WINDOW = [
  'kkkkkkkkkkkkkkkk',
  'kbbbbbbbbbbbbbbk',
  'kbWWWWWWWWWWWWbk',
  'kbWwwwwwwwwwwWbk',
  'kbWwwwwwwwwwwWbk',
  'kbWwwwbbwwwwwWbk',
  'kbbbbbbbbbbbbbbk',
  'kbWwwwbbwwwwwWbk',
  'kbWwwwwwwwwwwWbk',
  'kbWwwwwwwwwwwWbk',
  'kbWWWWWWWWWWWWbk',
  'kbbbbbbbbbbbbbbk',
  'kkkkkkkkkkkkkkkk',
  '................',
  '................',
  '................',
];

/**
 * A desk, one per worktree.
 *
 * The monitor is what makes it read as a workstation rather than a table, and
 * its glow is the only lit thing in the room — which is the point: this is
 * where the work happens.
 */
const DESK = [
  '..........................',
  '.....kkkkkkkkkkkk.........',
  '.....kllllllllllk.........',
  '.....klWWWWWWWWlk.........',
  '.....klWaaaaaaWlk.........',
  '.....klWaaaaaaWlk.........',
  '.....klWWWWWWWWlk.........',
  '.....kllllllllllk.........',
  '.......kkllllkk...........',
  '........kkkkkk............',
  'kkkkkkkkkkkkkkkkkkkkkkkkk.',
  'kBBBBBBBBBBBBBBBBBBBBBBBk.',
  'kBbbbbbbbbbbbbbbbbbbbbbBk.',
  'kBBBBBBBBBBBBBBBBBBBBBBBk.',
  'kkkkkkkkkkkkkkkkkkkkkkkkk.',
  '.k.....................k..',
];

/** A small side desk for a subagent. */
const DESK_S = [
  '................',
  '....kkkkkkkk....',
  '....kllllllk....',
  '....klWaaWlk....',
  '....kllllllk....',
  '.....kkllkk.....',
  'kkkkkkkkkkkkkkk.',
  'kBBBBBBBBBBBBBk.',
  'kBbbbbbbbbbbbBk.',
  'kkkkkkkkkkkkkkk.',
  '.k...........k..',
  '................',
  '................',
  '................',
  '................',
  '................',
];

const PLANT = [
  '................',
  '......hhh.......',
  '....hhgggh......',
  '...hgggggghh....',
  '..hggghhgggh....',
  '..hgghhhhggh....',
  '...hgggggghh....',
  '....hhgggh......',
  '......ggg.......',
  '.......g........',
  '.....krrrk......',
  '.....krrrk......',
  '.....krrrk......',
  '.....kkkkk......',
  '................',
  '................',
];

/** A whiteboard: the room's identity, hung on the back wall. */
const BOARD = [
  'kkkkkkkkkkkkkkkkkkkkkkkk',
  'kSSSSSSSSSSSSSSSSSSSSSSk',
  'kSllllllllllllllllllllSk',
  'kSlllkkkkkllllkkkkllllSk',
  'kSllllllllllllllllllllSk',
  'kSlllkkkklllkkkkklllllSk',
  'kSllllllllllllllllllllSk',
  'kSlllkkkllllllllllllllSk',
  'kSllllllllllllllllllllSk',
  'kSSSSSSSSSSSSSSSSSSSSSSk',
  'kkkkkkkkkkkkkkkkkkkkkkkk',
  '................k.......',
  '................k.......',
  '........................',
  '........................',
  '........................',
];

// --------------------------------------------------------------- objects

/** A society: the big house everything else is arranged around. */
const HOUSE = [
  '................................',
  '................................',
  '..............kk................',
  '.............kRRk...............',
  '............kRRRRk..............',
  '...........kRRRRRRk.............',
  '..........kRRRRRRRRk............',
  '.........kRRRRRRRRRRk...........',
  '........kRRRRRRRRRRRRk..........',
  '.......kRRRRRRRRRRRRRRk.........',
  '......krrrrrrrrrrrrrrrrk........',
  '.....krrrrrrrrrrrrrrrrrrk.......',
  '....kkkkkkkkkkkkkkkkkkkkkkk.....',
  '....kSSSSSSSSSSSSSSSSSSSSSk.....',
  '....kSssssssssssssssssssssk.....',
  '....kSsskkkksssssskkkkssssk.....',
  '....kSssknnnksssssknnnkssssk....',
  '....kSssknnnksssssknnnkssssk....',
  '....kSsskkkksssssskkkkssssk.....',
  '....kSssssssssssssssssssssk.....',
  '....kSsssssskkkkkksssssssssk....',
  '....kSsssssskbbbbksssssssssk....',
  '....kSsssssskbbbbksssssssssk....',
  '....kSsssssskbbbbksssssssssk....',
  '....kSsssssskbbbbksssssssssk....',
  '....kkkkkkkkkkkkkkkkkkkkkkk.....',
  '................................',
  '................................',
  '................................',
  '................................',
  '................................',
  '................................',
];

/** A worktree: a small hut, one per isolated checkout. */
const HUT = [
  '........................',
  '..........kk............',
  '.........krrk...........',
  '........krrrrk..........',
  '.......krrrrrrk.........',
  '......krrrrrrrrk........',
  '.....kRRRRRRRRRRk.......',
  '....kkkkkkkkkkkkkk......',
  '....kSssssssssssk.......',
  '....kSsskkkkssssk.......',
  '....kSssknnnkssssk......',
  '....kSssknnnkssssk......',
  '....kSsskkkkssssk.......',
  '....kSssssssssssk.......',
  '....kkkkkkkkkkkkkk......',
  '........................',
];

/** A tree, for the parts of the map nothing else occupies. */
const TREE = [
  '................',
  '......kkkk......',
  '.....khhhhk.....',
  '....khhhhhhk....',
  '...khhgghhhhk...',
  '...khhgghhhhk...',
  '..khhhhhhhhhhk..',
  '..khhhhgghhhhk..',
  '...khhhhhhhhk...',
  '....khhhhhhk....',
  '.....kkbbkk.....',
  '.......bb.......',
  '.......bb.......',
  '......kbbk......',
  '................',
  '................',
];

/**
 * The character, two frames.
 *
 * Bigger and more defined than the first pass, which read as a smudge at any
 * distance: hair above the face, a lit and a shaded side on the shirt, hands
 * and shoes picked out. `c` is the tint slot and `C` its highlight, so one
 * definition serves every agent colour — the trick the old SVG did with a CSS
 * custom property.
 */
const CHAR_A = [
  '.....kkkk.....',
  '....khhhhk....',
  '...khhhhhhk...',
  '...koooooook..',
  '...koxooxook..',
  '...koooooook..',
  '...kooxxxook..',
  '....koooook...',
  '...kkCccckk...',
  '..kOkCccckOk..',
  '..kOkCccckOk..',
  '...kCcccccck..',
  '...kCcccccck..',
  '....kccccck...',
  '....kk..kk....',
  '....kb..bk....',
  '...kkbk.kbkk..',
  '...kkkk.kkkk..',
];

const CHAR_B = [
  '..............',
  '.....kkkk.....',
  '....khhhhk....',
  '...khhhhhhk...',
  '...koooooook..',
  '...koxooxook..',
  '...koooooook..',
  '...kooxxxook..',
  '....koooook...',
  '..kkkCccckkk..',
  '..kOkCccckOk..',
  '...kCcccccck..',
  '...kCcccccck..',
  '....kccccck...',
  '...kk....kk...',
  '...kb....bk...',
  '..kkbk..kbkk..',
  '..kkkk..kkkk..',
];

/**
 * A signpost, so a society's name hangs on something instead of floating.
 *
 * The board is left blank: the name is drawn over it in screen space, because
 * text baked at world scale and then multiplied by three is the blurry grey
 * smear this replaces.
 */
const SIGN = [
  '..............................',
  '.kkkkkkkkkkkkkkkkkkkkkkkkkkkk.',
  'kSSSSSSSSSSSSSSSSSSSSSSSSSSSSk',
  'kSssssssssssssssssssssssssssSk',
  'kSssssssssssssssssssssssssssSk',
  'kSssssssssssssssssssssssssssSk',
  'kSssssssssssssssssssssssssssSk',
  'kSssssssssssssssssssssssssssSk',
  'kSssssssssssssssssssssssssssSk',
  'kSSSSSSSSSSSSSSSSSSSSSSSSSSSSk',
  '.kkkkkkkkkkkkkkkkkkkkkkkkkkkk.',
  '..........kbbbbk..............',
  '..........kbBBbk..............',
  '..........kbBBbk..............',
  '..........kbBBbk..............',
  '.........kkbbbbkk.............',
];

/**
 * A screen, for looking at the project the agents are building.
 *
 * The glass is the tint slot, so one definition serves every state: dark when
 * nothing runs, green when a server answers, red when it died. Alternating
 * `c` and `C` rows give it scan lines, which is what makes a rectangle read as
 * a screen rather than as a poster.
 */
const SCREEN = [
  '................',
  '..kkkkkkkkkkkk..',
  '..klcccccccclk..',
  '..klCCCCCCCClk..',
  '..klcccccccclk..',
  '..klCCCCCCCClk..',
  '..klcccccccclk..',
  '..kkkkkkkkkkkk..',
  '.....kkkkkk.....',
  '.....kbbbbk.....',
  '....kkbbbbkk....',
  '....kbbbbbbk....',
  '....kkkkkkkk....',
  '................',
];

/** The `!` a blocked agent holds up. */
const BUBBLE = [
  '..kkkkkkkk..',
  '.kllllllllk.',
  'kllllllllllk',
  'kllkkllkkllk',
  'kllkkllkkllk',
  'kllllllllllk',
  'kllkkllkkllk',
  'kllllllllllk',
  '.kllllllllk.',
  '..kkkkkkkk..',
  '....kk......',
  '.....k......',
];

export interface SpriteSet {
  grass: Sprite[];
  path: Sprite;
  water: Sprite;
  house: Sprite;
  hut: Sprite;
  tree: Sprite;
  bubble: Sprite;
  floor: Sprite[];
  wallBack: Sprite;
  wallSide: Sprite;
  window: Sprite;
  desk: Sprite;
  deskSmall: Sprite;
  plant: Sprite;
  board: Sprite;
  sign: Sprite;
  /** Two walk frames per agent colour, baked lazily and cached. */
  charFor(color: string, faded?: boolean): [Sprite, Sprite];
  /** One screen per preview state, same trick: the glass is the tint slot. */
  screenFor(state: string): Sprite;
}

/**
 * What each state looks like on the glass.
 *
 * Amber is not used, on purpose: everywhere else in this village amber means
 * an agent is blocked and wants you, and a dev server starting up wants
 * nothing. `headless` borrows the skills grey — it runs, there is simply
 * nothing to look at.
 */
export const SCREEN_TINT: Record<string, string> = {
  off: '#2a2f3a',
  starting: '#d7dee8',
  running: '#4ec98a',
  headless: '#9aa7bd',
  failed: '#f4685f',
  stopped: '#2a2f3a',
};

export function buildSprites(): SpriteSet {
  const cache = new Map<string, [Sprite, Sprite]>();
  const screens = new Map<string, Sprite>();
  return {
    grass: [bake(GRASS_A), bake(GRASS_B)],
    path: bake(PATH),
    water: bake(WATER),
    house: bake(HOUSE),
    hut: bake(HUT),
    tree: bake(TREE),
    bubble: bake(BUBBLE),
    floor: [bake(FLOOR_A), bake(FLOOR_B)],
    wallBack: bake(WALL_BACK),
    wallSide: bake(WALL_SIDE),
    window: bake(WINDOW),
    desk: bake(DESK),
    deskSmall: bake(DESK_S),
    plant: bake(PLANT),
    board: bake(BOARD),
    sign: bake(SIGN),
    charFor(color, faded = false) {
      const key = `${color}${faded ? ':dim' : ''}`;
      let pair = cache.get(key);
      if (!pair) {
        pair = [bake(CHAR_A, color, faded), bake(CHAR_B, color, faded)];
        cache.set(key, pair);
      }
      return pair;
    },
    screenFor(state) {
      const tint = SCREEN_TINT[state] ?? SCREEN_TINT['off'];
      let sprite = screens.get(tint);
      if (!sprite) {
        sprite = bake(SCREEN, tint);
        screens.set(tint, sprite);
      }
      return sprite;
    },
  };
}
