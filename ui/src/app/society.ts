/**
 * A society in the list view: its projects, and one card per mission — the
 * manager and the devs working in it (rfc-societes-multi-projets §5).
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

/** One mission: a branch, a directory, and the team working in it. */
interface Worktree {
  title: string;
  key: string;
  path: string | null;
  branch: string;
  managers: Manager[];
  agentCount: number;
  blocked: boolean;
}

/** A manager has no name of its own; it is known by what it was asked to do. */
export function managerAsRenderable(m: Manager): Renderable {
  return {
    id: m.id,
    name:
      m.role === 'dev'
        ? `dev ${m.projectName ?? m.folder ?? ''}`.trim()
        : (m.title ?? m.mission ?? m.sessionId.slice(0, 8)),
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
      <span class="meta">{{ meta() }}</span>
      <button class="soc-hire" type="button" title="embaucher un manager" [disabled]="!society().projects.length" (click)="toggleHire()">
        + manager
      </button>
      <button class="soc-remove" type="button" title="retirer du village" (click)="remove.emit()">
        ×
      </button>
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
        <button type="submit" [disabled]="busy() || !chosenProjects().size">{{ busy() ? 'préparation…' : 'Embaucher' }}</button>

        <div class="hire-agents">
          <span class="hire-agents-label">Projets de la mission :</span>
          @for (p of society().projects; track p.id) {
            <label>
              <input type="checkbox" [checked]="chosenProjects().has(p.id)" (change)="toggleProject(p.id)" />
              <span>{{ p.name }}</span>
            </label>
          }
        </div>

        <!-- Copied into the workspace before the session starts, or the
             manager boots without ever seeing them. -->
        @if (agents().length) {
          <div class="hire-agents">
            <span class="hire-agents-label">Sous-agents à lui donner :</span>
            @for (a of agents(); track a) {
              <label>
                <input type="checkbox" [checked]="chosen().has(a)" (change)="toggleAgent(a)" />
                <span>{{ a }}</span>
              </label>
            }
          </div>
        }
      </form>
    }

    <div class="worktrees">
      @for (w of worktrees(); track w.key) {
        <section class="worktree" [class.has-blocked]="w.blocked">
          <header class="wt-head">
            <span class="wt-title">{{ w.title }}</span>
            <span class="wt-branch" [title]="w.path ?? ''">{{ w.branch }}</span>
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
  /** Template names available to attach to a new manager. */
  readonly agents = input<string[]>([]);

  readonly remove = output<void>();
  readonly hire = output<{ mission: string; projectIds: string[]; agents: string[] }>();
  readonly managerClick = output<Manager>();

  readonly hiring = signal(false);
  readonly busy = signal(false);
  readonly chosen = signal<Set<string>>(new Set());
  readonly chosenProjects = signal<Set<string>>(new Set());

  readonly renderManager = managerAsRenderable;
  readonly renderSubagent = subagentAsRenderable;

  /**
   * The worktree is the unit of parallel work, so it is the unit on screen.
   *
   * One repository, several isolated checkouts, each on its own branch with
   * its own manager and that manager's subagents. That is the whole point of
   * M5, and it was invisible: the interface rendered characters and the branch
   * they were working on appeared nowhere.
   *
   * Keyed on the canonical path, because the same directory in two casings —
   * `C:\…` and `c:\…` — split one branch into two cards.
   */
  readonly worktrees = computed(() => {
    const groups = new Map<string, Worktree>();
    const missions = new Map((this.society().missions ?? []).map((x) => [x.id, x]));

    // Managers first, so each card opens on whoever coordinates it.
    const members = [...this.society().managers].sort((a, b) =>
      a.role === b.role ? 0 : a.role === 'manager' ? -1 : 1,
    );
    for (const m of members) {
      // A mission is the unit of work now; the path is the fallback for a
      // member the daemon could not tie to one.
      const key = m.missionId || pathKey(m.worktreePath) || m.branch || m.id;
      let g = groups.get(key);
      if (!g) {
        const mission = missions.get(m.missionId);
        g = {
          key,
          title: mission?.text ?? m.mission ?? '',
          path: mission?.dir ?? m.worktreePath,
          branch: m.branch ?? 'sans branche',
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

    return [...groups.values()];
  });

  readonly meta = computed(() => {
    const s = this.society();
    const n = this.worktrees().length;
    const projects = (s.projects ?? []).map((p) => p.name).join(', ') || 'aucun projet';
    return `${projects} · ${n} mission${n > 1 ? 's' : ''}`;
  });

  readonly hasBlocked = computed(() =>
    this.society().managers.some((m) => m.blocker || m.subagents.some((a) => a.blocker)),
  );

  toggleHire(): void {
    this.hiring.update((v) => !v);
  }

  toggleProject(id: string): void {
    const next = new Set(this.chosenProjects());
    if (next.has(id)) next.delete(id);
    else next.add(id);
    this.chosenProjects.set(next);
  }

  toggleAgent(name: string): void {
    const next = new Set(this.chosen());
    if (next.has(name)) next.delete(name);
    else next.add(name);
    this.chosen.set(next);
  }

  submitHire(event: Event): void {
    event.preventDefault();
    const form = event.target as HTMLFormElement;
    const input = form.querySelector('input[type="text"]') as HTMLInputElement | null;
    const mission = input?.value.trim() ?? '';
    if (!mission || !this.chosenProjects().size) return;
    this.hire.emit({ mission, projectIds: [...this.chosenProjects()], agents: [...this.chosen()] });
    if (input) input.value = '';
    this.hiring.set(false);
    this.chosen.set(new Set());
    this.chosenProjects.set(new Set());
  }

  /** Let the parent report the outcome without owning this component's state. */
  setBusy(v: boolean): void {
    this.busy.set(v);
  }
}
