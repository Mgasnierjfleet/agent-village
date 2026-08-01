/**
 * The invariant, tested rather than trusted.
 *
 * The whole village depends on one property: a character's DOM must survive a
 * tick. The daemon rebuilds the world from disk once a second and pushes a
 * brand-new object every time — if Angular recreated the elements, every CSS
 * animation would restart and a working agent would stutter once a second
 * instead of moving (RFC §3.10, M3 acceptance).
 *
 * The hand-written renderer this replaces enforced that by discipline: three
 * `Map`s keyed by id and a manual `if (textContent !== next)` before every
 * write. Here it comes from `@for (… ; track id)`. That is only true if the
 * track expression is right, which is precisely what these tests check —
 * by comparing node identity, not by looking at the screen.
 */
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Manager, Society, Subagent } from './protocol';
import { SocietyComponent } from './society';

function subagent(id: string, state: Subagent['state'] = 'working'): Subagent {
  return {
    id,
    name: `sub-${id}`,
    description: '',
    agentType: 'agent',
    model: 'opus',
    color: 'blue',
    state,
    action: 'grep',
    ageMs: 10,
    blocker: null,
  };
}

function manager(
  id: string,
  subs: Subagent[] = [],
  state: Manager['state'] = 'working',
  tree: { branch?: string; worktreePath?: string } = {},
): Manager {
  return {
    id,
    sessionId: `sess-${id}`,
    title: `mission ${id}`,
    mission: `mission ${id}`,
    branch: tree.branch ?? `village/${id}`,
    worktreePath: tree.worktreePath ?? `C:/av/w/soc1/${id}`,
    model: 'opus',
    state,
    action: 'edit',
    ageMs: 20,
    blocker: null,
    color: 'green',
    driveable: true,
    subagents: subs,
  };
}

/** A fresh object graph every time, exactly as the daemon sends it. */
function society(managers: Manager[]): Society {
  return {
    id: 'soc1',
    name: 'agent-village',
    repoPath: 'C:/Projets/agent-village',
    origin: null,
    defaultBranch: 'master',
    managed: true,
    managers,
  };
}

describe('la réconciliation du village', () => {
  let fixture: ComponentFixture<SocietyComponent>;

  const svgOf = (i = 0) =>
    fixture.nativeElement.querySelectorAll('app-character svg.body')[i] as SVGElement | undefined;

  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [SocietyComponent] }).compileComponents();
    fixture = TestBed.createComponent(SocietyComponent);
  });

  it('réutilise le même noeud SVG sur trois ticks identiques', () => {
    fixture.componentRef.setInput('society', society([manager('m1', [subagent('a1')])]));
    fixture.detectChanges();

    const first = svgOf();
    expect(first).toBeTruthy();

    // Three ticks with a brand-new object graph carrying identical state —
    // which is what a daemon tick actually looks like.
    for (let i = 0; i < 3; i++) {
      fixture.componentRef.setInput('society', society([manager('m1', [subagent('a1')])]));
      fixture.detectChanges();
      expect(svgOf()).toBe(first);
    }
  });

  it('garde le noeud quand seul l’état change, pour que la classe bascule sans reconstruire', () => {
    fixture.componentRef.setInput('society', society([manager('m1', [], 'working')]));
    fixture.detectChanges();
    const before = svgOf();
    const host = fixture.nativeElement.querySelector('app-character') as HTMLElement;
    expect(host.classList.contains('is-working')).toBe(true);

    fixture.componentRef.setInput('society', society([manager('m1', [], 'blocked')]));
    fixture.detectChanges();

    expect(svgOf()).toBe(before);
    expect(host.classList.contains('is-blocked')).toBe(true);
    expect(host.classList.contains('is-working')).toBe(false);
  });

  it('conserve les sous-agents survivants quand un autre disparaît', () => {
    fixture.componentRef.setInput(
      'society',
      society([manager('m1', [subagent('a1'), subagent('a2'), subagent('a3')])]),
    );
    fixture.detectChanges();
    const kept = svgOf(2); // the manager is index 0, so a1 is 1 and a2 is 2

    // a1 finishes and goes away; a2 and a3 must not be rebuilt because of it.
    fixture.componentRef.setInput(
      'society',
      society([manager('m1', [subagent('a2'), subagent('a3')])]),
    );
    fixture.detectChanges();

    expect(svgOf(1)).toBe(kept);
  });

  it('marque la société quand un agent est bloqué, et la démarque ensuite', () => {
    const blocked = manager('m1');
    blocked.blocker = { kind: 'permission', label: 'curl *', hash: 'h1' };

    fixture.componentRef.setInput('society', society([blocked]));
    fixture.detectChanges();
    expect(fixture.nativeElement.classList.contains('has-blocked')).toBe(true);

    fixture.componentRef.setInput('society', society([manager('m1')]));
    fixture.detectChanges();
    expect(fixture.nativeElement.classList.contains('has-blocked')).toBe(false);
  });

  /*
   * The structure the village is actually about: one repository, several
   * isolated checkouts, each with its own manager and that manager's team.
   * The branch used to appear nowhere, so parallel work was indistinguishable
   * from a crowd of characters in one room.
   */
  it('regroupe par worktree, une carte par branche', () => {
    fixture.componentRef.setInput(
      'society',
      society([
        manager('m1', [subagent('a1')], 'working', { branch: 'village/auth' }),
        manager('m2', [], 'working', { branch: 'village/paiement' }),
      ]),
    );
    fixture.detectChanges();

    const cards = fixture.nativeElement.querySelectorAll('.worktree');
    expect(cards.length).toBe(2);
    const branches = [...fixture.nativeElement.querySelectorAll('.wt-branch')].map((e: Element) =>
      e.textContent?.trim(),
    );
    expect(branches).toEqual(['village/auth', 'village/paiement']);
  });

  it('rassemble sous un seul arbre principal les sessions du dépôt lui-même', () => {
    // Sessions the app did not start all report the repository's own directory.
    const repo = 'C:/Projets/agent-village';
    fixture.componentRef.setInput(
      'society',
      society([
        manager('m1', [], 'working', { worktreePath: repo, branch: 'master' }),
        manager('m2', [], 'idle', { worktreePath: repo, branch: 'master' }),
      ]),
    );
    fixture.detectChanges();

    const cards = fixture.nativeElement.querySelectorAll('.worktree');
    expect(cards.length).toBe(1);
    expect(cards[0].classList.contains('is-main')).toBe(true);
    expect(fixture.nativeElement.querySelectorAll('.team').length).toBe(2);
  });

  /*
   * Observed in real use: `feature/recurrent2` rendered twice for one
   * repository, five agents under one card and two under the other. The cwd
   * recorded in a transcript comes from whatever shell started the session, so
   * the same directory arrives as both `C:\…` and `c:\…`.
   */
  it('la casse de la lettre de lecteur ne scinde pas un worktree en deux', () => {
    fixture.componentRef.setInput(
      'society',
      society([
        manager('m1', [], 'idle', { worktreePath: 'C:\\Projets\\hsh', branch: 'feature/x' }),
        manager('m2', [], 'idle', { worktreePath: 'c:\\Projets\\hsh', branch: 'feature/x' }),
        // Separator style and a trailing slash are the same directory too.
        manager('m3', [], 'idle', { worktreePath: 'C:/Projets/hsh/', branch: 'feature/x' }),
      ]),
    );
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelectorAll('.worktree').length).toBe(1);
    expect(fixture.nativeElement.querySelectorAll('.team').length).toBe(3);
  });

  it('reconnaît l’arbre principal malgré une casse différente', () => {
    // society() declares repoPath as 'C:/Projets/agent-village'.
    fixture.componentRef.setInput(
      'society',
      society([
        manager('m1', [], 'idle', { worktreePath: 'c:\\Projets\\agent-village', branch: 'master' }),
      ]),
    );
    fixture.detectChanges();

    const card = fixture.nativeElement.querySelector('.worktree');
    expect(card.classList.contains('is-main')).toBe(true);
  });

  it('le niveau worktree ne casse pas la réutilisation des noeuds', () => {
    // The invariant has to survive the extra nesting, or the animations die
    // with it.
    const build = () =>
      society([
        manager('m1', [subagent('a1')], 'working', { branch: 'village/auth' }),
        manager('m2', [], 'working', { branch: 'village/paiement' }),
      ]);

    fixture.componentRef.setInput('society', build());
    fixture.detectChanges();
    const first = svgOf();

    for (let i = 0; i < 3; i++) {
      fixture.componentRef.setInput('society', build());
      fixture.detectChanges();
      expect(svgOf()).toBe(first);
    }
  });

  it('marque le worktree bloqué, pas seulement la société', () => {
    const blocked = manager('m1', [], 'blocked', { branch: 'village/auth' });
    blocked.blocker = { kind: 'permission', label: 'curl *', hash: 'h9' };
    fixture.componentRef.setInput(
      'society',
      society([blocked, manager('m2', [], 'working', { branch: 'village/paiement' })]),
    );
    fixture.detectChanges();

    const cards = fixture.nativeElement.querySelectorAll('.worktree');
    expect(cards[0].classList.contains('has-blocked')).toBe(true);
    expect(cards[1].classList.contains('has-blocked')).toBe(false);
  });

  it('affiche « ! » pour une permission et « ? » pour une question', () => {
    const asking = manager('m1');
    asking.blocker = { kind: 'question', label: 'quelle option ?', hash: 'h2' };
    fixture.componentRef.setInput('society', society([asking]));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.bubble-txt').textContent.trim()).toBe('?');

    const permitting = manager('m1');
    permitting.blocker = { kind: 'permission', label: 'curl *', hash: 'h3' };
    fixture.componentRef.setInput('society', society([permitting]));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.bubble-txt').textContent.trim()).toBe('!');
  });
});
