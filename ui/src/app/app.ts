/**
 * The village.
 *
 * A window onto the daemon, nothing more: closing it stops nothing, and every
 * piece of state on screen is recomputed by the daemon from disk (RFC §3.1).
 */
import { ChangeDetectionStrategy, Component, computed, inject, signal, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NotifyService } from './notify.service';
import type { AddSocietyReply, Manager, Society } from './protocol';
import { SocietyComponent } from './society';
import { TerminalComponent } from './terminal';
import { VillageService } from './village.service';

type NoticeKind = 'ok' | 'err' | 'busy' | '';

const HISTORY_KEY = 'av-show-history';

function readStoredFlag(): boolean {
  try {
    return localStorage.getItem(HISTORY_KEY) === '1';
  } catch {
    return false;
  }
}

@Component({
  selector: 'app-root',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SocietyComponent, TerminalComponent],
  template: `
    <header id="bar">
      <h1>Agent&nbsp;Village</h1>
      <div id="counts">
        @for (p of pills(); track p.label) {
          <span class="pill" [class.alarm]="p.alarm" [hidden]="p.hidden">
            <b>{{ p.n }}</b><span>{{ p.label }}</span>
          </span>
        }
      </div>
      @if (hiddenSessions() > 0) {
        <button
          id="history-toggle"
          type="button"
          [class.on]="showHistory()"
          [title]="
            showHistory()
              ? 'masquer les sessions lancées hors de l’app'
              : 'sessions Claude Code lancées hors de l’app, ces 7 derniers jours'
          "
          (click)="toggleHistory()"
        >
          Historique ({{ hiddenSessions() }})
        </button>
      }
      @if (notify.canAsk()) {
        <button id="notify" type="button" (click)="notify.ask()">Activer les notifications</button>
      }
      <button id="add-toggle" type="button" [disabled]="broken()" (click)="toggleAdd()">
        + Société
      </button>
      <span id="link" title="état du flux" [class]="linkClass()">{{ linkLabel() }}</span>
    </header>

    @if (adding() || notice()) {
      <form id="add-form" (submit)="addSociety($event)">
        <input
          id="add-input"
          type="text"
          autocomplete="off"
          spellcheck="false"
          placeholder="C:\\chemin\\vers\\un\\depot   ou   https://github.com/owner/repo.git"
          [disabled]="addBusy()"
        />
        <button type="submit" [disabled]="addBusy()">Ajouter</button>
        <span id="add-msg" [class]="noticeKind()">{{ notice() }}</span>
      </form>
    }

    <main id="village">
      @if (link() === 'no-daemon') {
        <div class="authwall">
          <h2>Le daemon ne tourne pas</h2>
          <p>La page est bien servie, mais personne ne répond derrière l’API.</p>
          <p>Dans un autre terminal :</p>
          <pre>npm start</pre>
          <p class="dim">
            Le daemon détient tout l’état : sans lui la page ne peut rien afficher ni piloter.
          </p>
        </div>
      } @else if (link() === 'no-proxy') {
        <div class="authwall">
          <h2>Le serveur de développement n’a pas de proxy</h2>
          <p>
            Aucune route <code>/api</code> ne répond ici. <code>ng serve</code> ne lit
            <code>angular.json</code> qu’au démarrage, donc il faut le relancer pour qu’il prenne
            <code>proxy.conf.json</code>.
          </p>
          <p>Le plus simple reste d’éviter le serveur de dev :</p>
          <pre>npm run build:ui
npm start</pre>
        </div>
      } @else if (refused()) {
        <div class="authwall">
          <h2>Le daemon refuse cette page</h2>
          <p>
            Il n’y a pas de jeton à fournir : le daemon n’accepte que les requêtes venant de
            <code>127.0.0.1</code> ou <code>localhost</code>, et celle-ci arrive sous un autre nom.
          </p>
          <p>Ouvre plutôt :</p>
          <pre>node server.mjs url</pre>
        </div>
      } @else if (!societies().length) {
        <!-- An empty village and a filtered one are not the same thing. -->
        @if (hiddenSessions() > 0) {
          <p class="empty">
            Aucune société ajoutée. {{ hiddenSessions() }} session{{
              hiddenSessions() > 1 ? 's' : ''
            }}
            lancée{{ hiddenSessions() > 1 ? 's' : '' }} hors de l’app — « Historique » pour
            {{ hiddenSessions() > 1 ? 'les' : 'la' }} voir, « + Société » pour commencer à
            travailler ici.
          </p>
        } @else {
          <p class="empty">Aucune session récente. Lance Claude Code quelque part.</p>
        }
      } @else {
        @for (s of societies(); track s.id) {
          <app-society
            [society]="s"
            (remove)="removeSociety(s)"
            (hire)="hireManager(s, $event)"
            (managerClick)="onManagerClick($event)"
          />
        }
      }
    </main>

    <app-terminal />
  `,
})
export class App {
  private readonly village = inject(VillageService);
  protected readonly notify = inject(NotifyService);
  private readonly terminal = viewChild.required(TerminalComponent);

  readonly adding = signal(false);
  readonly addBusy = signal(false);
  readonly notice = signal('');
  readonly noticeKind = signal<NoticeKind>('');

  /**
   * Sessions started outside the app are hidden by default.
   *
   * Claude Code writes a transcript per session, and the village reads seven
   * days of them. That was the right default when there was nothing else to
   * show — an empty village looks broken. Once you have real managers it
   * inverts: a week of finished conversations you cannot even drive buries the
   * agents that matter. Measured on the author's own machine, one project
   * alone contributed seven idle characters.
   *
   * So they go behind a button rather than away: the history is still one
   * click off, and the count says how much is behind it.
   */
  readonly showHistory = signal(readStoredFlag());

  readonly allSocieties = computed<Society[]>(() => this.village.world().societies);

  readonly societies = computed<Society[]>(() =>
    this.showHistory() ? this.allSocieties() : this.allSocieties().filter((s) => s.managed),
  );

  /** How many sessions the button would reveal — agents, not societies. */
  readonly hiddenSessions = computed(() =>
    this.allSocieties()
      .filter((s) => !s.managed)
      .reduce((n, s) => n + s.managers.length, 0),
  );
  readonly link = this.village.link;
  readonly refused = computed(() => this.village.link() === 'refused');
  /** Any state where the page cannot act, so the controls go dead. */
  readonly broken = computed(() => ['refused', 'no-proxy', 'no-daemon'].includes(this.link()));

  readonly linkLabel = computed(() => {
    switch (this.village.link()) {
      case 'online':
        return 'en ligne';
      case 'retrying':
        return 'reconnexion…';
      case 'refused':
        return 'refusé';
      case 'no-proxy':
        return 'pas de proxy';
      case 'no-daemon':
        return 'daemon éteint';
      default:
        return 'hors ligne';
    }
  });
  readonly linkClass = computed(() => (this.village.link() === 'online' ? 'on' : ''));

  readonly pills = computed(() => {
    const c = this.village.world().counts;
    return [
      { label: 'au travail', n: c.working, alarm: false },
      { label: 'bloqués', n: c.blocked, alarm: true },
      { label: 'terminés', n: c.done, alarm: false },
      { label: 'inactifs', n: c.idle, alarm: false },
      { label: 'total', n: c.total, alarm: false },
    ].map((p) => ({
      ...p,
      alarm: p.alarm && p.n > 0,
      hidden: !p.n && p.label !== 'total',
    }));
  });

  constructor() {
    this.village.alert$.pipe(takeUntilDestroyed()).subscribe((a) => this.notify.notify(a));

    // What piled up while no page was open: one summary, not a burst of stale
    // notifications.
    this.village.backlog$.pipe(takeUntilDestroyed()).subscribe((waiting) => {
      const who = waiting
        .slice(0, 3)
        .map((w) => w.agent)
        .join(', ');
      this.say(
        waiting.length === 1
          ? `${who} t’attend`
          : `${waiting.length} agents t’attendent — ${who}${waiting.length > 3 ? '…' : ''}`,
        'err',
      );
      this.notify.beep(waiting[0]?.blocker.kind ?? 'question');
    });

    void this.village.start();
  }

  toggleAdd(): void {
    this.adding.update((v) => !v);
    if (!this.adding()) this.say('', '');
  }

  /** Remembered per browser: it is a preference, not a mode to re-pick. */
  toggleHistory(): void {
    this.showHistory.update((v) => !v);
    try {
      localStorage.setItem(HISTORY_KEY, this.showHistory() ? '1' : '0');
    } catch {
      /* private browsing: the toggle still works for this tab */
    }
  }

  async addSociety(event: Event): Promise<void> {
    event.preventDefault();
    const form = event.target as HTMLFormElement;
    const input = form.querySelector('input');
    const target = input?.value.trim() ?? '';
    if (!target) return;

    this.addBusy.set(true);
    // A clone can take minutes; say so rather than looking frozen.
    this.say(target.includes('://') ? 'clonage en cours…' : 'lecture du dépôt…', 'busy');

    const r = await this.village.send<AddSocietyReply>({ type: 'society:add', target });
    this.addBusy.set(false);

    if (r.ok) {
      this.say(r.cloned ? `cloné : ${r.name}` : `ajouté : ${r.name}`, 'ok');
      if (input) input.value = '';
      setTimeout(() => {
        this.adding.set(false);
        this.say('', '');
      }, 1600);
    } else {
      this.say(r.error ?? 'échec', 'err');
    }
  }

  async removeSociety(s: Society): Promise<void> {
    if (!confirm('Retirer cette société du village ?\n\nLe dépôt reste sur le disque.')) return;
    const r = await this.village.send({ type: 'society:remove', id: s.id });
    if (!r.ok) this.say(r.error ?? 'échec du retrait', 'err');
  }

  async hireManager(s: Society, mission: string): Promise<void> {
    const r = await this.village.send({ type: 'manager:hire', societyId: s.id, mission });
    if (!r.ok) this.say(r.error ?? 'échec de l’embauche', 'err');
  }

  async onManagerClick(m: Manager): Promise<void> {
    /*
     * An orphan has no terminal to open: its process died with a previous
     * daemon. But its worktree, branch and transcript survived, so `--resume`
     * picks the conversation up exactly where it stopped.
     */
    if (m.state === 'orphan') {
      if (
        !confirm(
          `Réveiller « ${m.mission ?? m.title ?? m.id} » ?\n\nLa session reprend où elle s’était arrêtée.`,
        )
      )
        return;
      const r = await this.village.send({ type: 'manager:wake', managerId: m.id });
      if (!r.ok) alert(r.error ?? 'réveil impossible');
      return;
    }

    // The daemon owns no terminal for a session it did not spawn.
    if (!m.driveable) {
      this.say('session externe : lisible, mais non pilotable depuis l’app', 'err');
      setTimeout(() => this.say('', ''), 3000);
      return;
    }

    void this.terminal().open(m);
  }

  private say(text: string, kind: NoticeKind): void {
    this.notice.set(text);
    this.noticeKind.set(kind);
  }
}
