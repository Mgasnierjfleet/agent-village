/**
 * The village, drawn as a top-down pixel-art map.
 *
 * Canvas rather than DOM, which changes the rules the old renderer lived
 * under: there are no elements to preserve, so the animation invariant that
 * shaped every earlier version is simply gone. What replaces it is the layout
 * being deterministic — the same fleet must land on the same tiles every tick,
 * or the village reshuffles itself once a second.
 *
 * You move by dragging and you zoom with the wheel. Both are needed: dragging
 * alone cannot show you a fleet that no longer fits on screen, and the zoom is
 * what turns "thirty agents somewhere" into one glance.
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
import type { Manager, Preview, Society } from './protocol';
import { LogoComponent } from './icon';
import {
  type Camera,
  DEFAULT_SCALE,
  MAX_SCALE,
  MIN_SCALE,
  centreOn,
  clamp,
  fitScale,
  viewAt,
  zoomTo,
} from './pixel/camera';
import {
  type AgentSpot,
  type District,
  type MapLayout,
  type Office,
  type ScreenSpot,
  agentAt,
  districtAt,
  hash,
  layout,
  officeAt,
  screenAt,
  teamOf,
} from './pixel/layout';
import { TILE, type SpriteSet, buildSprites } from './pixel/sprites';

/**
 * Below this zoom, one tile is a few screen pixels across: its speckles are
 * invisible and drawing tens of thousands of them per frame is all they cost.
 * Flat fills read identically from that far out, and keep the wheel smooth.
 */
const TEXTURE_SCALE = 1;
/** A branch name per desk turns into a grey mat once the desks are this close. */
const DESK_LABEL_SCALE = 1.4;
/** One wheel notch. Multiplicative, so zooming out undoes zooming in exactly. */
const WHEEL_STEP = 1.0015;

@Component({
  selector: 'app-village-canvas',
  imports: [LogoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'village-map' },
  template: `
    <canvas #cv (pointerdown)="onDown($event)" (pointermove)="onMove($event)"
            (pointerup)="onUp($event)" (pointerleave)="onLeave()"
            (wheel)="onWheel($event)" (contextmenu)="onRightClick($event)"></canvas>

    <div class="vm-zoom">
      <button type="button" (click)="zoomBy(1 / 1.4)" [disabled]="scale() <= min"
              title="Dézoomer">−</button>
      <button type="button" class="vm-zoom-level" (click)="fit()"
              title="Voir tout le village">{{ zoomLabel() }}</button>
      <button type="button" (click)="zoomBy(1.4)" [disabled]="scale() >= max"
              title="Zoomer">+</button>
    </div>

    @if (hovered(); as h) {
      <div class="vm-tip" [style.left.px]="tip().x" [style.top.px]="tip().y">
        <b>{{ h.name }}</b>
        <span>{{ h.state }}</span>
        @if (h.role === 'dev') { <span class="vm-tip-dim">dev — clic pour son terminal</span> }
        @else { <span class="vm-tip-dim">manager — son équipe est reliée</span> }
      </div>
    }

    @if (hoveredScreen(); as s) {
      <div class="vm-tip" [style.left.px]="tip().x" [style.top.px]="tip().y">
        <b>{{ s.kind === 'project' ? 'Le dépôt : ' + s.label : 'Le travail de ' + s.label }}</b>
        <span>{{ screenHint(s) }}</span>
      </div>
    }

    @if (!societies().length) {
      <div class="vm-empty">
        <div class="vm-empty-card">
          <app-logo />
          <h3>Le village est vide</h3>
          <p>Ajoute un projet avec <b>+ Projet</b> : il devient un bâtiment, et ses agents viendront y travailler.</p>
        </div>
      </div>
    }

    <div class="vm-help" [class.open]="helpOpen()">
      @if (helpOpen()) {
        <div class="vm-help-card" (pointerdown)="$event.stopPropagation()">
          <h4>Se déplacer</h4>
          <p><kbd>glisser</kbd> déplacer la vue · <kbd>molette</kbd> zoomer</p>
          <h4>Agir</h4>
          <p><kbd>clic</kbd> sur un manager ou un dev : son terminal</p>
          <p><kbd>survol</kbd> : voir son équipe</p>
          <p><kbd>clic</kbd> sur un écran : lancer le projet · <kbd>clic droit</kbd> : l’éteindre</p>
          <h4>États</h4>
          <p class="vm-legend">
            <span><i data-state="working"></i>au travail</span>
            <span><i data-state="blocked"></i>bloqué</span>
            <span><i data-state="done"></i>terminé</span>
            <span><i data-state="orphan"></i>arrêté</span>
          </p>
        </div>
      }
      <button type="button" class="vm-help-btn" title="Aide" (pointerdown)="$event.stopPropagation()" (click)="helpOpen.set(!helpOpen())">
        {{ helpOpen() ? '×' : '?' }}
      </button>
    </div>
  `,
})
export class VillageCanvasComponent implements AfterViewInit, OnDestroy {
  readonly societies = input.required<Society[]>();
  /** Running dev servers, by preview key. Drawn on the screens. */
  readonly previews = input<Record<string, Preview>>({});
  readonly managerClick = output<Manager>();
  readonly societyClick = output<Society>();
  readonly screenClick = output<ScreenSpot>();
  readonly screenStop = output<ScreenSpot>();

  private readonly canvasRef = viewChild.required<ElementRef<HTMLCanvasElement>>('cv');
  private readonly host = inject(ElementRef<HTMLElement>);

  readonly hovered = signal<AgentSpot | null>(null);
  readonly hoveredScreen = signal<ScreenSpot | null>(null);
  readonly tip = signal({ x: 0, y: 0 });

  /** Screen pixels per world pixel. A signal because the controls show it. */
  readonly scale = signal(DEFAULT_SCALE);
  readonly helpOpen = signal(false);
  /** 100% is the scale the village was designed at, not an arbitrary 1:1. */
  readonly zoomLabel = computed(() => `${Math.round((this.scale() / DEFAULT_SCALE) * 100)} %`);
  protected readonly min = MIN_SCALE;
  protected readonly max = MAX_SCALE;

  private sprites: SpriteSet | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private raf = 0;
  private frame = 0;

  private cam: Camera = { x: 0, y: 0 };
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
    this.raf = requestAnimationFrame((t) => this.loop(t));
  }

  ngOnDestroy(): void {
    cancelAnimationFrame(this.raf);
    window.removeEventListener('resize', this.onResize);
  }

  /** The canvas, in screen pixels. */
  private screen() {
    const el = this.host.nativeElement as HTMLElement;
    return { width: el.clientWidth, height: el.clientHeight };
  }

  /** The same rectangle in world pixels — what the current zoom covers. */
  private view() {
    return viewAt(this.screen(), this.scale());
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
    const scale = this.scale();

    if (this.dragFrom) {
      const dx = (e.offsetX - this.dragFrom.x) / scale;
      const dy = (e.offsetY - this.dragFrom.y) / scale;
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) this.moved = true;
      this.cam = clamp(
        { x: this.dragFrom.cam.x - dx, y: this.dragFrom.cam.y - dy },
        this.view(),
        this.map(),
      );
      return;
    }

    const world = { x: this.cam.x + e.offsetX / scale, y: this.cam.y + e.offsetY / scale };
    // Screens first: one standing in a room is drawn over the floor, so the
    // glass has to answer for the click before the society behind it does.
    const screen = screenAt(this.map(), world);
    const hit = screen ? null : agentAt(this.map(), world);
    this.hoveredScreen.set(screen);
    this.hovered.set(hit);
    if (hit || screen) this.tip.set({ x: e.offsetX + 14, y: e.offsetY + 14 });
  }

  /**
   * The wheel zooms on the pointer, with no modifier.
   *
   * `deltaY` is normalised because a trackpad sends a stream of small pixel
   * deltas and a mouse a few large line-sized ones; without it the same gesture
   * is either imperceptible or a jump across the whole range.
   */
  onWheel(e: WheelEvent): void {
    e.preventDefault();
    const px = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
    this.zoomAround({ x: e.offsetX, y: e.offsetY }, this.scale() * WHEEL_STEP ** -px);
  }

  /** The buttons zoom on the middle of the map, which is where you are looking. */
  zoomBy(factor: number): void {
    const s = this.screen();
    this.zoomAround({ x: s.width / 2, y: s.height / 2 }, this.scale() * factor);
  }

  /**
   * Frame the whole village.
   *
   * Never magnifies past the natural scale: fitting a single small office to
   * the window would blow it up to a cartoon, and "tout le village" is a
   * request to see everything, not to fill the screen.
   */
  fit(): void {
    const map = this.map();
    this.scale.set(Math.min(DEFAULT_SCALE, fitScale(this.screen(), map)));
    this.cam = centreOn({ x: map.width / 2, y: map.height / 2 }, this.view(), map);
  }

  private zoomAround(anchor: { x: number; y: number }, next: number): void {
    const zoomed = zoomTo(this.cam, this.scale(), next, anchor, this.screen(), this.map());
    this.cam = zoomed.cam;
    this.scale.set(zoomed.scale);
  }

  onUp(e: PointerEvent): void {
    const wasDrag = this.moved;
    this.dragFrom = null;
    this.moved = false;
    if (wasDrag) return; // a pan is not a click

    const scale = this.scale();
    const world = { x: this.cam.x + e.offsetX / scale, y: this.cam.y + e.offsetY / scale };

    const screen = screenAt(this.map(), world);
    if (screen) {
      this.screenClick.emit(screen);
      return;
    }

    const hit = agentAt(this.map(), world);

    if (hit) {
      const manager = this.societies()
        .flatMap((s) => s.managers)
        .find((m) => m.id === hit.managerId);
      if (manager) this.managerClick.emit(manager);
      return;
    }

    // Clicking a building, the plaza or the pavement rather than someone on
    // it: that is the society itself.
    const societyId = officeAt(this.map(), world)?.societyId ?? districtAt(this.map(), world)?.id;
    if (!societyId) return;
    const society = this.societies().find((s) => s.id === societyId);
    if (society) this.societyClick.emit(society);
  }

  onLeave(): void {
    this.hovered.set(null);
    this.hoveredScreen.set(null);
    this.dragFrom = null;
  }

  /**
   * A right-click on a lit screen turns it off.
   *
   * Secondary action, secondary button — and it is the only way to stop a
   * server without leaving the map. It is written in the tooltip because a
   * gesture nobody is told about does not exist.
   */
  onRightClick(e: MouseEvent): void {
    const scale = this.scale();
    const world = { x: this.cam.x + e.offsetX / scale, y: this.cam.y + e.offsetY / scale };
    const screen = screenAt(this.map(), world);
    if (!screen) return; // elsewhere on the map, leave the browser menu alone
    e.preventDefault();
    if (this.isLive(screen)) this.screenStop.emit(screen);
  }

  private isLive(s: ScreenSpot): boolean {
    const state = this.previews()[s.key]?.state;
    return state === 'running' || state === 'starting' || state === 'headless';
  }

  /** What clicking this screen will do, said before it is clicked. */
  screenHint(s: ScreenSpot): string {
    const p = this.previews()[s.key];
    switch (p?.state) {
      case 'running':
        return `en ligne sur ${p.url} — clic pour ouvrir · clic droit pour éteindre`;
      case 'starting':
        return 'démarrage… · clic droit pour arrêter';
      case 'headless':
        return 'tourne, mais rien ne répond sur un port · clic droit pour éteindre';
      case 'failed':
        return 'le serveur s’est arrêté — clic pour réessayer';
      default:
        return 'clic pour lancer le projet';
    }
  }

  // ------------------------------------------------------------- render

  private loop(now: number): void {
    this.frame = now;

    // The first frame with a real map is the one worth framing. Opening on the
    // whole village is the only view that tells you how large the fleet is.
    if (!this.centred && this.map().districts.length) {
      this.centred = true;
      this.fit();
    }

    this.draw();
    this.raf = requestAnimationFrame((t) => this.loop(t));
  }

  private draw(): void {
    const ctx = this.ctx;
    const sp = this.sprites;
    if (!ctx || !sp) return;

    const canvas = this.canvasRef().nativeElement;
    const scale = this.scale();
    const view = this.view();
    const map = this.map();

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = '#20304a';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    /*
     * The camera is rounded in SCREEN pixels, not world ones. At a fractional
     * zoom a whole world pixel is a fraction of a screen pixel, so rounding
     * there leaves the tile grid crawling as you drag.
     */
    ctx.setTransform(
      scale,
      0,
      0,
      scale,
      -Math.round(this.cam.x * scale),
      -Math.round(this.cam.y * scale),
    );

    this.ground(ctx, sp, view, map, scale);

    // The quarter's pavement first, then its buildings on top of it.
    for (const d of map.districts) {
      this.quarter(ctx, sp, d, scale);
    }

    for (const office of map.offices) {
      this.room(ctx, sp, office, scale);
    }

    // The plaza's people after the buildings, so none is hidden by a wall.
    for (const d of map.districts) {
      for (const desk of d.desks) {
        ctx.drawImage(sp.desk, Math.round(desk.x), Math.round(desk.y));
      }
      for (const a of d.agents) this.character(ctx, sp, a);
      ctx.drawImage(sp.sign, d.plaza.x + d.plaza.w / 2 - 15, d.plaza.y + d.plaza.h - TILE * 1.4);
    }

    // A hovered member draws its whole mission: manager on the plaza, devs
    // in their buildings — the team is otherwise scattered across the quarter.
    this.team(ctx);

    // After the rooms: a screen stands in front of what it belongs to.
    for (const s of map.screens) {
      this.display(ctx, sp, s);
    }

    /*
     * All text last, and outside the world transform, so nothing drawn later
     * covers a label and every label is sharp.
     */
    const deskLabels = scale >= DESK_LABEL_SCALE;
    for (const d of map.districts) {
      this.text({ x: d.plaza.x + d.plaza.w / 2, y: d.plaza.y + d.plaza.h - TILE * 0.35 }, d.name, {
        size: scale < TEXTURE_SCALE ? 13 : 15,
        weight: '700',
        color: d.blocked ? '#f5a524' : '#f3ead8',
        plate: 'rgba(20,24,32,0.55)',
      });
      if (!deskLabels) continue;
      for (const desk of d.desks) {
        this.text({ x: desk.x + TILE, y: desk.y - 4 }, shortBranch(desk.branch), {
          size: 11,
          weight: '500',
          color: '#ffe2a8',
          plate: 'rgba(10,14,22,0.72)',
        });
      }
    }
    for (const office of map.offices) {
      this.text(
        { x: office.x + office.w / 2, y: office.y + office.h - TILE * 0.55 },
        office.name,
        {
          size: scale < TEXTURE_SCALE ? 11 : 13,
          color: office.blocked ? '#8a4a08' : '#2a2118',
          plate: undefined,
        },
      );
      /*
       * A branch per desk is worth reading until the desks are closer together
       * than the labels are wide — past that it is a grey mat over the village,
       * and the office name is the only thing you can still act on.
       */
      if (!deskLabels) continue;
      for (const desk of office.desks) {
        this.text({ x: desk.x + TILE, y: desk.y - 4 }, shortBranch(desk.branch), {
          size: 11,
          weight: '500',
          color: '#cfe0ff',
          plate: 'rgba(10,14,22,0.72)',
        });
      }
    }

    // The port under a lit screen: the one thing about a running server that
    // is worth reading from across the village.
    if (deskLabels) {
      for (const s of map.screens) {
        const p = this.previews()[s.key];
        if (p?.state !== 'running' || !p.port) continue;
        this.text({ x: s.x + TILE / 2, y: s.y + TILE + 3 }, `:${p.port}`, {
          size: 10,
          weight: '600',
          color: '#4ec98a',
          plate: 'rgba(10,14,22,0.72)',
        });
      }
    }
  }

  /**
   * Grass, path and water under everything.
   *
   * The tile loop is bounded by the VIEWPORT, so zooming out grows it with the
   * square of the distance: at the far end that is forty thousand `drawImage`
   * calls a frame, for speckles smaller than one screen pixel. Below
   * `TEXTURE_SCALE` two rectangles say the same thing.
   */
  private ground(
    ctx: CanvasRenderingContext2D,
    sp: SpriteSet,
    view: { width: number; height: number },
    map: MapLayout,
    scale: number,
  ): void {
    if (scale < TEXTURE_SCALE) {
      ctx.fillStyle = '#3a6fb0'; // water
      ctx.fillRect(this.cam.x - 2, this.cam.y - 2, view.width + 4, view.height + 4);
      ctx.fillStyle = '#3f8f4f'; // grass
      ctx.fillRect(0, 0, map.width, map.height);
      return;
    }

    // Only the tiles the viewport can actually see.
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
  }

  /** One office: floor, walls, desks, then the people at them. */
  private room(
    ctx: CanvasRenderingContext2D,
    sp: SpriteSet,
    office: Office,
    scale: number,
  ): void {
    const cols = Math.round(office.w / TILE);
    const rows = Math.round(office.h / TILE);

    if (scale < TEXTURE_SCALE) {
      /*
       * The same bands, painted flat. From this far out a room is a shape with
       * people in it; planks, windows and pot plants are all sub-pixel, and the
       * floor alone is as many tiles again as the whole map outside.
       */
      ctx.fillStyle = '#7a5a3c'; // floor
      ctx.fillRect(office.x, office.y + TILE, office.w, office.h - TILE);
      ctx.fillStyle = '#3a4152'; // back wall
      ctx.fillRect(office.x, office.y, office.w, TILE);
      ctx.fillStyle = '#6b4a35'; // side and bottom bands
      ctx.fillRect(office.x, office.y + TILE, TILE, office.h - TILE);
      ctx.fillRect(office.x + office.w - TILE, office.y + TILE, TILE, office.h - TILE);
      ctx.fillRect(office.x, office.y + office.h - TILE, office.w, TILE);
    } else {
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
    }

    for (const desk of office.desks) {
      ctx.drawImage(sp.desk, Math.round(desk.x), Math.round(desk.y));
    }

    for (const a of office.agents) {
      this.character(ctx, sp, a);
    }

    // The signpost stands in front of the office, below the wall.
    ctx.drawImage(sp.sign, office.x + office.w / 2 - 15, office.y + office.h - TILE);
  }

  /**
   * A society's quarter: a paved square under its buildings and plaza, with a
   * kerb so two quarters side by side never read as one.
   */
  private quarter(ctx: CanvasRenderingContext2D, sp: SpriteSet, d: District, scale: number): void {
    ctx.fillStyle = d.blocked ? '#8a6a3c' : '#7c7466';
    ctx.fillRect(d.x, d.y, d.w, d.h);
    ctx.fillStyle = '#a39a86';
    ctx.fillRect(d.x + 2, d.y + 2, d.w - 4, d.h - 4);

    if (scale >= TEXTURE_SCALE) {
      const cols = Math.floor(d.plaza.w / TILE);
      const rows = Math.floor(d.plaza.h / TILE);
      for (let ty = 0; ty < rows; ty++) {
        for (let tx = 0; tx < cols; tx++) {
          ctx.drawImage(sp.path, d.plaza.x + tx * TILE, d.plaza.y + ty * TILE);
        }
      }
    } else {
      ctx.fillStyle = '#c2a878';
      ctx.fillRect(d.plaza.x, d.plaza.y, d.plaza.w, d.plaza.h);
    }
  }

  /** Dashed lines from a hovered member to the rest of its mission. */
  private team(ctx: CanvasRenderingContext2D): void {
    const h = this.hovered();
    if (!h) return;
    const team = teamOf(this.map(), h.missionId);
    if (team.length < 2) return;
    const centre = (a: AgentSpot) => ({ x: a.x + TILE * 0.75, y: a.y + TILE * 0.75 });
    const hub = team.find((a) => a.role === 'manager') ?? team[0];
    const from = centre(hub);
    ctx.save();
    ctx.strokeStyle = 'rgba(245,165,36,0.9)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 3]);
    for (const a of team) {
      if (a === hub) continue;
      const to = centre(a);
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(to.x, to.y);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    for (const a of team) {
      const c = centre(a);
      ctx.strokeStyle = '#f5a524';
      ctx.beginPath();
      ctx.ellipse(c.x, c.y, TILE, TILE * 0.95, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  /**
   * A screen, lit by what is actually running behind it.
   *
   * The glow is the part that carries across the whole village: at a zoom
   * where the sprite is six pixels wide you cannot read a state, but you can
   * see which screens are alight. It breathes, slowly, because a still green
   * rectangle reads as decoration.
   */
  private display(ctx: CanvasRenderingContext2D, sp: SpriteSet, s: ScreenSpot): void {
    const p = this.previews()[s.key];
    const state = p?.state ?? 'off';
    const sprite = sp.screenFor(state);

    if (state === 'running' || state === 'starting') {
      const pulse = 0.18 + 0.09 * Math.sin(this.frame / 500);
      ctx.fillStyle =
        state === 'running' ? `rgba(78,201,138,${pulse})` : `rgba(215,222,232,${pulse})`;
      ctx.beginPath();
      ctx.ellipse(s.x + TILE / 2, s.y + TILE / 2, TILE * 0.85, TILE * 0.7, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.drawImage(sprite, Math.round(s.x), Math.round(s.y));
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

    const scale = this.scale();
    const sx = Math.round((world.x - this.cam.x) * scale);
    const sy = Math.round((world.y - this.cam.y) * scale);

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
