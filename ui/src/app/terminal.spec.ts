/**
 * The diff panel, clicked rather than assumed.
 *
 * The first fix to "diff ne fonctionne pas" corrected what the daemon
 * returned, and never checked that the panel rendered it. It did not. These
 * tests press the actual button.
 */
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { signal } from '@angular/core';
import { Subject } from 'rxjs';
import type { Manager, SummaryReply } from './protocol';
import { TerminalComponent } from './terminal';
import { VillageService } from './village.service';

function manager(): Manager {
  return {
    id: 'm1',
    sessionId: 'sess-1',
    title: 'mission',
    mission: 'mission',
    branch: 'village/test-abc',
    worktreePath: 'C:/av/w/soc/m1',
    model: 'opus',
    state: 'thinking',
    action: null,
    ageMs: 1,
    blocker: null,
    color: 'blue',
    driveable: true,
    subagents: [],
  };
}

describe('le panneau diff', () => {
  let fixture: ComponentFixture<TerminalComponent>;
  let send: ReturnType<typeof vi.fn>;

  beforeAll(() => {
    if (!window.matchMedia) {
      window.matchMedia = ((q: string) => ({
        matches: false,
        media: q,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      })) as unknown as typeof window.matchMedia;
    }
  });

  beforeEach(() => {
    TestBed.resetTestingModule();
    send = vi.fn().mockResolvedValue({ ok: true });
    TestBed.configureTestingModule({
      imports: [TerminalComponent],
      providers: [
        {
          provide: VillageService,
          useValue: {
            world: signal(null),
            link: signal('online'),
            pty$: new Subject(),
            alert$: new Subject(),
            backlog$: new Subject(),
            send,
          },
        },
      ],
    });
    fixture = TestBed.createComponent(TerminalComponent);
    fixture.detectChanges();
  });

  const out = () => fixture.nativeElement.querySelector('.term-diff-out') as HTMLElement;
  const diffButton = () => fixture.nativeElement.querySelector('.term-diff') as HTMLButtonElement;

  async function openPanel() {
    send.mockResolvedValueOnce({ ok: true, buffer: '', live: true });
    await fixture.componentInstance.open(manager());
    fixture.detectChanges();
  }

  it('est caché tant qu’on n’a pas cliqué', async () => {
    await openPanel();
    expect(out().hidden).toBe(true);
  });

  it('affiche le travail en cours après un clic', async () => {
    await openPanel();

    const reply: SummaryReply = {
      ok: true,
      branch: 'village/test-abc',
      commits: [],
      stat: '',
      workingStat: ' src/app.ts | 8 ++++----\n 1 file changed',
      untracked: ['nouveau.txt'],
      dirty: true,
      dirtyCount: 2,
    };
    send.mockResolvedValueOnce(reply);

    diffButton().click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(send).toHaveBeenCalledWith({ type: 'manager:summary', managerId: 'm1' });
    expect(out().hidden).toBe(false);
    const text = out().textContent ?? '';
    expect(text).toContain('village/test-abc');
    expect(text).toContain('src/app.ts');
    expect(text).toContain('nouveau.txt');
  });

  it('un second clic le referme', async () => {
    await openPanel();
    send.mockResolvedValueOnce({ ok: true, branch: 'b', commits: [], workingStat: 'x | 1 +' });

    diffButton().click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(out().hidden).toBe(false);

    diffButton().click();
    fixture.detectChanges();
    expect(out().hidden).toBe(true);
  });

  it('rapporte une erreur du daemon au lieu de rester vide', async () => {
    await openPanel();
    send.mockResolvedValueOnce({ ok: false, error: 'manager inconnu' });

    diffButton().click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(out().hidden).toBe(false);
    expect(out().textContent).toContain('manager inconnu');
  });

  it('dit explicitement quand il n’y a réellement rien', async () => {
    await openPanel();
    send.mockResolvedValueOnce({ ok: true, branch: 'b', commits: [], stat: '', workingStat: '', untracked: [] });

    diffButton().click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(out().textContent).toContain('rien de modifié');
  });
});
