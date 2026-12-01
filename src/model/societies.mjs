/**
 * Society lifecycle — adding a project to the village.
 *
 * Every path here returns {ok, ...} rather than throwing. These are actions a
 * user triggers by typing, so the ways they go wrong (unreachable URL, already
 * added, refused protocol, folder that cannot be made into a repository) must
 * each produce a readable sentence, never a stack trace in a browser console.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isRepo, initRepo, readRepoInfo, cloneRepo, validateRemoteUrl } from '../git/repo.mjs';

const newId = () => crypto.randomBytes(6).toString('hex');

/**
 * Looks like a remote rather than a folder.
 *
 * Deliberately over-inclusive: anything carrying a scheme is routed to URL
 * validation, which refuses what it does not know. Being too narrow here was a
 * real defect — `ext::sh -c …` matched no scheme, fell through to the folder
 * branch, and was rejected only because no such folder existed. Safe by
 * accident is not safe: the transport must be named and refused, not missed.
 *
 * A Windows drive path keeps its single colon and no slashes, so `C:\work`
 * stays a folder.
 */
export function looksLikeUrl(s) {
	const t = String(s ?? '').trim();
	if (!t) return false;
	if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(t)) return true; // scheme://
	if (t.includes('::')) return true; // git transport helper, e.g. ext::
	return /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:/.test(t); // scp-like
}

export async function addFromPath(db, dir) {
	const target = String(dir ?? '').trim();
	if (!target) return { ok: false, error: 'chemin vide' };
	if (!fs.existsSync(target)) return { ok: false, error: `chemin introuvable : ${target}` };
	if (!fs.statSync(target).isDirectory()) return { ok: false, error: 'ce n’est pas un dossier' };
	// A folder that is not yet a repository is not a refusal: git is how the
	// village isolates agents, so it is set up rather than demanded. Only the
	// remote stays optional — a purely local project is a full society.
	let initialised = false;
	if (!(await isRepo(target))) {
		const init = await initRepo(target);
		if (!init.ok) return { ok: false, error: init.reason };
		initialised = true;
	}

	const info = await readRepoInfo(target);
	if (!info) return { ok: false, error: 'dépôt illisible' };

	// The toplevel is what identifies a society: pointing at a subdirectory of
	// an already-added repository must not create a duplicate.
	const existing = db.societyByPath(info.repoPath);
	if (existing) return { ok: false, error: `déjà présent : « ${existing.name} »` };

	const id = newId();
	db.addSociety({
		id,
		name: info.name,
		repoPath: info.repoPath,
		origin: info.origin,
		defaultBranch: info.defaultBranch,
	});
	return { ok: true, id, name: info.name, origin: info.origin, cloned: false, initialised };
}

export async function addFromUrl(db, url, { root } = {}) {
	const v = validateRemoteUrl(url);
	if (!v.ok) return { ok: false, error: v.reason };

	const cloned = await cloneRepo(v.url, { root });
	if (!cloned.ok) return { ok: false, error: cloned.reason };

	const added = await addFromPath(db, cloned.dest);
	if (!added.ok) {
		// The clone succeeded but the society did not: do not leave a stray
		// checkout behind on disk.
		try {
			fs.rmSync(cloned.dest, { recursive: true, force: true });
		} catch {
			/* best effort */
		}
		return added;
	}
	return { ...added, cloned: true, path: cloned.dest };
}

/** Single entry point: decide by shape rather than making the user choose. */
export async function addSociety(db, input, opts = {}) {
	const s = String(input ?? '').trim();
	if (!s) return { ok: false, error: 'indique un dossier ou une URL' };

	// Refused before routing, because it is neither a URL nor a path: a leading
	// dash is an option-injection attempt, and it must be named as one rather
	// than fall through to "folder not found", which would be the right answer
	// for the wrong reason.
	if (s.startsWith('-')) {
		return { ok: false, error: 'entrée invalide : ne peut pas commencer par « - » (lue comme une option)' };
	}
	if (/[\r\n\0]/.test(s)) {
		return { ok: false, error: 'entrée invalide : caractère de contrôle' };
	}

	return looksLikeUrl(s) ? addFromUrl(db, s, opts) : addFromPath(db, path.resolve(s), opts);
}

/**
 * Removing a society drops it from the village, never from the disk.
 *
 * The repository may be the user's own working copy, added by path. Deleting
 * it because they removed a card would be unforgivable.
 */
export function removeSociety(db, id) {
	const found = db.societies().find((s) => s.id === id);
	if (!found) return { ok: false, error: 'société inconnue' };
	db.removeSociety(id);
	return { ok: true, id, keptOnDisk: found.repoPath };
}
