/**
 * The camera, Age-of-Empires style: push the pointer against an edge and the
 * world scrolls that way.
 *
 * Kept as pure functions over a plain object so the awkward parts — clamping
 * at the borders, the dead zone, what happens when the world is smaller than
 * the window — are testable without a canvas or a mouse.
 */

export interface Camera {
  /** Top-left of the viewport, in world pixels. */
  x: number;
  y: number;
}

export interface Viewport {
  width: number;
  height: number;
}

export interface World {
  width: number;
  height: number;
}

/** How close to an edge the pointer must be before the world moves. */
export const EDGE = 48;
/** World pixels per second at full push. */
export const SPEED = 620;

/**
 * Clamp the camera inside the world.
 *
 * When the world is narrower than the viewport the camera is centred rather
 * than pinned at zero, otherwise a small village sits in the top-left corner
 * with an empty half-screen beside it.
 */
export function clamp(cam: Camera, view: Viewport, world: World): Camera {
  const clampAxis = (value: number, viewSize: number, worldSize: number) => {
    if (worldSize <= viewSize) return (worldSize - viewSize) / 2;
    return Math.min(Math.max(value, 0), worldSize - viewSize);
  };
  return {
    x: clampAxis(cam.x, view.width, world.width),
    y: clampAxis(cam.y, view.height, world.height),
  };
}

/**
 * How hard the pointer is pushing each axis, from -1 to 1.
 *
 * Ramped rather than binary: the closer to the edge, the faster, which makes
 * the scroll feel driven instead of switched on. A pointer outside the window
 * counts as no push at all — releasing the mouse over another window should
 * not leave the map sliding forever.
 */
export function edgePush(
  pointer: { x: number; y: number } | null,
  view: Viewport,
  edge = EDGE,
): { x: number; y: number } {
  if (!pointer) return { x: 0, y: 0 };
  const { x, y } = pointer;
  if (x < 0 || y < 0 || x > view.width || y > view.height) return { x: 0, y: 0 };

  const axis = (value: number, size: number) => {
    if (value < edge) return -(1 - value / edge);
    if (value > size - edge) return 1 - (size - value) / edge;
    return 0;
  };
  return {
    x: Math.max(-1, Math.min(1, axis(x, view.width))),
    y: Math.max(-1, Math.min(1, axis(y, view.height))),
  };
}

/** Advance the camera by one frame. `dt` is in seconds. */
export function step(
  cam: Camera,
  push: { x: number; y: number },
  dt: number,
  view: Viewport,
  world: World,
  speed = SPEED,
): Camera {
  return clamp(
    { x: cam.x + push.x * speed * dt, y: cam.y + push.y * speed * dt },
    view,
    world,
  );
}

/** Centre the camera on a world point, clamped. */
export function centreOn(
  point: { x: number; y: number },
  view: Viewport,
  world: World,
): Camera {
  return clamp({ x: point.x - view.width / 2, y: point.y - view.height / 2 }, view, world);
}
