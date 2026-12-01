/**
 * What a manager has — its subagents and its skills — changed while it is
 * already working.
 *
 * Claude Code reads `.claude/agents` and `.claude/skills` when a session
 * starts and never watches them afterwards. Writing the files therefore
 * changes nothing until the session restarts — so this panel refuses to
 * pretend otherwise: every change raises a banner with the button that
 * actually applies it. A control that silently does nothing is worse than no
 * control.
 *
 * Both live behind one pair of tabs rather than two panels: the question being
 * asked is the same one ("what is this manager working with?"), and the reload
 * warning is shared — a session restarted for a skill also picks up a subagent.
 */
import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, output, signal } from '@angular/core';
import type { AgentTemplate, OutboundMessage, Reply, SkillTemplate } from './protocol';
import { VillageService } from './village.service';

interface ManagerAgentsReply extends Reply {
  installed?: AgentTemplate[];
  available?: AgentTemplate[];
}

interface ManagerSkillsReply extends Reply {
  installed?: SkillTemplate[];
  available?: SkillTemplate[];
}

@Component({
  selector: 'app-manager-agents',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'mag-panel' },
  template: `
    <header>
      <span class="mag-title">Ce manager travaille avec</span>
      <span class="mag-tabs">
        <button type="button" [class.on]="tab() === 'agents'" (click)="tab.set('agents')">
          Sous-agents
        </button>
        <button type="button" [class.on]="tab() === 'skills'" (click)="tab.set('skills')">
          Skills
        </button>
      </span>
      <button class="mag-close" type="button" (click)="close.emit()">×</button>
    </header>

    @if (dirty()) {
      <div class="mag-warn">
        <span>
          Claude Code lit ses sous-agents et ses skills au démarrage. La session doit être
          relancée pour prendre en compte le changement.
        </span>
        <button type="button" [disabled]="reloading()" (click)="reload()">
          {{ reloading() ? 'redémarrage…' : 'Relancer la session' }}
        </button>
      </div>
    }

    @if (tab() === 'agents') {
      <div class="mag-cols">
        <section>
          <h4>Assignés</h4>
          @if (!installed().length) {
            <p class="mag-note">aucun — ce manager travaille seul.</p>
          }
          @for (a of installed(); track a.name) {
            <div class="mag-row">
              <span class="mag-dot" [style.background]="dot(a.color)"></span>
              <span class="mag-name" [title]="a.description">{{ a.name }}</span>
              <button type="button" class="mag-x" title="retirer" (click)="remove(a.name)">×</button>
            </div>
          }
        </section>

        <section>
          <h4>Disponibles</h4>
          @if (!addable().length) {
            <p class="mag-note">
              tous tes modèles sont déjà assignés — crée-en d’autres dans « Sous-agents ».
            </p>
          }
          @for (a of addable(); track a.name) {
            <div class="mag-row">
              <span class="mag-dot" [style.background]="dot(a.color)"></span>
              <span class="mag-name" [title]="a.description">{{ a.name }}</span>
              <button type="button" class="mag-add" title="assigner" (click)="add(a.name)">+</button>
            </div>
          }
        </section>
      </div>
    } @else {
      <div class="mag-cols">
        <section>
          <h4>Assignés</h4>
          @if (!skillsInstalled().length) {
            <p class="mag-note">aucun skill dans ce workspace.</p>
          }
          @for (s of skillsInstalled(); track s.name) {
            <div class="mag-row">
              <span class="mag-dot mag-dot-skill"></span>
              <span class="mag-name" [title]="s.description">{{ s.name }}</span>
              <button type="button" class="mag-x" title="retirer" (click)="removeSkill(s.name)">
                ×
              </button>
            </div>
          }
        </section>

        <section>
          <h4>Disponibles</h4>
          @if (!addableSkills().length) {
            <p class="mag-note">
              tous tes skills sont déjà là — crée-en d’autres dans « Skills ».
            </p>
          }
          @for (s of addableSkills(); track s.name) {
            <div class="mag-row">
              <span class="mag-dot mag-dot-skill"></span>
              <span class="mag-name" [title]="s.description">{{ s.name }}</span>
              <button type="button" class="mag-add" title="assigner" (click)="addSkill(s.name)">
                +
              </button>
            </div>
          }
        </section>
      </div>
    }

    @if (msg()) { <p class="mag-msg">{{ msg() }}</p> }
  `,
})
export class ManagerAgentsComponent implements OnInit {
  readonly managerId = input.required<string>();
  readonly close = output<void>();

  private readonly village = inject(VillageService);

  readonly tab = signal<'agents' | 'skills'>('agents');

  readonly installed = signal<AgentTemplate[]>([]);
  readonly available = signal<AgentTemplate[]>([]);
  readonly skillsInstalled = signal<SkillTemplate[]>([]);
  readonly skillsAvailable = signal<SkillTemplate[]>([]);

  readonly dirty = signal(false);
  readonly reloading = signal(false);
  readonly msg = signal('');

  /** Only what is not already there: adding twice is not a thing. */
  readonly addable = computed(() => {
    const have = new Set(this.installed().map((a) => a.name));
    return this.available().filter((a) => !have.has(a.name));
  });

  readonly addableSkills = computed(() => {
    const have = new Set(this.skillsInstalled().map((s) => s.name));
    return this.skillsAvailable().filter((s) => !have.has(s.name));
  });

  ngOnInit(): void {
    void this.load();
  }

  private async load(): Promise<void> {
    const [agents, skills] = await Promise.all([
      this.village.send<ManagerAgentsReply>({
        type: 'manager:agents',
        managerId: this.managerId(),
      }),
      this.village.send<ManagerSkillsReply>({
        type: 'manager:skills',
        managerId: this.managerId(),
      }),
    ]);
    if (!agents.ok || !skills.ok) {
      this.msg.set(agents.error ?? skills.error ?? 'lecture impossible');
      return;
    }
    this.installed.set(agents.installed ?? []);
    this.available.set(agents.available ?? []);
    this.skillsInstalled.set(skills.installed ?? []);
    this.skillsAvailable.set(skills.available ?? []);
  }

  add(name: string): Promise<void> {
    return this.change({ type: 'manager:agentAdd', managerId: this.managerId(), name });
  }

  remove(name: string): Promise<void> {
    return this.change({ type: 'manager:agentRemove', managerId: this.managerId(), name });
  }

  addSkill(name: string): Promise<void> {
    return this.change({ type: 'manager:skillAdd', managerId: this.managerId(), name });
  }

  removeSkill(name: string): Promise<void> {
    return this.change({ type: 'manager:skillRemove', managerId: this.managerId(), name });
  }

  /** Every mutation ends the same way: mark dirty, re-read what is on disk. */
  private async change(message: OutboundMessage): Promise<void> {
    const r = await this.village.send(message);
    if (!r.ok) {
      this.msg.set(r.error ?? 'échec');
      return;
    }
    this.dirty.set(true);
    await this.load();
  }

  async reload(): Promise<void> {
    this.reloading.set(true);
    const r = await this.village.send({ type: 'manager:reload', managerId: this.managerId() });
    this.reloading.set(false);
    if (!r.ok) {
      this.msg.set(r.error ?? 'redémarrage impossible');
      return;
    }
    this.dirty.set(false);
    this.msg.set('session relancée — la conversation reprend où elle en était');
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
}
