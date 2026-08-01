/**
 * A society: one repository, and the managers working in it.
 *
 * Every `@for` here tracks by id. That is not a performance nicety — it is
 * what keeps the character elements alive across ticks, and with them their
 * running CSS animations. Track by index, or forget to track at all, and the
 * village stutters once a second.
 */
import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import { CharacterComponent } from './character';
import type { Manager, Renderable, Society, Subagent } from './protocol';

/** A manager has no name of its own; it is known by what it was asked to do. */
export function managerAsRenderable(m: Manager): Renderable {
  return {
    id: m.id,
    name: m.title ?? m.mission ?? m.sessionId.slice(0, 8),
    state: m.state,
    action: m.action,
    color: m.color,
    blocker: m.blocker,
    model: m.model,
  };
}

export function subagentAsRenderable(a: Subagent): Renderable {
  return {
    id: a.id,
    name: a.name,
    state: a.state,
    action: a.action,
    color: a.color,
    blocker: a.blocker,
    agentType: a.agentType,
    model: a.model,
    description: a.description,
  };
}

@Component({
  selector: 'app-society',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CharacterComponent],
  host: {
    class: 'society',
    '[class.has-blocked]': 'hasBlocked()',
  },
  template: `
    <header>
      <h2>{{ society().name }}</h2>
      @if (!society().managed) {
        <span class="ro">lecture seule</span>
      }
      <span class="meta">{{ meta() }}</span>
      @if (society().managed) {
        <button class="soc-hire" type="button" title="embaucher un manager" (click)="toggleHire()">
          + manager
        </button>
        <button class="soc-remove" type="button" title="retirer du village" (click)="remove.emit()">
          ×
        </button>
      }
    </header>

    @if (hiring()) {
      <form class="hire" (submit)="submitHire($event)">
        <input
          #missionInput
          type="text"
          autocomplete="off"
          placeholder="Quelle mission ?"
          [disabled]="busy()"
        />
        <button type="submit" [disabled]="busy()">{{ busy() ? 'préparation…' : 'Embaucher' }}</button>
      </form>
    }

    <div class="teams">
      @for (m of society().managers; track m.id) {
        <div class="team">
          <div class="team-mgr">
            <app-character
              [agent]="renderManager(m)"
              [big]="true"
              [clickable]="m.driveable"
              (click)="managerClick.emit(m)"
            />
          </div>
          <div class="team-subs">
            @for (a of m.subagents; track a.id) {
              <app-character [agent]="renderSubagent(a)" />
            }
          </div>
        </div>
      }
    </div>
  `,
})
export class SocietyComponent {
  readonly society = input.required<Society>();

  readonly remove = output<void>();
  readonly hire = output<string>();
  readonly managerClick = output<Manager>();

  readonly hiring = signal(false);
  readonly busy = signal(false);

  readonly renderManager = managerAsRenderable;
  readonly renderSubagent = subagentAsRenderable;

  readonly meta = computed(() => {
    const s = this.society();
    const n = s.managers.length;
    return [s.defaultBranch, `${n} manager${n > 1 ? 's' : ''}`].filter(Boolean).join(' · ');
  });

  readonly hasBlocked = computed(() =>
    this.society().managers.some((m) => m.blocker || m.subagents.some((a) => a.blocker)),
  );

  toggleHire(): void {
    this.hiring.update((v) => !v);
  }

  submitHire(event: Event): void {
    event.preventDefault();
    const form = event.target as HTMLFormElement;
    const input = form.querySelector('input');
    const mission = input?.value.trim() ?? '';
    if (!mission) return;
    this.hire.emit(mission);
    if (input) input.value = '';
    this.hiring.set(false);
  }

  /** Let the parent report the outcome without owning this component's state. */
  setBusy(v: boolean): void {
    this.busy.set(v);
  }
}
