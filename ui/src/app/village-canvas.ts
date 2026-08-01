/**
 * The village, drawn as a top-down pixel-art map.
 *
 * Canvas rather than DOM, which changes the rules the old renderer lived
 * under: there are no elements to preserve, so the animation invariant that
 * shaped every earlier version is simply gone. What replaces it is the layout
 * being deterministic — the same fleet must land on the same tiles every tick,
 * or the village reshuffles itself once a second.
 *
 * The camera scrolls when the pointer pushes a window edge, Age of Empires
 * style, and drag-panning works too because edge-scrolling alone is miserable
 * on a trackpad.
 */
import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnDestroy,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import type { Manager, Society } from './protocol';
import { type Camera, centreOn, clamp, edgePush, step } from './pixel/camera';
import {
  type AgentSpot,
  type MapLayout,
  type Office,
  agentAt,
  hash,
  layout,
  officeAt,
} from './pixel/layout';
import { TILE, type SpriteSet, buildSprites } from './pixel/sprites';

/** World pixels per screen pixel. Pixel art wants an integer. */
const SCALE = 3;

@Component({
  selector: 'app-village-canvas',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'village-map' },
  template: `
    <canvas #cv (pointerdown)="onDown($event)" (pointermove)="onMove($event)"
            (pointerup)="onUp($event)" (pointerleave)="onLeave()"></canvas>

    @if (hovered(); as h) {
      <div class="vm-tip" [style.left.px]="tip().x" [style.top.px]="tip().y">
        <b>{{ h.name }}</b>
        <span>{{ h.state }}</span>
        @if (!h.driveable) { <span class="vm-tip-dim">sous-agent</span> }
      </div>
    }

    @if (!societies().length) {
      <p class="vm-empty">
        Aucune société. Ajoute un dépôt avec « + Société » pour peupler le village.
      </p>
    }

    <div class="vm-help">déplace-toi en poussant les bords · clic-glisser aussi · clic sur un manager pour son terminal</div>
  `,
})
export class VillageCanvasComponent implements AfterViewInit, OnDestroy {
  readonly societies = input.required<Society[]>();
  readonly managerClick = output<Manager>();
  readonly societyClick = output<Society>();

  private readonly canvasRef = viewChild.required<ElementRef<HTMLCanvasElement>>('cv');
  private readonly host = inject(ElementRef<HTMLElement>);

  readonly hovered = signal<AgentSpot | null>(null);
  readonly tip = signal({ x: 0, y: 0 });

  private sprites: SpriteSet | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private raf = 0;
  private last = 0;
  private frame = 0;

  private cam: Camera = { x: 0, y: 0 };
  private pointer: { x: number; y: number } | null = null;
  private dragFrom: { x: number; y: number; cam: Camera } | null = null;
  private moved = false;
  private centred = false;

  private readonly map = computed<MapLayout>(() => layout(this.societies()));

  private readonly onResize = () => this.resize();

  constructor() {
    // A society added while the map is open must not leave the camera outside
    // the new bounds.
    effect(() => {
      const m = this.map();
      this.cam = clamp(this.cam, this.view(), m);
    });
  }

  ngAfterViewInit(): void {
    this.sprites = buildSprites();
    const canvas = this.canvasRef().nativeElement;
    this.ctx = canvas.getContext('2d');
    this.resize();
    window.addEventListener('resize', this.onResize);
    this.last = performance.now();
    this.raf = requestAnimationFrame((t) => this.loop(t));
  }

  ngOnDestroy(): void {
    cancelAnimationFrame(this.raf);
    window.removeEventListener('resize', this.onResize);
  }

  private view() {
    const el = this.host.nativeElement as HTMLElement;
    return { width: el.clientWidth / SCALE, height: el.clientHeight / SCALE };
  }

  private resize(): void {
    const canvas = this.canvasRef().nativeElement;
    const el = this.host.nativeElement as HTMLElement;
    canvas.width = el.clientWidth;
    canvas.height = el.clientHeight;
    if (this.ctx) this.ctx.imageSmoothingEnabled = false;
    this.cam = clamp(this.cam, this.view(), this.map());
  }

  // ------------------------------------------------------------ input

  onDown(e: PointerEvent): void {
    this.dragFrom = { x: e.offsetX, y: e.offsetY, cam: { ...this.cam } };
    this.moved = false;
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
  }

  onMove(e: PointerEvent): void {
    this.pointer = { x: e.offsetX / SCALE, y: e.offsetY / SCALE };

    if (this.dragFrom) {
      const dx = (e.offsetX - this.dragFrom.x) / SCALE;
      const dy = (e.offsetY - this.dragFrom.y) / SCALE;
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) this.moved = true;
      this.cam = clamp(
        { x: this.dragFrom.cam.x - dx, y: this.dragFrom.cam.y - dy },
        this.view(),
        this.map(),
      );
      return;
    }

    const world = { x: this.cam.x + this.pointer.x, y: this.cam.y + this.pointer.y };
    const hit = agentAt(this.map(), world);
    this.hovered.set(hit);
    if (hit) this.tip.set({ x: e.offsetX + 14, y: e.offsetY + 14 });
  }

  onUp(e: PointerEvent): void {
    const wasDrag = this.moved;
    this.dragFrom = null;
    this.moved = false;
    if (wasDrag) return; // a pan is not a click

    const world = { x: this.cam.x + e.offsetX / SCALE, y: this.cam.y + e.offsetY / SCALE };
    const hit = agentAt(this.map(), world);

    if (hit) {
      // A subagent has no terminal of its own; clicking one opens its manager's.
      const manager = this.societies()
        .flatMap((s) => s.managers)
        .find((m) => m.id === hit.managerId);
      if (manager) this.managerClick.emit(manager);
      return;
    }

    // Clicking the room rather than someone in it: that is the society itself.
    const office = officeAt(this.map(), world);
    if (!office) return;
    const society = this.societies().find((s) => s.id === office.id);
    if (society) this.societyClick.emit(society);
  }

  onLeave(): void {
    this.pointer = null;
    this.hovered.set(null);
    this.dragFrom = null;
  }

  // ------------------------------------------------------------- render

  private loop(now: number): void {
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    this.frame = now;

    if (!this.dragFrom) {
      this.cam = step(this.cam, edgePush(this.pointer, this.view()), dt, this.view(), this.map());
    }

    // The first frame with a real map is the one worth centring on.
    if (!this.centred && this.map().offices.length) {
      this.centred = true;
      this.cam = centreOn(
        { x: this.map().width / 2, y: this.map().height / 2 },
        this.view(),
        this.map(),
      );
    }

    this.draw();
    this.raf = requestAnimationFrame((t) => this.loop(t));
  }

  private draw(): void {
    const ctx = this.ctx;
    const sp = this.sprites;
    if (!ctx || !sp) return;

    const canvas = this.canvasRef().nativeElement;
    const view = this.view();
    const map = this.map();

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = '#20304a';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);
    ctx.translate(-Math.round(this.cam.x), -Math.round(this.cam.y));

    // Ground: only the tiles the viewport can actually see.
    const x0 = Math.floor(this.cam.x / TILE) - 1;
    const y0 = Math.floor(this.cam.y / TILE) - 1;
    const x1 = Math.ceil((this.cam.x + view.width) / TILE) + 1;
    const y1 = Math.ceil((this.cam.y + view.height) / TILE) + 1;

    for (let ty = y0; ty <= y1; ty++) {
      for (let tx = x0; tx <= x1; tx++) {
        const wx = tx * TILE;
        const wy = ty * TILE;
        const inside = wx >= 0 && wy >= 0 && wx < map.width && wy < map.height;
        const n = hash(`${tx},${ty}`);
        const tile = !inside ? sp.water : n > 0.86 ? sp.path : sp.grass[n > 0.43 ? 1 : 0];
        ctx.drawImage(tile, wx, wy);
      }
    }

    for (const office of map.offices) {
      this.room(ctx, sp, office);
    }

    /*
     * All text last, and outside the world transform, so nothing drawn later
     * covers a label and every label is sharp.
     */
    for (const office of map.offices) {
      this.text(
        { x: office.x + office.w / 2, y: office.y + office.h - TILE * 0.55 },
        office.name,
        { size: 13, color: office.blocked ? '#8a4a08' : '#2a2118', plate: undefined },
      );
      for (const desk of office.desks) {
        this.text({ x: desk.x + TILE, y: desk.y - 4 }, shortBranch(desk.branch), {
          size: 11,
          weight: '500',
          color: '#cfe0ff',
          plate: 'rgba(10,14,22,0.72)',
        });
      }
    }
  }

  /** One office: floor, walls, desks, then the people at them. */
  private room(ctx: CanvasRenderingContext2D, sp: SpriteSet, office: Office): void {
    const cols = Math.round(office.w / TILE);
    const rows = Math.round(office.h / TILE);

    // Floor, inset by the wall band.
    for (let ty = 1; ty < rows; ty++) {
      for (let tx = 0; tx < cols; tx++) {
        const n = hash(`${office.id}-f-${tx}-${ty}`);
        ctx.drawImage(sp.floor[n > 0.5 ? 1 : 0], office.x + tx * TILE, office.y + ty * TILE);
      }
    }

    // Back wall along the top, with a window every few tiles.
    for (let tx = 0; tx < cols; tx++) {
      ctx.drawImage(sp.wallBack, office.x + tx * TILE, office.y);
      if (tx > 1 && tx < cols - 2 && tx % 4 === 2) {
        ctx.drawImage(sp.window, office.x + tx * TILE, office.y);
      }
    }
    // Side and bottom bands, so the room is visibly enclosed.
    for (let ty = 1; ty < rows; ty++) {
      ctx.drawImage(sp.wallSide, office.x, office.y + ty * TILE);
      ctx.drawImage(sp.wallSide, office.x + (cols - 1) * TILE, office.y + ty * TILE);
    }
    for (let tx = 0; tx < cols; tx++) {
      ctx.drawImage(sp.wallSide, office.x + tx * TILE, office.y + (rows - 1) * TILE);
    }

    // A blank whiteboard: decoration, not a label. The name goes on the sign.
    ctx.drawImage(sp.board, office.x + TILE, office.y + 2);

    // A plant in each lower corner: a room with nothing in it reads as unbuilt.
    ctx.drawImage(sp.plant, office.x + TILE, office.y + office.h - TILE * 2.2);
    ctx.drawImage(sp.plant, office.x + office.w - TILE * 2, office.y + office.h - TILE * 2.2);

    for (const desk of office.desks) {
      ctx.drawImage(sp.desk, Math.round(desk.x), Math.round(desk.y));
      for (const seat of desk.side) {
        ctx.drawImage(sp.deskSmall, Math.round(seat.x), Math.round(seat.y));
      }
    }

    for (const a of office.agents) {
      this.character(ctx, sp, a);
    }

    // The signpost stands in front of the office, below the wall.
    ctx.drawImage(sp.sign, office.x + office.w / 2 - 15, office.y + office.h - TILE);
  }

  private character(ctx: CanvasRenderingContext2D, sp: SpriteSet, a: AgentSpot): void {
    /*
     * Finished agents are drawn dim, not translucent. Low alpha let the floor
     * show through and read as a rendering fault; a darker, greyer bake reads
     * as asleep, which is what it means.
     */
    const resting = a.state === 'idle' || a.state === 'done' || a.state === 'orphan';
    const [f0, f1] = sp.charFor(a.color, resting);

    /*
     * Movement carries the state, exactly as the old SVG did: you should be
     * able to read the fleet without reading a word.
     */
    let sprite = f0;
    let dy = 0;
    if (a.state === 'working') {
      sprite = Math.floor(this.frame / 160) % 2 ? f1 : f0;
    } else if (a.state === 'thinking' || a.state === 'preparing') {
      dy = Math.sin(this.frame / 420) * 0.8;
    } else if (a.blocked || a.state === 'blocked') {
      dy = -Math.abs(Math.sin(this.frame / 180)) * 3;
    }

    const scale = a.big ? 1.5 : 1;
    const w = f0.width * scale;
    const h = f0.height * scale;
    const x = Math.round(a.x);
    const y = Math.round(a.y + dy);

    // A shadow is what stops a character from looking like a sticker.
    ctx.fillStyle = 'rgba(0,0,0,0.28)';
    ctx.beginPath();
    ctx.ellipse(x + w / 2, a.y + h - 1, w / 2.6, 2, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.drawImage(sprite, x, y, w, h);

    if (a.blocked || a.state === 'blocked') {
      ctx.drawImage(sp.bubble, x + w - 4, y - 12);
    }
  }

  /**
   * Text, drawn in SCREEN space.
   *
   * This was the whole legibility problem: labels were drawn inside the scaled
   * world transform, so a 6px font was rendered at 6px and then multiplied by
   * three — a grey smear, not type. Resetting the transform and placing the
   * text by hand costs two multiplications and gives real, sharp letters.
   */
  private text(
    world: { x: number; y: number },
    label: string,
    opts: { size?: number; color?: string; weight?: string; centre?: boolean; plate?: string } = {},
  ): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const { size = 12, color = '#e6eaf2', weight = '600', centre = true, plate } = opts;

    const sx = Math.round((world.x - this.cam.x) * SCALE);
    const sy = Math.round((world.y - this.cam.y) * SCALE);

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.font = `${weight} ${size}px ui-sans-serif, system-ui, "Segoe UI", sans-serif`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = centre ? 'center' : 'left';

    if (plate) {
      const w = ctx.measureText(label).width;
      const px = centre ? sx - w / 2 : sx;
      ctx.fillStyle = plate;
      ctx.fillRect(px - 5, sy - size * 0.72, w + 10, size * 1.45);
    }
    ctx.fillStyle = color;
    ctx.fillText(label, sx, sy);
    ctx.restore();
  }
}

/** `village/ajouter-le-login-abc123` reads better as `ajouter-le-login`. */
export function shortBranch(branch: string): string {
  const tail = branch.replace(/^village\//, '').replace(/-[0-9a-f]{6}$/, '');
  return tail.length > 18 ? `${tail.slice(0, 17)}…` : tail;
}
