/**
 * Persistence — node:sqlite, built into Node ≥ 22.5, so no dependency.
 *
 * Only societies and managers are persisted. Subagents are NOT: they are
 * derived entirely from files on disk, which are the source of truth.
 * Persisting a copy would create a second truth to reconcile (RFC §3.8).
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

// node:sqlite emits an ExperimentalWarning on every process start. Silence
// that one line only — a blanket --no-warnings would also hide the warnings
// worth reading. The filter must be installed before the module loads, hence
// the dynamic import below.
const emitWarning = process.emitWarning;
process.emitWarning = (warning, ...rest) => {
	const type = typeof rest[0] === 'string' ? rest[0] : rest[0]?.type;
	if (type === 'ExperimentalWarning' && /SQLite/i.test(String(warning))) return;
	return emitWarning.call(process, warning, ...rest);
};
const { DatabaseSync } = await import('node:sqlite');

export const HOME = path.join(os.homedir(), '.agent-village');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS societies (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  repo_path     TEXT NOT NULL UNIQUE,
  origin        TEXT,
  default_branch TEXT NOT NULL,
  created_at    INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS managers (
  id            TEXT PRIMARY KEY,
  society_id    TEXT NOT NULL REFERENCES societies(id) ON DELETE CASCADE,
  mission       TEXT NOT NULL,
  session_id    TEXT NOT NULL UNIQUE,
  worktree_path TEXT NOT NULL,
  branch        TEXT NOT NULL,
  pid           INTEGER,
  state         TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  ended_at      INTEGER
);
CREATE INDEX IF NOT EXISTS managers_by_society ON managers(society_id);

/*
 * Which subagent templates a society works with.
 *
 * A table rather than a column, so removing a society takes its selection with
 * it, and so a template name appears once per society rather than inside a
 * blob nobody can query. The name references the library only by convention:
 * templates are files on disk, and a foreign key to a directory is not a
 * thing — a selection naming a template that has since been deleted is simply
 * ignored when read.
 */
CREATE TABLE IF NOT EXISTS society_agents (
  society_id    TEXT NOT NULL REFERENCES societies(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  PRIMARY KEY (society_id, name)
);

/*
 * Which skills a society works with — same shape, same reasons.
 *
 * A separate table rather than a "kind" column on the one above: they are
 * selected in different places, they are copied from different directories,
 * and a row here naming a skill is not interchangeable with a row there naming
 * a subagent. Two tables cost nothing and cannot be confused.
 */
CREATE TABLE IF NOT EXISTS society_skills (
  society_id    TEXT NOT NULL REFERENCES societies(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  PRIMARY KEY (society_id, name)
);
`;

export function openDb(file = path.join(HOME, 'village.db')) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const db = new DatabaseSync(file);
	db.exec('PRAGMA journal_mode = WAL');
	db.exec('PRAGMA foreign_keys = ON');
	db.exec(SCHEMA);

	/**
	 * Fold the write-ahead log back into the database after every mutation.
	 *
	 * The daemon is a long-lived process that can be killed abruptly, and the
	 * data here is a handful of rows: leaving days of societies and managers
	 * living only in a .wal file buys nothing and risks everything. Cheap at
	 * this size, and it keeps an external reader from seeing an empty database.
	 */
	const flush = () => {
		try {
			db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
		} catch {
			/* a concurrent reader can block a checkpoint; the next write retries */
		}
	};

	return {
		raw: db,
		flush,

		addSociety(s) {
			db.prepare(
				`INSERT INTO societies (id, name, repo_path, origin, default_branch, created_at)
				 VALUES (?, ?, ?, ?, ?, ?)`,
			).run(s.id, s.name, s.repoPath, s.origin ?? null, s.defaultBranch, Date.now());
			flush();
			return s.id;
		},
		removeSociety(id) {
			db.prepare('DELETE FROM societies WHERE id = ?').run(id);
			flush();
		},
		societies() {
			return db
				.prepare('SELECT * FROM societies ORDER BY created_at')
				.all()
				.map(rowToSociety);
		},
		societyByPath(repoPath) {
			const r = db.prepare('SELECT * FROM societies WHERE repo_path = ?').get(repoPath);
			return r ? rowToSociety(r) : null;
		},

		/** The templates this society hires with. */
		societyAgents(societyId) {
			return db
				.prepare('SELECT name FROM society_agents WHERE society_id = ? ORDER BY name')
				.all(societyId)
				.map((r) => r.name);
		},
		/** Replaces the whole selection: the UI sends the set it wants, not a diff. */
		setSocietyAgents(societyId, names) {
			db.prepare('DELETE FROM society_agents WHERE society_id = ?').run(societyId);
			const insert = db.prepare(
				'INSERT OR IGNORE INTO society_agents (society_id, name) VALUES (?, ?)',
			);
			for (const name of names ?? []) insert.run(societyId, String(name));
			flush();
		},

		/** The skills this society hires with. */
		societySkills(societyId) {
			return db
				.prepare('SELECT name FROM society_skills WHERE society_id = ? ORDER BY name')
				.all(societyId)
				.map((r) => r.name);
		},
		setSocietySkills(societyId, names) {
			db.prepare('DELETE FROM society_skills WHERE society_id = ?').run(societyId);
			const insert = db.prepare(
				'INSERT OR IGNORE INTO society_skills (society_id, name) VALUES (?, ?)',
			);
			for (const name of names ?? []) insert.run(societyId, String(name));
			flush();
		},

		addManager(m) {
			db.prepare(
				`INSERT INTO managers
				 (id, society_id, mission, session_id, worktree_path, branch, pid, state, created_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			).run(
				m.id,
				m.societyId,
				m.mission,
				m.sessionId,
				m.worktreePath,
				m.branch,
				m.pid ?? null,
				m.state ?? 'preparing',
				Date.now(),
			);
			flush();
			return m.id;
		},
		updateManager(id, patch) {
			const cols = [];
			const vals = [];
			const map = { pid: 'pid', state: 'state', endedAt: 'ended_at' };
			for (const [k, col] of Object.entries(map)) {
				if (k in patch) {
					cols.push(`${col} = ?`);
					vals.push(patch[k]);
				}
			}
			if (!cols.length) return;
			vals.push(id);
			db.prepare(`UPDATE managers SET ${cols.join(', ')} WHERE id = ?`).run(...vals);
			flush();
		},
		removeManager(id) {
			db.prepare('DELETE FROM managers WHERE id = ?').run(id);
			flush();
		},
		managers() {
			return db.prepare('SELECT * FROM managers ORDER BY created_at').all().map(rowToManager);
		},
		managersOf(societyId) {
			return db
				.prepare('SELECT * FROM managers WHERE society_id = ? ORDER BY created_at')
				.all(societyId)
				.map(rowToManager);
		},

		close() {
			db.close();
		},
	};
}

const rowToSociety = (r) => ({
	id: r.id,
	name: r.name,
	repoPath: r.repo_path,
	origin: r.origin,
	defaultBranch: r.default_branch,
	createdAt: r.created_at,
});

const rowToManager = (r) => ({
	id: r.id,
	societyId: r.society_id,
	mission: r.mission,
	sessionId: r.session_id,
	worktreePath: r.worktree_path,
	branch: r.branch,
	pid: r.pid,
	state: r.state,
	createdAt: r.created_at,
	endedAt: r.ended_at,
});
