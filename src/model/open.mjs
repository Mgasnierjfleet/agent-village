/**
 * Opening a workspace by hand.
 *
 * An agent works in its own worktree, which is a real directory with a real
 * checkout in it — so editing that project yourself is not a special mode, it
 * is just opening the folder. What was missing was any way to find it: the
 * path was in the daemon's database and nowhere on screen.
 *
 * THE CLIENT NEVER SENDS A PATH. The browser asks for "this manager" or "this
 * society" and the daemon looks the directory up itself. A page that could
 * name any path would be a page that can make the daemon open anything.
 */
import fs from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';

/**
 * Which editor is on this machine, resolved once.
 *
 * Only `code` for now, and by design: a list of editors to probe is a list to
 * maintain, and the file manager below already covers everyone else.
 */
let editorCache;

export function findEditor() {
	if (editorCache !== undefined) return editorCache;
	editorCache = onPath('code') ? 'code' : null;
	return editorCache;
}

/** Is this command runnable here? Cached: the answer cannot change usefully. */
const pathCache = new Map();

export function onPath(command) {
	if (pathCache.has(command)) return pathCache.get(command);
	const [bin, args] =
		process.platform === 'win32' ? ['where', [command]] : ['which', [command]];
	let found = false;
	try {
		found = Boolean(
			execFileSync(bin, args, {
				encoding: 'utf8',
				windowsHide: true,
				stdio: ['ignore', 'pipe', 'ignore'],
			}).trim(),
		);
	} catch {
		found = false;
	}
	pathCache.set(command, found);
	return found;
}

/**
 * Open a directory: in the file manager, or in the editor.
 *
 * Detached and unref'd — the point is to hand the folder to another program,
 * not to acquire a child the daemon then has to look after.
 */
export function openFolder(dir, { mode = 'files' } = {}) {
	if (!dir) return { ok: false, error: 'aucun dossier' };
	try {
		if (!fs.statSync(dir).isDirectory()) return { ok: false, error: 'ce n’est pas un dossier' };
	} catch {
		return { ok: false, error: 'dossier introuvable — il a peut-être été supprimé' };
	}

	if (mode === 'editor' && !findEditor()) {
		return { ok: false, error: 'VS Code introuvable — utilise « dossier »' };
	}

	const win = process.platform === 'win32';
	const [bin, args] =
		mode === 'editor'
			? // `code` is a .cmd shim on Windows, which execFile cannot launch.
				win
				? ['cmd.exe', ['/c', 'code', dir]]
				: ['code', [dir]]
			: win
				? ['explorer.exe', [dir]]
				: process.platform === 'darwin'
					? ['open', [dir]]
					: ['xdg-open', [dir]];

	try {
		spawn(bin, args, { detached: true, stdio: 'ignore', windowsHide: true }).unref();
	} catch (e) {
		return { ok: false, error: String(e?.message ?? e) };
	}
	// `explorer.exe` exits 1 even when it worked, so the exit code is not read:
	// the spawn succeeding is the whole signal available here.
	return { ok: true, dir, mode };
}
