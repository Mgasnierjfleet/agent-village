/**
 * Everything you do to a society, reachable from the map
 * (rfc-societes-multi-projets §5).
 *
 * A society is a group of projects. From here you rename it, add, move or
 * remove its projects, choose what its managers and each project's devs are
 * hired with, hire a manager on a chosen set of projects, and follow each
 * mission — its manager, its devs, and a dev to add on any project.
 *
 * Selections: the SOCIETY's list goes to its managers, a PROJECT's to the devs
 * working in it. They are edited in one place, with a target picker, because
 * they are the same decision asked of different people.
 */
import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { OpenFolderComponent } from './open-folder';
import { PreviewComponent } from './preview';
import type {
  AddSocietyReply,
  AgentListReply,
  AgentTemplate,
  HireReply,
  Manager,
  Mission,
  PickFolderReply,
  Project,
  Reply,
  SkillListReply,
  SkillTemplate,
  Society,
} from './protocol';
import { VillageService } from './village.service';

/** `'society'`, or a project id. */
type SelectionTarget = string;

@Component({
  selector: 'app-society-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [OpenFolderComponent, PreviewComponent],
  host: { class: 'sp-panel' },
  template: `
    <header>
      <span class="sp-kicker">Société sélectionnée</span>
      <h2>{{ society().name }}</h2>
      <button type="button" class="sp-edit" title="renommer la société" (click)="rename()">renommer</button>
      <span class="sp-branch">{{ society().projects.length }} projet(s) · {{ society().missions.length }} mission(s)</span>
      <button class="sp-close" type="button" title="fermer ce panneau" (click)="close.emit()">
        ✕ Fermer
      </button>
    </header>

    <!-- ------------------------------------------------------- projects -->
    <section class="sp-projects">
      <h3>Projets</h3>
      @if (!society().projects.length) {
        <p class="sp-note">Aucun projet. Ajoute un dépôt ci-dessous : chaque projet est un bâtiment du quartier.</p>
      }
      @for (p of society().projects; track p.id) {
        <div class="sp-project">
          <div class="sp-project-head">
            <b>{{ p.name }}</b>
            <span class="sp-branch">{{ p.defaultBranch }}</span>
            <button type="button" class="sp-edit" title="sous-agents et skills de ses devs" (click)="editFor(p.id)">équipe</button>
            @if (otherSocieties().length) {
              <select class="sp-move" title="déplacer vers une autre société" (change)="move(p, $event)">
                <option value="">déplacer…</option>
                @for (o of otherSocieties(); track o.id) {
                  <option [value]="o.id">→ {{ o.name }}</option>
                }
              </select>
            }
            <button type="button" class="sp-x" title="retirer ce projet du village" (click)="removeProject(p)">×</button>
          </div>
          <p class="sp-path">{{ p.repoPath }}</p>
          @if (p.agents.length || p.skills.length) {
            <div>
              @for (n of p.agents; track n) { <span class="sp-chip">{{ n }}</span> }
              @for (n of p.skills; track n) { <span class="sp-chip sp-chip-skill">{{ n }}</span> }
            </div>
          }
          <div class="sp-project-tools">
            <app-preview [projectId]="p.id" />
            <app-open-folder [projectId]="p.id" [path]="p.repoPath" />
          </div>
        </div>
      }

      <form class="sp-add" (submit)="addProject($event)">
        <input
          #addInput
          type="text"
          autocomplete="off"
          spellcheck="false"
          placeholder="/chemin/du/projet   ou   https://…/repo.git"
          [disabled]="adding()"
        />
        <button type="button" class="secondary" [disabled]="adding()" (click)="pick(addInput)">Parcourir…</button>
        <button type="submit" [disabled]="adding()">{{ adding() ? '…' : 'Ajouter' }}</button>
      </form>
    </section>

    <!-- --------------------------------------------------------- hiring -->
    <section class="sp-hire">
      <h3>Embaucher un manager</h3>
      <form (submit)="submit($event)">
        <input type="text" autocomplete="off" placeholder="Quelle mission ?" [disabled]="busy()" />
        <button type="submit" [disabled]="busy() || !chosenProjects().size">
          {{ busy() ? 'préparation…' : 'Embaucher' }}
        </button>
      </form>

      <div class="sp-pick">
        <span class="sp-pick-label">Projets de la mission (au moins un) :</span>
        @for (p of society().projects; track p.id) {
          <label>
            <input type="checkbox" [checked]="chosenProjects().has(p.id)" (change)="toggleProject(p.id)" />
            <span>{{ p.name }}</span>
          </label>
        }
        @if (!society().projects.length) { <span class="sp-note">ajoute d’abord un projet</span> }
      </div>

      @if (assignedAgents().length) {
        <div class="sp-pick">
          <span class="sp-pick-label">Sous-agents du manager :</span>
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
          <span class="sp-pick-label">Skills du manager :</span>
          @for (name of assignedSkills(); track name) {
            <label>
              <input type="checkbox" [checked]="chosenSkills().has(name)" (change)="toggleChosenSkill(name)" />
              <span>{{ name }}</span>
            </label>
          }
        </div>
      }
      <p class="sp-note">
        Le manager coordonne depuis un dossier qui contient un worktree par projet choisi, tous sur la
        même branche. Il embauche lui-même un dev par projet ; tu peux aussi en ajouter ci-dessous.
      </p>
    </section>

    <!-- ------------------------------------------------------- missions -->
    @if (society().missions.length) {
      <section class="sp-missions">
        <h3>Missions</h3>
        @for (m of society().missions; track m.id) {
          <div class="sp-mission">
            <div class="sp-mission-head">
              <b>{{ m.text }}</b>
              <span class="sp-branch">{{ m.branch }}</span>
            </div>
            <div class="sp-members">
              @for (mem of membersOf(m); track mem.id) {
                <button type="button" class="sp-member" [class.blocked]="!!mem.blocker" (click)="memberClick.emit(mem)">
                  <span class="sp-role">{{ mem.role === 'dev' ? 'dev ' + (mem.folder ?? mem.projectName) : 'manager' }}</span>
                  <span class="sp-state">{{ mem.state }}</span>
                </button>
              }
              @if (!membersOf(m).length) { <span class="sp-note">plus personne</span> }
            </div>
            @if (!m.legacy && devCandidates(m).length) {
              <form class="sp-dev" (submit)="hireDev(m, $event)">
                <select name="project">
                  @for (p of devCandidates(m); track p.id) {
                    <option [value]="p.id">dev {{ p.name }}{{ inMission(m, p.id) ? '' : ' (nouveau dans la mission)' }}</option>
                  }
                </select>
                <input name="task" type="text" autocomplete="off" placeholder="tâche (facultatif)" />
                <button type="submit">+ dev</button>
              </form>
            }
            @if (m.legacy) {
              <p class="sp-note">Mission d’avant les sociétés multi-projets : son manager code lui-même.</p>
            }
          </div>
        }
      </section>
    }

    <!-- ----------------------------------------------------- selections -->
    <section class="sp-agents">
      <h3>
        Sous-agents et skills
        <button type="button" class="sp-edit" (click)="editing() ? editing.set(false) : editFor('society')">
          {{ editing() ? 'terminé' : 'modifier' }}
        </button>
      </h3>

      @if (!editing()) {
        <p class="sp-note">Manager :</p>
        @if (!assignedAgents().length && !assignedSkills().length) { <span class="sp-note">aucun</span> }
        @for (name of assignedAgents(); track name) { <span class="sp-chip">{{ name }}</span> }
        @for (name of assignedSkills(); track name) { <span class="sp-chip sp-chip-skill">{{ name }}</span> }
      } @else {
        <label class="sp-target">
          Pour :
          <select (change)="editFor($any($event.target).value)">
            <option value="society" [selected]="target() === 'society'">les managers de la société</option>
            @for (p of society().projects; track p.id) {
              <option [value]="p.id" [selected]="target() === p.id">les devs de {{ p.name }}</option>
            }
          </select>
        </label>

        <h4 class="sp-sub">Sous-agents</h4>
        @for (t of library(); track t.name) {
          <label class="sp-lib">
            <input type="checkbox" [checked]="draft().has(t.name)" (change)="toggleDraft(t.name)" />
            <span class="sp-dot" [style.background]="dot(t.color)"></span>
            <span class="sp-lib-name">{{ t.name }}</span>
          </label>
        }
        @if (!library().length) {
          <p class="sp-note">La bibliothèque est vide. Crée des modèles depuis « Sous-agents » dans le menu.</p>
        }

        <h4 class="sp-sub">Skills</h4>
        @for (s of skillLibrary(); track s.name) {
          <label class="sp-lib">
            <input type="checkbox" [checked]="draftSkills().has(s.name)" (change)="toggleDraftSkill(s.name)" />
            <span class="sp-dot sp-dot-skill"></span>
            <span class="sp-lib-name" [title]="s.description">{{ s.name }}</span>
          </label>
        }
        @if (!skillLibrary().length) {
          <p class="sp-note">Aucun skill en bibliothèque. Crées-en depuis « Skills » dans le menu.</p>
        }

        <button type="button" class="sp-save" [disabled]="saving()" (click)="saveSelection()">
          {{ saving() ? 'enregistrement…' : 'Enregistrer' }}
        </button>
      }
    </section>

    <footer>
      <button type="button" class="sp-remove" (click)="remove.emit()">Retirer la société du village</button>
      <span class="sp-msg" [class]="msgKind()">{{ msg() }}</span>
    </footer>
  `,
})
export class SocietyPanelComponent {
  readonly society = input.required<Society>();
  /** Every society, for moving a project from one to another. */
  readonly societies = input<Society[]>([]);

  readonly close = output<void>();
  readonly remove = output<void>();
  readonly hire = output<{ mission: string; projectIds: string[]; agents: string[]; skills: string[] }>();
  readonly memberClick = output<Manager>();

  private readonly village = inject(VillageService);

  readonly busy = signal(false);
  readonly adding = signal(false);
  readonly saving = signal(false);
  readonly editing = signal(false);
  readonly target = signal<SelectionTarget>('society');
  readonly msg = signal('');
  readonly msgKind = signal<'ok' | 'err' | ''>('');

  readonly library = signal<AgentTemplate[]>([]);
  readonly skillLibrary = signal<SkillTemplate[]>([]);
  readonly chosen = signal<Set<string>>(new Set());
  readonly chosenSkills = signal<Set<string>>(new Set());
  readonly draft = signal<Set<string>>(new Set());
  readonly draftSkills = signal<Set<string>>(new Set());
  /** No project is pre-checked: which repositories a mission spans is a choice. */
  readonly chosenProjects = signal<Set<string>>(new Set());

  readonly assignedAgents = computed(() => this.society().agents ?? []);
  readonly assignedSkills = computed(() => this.society().skills ?? []);
  readonly otherSocieties = computed(() => this.societies().filter((s) => s.id !== this.society().id));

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
    // The hire form defaults to everything the society assigns its managers.
    this.chosen.set(new Set(this.assignedAgents()));
    this.chosenSkills.set(new Set(this.assignedSkills()));
  }

  // ------------------------------------------------------------ missions

  membersOf(m: Mission): Manager[] {
    return this.society()
      .managers.filter((x) => x.missionId === m.id)
      .sort((a, b) => (a.role === b.role ? 0 : a.role === 'manager' ? -1 : 1));
  }

  inMission(m: Mission, projectId: string): boolean {
    return m.projects.some((p) => p.projectId === projectId);
  }

  /** Projects that can still get a dev in this mission: one dev per project. */
  devCandidates(m: Mission): Project[] {
    const taken = new Set(this.membersOf(m).filter((x) => x.role === 'dev').map((x) => x.projectId));
    return this.society().projects.filter((p) => !taken.has(p.id));
  }

  async hireDev(m: Mission, event: Event): Promise<void> {
    event.preventDefault();
    const form = event.target as HTMLFormElement;
    const projectId = (form.elements.namedItem('project') as HTMLSelectElement | null)?.value ?? '';
    const taskInput = form.elements.namedItem('task') as HTMLInputElement | null;
    if (!projectId) return;
    const r = await this.village.send<HireReply>({
      type: 'dev:hire',
      missionId: m.id,
      projectId,
      task: taskInput?.value.trim() ?? '',
    });
    if (!r.ok) {
      this.say(r.error ?? 'embauche impossible', 'err');
      return;
    }
    if (taskInput) taskInput.value = '';
    this.say('dev embauché', 'ok');
  }

  // ------------------------------------------------------------ projects

  async addProject(event: Event): Promise<void> {
    event.preventDefault();
    const input = (event.target as HTMLFormElement).querySelector('input') as HTMLInputElement | null;
    const target = input?.value.trim() ?? '';
    if (!target) {
      this.say('choisis un dossier (Parcourir…) ou colle un chemin / une URL', 'err');
      return;
    }
    this.adding.set(true);
    this.say(target.includes('://') ? 'clonage en cours…' : 'lecture du dépôt…', '');
    const r = await this.village.send<AddSocietyReply>({ type: 'project:add', target, societyId: this.society().id });
    this.adding.set(false);
    if (!r.ok) {
      this.say(r.error ?? 'échec', 'err');
      return;
    }
    if (input) input.value = '';
    this.say(r.initialised ? `dépôt git initialisé — ajouté : ${r.name}` : `ajouté : ${r.name}`, 'ok');
  }

  /** The browser cannot see absolute paths, so the daemon opens the system picker. */
  async pick(input: HTMLInputElement): Promise<void> {
    this.adding.set(true);
    const r = await this.village.send<PickFolderReply>({ type: 'project:pick' });
    this.adding.set(false);
    if (!r.ok) {
      this.say(r.error ?? 'sélecteur indisponible', 'err');
      return;
    }
    if (r.cancelled || !r.path) return;
    input.value = r.path;
    input.form?.requestSubmit();
  }

  async removeProject(p: Project): Promise<void> {
    if (!confirm(`Retirer « ${p.name} » du village ?\n\nLe dépôt reste sur le disque.`)) return;
    const r = await this.village.send<Reply>({ type: 'project:remove', id: p.id });
    this.say(r.ok ? `${p.name} retiré` : (r.error ?? 'échec'), r.ok ? 'ok' : 'err');
  }

  async move(p: Project, event: Event): Promise<void> {
    const select = event.target as HTMLSelectElement;
    const societyId = select.value;
    select.value = '';
    if (!societyId) return;
    const r = await this.village.send<Reply>({ type: 'project:move', id: p.id, societyId });
    this.say(r.ok ? `${p.name} déplacé` : (r.error ?? 'échec'), r.ok ? 'ok' : 'err');
  }

  async rename(): Promise<void> {
    const name = prompt('Nouveau nom de la société :', this.society().name);
    if (name === null) return;
    const r = await this.village.send<Reply>({ type: 'society:rename', id: this.society().id, name });
    if (!r.ok) this.say(r.error ?? 'échec', 'err');
  }

  // ---------------------------------------------------------- selections

  /** Open the editor on a target: the society's managers, or one project's devs. */
  editFor(target: SelectionTarget): void {
    this.target.set(target);
    const p = this.society().projects.find((x) => x.id === target);
    this.draft.set(new Set(p ? p.agents : this.assignedAgents()));
    this.draftSkills.set(new Set(p ? p.skills : this.assignedSkills()));
    this.editing.set(true);
  }

  async saveSelection(): Promise<void> {
    this.saving.set(true);
    const t = this.target();
    const agents = [...this.draft()];
    const skills = [...this.draftSkills()];
    const results =
      t === 'society'
        ? await Promise.all([
            this.village.send<Reply>({ type: 'society:setAgents', societyId: this.society().id, names: agents }),
            this.village.send<Reply>({ type: 'society:setSkills', societyId: this.society().id, names: skills }),
          ])
        : await Promise.all([
            this.village.send<Reply>({ type: 'project:setAgents', projectId: t, names: agents }),
            this.village.send<Reply>({ type: 'project:setSkills', projectId: t, names: skills }),
          ]);
    this.saving.set(false);
    const failed = results.find((r) => !r.ok);
    if (failed) {
      this.say(failed.error ?? 'échec', 'err');
      return;
    }
    this.editing.set(false);
    if (t === 'society') {
      this.chosen.set(new Set(agents));
      this.chosenSkills.set(new Set(skills));
    }
    this.say('affectation enregistrée', 'ok');
  }

  toggleProject(id: string): void {
    this.chosenProjects.set(toggle(this.chosenProjects(), id));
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

  submit(event: Event): void {
    event.preventDefault();
    const form = event.target as HTMLFormElement;
    const input = form.querySelector('input[type="text"]') as HTMLInputElement | null;
    const mission = input?.value.trim() ?? '';
    if (!mission) return;
    if (!this.chosenProjects().size) {
      this.say('choisis au moins un projet pour la mission', 'err');
      return;
    }
    this.hire.emit({
      mission,
      projectIds: [...this.chosenProjects()],
      agents: [...this.chosen()],
      skills: [...this.chosenSkills()],
    });
    if (input) input.value = '';
    this.chosenProjects.set(new Set());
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
