/**
 * A real shell, in a manager's worktree.
 *
 * The logic is thin and the danger is precise: the shell lives in the SAME PTY
 * pool as the agents' sessions, and that pool's ids are read elsewhere to
 * decide who is alive. A shell answering to its manager's id would make a dead
 * session look alive, and would take a manager's terminal with it when closed.
 * These tests are about the id, and about not lying about the machine.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { isShellId, managerOfShell, resolveShell, shellId } from '../src/model/shell.mjs';

test('a shell id is never a manager id', () => {
	const manager = 'a1b2c3d4';
	assert.notEqual(shellId(manager), manager);
	assert.equal(shellId(manager), 'sh:a1b2c3d4');

	// `livePtys` is compared against manager ids to find orphans: a shell must
	// never be mistaken for the session it sits next to.
	assert.equal(isShellId(manager), false);
	assert.equal(isShellId(shellId(manager)), true);
});

test('a shell id names the manager it belongs to', () => {
	assert.equal(managerOfShell(shellId('m1')), 'm1');
	assert.equal(managerOfShell('m1'), null, 'un id de manager n’est pas un shell');
	assert.equal(managerOfShell(null), null);
});

test('the round trip holds for any id the daemon generates', () => {
	for (const id of ['0', 'ff00aa', 'a'.repeat(12)]) {
		assert.equal(managerOfShell(shellId(id)), id);
	}
});

/*
 * Windows gets PowerShell rather than cmd: it is what this machine's user
 * already types, and the commands agents hand out are written for it.
 */
test('the shell is the one this platform actually uses', () => {
	const win = resolveShell({ platform: 'win32' });
	assert.match(win.bin, /powershell\.exe|pwsh\.exe/);
	assert.ok(win.args.includes('-NoLogo'), 'une bannière de copyright n’est pas une information');

	const posix = resolveShell({ platform: 'linux', env: { SHELL: '/usr/bin/fish' } });
	assert.equal(posix.bin, '/usr/bin/fish', 'le shell de l’utilisateur, pas le nôtre');
	assert.ok(posix.args.includes('-i'), 'interactif, sinon ni profil ni invite');
});

test('a machine without SHELL still gets a shell', () => {
	assert.equal(resolveShell({ platform: 'darwin', env: {} }).bin, '/bin/bash');
});
