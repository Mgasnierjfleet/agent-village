/**
 * Workspaces — one git worktree per manager, so two managers on the same
 * repository cannot write to the same file (RFC §3.7).
 *
 * Two measured facts shape everything here.
 *
 * Paths must stay short. `git worktree remove` failed at L0 with "Filename
 * too long": deep node_modules paths added to a long base blow past the Win32
 * 260-character limit, and git can no longer delete the tree it just created.
 * So the mission never enters the path — it goes in the branch name, which has
 * no such limit — and the layout is `<root>/w/<society8>/<manager8>`.
 *
 * Deletion is slow and can fail. Traversing node_modules took over five
 * minutes, and both `git worktree remove` and the usual `robocopy /MIR` trick
 * failed outright. Removal is therefore queued, never synchronous, and always
 * prunes before erasing so the user's repository stays coherent even when the
 * disk does not cooperate.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { git } from './repo.mjs';
import { worktreesRoot, gcRoot } from './roots.mjs';

/**
 * Branch name from a mission.
 *
 * The mission is user text landing next to a command line, so it is reduced to
 * a conservative character set rather than escaped. git refuses names with
 * `..`, a trailing `.lock`, control characters and a few more; slugging past
 * all of them is simpler than enumerating them.
 */
export function branchNameFor(mission, { rand = () => crypto.randomBytes(3).toString('hex') } = {}) {
	const slug = String(mission ?? '')
		.normalize('NFD')
		.replace(/[̀-ͯ]/g, '') // strip accents
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.replace(/-{2,}/g, '-')
		.slice(0, 32)
		.replace(/^-+|-+$/g, '');
	return `village/${slug || 'mission'}-${rand()}`;
}

/** `<root>/w/<society8>/<manager8>` — eight characters each, no mission text. */
export function worktreePathFor(societyId, managerId, root) {
	return path.join(worktreesRoot(root), String(societyId).slice(0, 8), String(managerId).slice(0, 8));
}

export async function createWorktree({ repoPath, societyId, managerId, mission, base, root }) {
	const dest = worktreePathFor(societyId, managerId, root);
	if (fs.existsSync(dest)) return { ok: false, error: `workspace déjà présent : ${dest}` };

	const branch = branchNameFor(mission);
	const baseRef = base || 'HEAD';
	fs.mkdirSync(path.dirname(dest), { recursive: true });

	const r = await git(['worktree', 'add', '-b', branch, '--', dest, baseRef], {
		cwd: repoPath,
		timeout: 180_000,
	});
	if (!r.ok) {
		return { ok: false, error: (r.stderr || r.error || 'échec').split('\n').pop().slice(0, 200) };
	}
	return { ok: true, worktreePath: dest, branch, base: baseRef };
}

/** Uncommitted changes, tracked or not. */
export async function isDirty(worktreePath) {
	const r = await git(['status', '--porcelain'], { cwd: worktreePath });
	if (!r.ok) return { ok: false, error: r.stderr || r.error };
	const lines = r.stdout ? r.stdout.split('\n').filter(Boolean) : [];
	return { ok: true, dirty: lines.length > 0, count: lines.length, files: lines.slice(0, 20) };
}

/** Has every commit on `branch` already landed on `base`? */
export async function isMerged({ repoPath, branch, base }) {
	const r = await git(['rev-list', '--count', `${base}..${branch}`], { cwd: repoPath });
	if (!r.ok) return { ok: false, error: r.stderr || r.error };
	return { ok: true, merged: r.stdout === '0', ahead: Number(r.stdout || 0) };
}

/**
 * What the manager did.
 *
 * Three dots, not two, for the committed part: we want the manager's own work,
 * not whatever the base branch moved on to in the meantime.
 *
 * BUT COMMITTED IS NOT ALL OF IT. `base...HEAD` only sees what has been
 * committed, and a manager still working has usually committed nothing — so
 * the panel confidently reported "aucun fichier modifié" about a workspace
 * that had just been edited. Asking "what did this agent do" during the
 * mission is the normal case, not the exception, so the working tree is part
 * of the answer: `diff --stat HEAD` covers staged and unstaged alike, and
 * untracked files are listed separately because no diff will ever show them.
 */
export async function summarise({ worktreePath, base }) {
	const [stat, names, log, working, untracked] = await Promise.all([
		git(['diff', '--stat', `${base}...HEAD`], { cwd: worktreePath }),
		git(['diff', '--name-only', `${base}...HEAD`], { cwd: worktreePath }),
		git(['log', '--oneline', `${base}..HEAD`], { cwd: worktreePath }),
		git(['diff', '--stat', 'HEAD'], { cwd: worktreePath }),
		git(['ls-files', '--others', '--exclude-standard'], { cwd: worktreePath }),
	]);
	const dirty = await isDirty(worktreePath);
	return {
		ok: true,
		stat: stat.ok ? stat.stdout : '',
		files: names.ok && names.stdout ? names.stdout.split('\n').filter(Boolean) : [],
		commits: log.ok && log.stdout ? log.stdout.split('\n').filter(Boolean) : [],
		workingStat: working.ok ? working.stdout : '',
		untracked: untracked.ok && untracked.stdout ? untracked.stdout.split('\n').filter(Boolean) : [],
		dirty: dirty.ok ? dirty.dirty : false,
		dirtyCount: dirty.ok ? dirty.count : 0,
	};
}

/**
 * Remove a workspace, in the order that matters.
 *
 * 1. Prune first. This is the only step touching the user's repository; it is
 *    instant and does not depend on the disk. A later failure therefore leaves
 *    bytes to reclaim, never an incoherent repository.
 * 2. Rename to a very short root. Instant — it traverses nothing — and it
 *    shortens every inner path at once, which is what buys back MAX_PATH room.
 * 3. Erase, in the background.
 */
export async function removeWorktree({ repoPath, worktreePath, branch, base, force = false, root }) {
	if (!fs.existsSync(worktreePath)) {
		await git(['worktree', 'prune'], { cwd: repoPath });
		return { ok: true, alreadyGone: true };
	}

	if (!force) {
		const dirty = await isDirty(worktreePath);
		if (dirty.ok && dirty.dirty) {
			return {
				ok: false,
				needsConfirm: true,
				reason: 'dirty',
				count: dirty.count,
				files: dirty.files,
				error: `${dirty.count} fichier(s) non commités seraient perdus`,
			};
		}
		if (branch && base) {
			const merged = await isMerged({ repoPath, branch, base });
			if (merged.ok && !merged.merged) {
				return {
					ok: false,
					needsConfirm: true,
					reason: 'unmerged',
					count: merged.ahead,
					error: `${merged.ahead} commit(s) non fusionnés seraient perdus`,
				};
			}
		}
	}

	// 1. Deregister first.
	await git(['worktree', 'remove', '--force', '--', worktreePath], { cwd: repoPath });
	await git(['worktree', 'prune'], { cwd: repoPath });

	// 2. Move whatever survives out of the way, under a short root.
	let doomed = null;
	if (fs.existsSync(worktreePath)) {
		const gc = gcRoot(root);
		fs.mkdirSync(gc, { recursive: true });
		doomed = path.join(gc, crypto.randomBytes(4).toString('hex'));
		try {
			fs.renameSync(worktreePath, doomed);
		} catch {
			doomed = worktreePath; // rename refused (open handle): erase in place
		}
	}

	return { ok: true, queuedForDeletion: doomed, branch };
}

/**
 * Background eraser.
 *
 * Deletion must never block a click: the traversal alone can exceed five
 * minutes. Failures are expected (open handle, antivirus) and simply retried
 * on the next daemon start, since everything under the gc root is already
 * deregistered and therefore safe to remove at any time.
 */
export function createReaper({ root, log = () => {} } = {}) {
	const queue = [];
	let running = false;

	async function drain() {
		if (running) return;
		running = true;
		while (queue.length) {
			const target = queue.shift();
			try {
				await fs.promises.rm(target, { recursive: true, force: true, maxRetries: 3 });
				log(`workspace effacé : ${target}`);
			} catch (e) {
				log(`effacement différé : ${target} (${e?.code ?? e})`);
			}
		}
		running = false;
	}

	return {
		enqueue(target) {
			if (target) queue.push(target);
			void drain();
		},
		/** Sweep leftovers from a previous run. */
		sweep() {
			const gc = gcRoot(root);
			try {
				for (const f of fs.readdirSync(gc)) queue.push(path.join(gc, f));
			} catch {
				/* nothing to sweep */
			}
			void drain();
		},
		get pending() {
			return queue.length;
		},
	};
}

/** Worktrees git currently knows about, for reconciliation. */
export async function listWorktrees(repoPath) {
	const r = await git(['worktree', 'list', '--porcelain'], { cwd: repoPath });
	if (!r.ok) return [];
	const out = [];
	let cur = {};
	for (const line of r.stdout.split('\n')) {
		if (line.startsWith('worktree ')) {
			if (cur.path) out.push(cur);
			cur = { path: line.slice(9) };
		} else if (line.startsWith('branch ')) {
			cur.branch = line.slice(7).replace('refs/heads/', '');
		} else if (line === 'detached') {
			cur.detached = true;
		}
	}
	if (cur.path) out.push(cur);
	return out;
}
