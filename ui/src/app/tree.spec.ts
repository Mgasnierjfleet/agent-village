/**
 * The tree, and the rule that makes it useful.
 *
 * Marking only the changed file hides it: it sits six directories down, and
 * you would have to open every folder to find where the work happened. Every
 * ancestor is marked too, so the green reads as a path from the root to the
 * change.
 */
import { describe, expect, it } from 'vitest';
import type { TreeFile } from './protocol';
import { buildTree, expandedForChanges, flatten } from './tree';

const FILES: TreeFile[] = [
  { path: 'README.md' },
  { path: 'src/app/tab1.page.html', status: 'M', insertions: 4, deletions: 4 },
  { path: 'src/app/tab2.page.html' },
  { path: 'src/lib/util.ts' },
  { path: 'docs/rfc.md' },
];

const find = (root: ReturnType<typeof buildTree>, path: string) => {
  const walk = (n: ReturnType<typeof buildTree>): ReturnType<typeof buildTree> | null => {
    if (n.path === path) return n;
    for (const c of n.children) {
      const hit = walk(c);
      if (hit) return hit;
    }
    return null;
  };
  return walk(root);
};

describe('l’arborescence du projet', () => {
  it('marque le fichier changé et TOUS ses dossiers parents', () => {
    const root = buildTree(FILES);
    expect(find(root, 'src/app/tab1.page.html')?.touched).toBe(true);
    expect(find(root, 'src/app')?.touched).toBe(true);
    expect(find(root, 'src')?.touched).toBe(true);
  });

  it('laisse intacts les dossiers qui ne contiennent rien de changé', () => {
    const root = buildTree(FILES);
    expect(find(root, 'docs')?.touched).toBe(false);
    expect(find(root, 'src/lib')?.touched).toBe(false);
    expect(find(root, 'src/app/tab2.page.html')?.touched).toBe(false);
    expect(find(root, 'README.md')?.touched).toBe(false);
  });

  it('garde le statut et les compteurs sur le fichier', () => {
    const node = find(buildTree(FILES), 'src/app/tab1.page.html');
    expect(node?.status).toBe('M');
    expect(node?.insertions).toBe(4);
    expect(node?.deletions).toBe(4);
  });

  it('range les dossiers avant les fichiers, chacun par ordre alphabétique', () => {
    const root = buildTree(FILES);
    expect(root.children.map((c) => c.name)).toEqual(['docs', 'src', 'README.md']);
  });

  it('n’ouvre que le chemin menant au changement', () => {
    const root = buildTree(FILES);
    const open = expandedForChanges(root);
    expect([...open].sort()).toEqual(['src', 'src/app']);
    expect(open.has('docs')).toBe(false);
    expect(open.has('src/lib')).toBe(false);
  });

  it('n’aplatit que ce qui est déplié', () => {
    const root = buildTree(FILES);
    const rows = flatten(root, expandedForChanges(root));
    const visible = rows.map((r) => r.node.path);

    expect(visible).toContain('src/app/tab1.page.html');
    // `docs` is visible as a folder, its contents are not.
    expect(visible).toContain('docs');
    expect(visible).not.toContain('docs/rfc.md');
    // `src/lib` likewise: shown, folded.
    expect(visible).toContain('src/lib');
    expect(visible).not.toContain('src/lib/util.ts');
  });

  it('donne la profondeur pour l’indentation', () => {
    const root = buildTree(FILES);
    const rows = flatten(root, expandedForChanges(root));
    const byPath = new Map(rows.map((r) => [r.node.path, r.depth]));
    expect(byPath.get('src')).toBe(0);
    expect(byPath.get('src/app')).toBe(1);
    expect(byPath.get('src/app/tab1.page.html')).toBe(2);
  });

  it('supporte un fichier supprimé, absent du disque mais présent dans l’arbre', () => {
    const root = buildTree([{ path: 'src/parti.ts', status: 'D', insertions: 0, deletions: 12 }]);
    expect(find(root, 'src/parti.ts')?.status).toBe('D');
    expect(find(root, 'src')?.touched).toBe(true);
  });

  /*
   * Measured, not imagined: a workspace whose .gitignore had been deleted
   * reported 20 000 changed files, unfolded 5209 directories and rendered
   * every row. The tab froze. A wide refactor produces the same shape without
   * anything being broken, so both budgets are part of the design.
   */
  it('renonce à déplier quand le changement est trop large', () => {
    const many: TreeFile[] = [];
    for (let i = 0; i < 400; i++) many.push({ path: `pkg${i}/sub/file.ts`, status: 'U' });
    const root = buildTree(many);

    const open = expandedForChanges(root, 200);
    // All or nothing: a tree unfolded halfway down an arbitrary branch is
    // more confusing than one left closed.
    expect(open.size).toBe(0);
  });

  it('déplie normalement tant qu’on reste sous le budget', () => {
    const few: TreeFile[] = [
      { path: 'a/b/x.ts', status: 'M' },
      { path: 'c/d/y.ts', status: 'M' },
    ];
    const open = expandedForChanges(buildTree(few), 200);
    expect([...open].sort()).toEqual(['a', 'a/b', 'c', 'c/d']);
  });

  it('borne le nombre de lignes rendues', () => {
    const many: TreeFile[] = [];
    for (let i = 0; i < 5000; i++) many.push({ path: `file${i}.ts` });
    const root = buildTree(many);
    const rows = flatten(root, new Set(), 1500);
    expect(rows.length).toBe(1500);
  });

  it('ne confond pas un dossier et un fichier de même nom', () => {
    const root = buildTree([{ path: 'src/app', status: 'M' }, { path: 'src/app/x.ts' }]);
    const kids = find(root, 'src')?.children ?? [];
    expect(kids.filter((c) => c.name === 'app').length).toBe(2);
    expect(kids.find((c) => c.name === 'app' && !c.isDir)?.status).toBe('M');
  });
});
