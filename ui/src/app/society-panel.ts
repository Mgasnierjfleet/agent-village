/**
 * Everything you do to a society, reachable from the map.
 *
 * Clicking a room opens this: hire into it, choose which subagent templates and
 * which skills it works with, or take it out of the village. The list view
 * still exists, but nothing is only available there.
 *
 * The society's own selection is what the hire form offers. A library of
 * twenty templates is unusable as a row of checkboxes on every hire, and most
 * of them are irrelevant to any given repository — an Angular expert has no
 * business being proposed on a Rust project. The full library stays available
 * here, which is where choosing is actually the task.
 *
 * Subagents and skills are chosen side by side, under one "modifier" button.
 * They are two lists of the same decision — what this repository works with —
 * and splitting them into two editors would double the clicks to say it.
 */
import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { OpenFolderComponent } from './open-folder';
import { PreviewComponent } from './preview';
import type { AgentListReply, AgentTemplate, SkillListReply, SkillTemplate, Society } from './protocol';
import { VillageService } from './village.service';

@Component({
  selector: 'app-society-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [OpenFolderComponent, PreviewComponent],
  host: { class: 'sp-panel' },
  template: `
    <header>
      <span class="sp-kicker">Société sélectionnée</span>
      <h2>{{ society().name }}</h2>
      <span class="sp-branch">{{ society().defaultBranch }}</span>
      <button class="sp-close" type="button" title="fermer ce panneau" (click)="close.emit()">
        ✕ Fermer
      </button>
    </header>
    <p class="sp-path">{{ society().repoPath }}</p>

    <!-- The repository as it is on disk, without going through a manager. -->
    <section class="sp-preview">
      <h3>Voir le projet</h3>
      <app-preview [societyId]="society().id" />
      <app-open-folder [societyId]="society().id" [path]="society().repoPath" />
      <p class="sp-note">
        Lance ou ouvre le dépôt lui-même. Pour le travail d’un manager, ouvre son terminal : son
        aperçu et son dossier sont ceux de <em>son</em> workspace.
      </p>
    </section>

    <section class="sp-hire">
      <h3>Embaucher un manager</h3>
      <form (submit)="submit($event)">
        <input
          type="text"
          autocomplete="off"
          placeholder="Quelle mission ?"
          [disabled]="busy()"
        />
        <button type="submit" [disabled]="busy()">{{ busy() ? 'préparation…' : 'Embaucher' }}</button>
      </form>

      @if (assignedAgents().length) {
        <div class="sp-pick">
          <span class="sp-pick-label">Sous-agents à lui donner :</span>
          @for (name of assignedAgents(); track name) {
            <label>
              <input type="checkbox" [checked]="chosen().has(name)" (change)="toggleChosen(name)" />
              <span>{{ name }}</span>
            </label>
          }
        </div>
      }

      @if (assignedSkills().length) {
        <div class="sp-pick">
          <span class="sp-pick-label">Skills à lui donner :</span>
          @for (name of assignedSkills(); track name) {
            <label>
              <input
                type="checkbox"
                [checked]="chosenSkills().has(name)"
                (change)="toggleChosenSkill(name)"
              />
              <span>{{ name }}</span>
            </label>
          }
        </div>
      }

      @if (!assignedAgents().length && !assignedSkills().length) {
        <p class="sp-note">
          Rien n’est affecté à cette société — choisis ci-dessous des sous-agents ou des skills,
          et ils seront proposés à chaque embauche.
        </p>
      }
    </section>

    <section class="sp-agents">
      <h3>
        Ce que la société utilise
        <button type="button" class="sp-edit" (click)="editing.set(!editing())">
          {{ editing() ? 'terminé' : 'modifier' }}
        </button>
      </h3>

      @if (!editing()) {
        @if (!assignedAgents().length && !assignedSkills().length) {
          <p class="sp-note">aucun</p>
        }
        @for (name of assignedAgents(); track name) {
          <span class="sp-chip">{{ name }}</span>
        }
        @for (name of assignedSkills(); track name) {
          <span class="sp-chip sp-chip-skill">{{ name }}</span>
        }
      } @else {
        <p class="sp-note">
          Coche ce que cette société utilise. Les bibliothèques complètes restent disponibles
          pour les autres sociétés.
        </p>

        <h4 class="sp-sub">Sous-agents</h4>
        @for (t of library(); track t.name) {
          <label class="sp-lib">
            <input type="checkbox" [checked]="draft().has(t.name)" (change)="toggleDraft(t.name)" />
            <span class="sp-dot" [style.background]="dot(t.color)"></span>
            <span class="sp-lib-name">{{ t.name }}</span>
          </label>
        }
        @if (!library().length) {
          <p class="sp-note">
            La bibliothèque est vide. Crée des modèles depuis « Sous-agents » dans le menu.
          </p>
        }

        <h4 class="sp-sub">Skills</h4>
        @for (s of skillLibrary(); track s.name) {
          <label class="sp-lib">
            <input
              type="checkbox"
              [checked]="draftSkills().has(s.name)"
              (change)="toggleDraftSkill(s.name)"
            />
            <span class="sp-dot sp-dot-skill"></span>
            <span class="sp-lib-name" [title]="s.description">{{ s.name }}</span>
          </label>
        }
        @if (!skillLibrary().length) {
          <p class="sp-note">
            Aucun skill en bibliothèque. Crées-en depuis « Skills » dans le menu.
          </p>
        }

        <button type="button" class="sp-save" [disabled]="saving()" (click)="saveSelection()">
          {{ saving() ? 'enregistrement…' : 'Enregistrer' }}
        </button>
      }
    </section>

    <footer>
      <button type="button" class="sp-remove" (click)="remove.emit()">Retirer du village</button>
      <span class="sp-msg" [class]="msgKind()">{{ msg() }}</span>
    </footer>
  `,
})
export class SocietyPanelComponent {
  readonly society = input.required<Society>();

  readonly close = output<void>();
  readonly remove = output<void>();
  readonly hire = output<{ mission: string; agents: string[]; skills: string[] }>();

  private readonly village = inject(VillageService);

  readonly busy = signal(false);
  readonly saving = signal(false);
  readonly editing = signal(false);
  readonly msg = signal('');
  readonly msgKind = signal<'ok' | 'err' | ''>('');

  readonly library = signal<AgentTemplate[]>([]);
  readonly chosen = signal<Set<string>>(new Set());
  readonly draft = signal<Set<string>>(new Set());

  readonly skillLibrary = signal<SkillTemplate[]>([]);
  readonly chosenSkills = signal<Set<string>>(new Set());
  readonly draftSkills = signal<Set<string>>(new Set());

  readonly assignedAgents = computed(() => this.society().agents ?? []);
  readonly assignedSkills = computed(() => this.society().skills ?? []);

  constructor() {
    void this.loadLibraries();
  }

  private async loadLibraries(): Promise<void> {
    const [agents, skills] = await Promise.all([
      this.village.send<AgentListReply>({ type: 'agent:list' }),
      this.village.send<SkillListReply>({ type: 'skill:list' }),
    ]);
    if (agents.ok) this.library.set(agents.agents ?? []);
    if (skills.ok) this.skillLibrary.set(skills.skills ?? []);

    // Start the editor from what the society already uses, and default the
    // hire form to all of it: it was chosen for this repository.
    this.draft.set(new Set(this.assignedAgents()));
    this.chosen.set(new Set(this.assignedAgents()));
    this.draftSkills.set(new Set(this.assignedSkills()));
    this.chosenSkills.set(new Set(this.assignedSkills()));
  }

  toggleChosen(name: string): void {
    this.chosen.set(toggle(this.chosen(), name));
  }

  toggleChosenSkill(name: string): void {
    this.chosenSkills.set(toggle(this.chosenSkills(), name));
  }

  toggleDraft(name: string): void {
    this.draft.set(toggle(this.draft(), name));
  }

  toggleDraftSkill(name: string): void {
    this.draftSkills.set(toggle(this.draftSkills(), name));
  }

  /** One button, two selections: they are one decision about this repository. */
  async saveSelection(): Promise<void> {
    this.saving.set(true);
    const [agents, skills] = await Promise.all([
      this.village.send({
        type: 'society:setAgents',
        societyId: this.society().id,
        names: [...this.draft()],
      }),
      this.village.send({
        type: 'society:setSkills',
        societyId: this.society().id,
        names: [...this.draftSkills()],
      }),
    ]);
    this.saving.set(false);

    const failed = [agents, skills].find((r) => !r.ok);
    if (failed) {
      this.say(failed.error ?? 'échec', 'err');
      return;
    }
    this.editing.set(false);
    this.chosen.set(new Set(this.draft()));
    this.chosenSkills.set(new Set(this.draftSkills()));
    this.say('affectation enregistrée', 'ok');
  }

  submit(event: Event): void {
    event.preventDefault();
    const form = event.target as HTMLFormElement;
    const input = form.querySelector('input[type="text"]') as HTMLInputElement | null;
    const mission = input?.value.trim() ?? '';
    if (!mission) return;
    this.hire.emit({ mission, agents: [...this.chosen()], skills: [...this.chosenSkills()] });
    if (input) input.value = '';
    this.say('embauche lancée', 'ok');
  }

  dot(color: string): string {
    const map: Record<string, string> = {
      blue: '#5b9dff',
      green: '#4ec98a',
      orange: '#f5a524',
      purple: '#a78bfa',
      pink: '#f472b6',
      cyan: '#3fc9d4',
      red: '#f4685f',
      yellow: '#e6c34a',
    };
    return map[color] ?? '#7d8798';
  }

  private say(text: string, kind: 'ok' | 'err' | ''): void {
    this.msg.set(text);
    this.msgKind.set(kind);
  }
}

function toggle(set: Set<string>, name: string): Set<string> {
  const next = new Set(set);
  if (next.has(name)) next.delete(name);
  else next.add(name);
  return next;
}
