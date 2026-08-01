/**
 * The real terminal (RFC §3.6).
 *
 * Clicking a character opens its actual session: full history, real keyboard.
 * This is the hard requirement from the PRD — answering a question, granting a
 * permission, or typing any command must be possible without leaving the app.
 *
 * xterm.js is bundled from node_modules, never a CDN: transcripts and
 * repository contents do not leave the machine, and neither does a request
 * advertising that this daemon exists.
 *
 * xterm owns its own DOM and is driven imperatively — so it is created once in
 * `ngAfterViewInit` and torn down in `ngOnDestroy`. Angular never renders
 * inside `.term-host`.
 */
import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  OnDestroy,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import type { AttachReply, DismissReply, Manager, SummaryReply } from './protocol';
import { VillageService } from './village.service';

const THEME = {
  background: '#0d1117',
  foreground: '#d7dee8',
  cursor: '#f5a524',
  selectionBackground: '#2a3a4d',
  black: '#0d1117',
  brightBlack: '#7d8798',
};

@Component({
  selector: 'app-terminal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'term-panel',
    '[hidden]': '!current()',
  },
  template: `
    <header>
      <span class="term-title">{{ title() }}</span>
      <span class="term-live" [class.on]="live()">{{
        live() ? 'session vivante' : 'session terminée'
      }}</span>
      <button class="term-diff" type="button" title="ce que ce manager a changé" (click)="toggleDiff()">
        diff
      </button>
      <button class="term-dismiss" type="button" title="supprimer le workspace" (click)="dismiss()">
        congédier
      </button>
      <button class="term-stop" type="button" title="arrêter la session" (click)="stop()">stop</button>
      <button class="term-close" type="button" title="fermer (la session continue)" (click)="close()">
        ×
      </button>
    </header>
    <div class="term-host" #host></div>
    <pre class="term-diff-out" [hidden]="!diff()">{{ diff() }}</pre>
    <footer class="term-hint">
      La session continue quand tu fermes — ce panneau n’est qu’une fenêtre.
    </footer>
  `,
})
export class TerminalComponent implements AfterViewInit, OnDestroy {
  private readonly village = inject(VillageService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly hostRef = viewChild.required<ElementRef<HTMLDivElement>>('host');

  readonly current = signal<string | null>(null);
  readonly title = signal('');
  readonly live = signal(false);
  readonly diff = signal('');

  private term: Terminal | null = null;
  private fit: FitAddon | null = null;
  private readonly onResize = () => this.refit();

  ngAfterViewInit(): void {
    const term = new Terminal({
      fontSize: 12.5,
      fontFamily: 'Cascadia Mono, Consolas, ui-monospace, monospace',
      theme: THEME,
      cursorBlink: true,
      scrollback: 5000,
      convertEol: false,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(this.hostRef().nativeElement);
    this.term = term;
    this.fit = fit;

    // Every keystroke goes straight to the PTY. One HTTP round trip per burst
    // over loopback is not something a human can perceive.
    term.onData((data) => {
      const id = this.current();
      if (id) void this.village.send({ type: 'pty:input', managerId: id, data });
    });

    this.village.pty$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(({ managerId, chunk }) => {
      if (managerId === this.current()) this.term?.write(chunk);
    });

    window.addEventListener('resize', this.onResize);
  }

  ngOnDestroy(): void {
    window.removeEventListener('resize', this.onResize);
    this.term?.dispose();
    this.term = null;
  }

  async open(manager: Manager): Promise<void> {
    this.current.set(manager.id);
    this.title.set(manager.mission ?? manager.title ?? manager.id);
    this.diff.set('');
    this.term?.reset();

    const r = await this.village.send<AttachReply>({
      type: 'pty:attach',
      managerId: manager.id,
    });
    // Replay the ring buffer in one go, so opening an hour later still shows
    // the history rather than an empty screen.
    if (r.buffer) this.term?.write(r.buffer);
    this.live.set(Boolean(r.live));
    this.refit();
    this.term?.focus();
  }

  /** Closing detaches. It never kills: the daemon owns the session. */
  close(): void {
    this.current.set(null);
    this.diff.set('');
  }

  private refit(): void {
    if (!this.current()) return;
    try {
      this.fit?.fit();
      const id = this.current();
      if (id && this.term) {
        void this.village.send({
          type: 'pty:resize',
          managerId: id,
          cols: this.term.cols,
          rows: this.term.rows,
        });
      }
    } catch {
      /* the panel may be mid-layout */
    }
  }

  async toggleDiff(): Promise<void> {
    const id = this.current();
    if (!id) return;
    if (this.diff()) {
      this.diff.set('');
      return;
    }
    this.diff.set('lecture du diff…');
    const r = await this.village.send<SummaryReply>({ type: 'manager:summary', managerId: id });
    if (!r.ok) {
      this.diff.set(r.error ?? 'diff indisponible');
      return;
    }
    /*
     * Committed and in-progress work are reported separately, because during a
     * mission the committed half is usually empty — and saying "aucun fichier
     * modifié" about a workspace that was just edited is worse than saying
     * nothing at all.
     */
    const commits = r.commits ?? [];
    const untracked = r.untracked ?? [];
    const parts = [`branche : ${r.branch}`];

    parts.push(
      commits.length
        ? `\ncommits (${commits.length}) :\n  ${commits.join('\n  ')}\n${r.stat ?? ''}`
        : '\naucun commit pour l’instant',
    );

    if (r.workingStat || untracked.length) {
      parts.push('\nen cours, non commité :');
      if (r.workingStat) parts.push(r.workingStat);
      if (untracked.length) {
        parts.push(`  nouveaux fichiers :\n    ${untracked.slice(0, 20).join('\n    ')}`);
        if (untracked.length > 20) parts.push(`    … et ${untracked.length - 20} autres`);
      }
    } else if (!commits.length) {
      parts.push('\nrien de modifié pour l’instant');
    }

    this.diff.set(parts.join('\n'));
  }

  stop(): void {
    const id = this.current();
    if (!id) return;
    if (!confirm('Arrêter cette session ?\n\nLe workspace et la branche sont conservés.')) return;
    void this.village.send({ type: 'manager:stop', managerId: id });
  }

  /**
   * The only destructive action in this panel, so the guard is explicit and
   * the confirmation carries the count of what would be lost.
   */
  async dismiss(): Promise<void> {
    const id = this.current();
    if (!id) return;
    if (!confirm('Congédier ce manager ?\n\nSon workspace sera supprimé. La branche reste dans le dépôt.'))
      return;

    let r = await this.village.send<DismissReply>({ type: 'manager:dismiss', managerId: id });
    if (r.needsConfirm) {
      const what =
        r.reason === 'dirty'
          ? `${r.count} fichier(s) non commités`
          : `${r.count} commit(s) non fusionnés`;
      if (!confirm(`${what} seront définitivement perdus.\n\nConfirmer ?`)) return;
      r = await this.village.send<DismissReply>({
        type: 'manager:dismiss',
        managerId: id,
        force: true,
      });
    }
    if (!r.ok) {
      alert(r.error ?? 'échec');
      return;
    }
    this.close();
  }
}
