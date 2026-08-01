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

/**
 * Canonical form for comparing two paths.
 *
 * The case that reaches us is not ours to choose: `cwd` comes from whatever
 * shell started the session, so the same directory arrives as both
 * `C:\Users\…` and `c:\Users\…`. Grouped as raw strings those are two
 * different worktrees, which is exactly how `feature/recurrent2` appeared
 * twice — five agents under one card, two under another.
 *
 * Separators are unified too, and lowercasing is applied only to paths that
 * look like Windows drive paths, so a POSIX path keeps its case.
 */
export function pathKey(p: string | null | undefined): string {
  if (!p) return '';
  const norm = String(p).replace(/[\\/]+/g, '\\').replace(/\\+$/, '');
  return /^[a-z]:/i.test(norm) ? norm.toLowerCase() : norm;
}

/** One isolated checkout: a branch, a directory, and the team working in it. */
interface Worktree {
  key: string;
  path: string | null;
  branch: string;
  /** The repository's own directory, as opposed to a workspace the app made. */
  isMain: boolean;
  managers: Manager[];
  agentCount: number;
  blocked: boolean;
}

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

    <div class="worktrees">
      @for (w of worktrees(); track w.key) {
        <section class="worktree" [class.is-main]="w.isMain" [class.has-blocked]="w.blocked">
          <header class="wt-head">
            <span class="wt-branch" [title]="w.path ?? ''">{{ w.branch }}</span>
            @if (w.isMain) {
              <span class="wt-tag">arbre principal</span>
            }
            <span class="wt-count">{{ w.agentCount }} agent{{ w.agentCount > 1 ? 's' : '' }}</span>
          </header>

          @for (m of w.managers; track m.id) {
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
        </section>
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

  /**
   * The worktree is the unit of parallel work, so it is the unit on screen.
   *
   * One repository, several isolated checkouts, each on its own branch with
   * its own manager and that manager's subagents — that is the whole point of
   * M5, and it was invisible: the interface rendered characters, and the
   * branch they were working on appeared nowhere.
   *
   * Grouping by path rather than by manager also does the right thing for
   * sessions the app did not start: they all report the repository's own
   * directory, so they gather under one "arbre principal" card instead of
   * pretending to be isolated workspaces.
   */
  readonly worktrees = computed(() => {
    const s = this.society();
    const groups = new Map<string, Worktree>();

    for (const m of s.managers) {
      // Canonical, or the same directory in two casings splits into two cards.
      const key = pathKey(m.worktreePath) || m.branch || m.id;
      let g = groups.get(key);
      if (!g) {
        const isMain = Boolean(s.repoPath && pathKey(m.worktreePath) === pathKey(s.repoPath));
        g = {
          key,
          path: m.worktreePath,
          branch: m.branch ?? (isMain ? (s.defaultBranch ?? 'principal') : 'sans branche'),
          isMain,
          managers: [],
          agentCount: 0,
          blocked: false,
        };
        groups.set(key, g);
      }
      g.managers.push(m);
      g.agentCount += 1 + m.subagents.length;
      g.blocked ||= Boolean(m.blocker) || m.subagents.some((a) => a.blocker);
    }

    // The repository's own checkout first; the rest as the daemon ordered them.
    return [...groups.values()].sort((a, b) => Number(b.isMain) - Number(a.isMain));
  });

  readonly meta = computed(() => {
    const s = this.society();
    const n = this.worktrees().length;
    return [s.defaultBranch, `${n} worktree${n > 1 ? 's' : ''}`].filter(Boolean).join(' · ');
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
