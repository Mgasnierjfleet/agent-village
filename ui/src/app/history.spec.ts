/**
 * Sessions started outside the app stay out of the way.
 *
 * Claude Code writes a transcript per session and the village reads seven days
 * of them. Showing all of them was the right default when there was nothing
 * else on screen — an empty village looks broken. It inverts as soon as there
 * are real managers: on the author's own machine one project alone contributed
 * seven finished, undriveable characters, which buried everything that
 * mattered.
 *
 * So they sit behind a button. These tests pin the part that is easy to get
 * wrong: an empty village and a filtered one must not look the same, or the
 * hiding becomes the next confusing bug.
 */
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './app';
import type { Manager, Society, World } from './protocol';
import { VillageService } from './village.service';
import { signal } from '@angular/core';
import { Subject } from 'rxjs';

function manager(id: string): Manager {
  return {
    id,
    sessionId: `sess-${id}`,
    title: `mission ${id}`,
    mission: `mission ${id}`,
    branch: 'master',
    worktreePath: `C:/Projets/${id}`,
    model: 'opus',
    state: 'idle',
    action: null,
    ageMs: 1,
    blocker: null,
    color: 'blue',
    driveable: false,
    subagents: [],
  };
}

function society(id: string, managed: boolean, managers: Manager[]): Society {
  return {
    id,
    name: id,
    repoPath: `C:/Projets/${id}`,
    origin: null,
    defaultBranch: 'master',
    managed,
    managers,
  };
}

function world(societies: Society[]): World {
  return {
    now: 1,
    societies,
    counts: {
      total: 0,
      working: 0,
      blocked: 0,
      idle: 0,
      done: 0,
      thinking: 0,
      preparing: 0,
      orphan: 0,
    },
  };
}

describe('l’historique des sessions externes', () => {
  let fixture: ComponentFixture<App>;
  let worldSignal: ReturnType<typeof signal<World>>;

  /*
   * App renders the terminal panel, which builds a real xterm instance, which
   * asks for matchMedia — absent from jsdom. Stubbed rather than mocked away,
   * so these tests exercise the actual component tree the browser renders.
   */
  beforeAll(() => {
    if (!window.matchMedia) {
      window.matchMedia = ((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      })) as unknown as typeof window.matchMedia;
    }
  });

  function boot(societies: Society[]) {
    worldSignal = signal(world(societies));
    const stub = {
      world: worldSignal,
      link: signal('online' as const),
      pty$: new Subject(),
      alert$: new Subject(),
      backlog$: new Subject(),
      start: vi.fn().mockResolvedValue(undefined),
      send: vi.fn().mockResolvedValue({ ok: true }),
      stop: vi.fn(),
    };
    TestBed.configureTestingModule({
      imports: [App],
      providers: [{ provide: VillageService, useValue: stub }],
    });
    fixture = TestBed.createComponent(App);
    fixture.detectChanges();
  }

  beforeEach(() => {
    localStorage.clear();
    TestBed.resetTestingModule();
  });

  it('masque les sociétés en lecture seule par défaut', () => {
    boot([
      society('mine', true, [manager('m1')]),
      society('ext:other', false, [manager('e1'), manager('e2')]),
    ]);
    const names = [...fixture.nativeElement.querySelectorAll('app-society h2')].map((e: Element) =>
      e.textContent?.trim(),
    );
    expect(names).toEqual(['mine']);
  });

  it('compte les sessions cachées, pas les sociétés', () => {
    boot([society('ext:a', false, [manager('e1'), manager('e2')]), society('ext:b', false, [manager('e3')])]);
    const btn = fixture.nativeElement.querySelector('#history-toggle');
    expect(btn.textContent).toContain('3');
  });

  it('le bouton les révèle, puis les remasque', () => {
    boot([society('mine', true, [manager('m1')]), society('ext:other', false, [manager('e1')])]);
    const btn = fixture.nativeElement.querySelector('#history-toggle');

    btn.click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('app-society').length).toBe(2);

    btn.click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('app-society').length).toBe(1);
  });

  it('sans rien à cacher, aucun bouton', () => {
    boot([society('mine', true, [manager('m1')])]);
    expect(fixture.nativeElement.querySelector('#history-toggle')).toBeNull();
  });

  /*
   * The failure this guards against: hiding everything and then reporting "no
   * recent session", which sends the user hunting for a daemon problem that
   * does not exist.
   */
  it('un village filtré ne se lit pas comme un village vide', () => {
    boot([society('ext:other', false, [manager('e1')])]);
    const empty = fixture.nativeElement.querySelector('.empty').textContent;
    expect(empty).toContain('Historique');
    expect(empty).not.toContain('Aucune session récente');
  });

  it('le choix survit à un rechargement', () => {
    boot([society('mine', true, [manager('m1')]), society('ext:other', false, [manager('e1')])]);
    fixture.nativeElement.querySelector('#history-toggle').click();
    fixture.detectChanges();

    // A fresh page, same browser.
    TestBed.resetTestingModule();
    boot([society('mine', true, [manager('m1')]), society('ext:other', false, [manager('e1')])]);
    expect(fixture.nativeElement.querySelectorAll('app-society').length).toBe(2);
  });
});
