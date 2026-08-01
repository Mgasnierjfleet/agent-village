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

/** Bake rows of characters into a canvas, one pixel per character. */
export function bake(rows: string[], tint?: string): Sprite {
  const h = rows.length;
  const w = rows[0]?.length ?? 0;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (!ctx) return c;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const key = rows[y][x];
      if (key === '.' || key === undefined) continue;
      // `c` is the tintable slot: one sprite, one colour per agent.
      ctx.fillStyle = key === 'c' ? (tint ?? '#5b9dff') : (PALETTE[key] ?? 'transparent');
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
 * `c` is the tint slot, so one definition serves every agent colour — the same
 * trick the old SVG used with a CSS custom property.
 */
const CHAR_A = [
  '....kkkk....',
  '...kooook...',
  '..koooooook.',
  '..kokookook.',
  '..koooooook.',
  '..kooxxxook.',
  '...koooook..',
  '..kkcccckk..',
  '.kcccccccck.',
  '.kcccccccck.',
  '.kOkcccckOk.',
  '..kkcccckk..',
  '...kcccck...',
  '...kk..kk...',
  '...kb..bk...',
  '..kkk..kkk..',
];

const CHAR_B = [
  '............',
  '....kkkk....',
  '...kooook...',
  '..koooooook.',
  '..kokookook.',
  '..koooooook.',
  '..koooxxook.',
  '...koooook..',
  '..kkcccckk..',
  '.kcccccccck.',
  '.kcccccccck.',
  '.kOkcccckOk.',
  '..kkcccckk..',
  '...kcccck...',
  '..kkk..kkk..',
  '..kb....bk..',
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
  /** Two walk frames per agent colour, baked lazily and cached. */
  charFor(color: string): [Sprite, Sprite];
}

export function buildSprites(): SpriteSet {
  const cache = new Map<string, [Sprite, Sprite]>();
  return {
    grass: [bake(GRASS_A), bake(GRASS_B)],
    path: bake(PATH),
    water: bake(WATER),
    house: bake(HOUSE),
    hut: bake(HUT),
    tree: bake(TREE),
    bubble: bake(BUBBLE),
    charFor(color) {
      let pair = cache.get(color);
      if (!pair) {
        pair = [bake(CHAR_A, color), bake(CHAR_B, color)];
        cache.set(color, pair);
      }
      return pair;
    },
  };
}
