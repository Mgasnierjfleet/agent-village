/**
 * Subagent templates.
 *
 * Stored as `.claude/agents/*.md` files, byte for byte the format Claude Code
 * already reads: YAML frontmatter, then the system prompt. Assigning one to a
 * manager is therefore a file copy rather than a translation — nothing can be
 * lost in a round trip, and the user can hand-edit a template in any editor
 * and see the change here.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

/**
 * Resolved on each call rather than frozen at import.
 *
 * A module-load constant bakes in whatever `HOME` was when the first import
 * happened, which makes the module untestable — a test that redirects `HOME`
 * gets a fresh copy of this module but `hiring.mjs` keeps the cached one, so
 * templates were written to one directory and read from another. Resolving
 * lazily costs a path join and removes the whole class of problem.
 */
export function agentsDir() {
	return path.join(os.homedir(), '.agent-village', 'agents');
}

/**
 * The name becomes a filename, so it is validated rather than escaped.
 *
 * Claude Code matches agents by this name too, and it appears on a command
 * line, so the conservative set is also the correct one.
 */
export function validName(name) {
	return typeof name === 'string' && /^[a-z0-9][a-z0-9-]{0,58}[a-z0-9]$/.test(name);
}

/** Minimal frontmatter reader: enough to list, never enough to rewrite. */
export function parseTemplate(raw) {
	const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(String(raw));
	if (!m) return { meta: {}, body: String(raw) };

	const meta = {};
	for (const line of m[1].split(/\r?\n/)) {
		const kv = /^([a-zA-Z_-]+):\s*(.*)$/.exec(line);
		if (!kv) continue;
		let value = kv[2].trim();
		// Only the scalars matter for display; lists stay in the raw text.
		if (value.startsWith('"') && value.endsWith('"') && value.length > 1) {
			try {
				value = JSON.parse(value);
			} catch {
				value = value.slice(1, -1);
			}
		}
		meta[kv[1]] = value;
	}
	return { meta, body: m[2] };
}

function readOne(file) {
	const raw = fs.readFileSync(file, 'utf8');
	const { meta, body } = parseTemplate(raw);
	const name = path.basename(file, '.md');
	return {
		name,
		description: meta['description'] ?? '',
		model: meta['model'] ?? '',
		color: meta['color'] ?? '',
		body,
		raw,
	};
}

export function listTemplates() {
	try {
		return fs
			.readdirSync(agentsDir())
			.filter((f) => f.endsWith('.md'))
			.map((f) => {
				try {
					return readOne(path.join(agentsDir(), f));
				} catch {
					return null;
				}
			})
			.filter(Boolean)
			.sort((a, b) => a.name.localeCompare(b.name));
	} catch {
		return [];
	}
}

export function getTemplate(name) {
	if (!validName(name)) return null;
	try {
		return readOne(path.join(agentsDir(), `${name}.md`));
	} catch {
		return null;
	}
}

/**
 * Write a template.
 *
 * The frontmatter is rebuilt from the fields rather than edited in place: a
 * partial YAML rewriter is a bug generator, and these four scalars are the
 * whole editable surface. `description` is JSON-quoted because it routinely
 * carries colons, quotes and newlines — the three things that break naive YAML.
 */
export function saveTemplate({ name, description = '', model = '', color = '', body = '' }) {
	if (!validName(name)) {
		return { ok: false, error: 'nom invalide : minuscules, chiffres et tirets, 2 à 60 caractères' };
	}
	const lines = ['---', `name: ${name}`, `description: ${JSON.stringify(String(description))}`];
	if (model) lines.push(`model: ${model}`);
	if (color) lines.push(`color: ${color}`);
	lines.push('---', '', String(body).replace(/^\n+/, ''));

	try {
		fs.mkdirSync(agentsDir(), { recursive: true });
		fs.writeFileSync(path.join(agentsDir(), `${name}.md`), lines.join('\n'), 'utf8');
	} catch (e) {
		return { ok: false, error: String(e?.message ?? e) };
	}
	return { ok: true, name };
}

export function removeTemplate(name) {
	if (!validName(name)) return { ok: false, error: 'nom invalide' };
	try {
		fs.rmSync(path.join(agentsDir(), `${name}.md`), { force: true });
	} catch (e) {
		return { ok: false, error: String(e?.message ?? e) };
	}
	return { ok: true };
}

/**
 * Copy templates into a freshly claimed workspace.
 *
 * A copy, not a link: the manager gets the templates as they were the day it
 * was hired, and editing a template afterwards never rewrites the instructions
 * an agent is already working under.
 */
export function installInto(worktreePath, names) {
	if (!Array.isArray(names) || !names.length) return { ok: true, installed: [] };

	const dest = path.join(worktreePath, '.claude', 'agents');
	const installed = [];
	try {
		fs.mkdirSync(dest, { recursive: true });
	} catch (e) {
		return { ok: false, error: String(e?.message ?? e) };
	}

	for (const name of names) {
		const tpl = getTemplate(name);
		if (!tpl) continue;
		try {
			fs.writeFileSync(path.join(dest, `${name}.md`), tpl.raw, 'utf8');
			installed.push(name);
		} catch {
			/* one unwritable template must not fail the hire */
		}
	}
	return { ok: true, installed };
}

/** What a manager currently has in its workspace. */
export function listInWorktree(worktreePath) {
	const dir = path.join(worktreePath, '.claude', 'agents');
	try {
		return fs
			.readdirSync(dir)
			.filter((f) => f.endsWith('.md'))
			.map((f) => {
				try {
					const t = readOne(path.join(dir, f));
					return { name: t.name, description: t.description, model: t.model, color: t.color };
				} catch {
					return null;
				}
			})
			.filter(Boolean)
			.sort((a, b) => a.name.localeCompare(b.name));
	} catch {
		return [];
	}
}

/** Take a subagent away from a manager. The template itself is untouched. */
export function removeFromWorktree(worktreePath, name) {
	if (!validName(name)) return { ok: false, error: 'nom invalide' };
	const file = path.join(worktreePath, '.claude', 'agents', `${name}.md`);
	// The name is validated, but the path is rebuilt and re-checked anyway:
	// this one deletes a file inside the user's workspace.
	const root = path.resolve(worktreePath);
	if (!path.resolve(file).startsWith(root + path.sep)) {
		return { ok: false, error: 'chemin hors du workspace' };
	}
	try {
		fs.rmSync(file, { force: true });
	} catch (e) {
		return { ok: false, error: String(e?.message ?? e) };
	}
	return { ok: true };
}

/**
 * Read agent definitions a repository already carries.
 *
 * Most projects that use subagents already have good ones written; importing
 * beats retyping them into a form.
 */
export function discoverIn(repoPath) {
	const dir = path.join(repoPath, '.claude', 'agents');
	try {
		return fs
			.readdirSync(dir)
			.filter((f) => f.endsWith('.md'))
			.map((f) => {
				try {
					const t = readOne(path.join(dir, f));
					return { name: t.name, description: t.description, model: t.model, color: t.color };
				} catch {
					return null;
				}
			})
			.filter(Boolean);
	} catch {
		return [];
	}
}

/** Copy a repository's own agent definitions into the template library. */
export function importFrom(repoPath, names) {
	const dir = path.join(repoPath, '.claude', 'agents');
	const imported = [];
	for (const name of names ?? []) {
		if (!validName(name)) continue;
		try {
			const raw = fs.readFileSync(path.join(dir, `${name}.md`), 'utf8');
			fs.mkdirSync(agentsDir(), { recursive: true });
			fs.writeFileSync(path.join(agentsDir(), `${name}.md`), raw, 'utf8');
			imported.push(name);
		} catch {
			/* skip what cannot be read */
		}
	}
	return { ok: true, imported };
}
