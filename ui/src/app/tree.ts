/**
 * The project tree, with the manager's work marked all the way up.
 *
 * A changed file is buried six directories deep, so marking the file alone
 * hides it: you would have to open every folder to find out where the work
 * happened. Every ancestor of a change is therefore marked too, which turns
 * the tree into a map — the green path leads straight to what was touched.
 *
 * Kept apart from the component because it is the only part with real logic,
 * and the part worth testing on its own.
 */
import type { ChangeStatus, TreeFile } from './protocol';

export interface TreeNode {
  path: string;
  name: string;
  isDir: boolean;
  /** A changed file, or a directory on the path to one. */
  touched: boolean;
  status?: ChangeStatus;
  insertions?: number | null;
  deletions?: number | null;
  children: TreeNode[];
}

export interface TreeRow {
  key: string;
  node: TreeNode;
  depth: number;
  expanded: boolean;
}

/** Build the nested tree and propagate `touched` up to the root. */
export function buildTree(files: TreeFile[]): TreeNode {
  const root: TreeNode = { path: '', name: '', isDir: true, touched: false, children: [] };

  for (const file of files) {
    const parts = file.path.split('/').filter(Boolean);
    let node = root;

    for (let i = 0; i < parts.length; i++) {
      const isLeaf = i === parts.length - 1;
      const path = parts.slice(0, i + 1).join('/');
      let next = node.children.find((c) => c.name === parts[i] && c.isDir !== isLeaf);

      if (!next) {
        next = {
          path,
          name: parts[i],
          isDir: !isLeaf,
          touched: false,
          children: [],
        };
        node.children.push(next);
      }
      if (isLeaf && file.status) {
        next.status = file.status;
        next.insertions = file.insertions;
        next.deletions = file.deletions;
      }
      node = next;
    }
  }

  markTouched(root);
  sortTree(root);
  return root;
}

/** A directory is touched when anything beneath it is. */
function markTouched(node: TreeNode): boolean {
  if (!node.isDir) {
    node.touched = Boolean(node.status);
    return node.touched;
  }
  let any = false;
  for (const child of node.children) if (markTouched(child)) any = true;
  node.touched = any;
  return any;
}

/** Folders first, then files, each alphabetically — as an editor shows them. */
function sortTree(node: TreeNode): void {
  node.children.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  for (const child of node.children) if (child.isDir) sortTree(child);
}

/**
 * Which directories to open on arrival: every ancestor of a change, and
 * nothing else. The work is visible immediately, the rest of the project stays
 * folded away.
 */
export function expandedForChanges(root: TreeNode): Set<string> {
  const open = new Set<string>();
  const walk = (node: TreeNode) => {
    for (const child of node.children) {
      if (child.isDir && child.touched) {
        open.add(child.path);
        walk(child);
      }
    }
  };
  walk(root);
  return open;
}

/** Flatten the visible part of the tree into rows for rendering. */
export function flatten(root: TreeNode, expanded: Set<string>): TreeRow[] {
  const rows: TreeRow[] = [];
  const walk = (node: TreeNode, depth: number) => {
    for (const child of node.children) {
      const isOpen = child.isDir && expanded.has(child.path);
      rows.push({ key: child.path, node: child, depth, expanded: isOpen });
      if (isOpen) walk(child, depth + 1);
    }
  };
  walk(root, 0);
  return rows;
}
