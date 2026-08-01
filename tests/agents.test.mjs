/**
 * Subagent templates.
 *
 * They are stored as the `.claude/agents/*.md` files Claude Code already
 * reads, so assigning one to a manager is a file copy. The tests that matter
 * are the ones about names — the name becomes a filename AND the identifier
 * Claude Code matches on — and about the copy being a snapshot rather than a
 * link.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import { parseTemplate, validName } from '../src/model/agents.mjs';

const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), 'av-ag-'));

// ---------------------------------------------------------------- names

test('a template name is validated, never escaped', () => {
	assert.ok(validName('senior-qa-reviewer'));
	assert.ok(validName('a1'));

	// The name lands in a path, so traversal is refused outright.
	assert.equal(validName('../../evil'), false);
	assert.equal(validName('a/b'), false);
	assert.equal(validName('a\\b'), false);
	assert.equal(validName('.hidden'), false);

	// Claude Code matches agents by this name; keep it conservative.
	assert.equal(validName('Majuscule'), false);
	assert.equal(validName('avec espace'), false);
	assert.equal(validName('-début'), false);
	assert.equal(validName('fin-'), false);
	assert.equal(validName('a'), false, 'un seul caractère');
	assert.equal(validName(''), false);
	assert.equal(validName(null), false);
});

// ---------------------------------------------------------- frontmatter

test('frontmatter is read, and the body survives untouched', () => {
	const raw = ['---', 'name: revue', 'description: "fait: une revue"', 'model: sonnet', 'color: pink', '---', '', 'Tu es un relecteur.', '', 'Deuxième paragraphe.'].join('\n');
	const { meta, body } = parseTemplate(raw);

	assert.equal(meta.name, 'revue');
	assert.equal(meta.model, 'sonnet');
	assert.equal(meta.color, 'pink');
	// The colon inside the quoted string must not truncate the value.
	assert.equal(meta.description, 'fait: une revue');
	assert.match(body, /Tu es un relecteur/);
	assert.match(body, /Deuxième paragraphe/);
});

test('a file without frontmatter is a body, not an error', () => {
	const { meta, body } = parseTemplate('juste du texte\n');
	assert.deepEqual(meta, {});
	assert.equal(body, 'juste du texte\n');
});

test('list fields are left alone rather than half-parsed', () => {
	// `skills` is a YAML list; the reader only needs the scalars, and rewriting
	// what it does not understand is how a template gets corrupted.
	const raw = ['---', 'name: x', 'skills:', '  - une', '  - deux', '---', 'corps'].join('\n');
	const { meta } = parseTemplate(raw);
	assert.equal(meta.name, 'x');
	assert.equal(meta.skills, '', 'la valeur reste vide, la liste vit dans le texte brut');
});

// ------------------------------------------------------------ round trip

test('save then read gives back the same template', async () => {
	const home = scratch();
	process.env.USERPROFILE = home;
	process.env.HOME = home;
	// Re-imported so AGENTS_DIR is computed against the scratch home.
	const mod = await import(`../src/model/agents.mjs?rt=${Date.now()}`);

	const saved = mod.saveTemplate({
		name: 'relecteur',
		description: 'Relit le code. Exemple : "vérifie ceci"',
		model: 'sonnet',
		color: 'pink',
		body: 'Tu es un relecteur senior.\n',
	});
	assert.equal(saved.ok, true, saved.error);

	const back = mod.getTemplate('relecteur');
	assert.equal(back.name, 'relecteur');
	assert.equal(back.model, 'sonnet');
	assert.equal(back.color, 'pink');
	// Quotes and colons in a description are the usual way frontmatter breaks.
	assert.equal(back.description, 'Relit le code. Exemple : "vérifie ceci"');
	assert.match(back.body, /relecteur senior/);

	assert.equal(mod.listTemplates().length, 1);
	assert.equal(mod.removeTemplate('relecteur').ok, true);
	assert.equal(mod.listTemplates().length, 0);
});

test('an invalid name is refused before anything reaches the disk', async () => {
	const home = scratch();
	process.env.USERPROFILE = home;
	process.env.HOME = home;
	const mod = await import(`../src/model/agents.mjs?bad=${Date.now()}`);

	const r = mod.saveTemplate({ name: '../evil', body: 'x' });
	assert.equal(r.ok, false);
	assert.match(r.error, /nom invalide/);
	assert.equal(fs.existsSync(path.join(home, '..', 'evil.md')), false);
});

// ------------------------------------------------------------- install

test('assigning templates copies them into the workspace', async () => {
	const home = scratch();
	process.env.USERPROFILE = home;
	process.env.HOME = home;
	const mod = await import(`../src/model/agents.mjs?in=${Date.now()}`);

	mod.saveTemplate({ name: 'un', description: 'a', body: 'corps un' });
	mod.saveTemplate({ name: 'deux', description: 'b', body: 'corps deux' });

	const wt = scratch();
	const r = mod.installInto(wt, ['un', 'deux', 'inexistant']);

	assert.equal(r.ok, true);
	assert.deepEqual(r.installed, ['un', 'deux'], 'un modèle absent est ignoré, pas fatal');

	const dir = path.join(wt, '.claude', 'agents');
	assert.ok(fs.existsSync(path.join(dir, 'un.md')));
	assert.match(fs.readFileSync(path.join(dir, 'deux.md'), 'utf8'), /corps deux/);
});

test('the copy is a snapshot: editing the template later leaves the manager alone', async () => {
	const home = scratch();
	process.env.USERPROFILE = home;
	process.env.HOME = home;
	const mod = await import(`../src/model/agents.mjs?snap=${Date.now()}`);

	mod.saveTemplate({ name: 'fige', description: 'd', body: 'version une' });
	const wt = scratch();
	mod.installInto(wt, ['fige']);

	mod.saveTemplate({ name: 'fige', description: 'd', body: 'version deux' });

	const installed = fs.readFileSync(path.join(wt, '.claude', 'agents', 'fige.md'), 'utf8');
	assert.match(installed, /version une/, 'le manager garde les instructions de son embauche');
	assert.match(mod.getTemplate('fige').body, /version deux/);
});

test('installing nothing is not an error', async () => {
	const mod = await import(`../src/model/agents.mjs?none=${Date.now()}`);
	assert.deepEqual(mod.installInto(scratch(), []), { ok: true, installed: [] });
	assert.deepEqual(mod.installInto(scratch(), undefined), { ok: true, installed: [] });
});

// ------------------------------------------------- changing a live manager

test('a manager’s subagents can be listed, added to and taken away', async () => {
	const home = scratch();
	process.env.USERPROFILE = home;
	process.env.HOME = home;
	const mod = await import(`../src/model/agents.mjs?live=${Date.now()}`);

	mod.saveTemplate({ name: 'relecteur', description: 'relit', body: 'a' });
	mod.saveTemplate({ name: 'archi', description: 'conçoit', body: 'b' });

	const wt = scratch();
	assert.deepEqual(mod.listInWorktree(wt), [], 'un workspace neuf n’a aucun sous-agent');

	mod.installInto(wt, ['relecteur', 'archi']);
	assert.deepEqual(
		mod.listInWorktree(wt).map((a) => a.name),
		['archi', 'relecteur'],
		'triés, pour que la liste ne saute pas à chaque lecture',
	);

	assert.equal(mod.removeFromWorktree(wt, 'archi').ok, true);
	assert.deepEqual(
		mod.listInWorktree(wt).map((a) => a.name),
		['relecteur'],
	);

	// Taking one away from a manager must not touch the library.
	assert.ok(mod.getTemplate('archi'), 'le modèle survit au retrait');
});

test('removing refuses a name that would escape the workspace', async () => {
	const mod = await import(`../src/model/agents.mjs?esc=${Date.now()}`);
	const wt = scratch();
	const r = mod.removeFromWorktree(wt, '../../../village.db');
	assert.equal(r.ok, false);
	assert.match(r.error, /nom invalide/);
});

test('removing something that was never there is not an error', async () => {
	const mod = await import(`../src/model/agents.mjs?gone=${Date.now()}`);
	assert.equal(mod.removeFromWorktree(scratch(), 'jamais-installe').ok, true);
});

// -------------------------------------------------------------- discover

test('a repository’s own agents can be found and adopted', async () => {
	const home = scratch();
	process.env.USERPROFILE = home;
	process.env.HOME = home;
	const mod = await import(`../src/model/agents.mjs?disc=${Date.now()}`);

	const repo = scratch();
	const dir = path.join(repo, '.claude', 'agents');
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(
		path.join(dir, 'expert-front.md'),
		'---\nname: expert-front\ndescription: "Front"\nmodel: sonnet\n---\n\nTu es expert.',
	);

	const found = mod.discoverIn(repo);
	assert.equal(found.length, 1);
	assert.equal(found[0].name, 'expert-front');
	assert.equal(found[0].description, 'Front');

	assert.deepEqual(mod.importFrom(repo, ['expert-front']).imported, ['expert-front']);
	assert.match(mod.getTemplate('expert-front').body, /Tu es expert/);
});

test('discovering in a repository without agents returns nothing, never throws', async () => {
	const mod = await import(`../src/model/agents.mjs?empty=${Date.now()}`);
	assert.deepEqual(mod.discoverIn(scratch()), []);
	assert.deepEqual(mod.discoverIn('C:/chemin/qui/nexiste/pas'), []);
});
