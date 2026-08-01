/**
 * The subagents a manager has, changed while it is already working.
 *
 * Claude Code reads `.claude/agents` when a session starts and never watches
 * it afterwards. Writing the file therefore changes nothing until the session
 * restarts — so this panel refuses to pretend otherwise: every change raises a
 * banner with the button that actually applies it. A control that silently
 * does nothing is worse than no control.
 */
import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, output, signal } from '@angular/core';
import type { AgentTemplate, Reply } from './protocol';
import { VillageService } from './village.service';

interface ManagerAgentsReply extends Reply {
  installed?: AgentTemplate[];
  available?: AgentTemplate[];
}

@Component({
  selector: 'app-manager-agents',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'mag-panel' },
  template: `
    <header>
      <span class="mag-title">Sous-agents de ce manager</span>
      <button class="mag-close" type="button" (click)="close.emit()">×</button>
    </header>

    @if (dirty()) {
      <div class="mag-warn">
        <span>
          Claude Code lit ses sous-agents au démarrage. La session doit être relancée pour
          prendre en compte le changement.
        </span>
        <button type="button" [disabled]="reloading()" (click)="reload()">
          {{ reloading() ? 'redémarrage…' : 'Relancer la session' }}
        </button>
      </div>
    }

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

    @if (msg()) { <p class="mag-msg">{{ msg() }}</p> }
  `,
})
export class ManagerAgentsComponent implements OnInit {
  readonly managerId = input.required<string>();
  readonly close = output<void>();

  private readonly village = inject(VillageService);

  readonly installed = signal<AgentTemplate[]>([]);
  readonly available = signal<AgentTemplate[]>([]);
  readonly dirty = signal(false);
  readonly reloading = signal(false);
  readonly msg = signal('');

  /** Only what is not already there: adding twice is not a thing. */
  readonly addable = computed(() => {
    const have = new Set(this.installed().map((a) => a.name));
    return this.available().filter((a) => !have.has(a.name));
  });

  ngOnInit(): void {
    void this.load();
  }

  private async load(): Promise<void> {
    const r = await this.village.send<ManagerAgentsReply>({
      type: 'manager:agents',
      managerId: this.managerId(),
    });
    if (!r.ok) {
      this.msg.set(r.error ?? 'lecture impossible');
      return;
    }
    this.installed.set(r.installed ?? []);
    this.available.set(r.available ?? []);
  }

  async add(name: string): Promise<void> {
    const r = await this.village.send({ type: 'manager:agentAdd', managerId: this.managerId(), name });
    if (!r.ok) {
      this.msg.set(r.error ?? 'échec');
      return;
    }
    this.dirty.set(true);
    await this.load();
  }

  async remove(name: string): Promise<void> {
    const r = await this.village.send({
      type: 'manager:agentRemove',
      managerId: this.managerId(),
      name,
    });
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
