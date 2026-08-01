/**
 * World projection — Village → Societies → Managers → Subagents.
 *
 * Not a persisted object: recomputed from disk on every tick. Societies and
 * managers come from the store; subagents and all live state come from the
 * transcripts, which are the source of truth (RFC §3.2).
 *
 * Sessions started outside the app appear too, grouped by their project
 * folder, in a read-only society. They cannot be driven — the daemon owns no
 * terminal for them — but showing them costs nothing and the village would
 * look broken without them.
 */
import path from 'node:path';
import { listSessions, readAgent, readSubagentMeta } from '../claude/transcripts.mjs';
import { isInside } from '../daemon/security.mjs';
import { worktreesRoot } from '../git/roots.mjs';
import fs from 'node:fs';

/**
 * Which society owns a workspace, read from the path itself.
 *
 * `createWorktree` lays them out as `<root>/<societyId 8>/<managerId 8>` — the
 * short root being a MAX_PATH constraint, not an aesthetic one — so the first
 * segment identifies the society without consulting the store.
 */
export function societyOfWorkspace(cwd, root, societies) {
	const rel = path.relative(root, cwd);
	const segment = rel.split(path.sep)[0];
	if (!segment || segment === '..') return null;
	return societies.find((s) => s.id.slice(0, 8) === segment) ?? null;
}

/** Decode the project folder name back into something readable. */
export function prettyProjectName(slug, cwd) {
	if (cwd) return path.basename(cwd);
	const parts = String(slug).split('-').filter(Boolean);
	return parts[parts.length - 1] || slug;
}

/** Deterministic colour for anything without one of its own. */
export function colorFor(key) {
	const palette = ['blue', 'green', 'orange', 'purple', 'pink', 'cyan', 'red', 'yellow'];
	let h = 0;
	for (let i = 0; i < String(key).length; i++) h = (h * 31 + String(key).charCodeAt(i)) >>> 0;
	return palette[h % palette.length];
}

function readSubagents(dir, now) {
	if (!dir) return [];
	let names;
	try {
		names = fs.readdirSync(dir);
	} catch {
		return [];
	}
	const out = [];
	for (const f of names) {
		if (!f.endsWith('.jsonl')) continue;
		const jsonl = path.join(dir, f);
		const state = readAgent(jsonl, { isSubagent: true, now });
		if (!state) continue;
		const meta = readSubagentMeta(jsonl.replace(/\.jsonl$/, '.meta.json')) ?? {};
		out.push({
			id: state.agentId,
			name: meta.name ?? state.agentId,
			description: meta.description ?? '',
			agentType: meta.agentType ?? 'agent',
			model: meta.model ?? state.model ?? 'unknown',
			color: meta.color ?? colorFor(state.agentId),
			state: state.state,
			action: state.action,
			ageMs: state.ageMs,
			blocker: state.blocker,
		});
	}
	return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Build the whole village.
 *
 * `ptyBlocks` maps sessionId → blocker label coming from the terminal stream,
 * which is the only place a permission prompt is observable (RFC §3.5).
 */
/** Never let resolving the workspace root break a tick; it only filters. */
function defaultWorkspacesRoot() {
	try {
		return worktreesRoot();
	} catch {
		return null;
	}
}

export function buildWorld({
	db,
	now = Date.now(),
	sinceMs,
	ptyBlocks = new Map(),
	livePtys = null,
	workspacesRoot = defaultWorkspacesRoot(),
} = {}) {
	const sessions = listSessions({ sinceMs, now });
	const managedBySession = new Map();
	const societies = [];

	if (db) {
		for (const s of db.societies()) {
			const managers = [];
			for (const m of db.managersOf(s.id)) managedBySession.set(m.sessionId, { society: s, manager: m });
			societies.push({
				id: s.id,
				name: s.name,
				repoPath: s.repoPath,
				origin: s.origin,
				defaultBranch: s.defaultBranch,
				managed: true,
				managers,
			});
		}
	}

	const byId = new Map(societies.map((s) => [s.id, s]));
	const external = new Map();

	for (const sess of sessions) {
		const blockedByPty = ptyBlocks.get(sess.sessionId) ?? false;
		const agent = readAgent(sess.file, { isSubagent: false, blockedByPty, now });
		if (!agent) continue;

		const subagents = readSubagents(sess.subagentsDir, now);
		const owned = managedBySession.get(sess.sessionId);

		// A manager the app owns, with no live terminal, is an orphan: its
		// process died with a previous daemon, but its worktree, branch and
		// transcript all survived. It can be woken with --resume, so it is a
		// distinct state from `idle` — there is something to do about it.
		const orphaned =
			owned && livePtys && owned.manager.state !== 'preparing' && !livePtys.has(owned.manager.id);

		const manager = {
			id: owned?.manager.id ?? sess.sessionId,
			sessionId: sess.sessionId,
			title: agent.title ?? null,
			mission: owned?.manager.mission ?? agent.lastPrompt ?? null,
			branch: owned?.manager.branch ?? agent.gitBranch ?? null,
			worktreePath: owned?.manager.worktreePath ?? agent.cwd ?? null,
			model: agent.model,
			state: orphaned
				? 'orphan'
				: owned?.manager.state === 'preparing'
					? 'preparing'
					: agent.state,
			action: agent.action,
			ageMs: agent.ageMs,
			blocker: agent.blocker,
			color: colorFor(sess.sessionId),
			driveable: Boolean(owned),
			subagents,
		};

		if (owned) {
			byId.get(owned.society.id)?.managers.push(manager);
			continue;
		}

		// A session the app did not start, but running inside a repository the
		// app knows, belongs to that society. Without this, adding a project you
		// already work in makes it appear twice: once managed and empty, once
		// read-only with all the real sessions in it.
		const host = societies.find(
			(s) => s.repoPath && agent.cwd && isInside(agent.cwd, s.repoPath),
		);
		if (host) {
			host.managers.push(manager);
			continue;
		}

		/*
		 * A session that ran inside the village's own workspace root is never a
		 * foreign project, whatever the store says about it now.
		 *
		 * Claude Code keeps a transcript folder per working directory, and those
		 * outlive the directory itself. So every pool spare the village ever
		 * created — `C:\av\w\<society>\spare???` — came back as its own read-only
		 * society named `spare336`, long after the workspace was deleted. Eight
		 * societies on screen, four of them ghosts of the app's own plumbing.
		 *
		 * The path carries the society id, so a workspace whose society still
		 * exists is attached to it. Anything else is a remnant of a workspace
		 * that is gone, and is dropped rather than shown.
		 */
		const inWorkspaces = workspacesRoot && agent.cwd && isInside(agent.cwd, workspacesRoot);
		if (inWorkspaces) {
			const owner = societyOfWorkspace(agent.cwd, workspacesRoot, societies);
			if (owner) owner.managers.push(manager);
			continue;
		}

		// Otherwise: bucket it under a read-only society per project folder.
		const key = sess.projectSlug;
		if (!external.has(key)) {
			external.set(key, {
				id: `ext:${key}`,
				name: prettyProjectName(key, agent.cwd),
				repoPath: agent.cwd ?? null,
				origin: null,
				defaultBranch: agent.gitBranch ?? null,
				managed: false,
				managers: [],
			});
		}
		external.get(key).managers.push(manager);
	}

	const all = [...societies, ...external.values()];
	for (const s of all) s.managers.sort((a, b) => a.ageMs - b.ageMs);

	return {
		now,
		societies: all
			.filter((s) => s.managed || s.managers.length > 0)
			.sort((a, b) => {
				if (a.managed !== b.managed) return a.managed ? -1 : 1;
				return a.name.localeCompare(b.name);
			}),
		counts: countStates(all),
	};
}

function countStates(societies) {
	const c = {
		total: 0, working: 0, blocked: 0, idle: 0,
		done: 0, thinking: 0, preparing: 0, orphan: 0,
	};
	for (const s of societies)
		for (const m of s.managers) {
			for (const a of [m, ...m.subagents]) {
				c.total++;
				if (a.state in c) c[a.state]++;
			}
		}
	return c;
}

/** Cheap change detection: the payload carries no volume, so this is fine. */
export function worldFingerprint(world) {
	return JSON.stringify(world, (k, v) => (k === 'now' || k === 'ageMs' ? undefined : v));
}
