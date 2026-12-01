/**
 * World projection — Society → Worktrees → Manager → Subagents.
 *
 * Not a persisted object: recomputed from disk on every tick. Societies and
 * managers come from the store; subagents and all live state come from the
 * transcripts, which are the source of truth (RFC §3.2).
 *
 * ONLY WHAT THE APP RUNS. A society is a repository, and what it contains is
 * isolated worktrees, each with the manager doing the work in it. Sessions
 * started outside the app are not part of this projection.
 *
 * They used to be. Claude Code keeps a transcript per session for seven days,
 * so every conversation ever had in a project came back as a character — one
 * project alone contributed seven, all finished and none driveable, burying
 * the managers that were actually working. The first attempt hid them behind
 * a toggle, which only moved the clutter; the honest answer is that they were
 * never part of this model. See the RFC §3.2 amendment.
 */
import { listSessions, readAgent, readSubagentMeta } from '../claude/transcripts.mjs';
import path from 'node:path';
import fs from 'node:fs';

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
export function buildWorld({
	db,
	now = Date.now(),
	sinceMs,
	ptyBlocks = new Map(),
	livePtys = null,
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
				// The templates this society hires with, so the hire form offers a
				// short list rather than the whole library.
				agents: db.societyAgents(s.id),
				skills: db.societySkills(s.id),
				managers,
			});
		}
	}

	const byId = new Map(societies.map((s) => [s.id, s]));

	for (const sess of sessions) {
		/*
		 * Only sessions the app started. A society is a repository, and what it
		 * contains is worktrees, each with the manager working in it.
		 *
		 * Everything else used to be shown too: Claude Code keeps a transcript
		 * per session for seven days, so every conversation the user had ever had
		 * in a project came back as a character. One project alone contributed
		 * seven of them, all finished, none driveable, and they buried the
		 * managers that were actually working. Hiding them behind a toggle only
		 * moved the clutter — the honest fix is that they were never part of this
		 * model to begin with.
		 */
		const owned = managedBySession.get(sess.sessionId);
		if (!owned) continue;

		const blockedByPty = ptyBlocks.get(sess.sessionId) ?? false;
		const agent = readAgent(sess.file, { isSubagent: false, blockedByPty, now });
		if (!agent) continue;

		const subagents = readSubagents(sess.subagentsDir, now);

		// A manager the app owns, with no live terminal, is an orphan: its
		// process died with a previous daemon, but its worktree, branch and
		// transcript all survived. It can be woken with --resume, so it is a
		// distinct state from `idle` — there is something to do about it.
		const orphaned =
			owned && livePtys && owned.manager.state !== 'preparing' && !livePtys.has(owned.manager.id);

		byId.get(owned.society.id)?.managers.push({
			id: owned.manager.id,
			sessionId: sess.sessionId,
			title: agent.title ?? null,
			mission: owned.manager.mission ?? agent.lastPrompt ?? null,
			branch: owned.manager.branch,
			worktreePath: owned.manager.worktreePath,
			model: agent.model,
			state: orphaned ? 'orphan' : owned.manager.state === 'preparing' ? 'preparing' : agent.state,
			action: agent.action,
			ageMs: agent.ageMs,
			blocker: agent.blocker,
			color: colorFor(sess.sessionId),
			driveable: true,
			subagents,
		});
	}

	for (const s of societies) s.managers.sort((a, b) => a.ageMs - b.ageMs);
	// A society you added stays on screen with no managers: that is where the
	// hire button lives, and an empty one is an invitation, not a defect.
	societies.sort((a, b) => a.name.localeCompare(b.name));

	return { now, societies, counts: countStates(societies) };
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
