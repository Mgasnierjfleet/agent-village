/**
 * The diff explorer.
 *
 * What a manager changed, read the way you would read it in an editor: the
 * folder tree on the left with the touched files marked, the before and after
 * on the right. The panel it replaces printed `git diff --stat` — a line of
 * plus signs, which says how much changed and never what.
 *
 * Committed and uncommitted work are shown together, because a mission in
 * flight has usually committed nothing and "what has this agent done" is a
 * question asked mostly while it is still working.
 */
import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import type { FileDiffReply, TreeFile, TreeReply } from './protocol';
import { MAX_ROWS, buildTree, expandedForChanges, flatten, type TreeRow } from './tree';
import { VillageService } from './village.service';

/** One rendered line of a unified diff. */
interface DiffLine {
  kind: 'add' | 'del' | 'ctx' | 'hunk' | 'meta';
  text: string;
  /** Line numbers either side, blank where the line does not exist. */
  before: string;
  after: string;
}

/** Reading stops being possible well before this; rendering stops here. */
const MAX_DIFF_LINES = 3000;

const STATUS_LABEL: Record<string, string> = {
  A: 'ajouté',
  M: 'modifié',
  D: 'supprimé',
  R: 'renommé',
  C: 'copié',
  U: 'nouveau',
};

@Component({
  selector: 'app-diff-modal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'diff-modal',
    '(keydown.escape)': 'close.emit()',
    tabindex: '0',
  },
  template: `
    <header class="dm-head">
      <span class="dm-title">Modifications</span>
      <span class="dm-branch">{{ branch() }}</span>
      <span class="dm-sum">{{ summary() }}</span>
      <!-- The review is done: on to the commit, then the pull request. -->
      <button
        class="dm-finish"
        type="button"
        title="Proposer le commit puis la PR"
        [disabled]="loading() || !!error()"
        (click)="finish.emit()"
      >
        ✓ J’ai fini, ça me convient
      </button>
      <button class="dm-close" type="button" title="fermer" (click)="close.emit()">×</button>
    </header>

    <div class="dm-body">
      <nav class="dm-tree">
        @if (loading()) {
          <p class="dm-note">lecture…</p>
        } @else if (error()) {
          <p class="dm-note dm-err">{{ error() }}</p>
        } @else {
          @if (!changedCount()) {
            <p class="dm-note">aucun fichier modifié — l’arborescence est là pour se repérer.</p>
          }
          @for (row of rows(); track row.key) {
            <button
              type="button"
              class="dm-row"
              [class.is-dir]="row.node.isDir"
              [class.touched]="row.node.touched"
              [class.on]="selected() === row.node.path"
              [style.padding-left.px]="6 + row.depth * 13"
              [title]="row.node.path"
              (click)="onRow(row)"
            >
              @if (row.node.isDir) {
                <span class="dm-caret">{{ row.expanded ? '▾' : '▸' }}</span>
              } @else {
                <span class="dm-badge" [attr.data-s]="row.node.status ?? ''">{{
                  row.node.status ?? ''
                }}</span>
              }
              <span class="dm-name">{{ row.node.name }}</span>
              @if (!row.node.isDir && row.node.insertions != null) {
                <span class="dm-plus">+{{ row.node.insertions }}</span>
                <span class="dm-minus">−{{ row.node.deletions }}</span>
              }
            </button>
          }
          @if (rowsCapped()) {
            <p class="dm-note">
              affichage limité à {{ rows().length }} lignes — replie des dossiers pour voir le
              reste.
            </p>
          }
          @if (truncated()) {
            <p class="dm-note">arborescence tronquée — {{ total() }} fichiers au total.</p>
          }
        }
      </nav>

      <section class="dm-diff">
        @if (!selected()) {
          <p class="dm-note">Choisis un fichier à gauche.</p>
        } @else if (diffLoading()) {
          <p class="dm-note">lecture du fichier…</p>
        } @else if (diffError()) {
          <p class="dm-note dm-err">{{ diffError() }}</p>
        } @else if (tooLarge()) {
          <p class="dm-note">fichier trop volumineux pour être affiché ici.</p>
        } @else {
          <div class="dm-path">{{ selected() }} — {{ statusLabel() }}</div>
          <div class="dm-lines">
            @for (l of lines(); track $index) {
              <div class="dm-line" [attr.data-k]="l.kind">
                <span class="dm-ln">{{ l.before }}</span>
                <span class="dm-ln">{{ l.after }}</span>
                <span class="dm-txt">{{ l.text }}</span>
              </div>
            }
          </div>
          @if (linesCapped()) {
            <p class="dm-note">diff tronqué aux {{ maxLines }} premières lignes.</p>
          }
        }
      </section>
    </div>
  `,
})
export class DiffModalComponent implements OnInit {
  readonly managerId = input.required<string>();
  readonly close = output<void>();
  /** The user approved what they read: the delivery takes over. */
  readonly finish = output<void>();

  private readonly village = inject(VillageService);

  readonly loading = signal(true);
  readonly error = signal('');
  readonly branch = signal('');
  readonly files = signal<TreeFile[]>([]);
  readonly truncated = signal(false);
  readonly total = signal(0);

  /** Which directories are open. Ancestors of a change start open. */
  readonly expanded = signal<Set<string>>(new Set());

  readonly selected = signal('');
  readonly diffLoading = signal(false);
  readonly diffError = signal('');
  readonly tooLarge = signal(false);
  readonly lines = signal<DiffLine[]>([]);
  readonly linesCapped = signal(false);

  readonly maxLines = MAX_DIFF_LINES;

  readonly changed = computed(() => this.files().filter((f) => f.status));
  readonly changedCount = computed(() => this.changed().length);

  readonly summary = computed(() => {
    const f = this.changed();
    if (!f.length) return 'aucune modification';
    const add = f.reduce((n, x) => n + (x.insertions ?? 0), 0);
    const del = f.reduce((n, x) => n + (x.deletions ?? 0), 0);
    return `${f.length} fichier${f.length > 1 ? 's' : ''} modifié${f.length > 1 ? 's' : ''} · +${add} −${del}`;
  });

  readonly tree = computed(() => buildTree(this.files()));
  readonly rows = computed(() => flatten(this.tree(), this.expanded()));
  readonly rowsCapped = computed(() => this.rows().length >= MAX_ROWS);

  readonly statusLabel = computed(() => {
    const f = this.files().find((x) => x.path === this.selected());
    return f?.status ? (STATUS_LABEL[f.status] ?? f.status) : 'inchangé';
  });

  /** A directory toggles; a file opens. */
  onRow(row: TreeRow): void {
    if (!row.node.isDir) {
      void this.openFile(row.node.path);
      return;
    }
    const next = new Set(this.expanded());
    if (next.has(row.node.path)) next.delete(row.node.path);
    else next.add(row.node.path);
    this.expanded.set(next);
  }

  /**
   * `ngOnInit`, not the constructor.
   *
   * A required input has no value while the component is being constructed —
   * reading it there throws NG0950, so the explorer opened and immediately
   * died with an empty panel. Inputs are set by the time init runs.
   */
  ngOnInit(): void {
    void this.load();
  }

  private async load(): Promise<void> {
    this.loading.set(true);
    const r = await this.village.send<TreeReply>({
      type: 'manager:tree',
      managerId: this.managerId(),
    });
    this.loading.set(false);
    if (!r.ok) {
      this.error.set(r.error ?? 'lecture impossible');
      return;
    }
    this.branch.set(r.branch ?? '');
    this.files.set(r.files ?? []);
    this.truncated.set(Boolean(r.truncated));
    this.total.set(r.total ?? 0);

    // Open the way to the work, and nothing else.
    this.expanded.set(expandedForChanges(this.tree()));

    // Then show the first change, so the panel is never blank on arrival.
    const first = (r.files ?? []).find((f) => f.status);
    if (first) void this.openFile(first.path);
  }

  async openFile(path: string): Promise<void> {
    this.selected.set(path);
    this.diffError.set('');
    this.tooLarge.set(false);
    this.lines.set([]);
    this.diffLoading.set(true);

    const r = await this.village.send<FileDiffReply>({
      type: 'manager:fileDiff',
      managerId: this.managerId(),
      path,
    });
    this.diffLoading.set(false);

    if (!r.ok) {
      this.diffError.set(r.error ?? 'diff indisponible');
      return;
    }
    if (r.tooLarge) {
      this.tooLarge.set(true);
      return;
    }
    /*
     * The daemon already refuses to send more than 400 kB, but 400 kB of diff
     * is still around ten thousand lines and three DOM nodes each. Reading is
     * capped where reading stops being possible anyway.
     */
    const parsed = parseUnifiedDiff(r.diff ?? '');
    this.linesCapped.set(parsed.length > MAX_DIFF_LINES);
    this.lines.set(parsed.slice(0, MAX_DIFF_LINES));
  }
}

/**
 * Turn `git diff` output into numbered lines.
 *
 * Parsed rather than rendered raw so both line numbers can be shown side by
 * side: reading a change is much easier when you can see where it lands in the
 * file, and a unified diff carries that only in its hunk headers.
 */
export function parseUnifiedDiff(text: string): DiffLine[] {
  const out: DiffLine[] = [];
  let before = 0;
  let after = 0;

  for (const raw of text.split('\n')) {
    if (raw.startsWith('diff --git') || raw.startsWith('index ')) continue;
    if (raw.startsWith('--- ') || raw.startsWith('+++ ')) continue;

    if (raw.startsWith('@@')) {
      const m = /@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
      if (m) {
        before = Number(m[1]);
        after = Number(m[2]);
      }
      out.push({ kind: 'hunk', text: raw, before: '', after: '' });
      continue;
    }
    if (raw.startsWith('@@ nouveau fichier @@')) {
      out.push({ kind: 'hunk', text: raw, before: '', after: '' });
      continue;
    }

    if (raw.startsWith('+')) {
      out.push({ kind: 'add', text: raw.slice(1), before: '', after: String(after++) });
    } else if (raw.startsWith('-')) {
      out.push({ kind: 'del', text: raw.slice(1), before: String(before++), after: '' });
    } else if (raw.startsWith('\\')) {
      out.push({ kind: 'meta', text: raw, before: '', after: '' });
    } else {
      out.push({
        kind: 'ctx',
        text: raw.startsWith(' ') ? raw.slice(1) : raw,
        before: String(before++),
        after: String(after++),
      });
    }
  }
  return out;
}
