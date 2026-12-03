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
    <header class="so-head">
      <div class="so-title">
        @if (renaming()) {
          <input
            #nameInput
            class="so-name-input"
            [value]="society().name"
            (keydown.enter)="saveName(nameInput.value)"
            (keydown.escape)="renaming.set(false)"
            (blur)="saveName(nameInput.value)"
            autofocus
          />
        } @else {
          <h2 title="Cliquer pour renommer" (click)="renaming.set(true)">{{ society().name }}</h2>
        }
        <p class="so-sub">
          {{ plural(society().projects.length, 'projet') }} · {{ plural(society().missions.length, 'mission') }}
        </p>
      </div>
      <button class="so-close" type="button" title="Fermer" (click)="close.emit()">✕</button>
    </header>

    <nav class="so-tabs" role="tablist">
      @for (t of tabs; track t.id) {
        <button
          type="button"
          role="tab"
          [class.on]="tab() === t.id"
          [attr.aria-selected]="tab() === t.id"
          (click)="openTab(t.id)"
        >
          {{ t.label }}
          @if (t.id === 'missions' && society().missions.length) { <span class="so-count">{{ society().missions.length }}</span> }
          @if (t.id === 'projects') { <span class="so-count">{{ society().projects.length }}</span> }
        </button>
      }
    </nav>

    <div class="so-body">
      <!-- ===================================================== missions -->
      @if (tab() === 'missions') {
        @if (!society().projects.length) {
          <div class="so-empty">
            <p>Cette société n’a encore aucun projet.</p>
            <button type="button" class="so-btn primary" (click)="tab.set('projects')">Ajouter un projet</button>
          </div>
        } @else {
          @if (!composing()) {
            <button type="button" class="so-btn primary block" (click)="composing.set(true)">＋ Nouvelle mission</button>
          } @else {
            <form class="so-card so-compose" (submit)="submit($event)">
              <label class="so-label" for="so-mission">Que doit faire l’équipe ?</label>
              <textarea
                id="so-mission"
                rows="3"
                placeholder="Ex. : ajouter la connexion Google côté front et back"
                [value]="missionText()"
                (input)="missionText.set($any($event.target).value)"
                [disabled]="busy()"
              ></textarea>

              <span class="so-label">Projets concernés</span>
              <div class="so-toggles">
                @for (p of society().projects; track p.id) {
                  <button
                    type="button"
                    class="so-toggle"
                    [class.on]="chosenProjects().has(p.id)"
                    [attr.aria-pressed]="chosenProjects().has(p.id)"
                    (click)="toggleProject(p.id)"
                  >
                    <span class="so-check">{{ chosenProjects().has(p.id) ? '✓' : '' }}</span>{{ p.name }}
                  </button>
                }
              </div>

              @if (assignedAgents().length || assignedSkills().length) {
                <details class="so-more">
                  <summary>Outils du manager ({{ chosen().size + chosenSkills().size }})</summary>
                  @for (name of assignedAgents(); track name) {
                    <label class="so-line">
                      <input type="checkbox" [checked]="chosen().has(name)" (change)="toggleChosen(name)" />
                      <span>{{ name }}</span><span class="so-tag">sous-agent</span>
                    </label>
                  }
                  @for (name of assignedSkills(); track name) {
                    <label class="so-line">
                      <input type="checkbox" [checked]="chosenSkills().has(name)" (change)="toggleChosenSkill(name)" />
                      <span>{{ name }}</span><span class="so-tag">skill</span>
                    </label>
                  }
                </details>
              }

              <p class="so-hint">Un manager coordonne, puis embauche un dev par projet coché.</p>
              <div class="so-actions">
                <button type="button" class="so-btn ghost" (click)="composing.set(false)">Annuler</button>
                <button
                  type="submit"
                  class="so-btn primary"
                  [disabled]="busy() || !missionText().trim() || !chosenProjects().size"
                >
                  {{ busy() ? 'Préparation…' : 'Lancer la mission' }}
                </button>
              </div>
            </form>
          }

          @for (m of society().missions; track m.id) {
            <article class="so-card so-mission">
              <h3 [title]="m.text">{{ m.text }}</h3>
              <p class="so-meta"><span class="so-mono">{{ m.branch }}</span></p>

              <ul class="so-team">
                @for (mem of membersOf(m); track mem.id) {
                  <li>
                    <button type="button" class="so-member" [class.blocked]="!!mem.blocker" (click)="memberClick.emit(mem)">
                      <span class="so-dot" [attr.data-state]="mem.blocker ? 'blocked' : mem.state"></span>
                      <span class="so-who">
                        @if (mem.role === 'dev') { Dev <b>{{ mem.folder ?? mem.projectName }}</b> } @else { <b>Manager</b> }
                      </span>
                      <span class="so-state">{{ mem.blocker ? 'bloqué' : stateLabel(mem.state) }}</span>
                      <span class="so-go">›</span>
                    </button>
                  </li>
                }
                @if (!membersOf(m).length) { <li class="so-hint">Plus personne sur cette mission.</li> }
              </ul>

              @if (m.legacy) {
                <p class="so-hint">Ancienne mission : son manager code lui-même.</p>
              } @else if (devCandidates(m).length) {
                @if (devFormFor() === m.id) {
                  <form class="so-devform" (submit)="hireDev(m, $event)">
                    <select name="project">
                      @for (p of devCandidates(m); track p.id) {
                        <option [value]="p.id">{{ p.name }}{{ inMission(m, p.id) ? '' : ' (nouveau)' }}</option>
                      }
                    </select>
                    <input name="task" type="text" autocomplete="off" placeholder="Tâche (facultatif)" />
                    <div class="so-actions">
                      <button type="button" class="so-btn ghost" (click)="devFormFor.set(null)">Annuler</button>
                      <button type="submit" class="so-btn primary">Ajouter</button>
                    </div>
                  </form>
                } @else {
                  <button type="button" class="so-link" (click)="devFormFor.set(m.id)">＋ Ajouter un dev</button>
                }
              }
            </article>
          } @empty {
            <p class="so-hint center">Aucune mission en cours.</p>
          }
        }
      }

      <!-- ===================================================== projects -->
      @if (tab() === 'projects') {
        @for (p of society().projects; track p.id) {
          <article class="so-card so-project">
            <div class="so-row">
              <h3>{{ p.name }}</h3>
              <span class="so-pill">{{ p.defaultBranch }}</span>
              <button type="button" class="so-icon" title="Plus d’actions" (click)="toggleMenu(p.id)">⋯</button>
            </div>
            <p class="so-meta so-mono" [title]="p.repoPath">{{ shortPath(p.repoPath) }}</p>

            @if (p.agents.length || p.skills.length) {
              <div class="so-chips">
                @for (n of p.agents; track n) { <span class="so-chip">{{ n }}</span> }
                @for (n of p.skills; track n) { <span class="so-chip skill">{{ n }}</span> }
              </div>
            }

            <div class="so-tools">
              <app-preview [projectId]="p.id" />
              <app-open-folder [projectId]="p.id" [path]="p.repoPath" />
              <button type="button" class="so-btn small" (click)="openSettings(p.id)">
                Procédures et outils
                @if (p.rules.trim()) { <span class="so-mark" title="Ce projet a des procédures">●</span> }
              </button>
            </div>

            @if (menuFor() === p.id) {
              <div class="so-menu">
                @if (otherSocieties().length) {
                  <label class="so-line">
                    Déplacer vers
                    <select (change)="move(p, $event)">
                      <option value="">choisir…</option>
                      @for (o of otherSocieties(); track o.id) { <option [value]="o.id">{{ o.name }}</option> }
                    </select>
                  </label>
                }
                <button type="button" class="so-btn danger small" (click)="removeProject(p)">Retirer du village</button>
              </div>
            }
          </article>
        } @empty {
          <p class="so-hint center">Aucun projet. Chaque projet devient un bâtiment du quartier.</p>
        }

        <section class="so-card so-add">
          <h3>Ajouter un projet</h3>
          <button type="button" class="so-btn primary block" [disabled]="adding()" (click)="pick(addInput)">
            {{ adding() ? 'Ajout…' : 'Choisir un dossier…' }}
          </button>
          <form (submit)="addProject($event)">
            <input
              #addInput
              type="text"
              autocomplete="off"
              spellcheck="false"
              placeholder="ou colle un chemin / une URL git"
              [disabled]="adding()"
            />
            <button type="submit" class="so-btn" [disabled]="adding()">Ajouter</button>
          </form>
        </section>
      }

      <!-- ===================================================== settings -->
      @if (tab() === 'settings') {
        <section class="so-card so-target">
          <label class="so-label" for="so-target">Réglages pour</label>
          <select id="so-target" class="so-select" (change)="editFor($any($event.target).value)">
            <option value="society" [selected]="target() === 'society'">toute la société</option>
            @for (p of society().projects; track p.id) {
              <option [value]="p.id" [selected]="target() === p.id">le projet {{ p.name }}</option>
            }
          </select>
        </section>

        <section class="so-card">
          <h3>Procédures</h3>
          <p class="so-hint">
            @if (target() === 'society') {
              Suivies par <b>tous les agents</b> de la société : le manager et chaque dev.
            } @else {
              Suivies par les <b>devs de {{ targetName() }}</b>, en plus de celles de la société. Le manager les reçoit aussi pour vérifier leur travail.
            }
          </p>
          <textarea
            class="so-rules"
            rows="8"
            spellcheck="false"
            [placeholder]="rulesPlaceholder"
            [value]="rulesDraft()"
            (input)="rulesDraft.set($any($event.target).value)"
          ></textarea>
          <div class="so-rules-bar">
            <button type="button" class="so-btn small" (click)="mdInput.click()">Importer un .md…</button>
            <input
              #mdInput
              type="file"
              accept=".md,.markdown,.txt,text/markdown,text/plain"
              multiple
              hidden
              (change)="importRules(mdInput)"
            />
            <span class="so-meta" [class.over]="rulesDraft().length > rulesMax">
              {{ rulesDraft().length.toLocaleString('fr-FR') }} / {{ rulesMax.toLocaleString('fr-FR') }} caractères
            </span>
          </div>
          <p class="so-hint">
            Un fichier importé s’ajoute à la suite du texte, sous un titre à son nom. Rien n’est enregistré avant le bouton ci-dessous.
            Prises en compte à l’embauche et au réveil d’un agent : un agent déjà au travail ne les voit qu’après avoir été réveillé.
          </p>
          <div class="so-actions">
            <button type="button" class="so-btn primary" [disabled]="savingRules() || !rulesChanged() || rulesDraft().length > rulesMax" (click)="saveRules()">
              {{ savingRules() ? 'Enregistrement…' : 'Enregistrer les procédures' }}
            </button>
          </div>
        </section>

        <section class="so-card">
          <h3>Sous-agents et skills</h3>
          <p class="so-hint">
            Installés chez {{ target() === 'society' ? 'les managers de la société' : 'les devs de ' + targetName() }}.
          </p>

          <span class="so-label">Sous-agents</span>
          @for (t of library(); track t.name) {
            <label class="so-line">
              <input type="checkbox" [checked]="draft().has(t.name)" (change)="toggleDraft(t.name)" />
              <span class="so-swatch" [style.background]="dot(t.color)"></span>
              <span class="so-ellipsis">{{ t.name }}</span>
            </label>
          } @empty {
            <p class="so-hint">Bibliothèque vide : crée des modèles dans « Sous-agents ».</p>
          }

          <span class="so-label">Skills</span>
          @for (sk of skillLibrary(); track sk.name) {
            <label class="so-line">
              <input type="checkbox" [checked]="draftSkills().has(sk.name)" (change)="toggleDraftSkill(sk.name)" />
              <span class="so-ellipsis" [title]="sk.description">{{ sk.name }}</span>
            </label>
          } @empty {
            <p class="so-hint">Aucun skill : crées-en dans « Skills ».</p>
          }

          <div class="so-actions">
            <button type="button" class="so-btn primary" [disabled]="saving()" (click)="saveSelection()">
              {{ saving() ? 'Enregistrement…' : 'Enregistrer' }}
            </button>
          </div>
        </section>

        <section class="so-card so-danger">
          <h3>Zone sensible</h3>
          <p class="so-hint">Les dépôts restent sur le disque. Refusé tant qu’une mission est en cours.</p>
          <button type="button" class="so-btn danger" (click)="remove.emit()">Retirer la société du village</button>
        </section>
      }
    </div>

    @if (msg()) {
      <div class="so-toast" [class]="msgKind()" (click)="msg.set('')">{{ msg() }}</div>
    }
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
  readonly target = signal<SelectionTarget>('society');
  readonly msg = signal('');
  readonly msgKind = signal<'ok' | 'err' | ''>('');

  readonly tabs = [
    { id: 'missions', label: 'Missions' },
    { id: 'projects', label: 'Projets' },
    { id: 'settings', label: 'Réglages' },
  ] as const;
  readonly tab = signal<'missions' | 'projects' | 'settings'>('missions');
  readonly composing = signal(false);
  readonly missionText = signal('');
  readonly renaming = signal(false);
  /** The mission whose "add a dev" form is open. */
  readonly devFormFor = signal<string | null>(null);
  /** The project whose extra actions (move, remove) are shown. */
  readonly menuFor = signal<string | null>(null);

  readonly library = signal<AgentTemplate[]>([]);
  readonly skillLibrary = signal<SkillTemplate[]>([]);
  readonly chosen = signal<Set<string>>(new Set());
  readonly chosenSkills = signal<Set<string>>(new Set());
  readonly draft = signal<Set<string>>(new Set());
  readonly draftSkills = signal<Set<string>>(new Set());
  /** No project is pre-checked: which repositories a mission spans is a choice. */
  readonly chosenProjects = signal<Set<string>>(new Set());

  /** The procedures being edited, for the current target. */
  readonly rulesDraft = signal('');
  readonly savingRules = signal(false);
  /** The daemon's cap: the procedures go into every agent's system prompt. */
  readonly rulesMax = 100_000;
  readonly rulesPlaceholder =
    'Ex. :\n- Écrire les tests avant de corriger un bug.\n- Lancer le lint et les tests avant de rendre la main.\n- Messages de commit en français, au format conventionnel.';

  /** What is saved for the current target, to tell whether the draft changed. */
  readonly savedRules = computed(() => {
    const t = this.target();
    if (t === 'society') return this.society().rules ?? '';
    return this.society().projects.find((p) => p.id === t)?.rules ?? '';
  });
  readonly rulesChanged = computed(() => this.rulesDraft() !== this.savedRules());
  readonly targetName = computed(() => this.society().projects.find((p) => p.id === this.target())?.name ?? '');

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
    this.devFormFor.set(null);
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

  async saveName(value: string): Promise<void> {
    if (!this.renaming()) return;
    this.renaming.set(false);
    const name = value.trim();
    if (!name || name === this.society().name) return;
    const r = await this.village.send<Reply>({ type: 'society:rename', id: this.society().id, name });
    if (!r.ok) this.say(r.error ?? 'échec', 'err');
  }

  toggleMenu(id: string): void {
    this.menuFor.set(this.menuFor() === id ? null : id);
  }

  stateLabel(state: string): string {
    return STATE_LABEL[state] ?? state;
  }

  /** The home directory as `~`: the full path is in the tooltip. */
  shortPath(p: string): string {
    return p.replace(/^\/(Users|home)\/[^/]+/, '~').replace(/^[A-Z]:\\Users\\[^\\]+/i, '~');
  }

  plural(n: number, word: string): string {
    return `${n} ${word}${n > 1 ? 's' : ''}`;
  }

  // ---------------------------------------------------------- selections

  /** Open the editor on a target: the society's managers, or one project's devs. */
  editFor(target: SelectionTarget): void {
    this.target.set(target);
    const p = this.society().projects.find((x) => x.id === target);
    this.draft.set(new Set(p ? p.agents : this.assignedAgents()));
    this.draftSkills.set(new Set(p ? p.skills : this.assignedSkills()));
    this.rulesDraft.set(p ? p.rules : (this.society().rules ?? ''));
  }

  /** Switching tabs reloads the settings drafts from what is saved. */
  openTab(id: 'missions' | 'projects' | 'settings'): void {
    if (id === 'settings' && this.tab() !== 'settings') this.editFor(this.target());
    this.tab.set(id);
  }

  openSettings(projectId: string): void {
    this.editFor(projectId);
    this.tab.set('settings');
  }

  /**
   * Read .md files in the browser and append them to the draft, each under a
   * heading named after it — several documents stay told apart once merged.
   */
  async importRules(input: HTMLInputElement): Promise<void> {
    const files = [...(input.files ?? [])];
    input.value = '';
    if (!files.length) return;
    const parts: string[] = [];
    for (const f of files) {
      if (f.size > this.rulesMax * 4) {
        this.say(`${f.name} est trop gros`, 'err');
        return;
      }
      const text = (await f.text()).replace(/\r\n/g, '\n').trim();
      if (text) parts.push(`## ${f.name.replace(/\.(md|markdown|txt)$/i, '')}\n\n${text}`);
    }
    if (!parts.length) {
      this.say('fichier vide', 'err');
      return;
    }
    const current = this.rulesDraft().trimEnd();
    this.rulesDraft.set([current, ...parts].filter(Boolean).join('\n\n'));
    this.say(
      `${this.plural(parts.length, 'fichier')} importé${parts.length > 1 ? 's' : ''} : pense à enregistrer`,
      this.rulesDraft().length > this.rulesMax ? 'err' : 'ok',
    );
  }

  async saveRules(): Promise<void> {
    this.savingRules.set(true);
    const t = this.target();
    const rules = this.rulesDraft();
    const r =
      t === 'society'
        ? await this.village.send<Reply>({ type: 'society:setRules', societyId: this.society().id, rules })
        : await this.village.send<Reply>({ type: 'project:setRules', projectId: t, rules });
    this.savingRules.set(false);
    this.say(r.ok ? 'procédures enregistrées' : (r.error ?? 'échec'), r.ok ? 'ok' : 'err');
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
    const mission = this.missionText().trim();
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
    this.missionText.set('');
    this.chosenProjects.set(new Set());
    this.composing.set(false);
    this.say('mission lancée : le manager se prépare', 'ok');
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

export const STATE_LABEL: Record<string, string> = {
  working: 'au travail',
  thinking: 'réfléchit',
  idle: 'en attente',
  blocked: 'bloqué',
  done: 'terminé',
  preparing: 'préparation…',
  orphan: 'arrêté · réveiller',
  crashed: 'a planté',
};

function toggle(set: Set<string>, name: string): Set<string> {
  const next = new Set(set);
  if (next.has(name)) next.delete(name);
  else next.add(name);
  return next;
}
