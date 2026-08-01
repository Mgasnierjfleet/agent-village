/**
 * The character.
 *
 * State is encoded by movement, not by text: you must be able to read the
 * fleet from across the desk without reading a word (RFC §3.10).
 *
 * One component for managers and subagents alike — the difference is a size
 * variant, because a manager is not a different kind of thing, just a bigger
 * one with a team around it.
 *
 * THE INVARIANT: the SVG below is static markup. Angular instantiates it once
 * when the view is created and never again, so long as the parent's `@for`
 * tracks by id. Only classes and text nodes are ever updated. Rebuild it and
 * every CSS animation restarts on every tick — a working agent would stutter
 * once a second instead of moving. The hand-written renderer this replaces had
 * to enforce that by discipline; here the framework guarantees it.
 */
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  input,
} from '@angular/core';
import type { Renderable } from './protocol';

const PALETTE: Record<string, string> = {
  blue: '#5b9dff',
  green: '#4ec98a',
  orange: '#f5a524',
  purple: '#a78bfa',
  pink: '#f472b6',
  cyan: '#3fc9d4',
  red: '#f4685f',
  yellow: '#e6c34a',
};

export const colorHex = (name: string | undefined): string => PALETTE[name ?? ''] ?? PALETTE['blue'];

@Component({
  selector: 'app-character',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'chr',
    '[class.chr-big]': 'big()',
    '[class.clickable]': 'clickable()',
    // Written out one by one on purpose: a `[class]` string binding would
    // fight the static `chr` above, and these are the whole animation contract.
    '[class.is-working]': "state() === 'working'",
    '[class.is-thinking]': "state() === 'thinking'",
    '[class.is-idle]': "state() === 'idle'",
    '[class.is-blocked]': "state() === 'blocked'",
    '[class.is-done]': "state() === 'done'",
    '[class.is-preparing]': "state() === 'preparing'",
    '[class.is-orphan]': "state() === 'orphan'",
    '[class.is-crashed]': "state() === 'crashed'",
    '[attr.data-state]': 'state()',
    '[title]': 'tooltip()',
  },
  template: `
    <div class="chr-stage">
      <div class="bubble" [hidden]="!bubble()" aria-hidden="true">
        <span class="bubble-txt">{{ bubble() }}</span>
      </div>
      <svg class="body" viewBox="0 0 64 72" role="img">
        <ellipse class="shadow" cx="32" cy="67" rx="15" ry="3.5" />
        <g class="rig">
          <g class="arm arm-l"><rect x="11" y="35" width="7" height="18" rx="3.5" /></g>
          <g class="arm arm-r"><rect x="46" y="35" width="7" height="18" rx="3.5" /></g>
          <rect class="torso" x="18" y="32" width="28" height="30" rx="11" />
          <g class="head">
            <circle class="skull" cx="32" cy="18" r="14" />
            <circle class="eye eye-l" cx="26.5" cy="17" r="2.4" />
            <circle class="eye eye-r" cx="37.5" cy="17" r="2.4" />
            <path
              class="mouth"
              d="M27 24.5 q5 3.5 10 0"
              fill="none"
              stroke-width="1.8"
              stroke-linecap="round"
            />
          </g>
        </g>
      </svg>
      <span class="zzz" aria-hidden="true">z</span>
    </div>
    <span class="chr-name">{{ name() }}</span>
    <span class="chr-action" [title]="action()">{{ action() }}</span>
  `,
})
export class CharacterComponent {
  readonly agent = input.required<Renderable>();
  readonly big = input(false);
  readonly clickable = input(false);

  private readonly el = inject(ElementRef<HTMLElement>);

  readonly state = computed(() => this.agent().state ?? 'idle');
  readonly name = computed(() => this.agent().name || '?');
  readonly action = computed(() => this.agent().blocker?.label ?? this.agent().action ?? '');

  /** `!` for a permission, `?` for a question — nothing otherwise. */
  readonly bubble = computed(() => {
    const b = this.agent().blocker;
    if (!b) return '';
    return b.kind === 'permission' ? '!' : '?';
  });

  readonly tooltip = computed(() => {
    const a = this.agent();
    const act = this.action();
    return [
      this.name(),
      a.agentType ? `type : ${a.agentType}` : null,
      a.model ? `modèle : ${a.model}` : null,
      a.description || null,
      act ? `— ${act}` : null,
    ]
      .filter(Boolean)
      .join('\n');
  });

  constructor() {
    // The colour drives `--c`, which the stylesheet reads throughout. Setting
    // it imperatively rather than via a style binding keeps it a custom
    // property, which is what the CSS actually consumes.
    effect(() => {
      this.el.nativeElement.style.setProperty('--c', colorHex(this.agent().color));
    });
  }
}
