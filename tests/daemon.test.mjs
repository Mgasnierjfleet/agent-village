import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';

import {
	isAllowedHost,
	isAllowedOrigin,
	isInside,
	admit,
	canonicalPath,
} from '../src/daemon/security.mjs';
import { openDb } from '../src/store/db.mjs';
import { createServer } from '../src/daemon/http.mjs';
import { buildWorld, colorFor, worldFingerprint } from '../src/model/world.mjs';

const PORT = 7999;
const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), 'av-'));

// -------------------------------------------------------------- host / origin

test('the Host allowlist accepts only loopback', () => {
	assert.ok(isAllowedHost(`127.0.0.1:${PORT}`, PORT));
	assert.ok(isAllowedHost(`localhost:${PORT}`, PORT));
	assert.ok(isAllowedHost(`LOCALHOST:${PORT}`, PORT), 'host is case-insensitive');
	assert.ok(isAllowedHost(`[::1]:${PORT}`, PORT));
});

test('DNS rebinding is refused: the connection is local, the Host is not', () => {
	// The attack resolves an attacker domain to 127.0.0.1, so the socket really
	// is loopback. Only the Host header betrays it.
	assert.equal(isAllowedHost(`evil.example.com:${PORT}`, PORT), false);
	assert.equal(isAllowedHost(`127.0.0.1.evil.com:${PORT}`, PORT), false);
	assert.equal(isAllowedHost(`127.0.0.1:${PORT + 1}`, PORT), false, 'wrong port');
	assert.equal(isAllowedHost('', PORT), false);
	assert.equal(isAllowedHost(undefined, PORT), false);
});

test('the Origin allowlist blocks other pages', () => {
	assert.ok(isAllowedOrigin(`http://127.0.0.1:${PORT}`, PORT));
	assert.equal(isAllowedOrigin('https://evil.example.com', PORT), false);
	assert.equal(isAllowedOrigin(`http://127.0.0.1:${PORT + 1}`, PORT), false);
});

test('an absent Origin is tolerated — browsers omit it on same-origin GET', () => {
	// Requiring it turned every real page request into a 403 while every curl
	// test passed, because the tests sent a header no browser sends.
	assert.ok(isAllowedOrigin(undefined, PORT));
	assert.ok(isAllowedOrigin('', PORT));
	assert.equal(isAllowedOrigin(undefined, PORT, { required: true }), false, 'opt-in still works');
});

// ------------------------------------------------------------------ admission

test('admit refuses on host first, then origin', () => {
	const base = { port: PORT };
	const req = (headers, method = 'GET') => ({ headers, method, url: '/api/world' });
	assert.equal(admit(req({ host: 'evil.com' }), base).status, 403);
	assert.equal(
		admit(req({ host: `127.0.0.1:${PORT}`, origin: 'https://evil.com' }), base).status,
		403,
	);
	assert.equal(
		admit(req({ host: `127.0.0.1:${PORT}`, origin: `http://127.0.0.1:${PORT}` }), base),
		null,
	);
});

test('admit accepts the exact request a browser makes: no Origin at all', () => {
	// The regression that shipped once: this is what Chrome sends for a
	// same-origin GET, and it was answered with 403 for the daemon's whole life.
	assert.equal(
		admit({ headers: { host: `127.0.0.1:${PORT}` }, method: 'GET', url: '/api/world' }, { port: PORT }),
		null,
	);
});

/*
 * With the session token gone, this is what replaces it. A hostile page can
 * send a form POST without Origin — it cannot read the reply, but a hire or a
 * removal is damaging for its side effect alone. Requiring Origin on writes
 * costs the real page nothing, because browsers attach it to every method
 * other than GET and HEAD.
 */
test('a write without Origin is refused, a read without Origin is not', () => {
	const host = { host: `127.0.0.1:${PORT}` };
	assert.equal(admit({ headers: host, method: 'GET', url: '/api/world' }, { port: PORT }), null);
	assert.equal(
		admit({ headers: host, method: 'POST', url: '/api/send' }, { port: PORT }).status,
		403,
		'a POST must prove its origin',
	);
	assert.equal(
		admit(
			{
				headers: { ...host, origin: `http://127.0.0.1:${PORT}` },
				method: 'POST',
				url: '/api/send',
			},
			{ port: PORT },
		),
		null,
	);
});

// ---------------------------------------------------------------- path guard

test('path containment resolves before comparing', () => {
	const root = path.resolve('/work/demo');
	assert.ok(isInside(path.join(root, 'a', 'b.txt'), root));
	assert.ok(isInside(root, root));
	assert.equal(isInside(path.join(root, '..', 'secret'), root), false);
	assert.equal(isInside('/work/demo-evil/x', root), false, 'prefix match is not containment');
});

/*
 * The drive letter's case is not ours to choose: `cwd` comes from whatever
 * shell started the session, so the same directory arrives as both `C:\…` and
 * `c:\…`. Compared as strings they are two different places — which is how one
 * branch rendered as two worktrees, five agents under one and two under the
 * other. Windows filesystems are case-insensitive; the comparison must be too.
 */
test('on Windows the drive letter case does not make two different paths', (t) => {
	if (process.platform !== 'win32') return t.skip('sémantique propre à Windows');
	assert.ok(isInside('c:\\Projets\\demo\\src', 'C:\\Projets\\demo'));
	assert.ok(isInside('C:\\Projets\\demo', 'c:\\Projets\\demo'));
	assert.equal(canonicalPath('C:\\Projets\\Demo'), canonicalPath('c:\\projets\\demo'));
	// Containment must still refuse a sibling that merely shares a prefix.
	assert.equal(isInside('c:\\Projets\\demo-evil\\x', 'C:\\Projets\\demo'), false);
});

// ---------------------------------------------------------------------- store

test('the store round-trips societies and managers', () => {
	const db = openDb(path.join(scratch(), 'v.db'));
	db.addSociety({ id: 's1', name: 'demo', repoPath: 'C:/work/demo', defaultBranch: 'main' });
	assert.equal(db.societies().length, 1);
	assert.equal(db.societyByPath('C:/work/demo').name, 'demo');

	db.addManager({
		id: 'm1',
		societyId: 's1',
		mission: 'do a thing',
		sessionId: 'uuid-1',
		worktreePath: 'C:/av/s1/m1',
		branch: 'village/thing-abc123',
		state: 'preparing',
	});
	assert.equal(db.managersOf('s1').length, 1);
	db.updateManager('m1', { state: 'working', pid: 42 });
	assert.equal(db.managersOf('s1')[0].state, 'working');
	assert.equal(db.managersOf('s1')[0].pid, 42);

	// Cascade: dropping a society must not leave orphan managers behind.
	db.removeSociety('s1');
	assert.equal(db.managers().length, 0);
	db.close();
});

/*
 * A society picks the handful of subagent templates that make sense for its
 * repository, so hiring offers a short list instead of the whole library — an
 * Angular expert has no business being proposed on a Rust project.
 */
test('a society keeps its own selection of subagent templates', () => {
	const db = openDb(path.join(scratch(), 'v.db'));
	db.addSociety({ id: 's1', name: 'a', repoPath: 'C:/work/a', defaultBranch: 'main' });
	db.addSociety({ id: 's2', name: 'b', repoPath: 'C:/work/b', defaultBranch: 'main' });

	assert.deepEqual(db.societyAgents('s1'), [], 'aucune affectation au départ');

	db.setSocietyAgents('s1', ['relecteur', 'archi']);
	assert.deepEqual(db.societyAgents('s1'), ['archi', 'relecteur'], 'triés');
	assert.deepEqual(db.societyAgents('s2'), [], 'les sociétés ne partagent rien');

	// The UI sends the set it wants, so saving replaces rather than merges.
	db.setSocietyAgents('s1', ['archi']);
	assert.deepEqual(db.societyAgents('s1'), ['archi']);

	// The library stays global: removing a society drops only its selection.
	db.removeSociety('s1');
	assert.deepEqual(db.societyAgents('s1'), []);
	db.close();
});

test('the same template can serve several societies', () => {
	const db = openDb(path.join(scratch(), 'v.db'));
	db.addSociety({ id: 's1', name: 'a', repoPath: 'C:/work/a', defaultBranch: 'main' });
	db.addSociety({ id: 's2', name: 'b', repoPath: 'C:/work/b', defaultBranch: 'main' });
	db.setSocietyAgents('s1', ['partage']);
	db.setSocietyAgents('s2', ['partage']);
	assert.deepEqual(db.societyAgents('s1'), ['partage']);
	assert.deepEqual(db.societyAgents('s2'), ['partage']);
	db.close();
});

test('the world carries each society’s selection, so the hire form can be short', () => {
	const db = openDb(path.join(scratch(), 'v.db'));
	db.addSociety({ id: 's1', name: 'demo', repoPath: 'C:/work/demo', defaultBranch: 'main' });
	db.setSocietyAgents('s1', ['relecteur']);
	const w = buildWorld({ db });
	assert.deepEqual(w.societies[0].agents, ['relecteur']);
	db.close();
});

/*
 * Skills are selected the same way and stored in their own table. The point of
 * two tables rather than one with a kind column is exactly this: assigning a
 * skill must not be able to show up as a subagent, or the hire form would offer
 * to give a manager a colleague that does not exist.
 */
test('a society keeps its skills separately from its subagents', () => {
	const db = openDb(path.join(scratch(), 'v.db'));
	db.addSociety({ id: 's1', name: 'a', repoPath: 'C:/work/a', defaultBranch: 'main' });
	db.addSociety({ id: 's2', name: 'b', repoPath: 'C:/work/b', defaultBranch: 'main' });

	db.setSocietyAgents('s1', ['relecteur']);
	db.setSocietySkills('s1', ['deploiement', 'revue-securite']);

	assert.deepEqual(db.societySkills('s1'), ['deploiement', 'revue-securite'], 'triés');
	assert.deepEqual(db.societyAgents('s1'), ['relecteur'], 'les deux listes ne se mélangent pas');
	assert.deepEqual(db.societySkills('s2'), []);

	// Replaces rather than merges, like the other selection.
	db.setSocietySkills('s1', ['revue-securite']);
	assert.deepEqual(db.societySkills('s1'), ['revue-securite']);

	// And the world carries it, so the hire form can offer a short list.
	const w = buildWorld({ db });
	assert.deepEqual(w.societies[0].skills, ['revue-securite']);
	assert.deepEqual(w.societies[0].agents, ['relecteur']);

	// Removing a society drops its skills with it; the library stays global.
	db.removeSociety('s1');
	assert.deepEqual(db.societySkills('s1'), []);
	db.close();
});

test('a duplicate repo path is rejected', () => {
	const db = openDb(path.join(scratch(), 'v.db'));
	db.addSociety({ id: 's1', name: 'a', repoPath: 'C:/work/x', defaultBranch: 'main' });
	assert.throws(() =>
		db.addSociety({ id: 's2', name: 'b', repoPath: 'C:/work/x', defaultBranch: 'main' }),
	);
	db.close();
});

// ---------------------------------------------------------------------- world

test('the world is built without a store and never throws', () => {
	const w = buildWorld({ db: null, sinceMs: 1 });
	assert.ok(Array.isArray(w.societies));
	assert.ok(w.counts);
});

test('the fingerprint ignores time so an idle fleet emits no patch', () => {
	const w1 = { now: 1, societies: [{ managers: [{ ageMs: 10, state: 'idle' }] }] };
	const w2 = { now: 2, societies: [{ managers: [{ ageMs: 99, state: 'idle' }] }] };
	assert.equal(worldFingerprint(w1), worldFingerprint(w2));
});

test('the fingerprint changes when a state does', () => {
	const w1 = { now: 1, societies: [{ managers: [{ ageMs: 10, state: 'idle' }] }] };
	const w2 = { now: 1, societies: [{ managers: [{ ageMs: 10, state: 'working' }] }] };
	assert.notEqual(worldFingerprint(w1), worldFingerprint(w2));
});

test('colours are stable per key', () => {
	assert.equal(colorFor('abc'), colorFor('abc'));
	assert.ok(typeof colorFor('abc') === 'string');
});

/*
 * The village shows what it runs, and nothing else.
 *
 * Sessions started outside the app used to be projected too, each project
 * folder becoming a read-only society. Claude Code keeps a transcript per
 * session for seven days, so a week of ordinary work turned into a crowd of
 * finished, undriveable characters — one project alone contributed seven —
 * and the pool's own deleted workspaces came back as societies named
 * `spare336`. A society is a repository you added; what it contains is
 * worktrees with their managers.
 */
test('a session the app did not start is not projected at all', () => {
	// No store at all: whatever transcripts exist on this machine, none of them
	// is owned, so the world is empty rather than full of strangers.
	const w = buildWorld({ db: null });
	assert.deepEqual(w.societies, []);
	assert.equal(w.counts.total, 0);
});

test('a society with no manager still appears — that is where hiring starts', () => {
	const db = openDb(path.join(scratch(), 'v.db'));
	db.addSociety({ id: 's1', name: 'demo', repoPath: 'C:/work/demo', defaultBranch: 'main' });
	const w = buildWorld({ db });
	assert.equal(w.societies.length, 1);
	assert.equal(w.societies[0].managers.length, 0);
	db.close();
});

// ----------------------------------------------------------------- http layer

async function withServer(fn) {
	const srv = createServer({
		port: PORT,
		getWorld: () => ({ now: 1, societies: [], counts: { total: 0 } }),
		onMessage: (m) => ({ echo: m?.type ?? null }),
	});
	await srv.listen();
	try {
		await fn({ srv, base: `http://127.0.0.1:${PORT}` });
	} finally {
		await srv.close();
	}
}

const good = () => ({
	host: `127.0.0.1:${PORT}`,
	origin: `http://127.0.0.1:${PORT}`,
});

/**
 * Raw request — fetch() forbids setting Host, so a rebinding attack cannot be
 * simulated through it. A socket can, and that is exactly what the attacker's
 * browser does anyway.
 */
function rawRequest({ host, extra = [] }) {
	return new Promise((resolve, reject) => {
		const sock = net.connect(PORT, '127.0.0.1', () => {
			sock.write(
				[`GET /api/world HTTP/1.1`, `Host: ${host}`, ...extra, 'Connection: close', '', ''].join(
					'\r\n',
				),
			);
		});
		let data = '';
		sock.setTimeout(4000, () => {
			sock.destroy();
			reject(new Error('timeout'));
		});
		sock.on('data', (d) => (data += d));
		sock.on('end', () => resolve(Number(/^HTTP\/1\.1 (\d+)/.exec(data)?.[1] ?? 0)));
		sock.on('error', reject);
	});
}

test('the API refuses a forged Host — the DNS rebinding defence', async () => {
	await withServer(async () => {
		// The socket is genuinely loopback; only the Host header is hostile.
		assert.equal(
			await rawRequest({
				host: 'evil.example.com',
				extra: [`Origin: http://127.0.0.1:${PORT}`],
			}),
			403,
		);
		// Same request with an honest Host goes through, proving the refusal
		// above came from the Host check and nothing else.
		assert.equal(
			await rawRequest({
				host: `127.0.0.1:${PORT}`,
				extra: [`Origin: http://127.0.0.1:${PORT}`],
			}),
			200,
		);
	});
});

test('a same-origin GET carries no Origin at all — and must be accepted', async () => {
	// Faithful reproduction of what Chrome sends. Every fetch()-based test in
	// this file attaches an Origin header, which is why they all passed while
	// the real page got 403 on every single call.
	await withServer(async () => {
		assert.equal(await rawRequest({ host: `127.0.0.1:${PORT}` }), 200);
	});
});

test('a cross-origin GET is still refused — there the browser does send Origin', async () => {
	await withServer(async () => {
		assert.equal(
			await rawRequest({
				host: `127.0.0.1:${PORT}`,
				extra: ['Origin: https://evil.example.com'],
			}),
			403,
		);
	});
});

test('the API refuses a foreign Origin', async () => {
	await withServer(async ({ base }) => {
		const r = await fetch(`${base}/api/world`, {
			headers: { ...good(), origin: 'https://evil.example.com' },
		});
		assert.equal(r.status, 403);
	});
});

/*
 * What now stands where the session token stood. A POST that carries no Origin
 * is a forged simple request: it cannot read the reply, but `manager:hire` or
 * `society:remove` would already have happened by then.
 */
test('a POST without Origin is refused, while the same POST with one is not', async () => {
	await withServer(async ({ base }) => {
		const forged = await fetch(`${base}/api/send`, {
			method: 'POST',
			headers: { host: `127.0.0.1:${PORT}`, 'content-type': 'application/json' },
			body: JSON.stringify({ type: 'ping' }),
		});
		assert.equal(forged.status, 403);

		const honest = await fetch(`${base}/api/send`, {
			method: 'POST',
			headers: { ...good(), 'content-type': 'application/json' },
			body: JSON.stringify({ type: 'ping' }),
		});
		assert.equal(honest.status, 200);
	});
});

test('a properly authorised call succeeds', async () => {
	await withServer(async ({ base }) => {
		const r = await fetch(`${base}/api/world`, { headers: good() });
		assert.equal(r.status, 200);
		const body = await r.json();
		assert.ok(Array.isArray(body.societies));
	});
});

test('POST /api/send reaches the handler', async () => {
	await withServer(async ({ base }) => {
		const r = await fetch(`${base}/api/send`, {
			method: 'POST',
			headers: { ...good(), 'content-type': 'application/json' },
			body: JSON.stringify({ type: 'ping' }),
		});
		assert.deepEqual(await r.json(), { echo: 'ping' });
	});
});

test('static assets are served, and traversal is refused', async () => {
	await withServer(async ({ base }) => {
		const ok = await fetch(base, { headers: { host: `127.0.0.1:${PORT}` } });
		assert.equal(ok.status, 200);
		assert.ok((await ok.text()).includes('Agent'));

		const evil = await fetch(`${base}/../../package.json`, {
			headers: { host: `127.0.0.1:${PORT}` },
		});
		assert.ok(evil.status === 403 || evil.status === 404, `got ${evil.status}`);
	});
});

test('the SSE stream opens with a world event and broadcasts', async () => {
	await withServer(async ({ srv, base }) => {
		const ac = new AbortController();
		const res = await fetch(`${base}/api/stream`, { headers: good(), signal: ac.signal });
		assert.equal(res.status, 200);
		const reader = res.body.getReader();
		const first = new TextDecoder().decode((await reader.read()).value);
		assert.ok(first.includes('event: world'), first.slice(0, 80));

		srv.broadcast('alert', { hello: true });
		let seen = '';
		for (let i = 0; i < 3 && !seen.includes('event: alert'); i++) {
			seen += new TextDecoder().decode((await reader.read()).value);
		}
		assert.ok(seen.includes('event: alert'), seen.slice(0, 120));
		ac.abort();
	});
});
