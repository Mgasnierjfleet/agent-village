/**
 * Hiring — turning a sentence into a working character.
 *
 * The measured cost of a fresh workspace is 596ms for the worktree and 37.3s
 * for `pnpm install`, against a 15s criterion in the PRD. That install cost is
 * not download — the store was warm and the run was offline — it is NTFS
 * directory-entry creation, so no cache or network improvement touches it.
 *
 * The answer is a pool: one workspace prepared in advance per society, kept
 * affordable by pnpm's hardlink sharing (nlink 3-4, confirmed at L0). Hiring
 * claims the warm one instantly and starts preparing the next. The 37 seconds
 * still happen; they happen while nobody is waiting.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createWorktree, removeWorktree, branchNameFor } from '../git/worktree.mjs';
import { worktreesRoot as worktreesRootOf } from '../git/roots.mjs';
import { git } from '../git/repo.mjs';
import { newSessionId, buildArgs, resolveClaudeBin, sanitizedEnv } from '../claude/session.mjs';
import { installInto } from './agents.mjs';
import { installInto as installSkills } from './skills.mjs';

const newId = () => crypto.randomBytes(6).toString('hex');

/** Which install command, if any, this repository needs. */
export function detectInstall(dir) {
	const has = (f) => fs.existsSync(path.join(dir, f));
	if (!has('package.json')) return null;
	if (has('pnpm-lock.yaml')) return ['pnpm', ['install', '--prefer-offline', '--frozen-lockfile']];
	if (has('yarn.lock')) return ['yarn', ['install', '--prefer-offline']];
	if (has('package-lock.json')) return ['npm', ['ci', '--prefer-offline', '--no-audit', '--no-fund']];
	return null;
}

function runInstall(dir, log) {
	const spec = detectInstall(dir);
	if (!spec) return Promise.resolve({ ok: true, skipped: true });
	const [cmd, args] = spec;
	log?.(`installation des dépendances (${cmd})…`);

	// pnpm/npm/yarn are .cmd shims on Windows, which execFile cannot launch
	// directly. `shell: true` would work but concatenates the arguments
	// unescaped — Node deprecates it for that reason, and it is precisely the
	// pattern refused everywhere else in this codebase. Going through
	// `cmd.exe /c` keeps the arguments as a vector.
	const [bin, argv] =
		process.platform === 'win32' ? ['cmd.exe', ['/c', cmd, ...args]] : [cmd, args];

	return new Promise((resolve) => {
		import('node:child_process').then(({ execFile }) => {
			execFile(
				bin,
				argv,
				{ cwd: dir, timeout: 15 * 60_000, windowsHide: true },
				(err) => resolve({ ok: !err, error: err ? String(err.message).slice(0, 200) : null }),
			);
		});
	});
}

/**
 * The warm-workspace pool.
 *
 * Spares are anonymous: a workspace is created on a throwaway branch and only
 * gets its real branch name when a mission claims it. That is what makes the
 * claim instant — renaming a branch costs nothing, installing does not.
 */
export function createPool({ root, log = () => {}, size = 1 } = {}) {
	/** societyId → [{worktreePath, branch, base}] */
	const spares = new Map();
	/** societyId → true while a spare is being prepared */
	const preparing = new Map();

	async function prepareOne(society) {
		if (preparing.get(society.id)) return;
		const have = spares.get(society.id) ?? [];
		if (have.length >= size) return;
		preparing.set(society.id, true);
		try {
			const created = await createWorktree({
				repoPath: society.repoPath,
				societyId: society.id,
				managerId: `spare${newId().slice(0, 3)}`,
				mission: 'spare workspace',
				base: society.defaultBranch,
				root,
			});
			if (!created.ok) {
				log(`pool ${society.name} : ${created.error}`);
				return;
			}
			await runInstall(created.worktreePath, log);
			const list = spares.get(society.id) ?? [];
			list.push({ ...created, base: society.defaultBranch });
			spares.set(society.id, list);
			log(`pool ${society.name} : 1 workspace prêt`);
		} finally {
			preparing.delete(society.id);
		}
	}

	return {
		/**
		 * Adopt spares left on disk by a previous run.
		 *
		 * The pool lives in memory only, so without this every daemon restart
		 * ignored the workspaces already prepared and built another one — a full
		 * node_modules install each time, accumulating silently. Three spares for
		 * a pool of one were observed after a handful of restarts.
		 *
		 * A directory is a free spare when no manager in the store claims it.
		 * Anything beyond `size` is handed to the reaper rather than kept.
		 */
		async adopt(societies, { managers = [], onSurplus } = {}) {
			const claimed = new Set(
				managers.map((m) => path.resolve(m.worktreePath ?? '')).filter(Boolean),
			);
			for (const society of societies) {
				const dir = path.join(worktreesRootOf(root), String(society.id).slice(0, 8));
				let entries;
				try {
					entries = fs.readdirSync(dir);
				} catch {
					continue;
				}
				const free = [];
				for (const name of entries) {
					if (!name.startsWith('spare')) continue;
					const full = path.resolve(path.join(dir, name));
					if (claimed.has(full)) continue;
					const head = await git(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: full });
					if (!head.ok) continue;
					free.push({ worktreePath: full, branch: head.stdout, base: society.defaultBranch });
				}
				const keep = free.slice(0, size);
				if (keep.length) {
					spares.set(society.id, keep);
					log(`pool ${society.name} : ${keep.length} workspace(s) récupéré(s)`);
				}
				for (const surplus of free.slice(size)) {
					log(`pool ${society.name} : workspace en trop, mis au rebut`);
					await onSurplus?.(society, surplus);
				}
			}
		},

		/** Keep every society stocked, in the background. */
		replenish(societies) {
			for (const s of societies) void prepareOne(s).catch(() => {});
		},
		claim(societyId) {
			const list = spares.get(societyId) ?? [];
			return list.shift() ?? null;
		},
		count: (societyId) => (spares.get(societyId) ?? []).length,
		isPreparing: (societyId) => Boolean(preparing.get(societyId)),
		all() {
			return [...spares.entries()].map(([id, list]) => ({ societyId: id, ready: list.length }));
		},
	};
}

/**
 * Hire a manager.
 *
 * Returns as soon as the character can appear. When the pool is empty the
 * manager is born `preparing` and the workspace is built behind it, so the
 * village never shows a frozen screen — the character is simply settling in.
 */
export async function hire({
	db,
	pool,
	ptys,
	society,
	mission,
	agents = [],
	skills = [],
	root,
	log = () => {},
}) {
	const text = String(mission ?? '').trim();
	if (!text) return { ok: false, error: 'écris une mission' };
	if (!society) return { ok: false, error: 'société inconnue' };

	const managerId = newId();
	const sessionId = newSessionId();
	const warm = pool?.claim(society.id) ?? null;

	const finish = async (worktreePath, branch) => {
		/*
		 * Templates are copied in before the session starts, never after: Claude
		 * Code reads `.claude/agents` and `.claude/skills` when it boots, so
		 * anything landing a second late is something the manager will never see.
		 */
		if (agents.length) {
			const r = installInto(worktreePath, agents);
			if (r.ok && r.installed.length) {
				log(`sous-agents installés : ${r.installed.join(', ')}`);
			}
		}
		if (skills.length) {
			const r = installSkills(worktreePath, skills);
			if (r.ok && r.installed.length) {
				log(`skills installés : ${r.installed.join(', ')}`);
			}
		}

		const { env } = sanitizedEnv();
		const spawned = ptys.spawn(managerId, {
			bin: resolveClaudeBin(),
			args: buildArgs({ sessionId, mission: text, label: text.slice(0, 40) }),
			cwd: worktreePath,
			env,
			// The daemon created this workspace, from a repository the user added,
			// for a mission the user wrote. Clearing the folder-trust prompt
			// asserts nothing the user has not already asserted.
			autoTrust: true,
		});
		if (!spawned.ok) {
			db.updateManager(managerId, { state: 'crashed' });
			return { ok: false, error: spawned.error };
		}
		db.updateManager(managerId, { state: 'thinking', pid: spawned.pid });
		log(`embauché : ${text.slice(0, 40)} → ${branch}`);
		return { ok: true };
	};

	if (warm) {
		// Claim: rename the spare's throwaway branch to the mission's own.
		const branch = branchNameFor(text);
		await git(['branch', '-m', warm.branch, branch], { cwd: warm.worktreePath });
		db.addManager({
			id: managerId,
			societyId: society.id,
			mission: text,
			sessionId,
			worktreePath: warm.worktreePath,
			branch,
			state: 'preparing',
		});
		const r = await finish(warm.worktreePath, branch);
		void Promise.resolve(pool?.replenish([society])).catch(() => {});
		return r.ok
			? { ok: true, managerId, sessionId, branch, worktreePath: warm.worktreePath, warm: true }
			: r;
	}

	// Cold path: the character appears immediately, in `preparing`.
	const created = await createWorktree({
		repoPath: society.repoPath,
		societyId: society.id,
		managerId,
		mission: text,
		base: society.defaultBranch,
		root,
	});
	if (!created.ok) return { ok: false, error: created.error };

	db.addManager({
		id: managerId,
		societyId: society.id,
		mission: text,
		sessionId,
		worktreePath: created.worktreePath,
		branch: created.branch,
		state: 'preparing',
	});

	// Install then spawn, without blocking the caller: the manager is already
	// visible and the UI shows it settling in.
	void (async () => {
		await runInstall(created.worktreePath, log);
		await finish(created.worktreePath, created.branch);
		void Promise.resolve(pool?.replenish([society])).catch(() => {});
	})().catch((e) => {
		log(`embauche échouée : ${e?.message ?? e}`);
		db.updateManager(managerId, { state: 'crashed' });
	});

	return {
		ok: true,
		managerId,
		sessionId,
		branch: created.branch,
		worktreePath: created.worktreePath,
		warm: false,
		preparing: true,
	};
}

/**
 * Wake an orphan.
 *
 * A daemon restart kills every PTY, but the worktree, the branch and the
 * transcript all survive. `--resume` on the imposed session id picks the
 * conversation back up exactly where it stopped, which is what makes restarting
 * the daemon a non-destructive act rather than a loss of work.
 */
export async function wakeManager({ db, ptys, managerId }) {
	const m = db.managers().find((x) => x.id === managerId);
	if (!m) return { ok: false, error: 'manager inconnu' };
	if (ptys.has(managerId)) return { ok: false, error: 'cette session tourne déjà' };
	if (!fs.existsSync(m.worktreePath)) {
		return { ok: false, error: 'workspace disparu — impossible de reprendre' };
	}

	const { env } = sanitizedEnv();
	const spawned = ptys.spawn(managerId, {
		bin: resolveClaudeBin(),
		args: ['--resume', m.sessionId, '--permission-mode', 'manual'],
		cwd: m.worktreePath,
		env,
		autoTrust: true,
	});
	if (!spawned.ok) return { ok: false, error: spawned.error };

	db.updateManager(managerId, { state: 'thinking', pid: spawned.pid, endedAt: null });
	return { ok: true, managerId, sessionId: m.sessionId };
}

/** Stop a manager's session. The workspace and branch are left untouched. */
export function stopManager({ db, ptys, managerId }) {
	const m = db.managers().find((x) => x.id === managerId);
	if (!m) return { ok: false, error: 'manager inconnu' };
	ptys.kill(managerId);
	db.updateManager(managerId, { state: 'idle', pid: null, endedAt: Date.now() });
	return { ok: true, managerId, worktreePath: m.worktreePath, branch: m.branch };
}

/** Remove a manager, and its workspace, with the M5 guards. */
export async function dismissManager({ db, ptys, reaper, managerId, force = false, root }) {
	const m = db.managers().find((x) => x.id === managerId);
	if (!m) return { ok: false, error: 'manager inconnu' };
	const society = db.societies().find((s) => s.id === m.societyId);
	if (!society) return { ok: false, error: 'société inconnue' };

	ptys.kill(managerId);
	const removed = await removeWorktree({
		repoPath: society.repoPath,
		worktreePath: m.worktreePath,
		branch: m.branch,
		base: society.defaultBranch,
		force,
		root,
	});
	if (!removed.ok) return removed; // needsConfirm bubbles up untouched

	db.removeManager(managerId);
	if (removed.queuedForDeletion) reaper?.enqueue(removed.queuedForDeletion);
	return { ok: true, managerId, branch: m.branch };
}
