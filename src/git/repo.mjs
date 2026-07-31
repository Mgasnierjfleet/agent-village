/**
 * Git operations.
 *
 * Every command is spawned with an argument array and no shell. A mission, a
 * branch name and a remote URL are all user text that ends up next to a
 * command line; interpolating them into a string would be the whole ballgame.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { reposRoot } from './roots.mjs';

/** Run git without a shell. Never rejects on a non-zero exit; returns it. */
export function git(args, { cwd, timeout = 120_000, env } = {}) {
	return new Promise((resolve) => {
		execFile(
			'git',
			args,
			{
				cwd,
				timeout,
				maxBuffer: 32 * 1024 * 1024,
				windowsHide: true,
				env: {
					...process.env,
					// Never block on a credential prompt: the daemon has no tty to
					// answer it, so the call would hang until the timeout.
					GIT_TERMINAL_PROMPT: '0',
					GIT_ASKPASS: '',
					...env,
				},
			},
			(err, stdout, stderr) => {
				resolve({
					ok: !err,
					code: err?.code ?? 0,
					stdout: String(stdout ?? '').trim(),
					stderr: String(stderr ?? '').trim(),
					error: err ? String(err.message) : null,
				});
			},
		);
	});
}

/**
 * A remote URL is potential code, not an inert string.
 *
 * `git clone ext::sh -c '<command>'` executes that command: the ext transport
 * is a documented remote-code-execution vector. A URL beginning with `-` is
 * read as an option instead of a URL, which reopens the same door through
 * `--upload-pack`. Both are refused here, and `protocol.ext.allow=never` is
 * passed at the call site as a second line of defence.
 */
export function validateRemoteUrl(raw) {
	const url = String(raw ?? '').trim();
	if (!url) return { ok: false, reason: 'URL vide' };
	if (url.startsWith('-')) {
		return { ok: false, reason: 'une URL ne peut pas commencer par « - » (lue comme une option)' };
	}
	if (/[\r\n\0]/.test(url)) return { ok: false, reason: 'URL contenant un caractère de contrôle' };

	// scp-like form: git@host:owner/repo.git
	if (/^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[^\s]+$/.test(url)) return { ok: true, url };

	let parsed;
	try {
		parsed = new URL(url);
	} catch {
		return { ok: false, reason: 'URL illisible' };
	}
	const allowed = new Set(['https:', 'ssh:', 'git:']);
	if (!allowed.has(parsed.protocol)) {
		return {
			ok: false,
			reason: `protocole « ${parsed.protocol.replace(':', '')} » refusé — seuls https, ssh et git sont acceptés`,
		};
	}
	return { ok: true, url };
}

export async function isRepo(dir) {
	if (!dir || !fs.existsSync(dir)) return false;
	const r = await git(['rev-parse', '--is-inside-work-tree'], { cwd: dir, timeout: 15_000 });
	return r.ok && r.stdout === 'true';
}

/**
 * Default branch, best effort.
 *
 * `origin/HEAD` is the truth when it exists, but it is only populated by a
 * clone — a repository initialised locally will not have it, hence the
 * fallbacks rather than a failure.
 */
export async function defaultBranchOf(dir) {
	const head = await git(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], { cwd: dir });
	if (head.ok && head.stdout) return head.stdout.replace(/^origin\//, '');
	for (const candidate of ['main', 'master']) {
		const v = await git(['rev-parse', '--verify', '--quiet', candidate], { cwd: dir });
		if (v.ok && v.stdout) return candidate;
	}
	const cur = await git(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: dir });
	return cur.ok && cur.stdout && cur.stdout !== 'HEAD' ? cur.stdout : 'main';
}

export async function readRepoInfo(dir) {
	const root = await git(['rev-parse', '--show-toplevel'], { cwd: dir });
	if (!root.ok) return null;
	const repoPath = path.resolve(root.stdout);
	const origin = await git(['remote', 'get-url', 'origin'], { cwd: repoPath });
	return {
		repoPath,
		name: path.basename(repoPath),
		// A purely local repository has no origin. That is a legitimate society,
		// not an error.
		origin: origin.ok && origin.stdout ? origin.stdout : null,
		defaultBranch: await defaultBranchOf(repoPath),
	};
}

const slug = (s) =>
	String(s)
		.replace(/\.git$/, '')
		.split(/[\\/]/)
		.filter(Boolean)
		.pop()
		.replace(/[^A-Za-z0-9._-]/g, '-')
		.slice(0, 40) || 'repo';

/** Clone into the short root, so worktrees carved from it keep their headroom. */
export async function cloneRepo(rawUrl, { root, onProgress } = {}) {
	const v = validateRemoteUrl(rawUrl);
	if (!v.ok) return { ok: false, reason: v.reason };

	const dir = reposRoot(root);
	fs.mkdirSync(dir, { recursive: true });
	let dest = path.join(dir, slug(v.url));
	let n = 1;
	while (fs.existsSync(dest)) dest = path.join(dir, `${slug(v.url)}-${++n}`);

	onProgress?.(`clonage de ${v.url}…`);
	const r = await git(
		// `--` closes the option list: even a URL that slipped past validation
		// cannot be read as a flag from here on.
		['-c', 'protocol.ext.allow=never', 'clone', '--progress', '--', v.url, dest],
		{ timeout: 15 * 60_000 },
	);
	if (!r.ok) {
		try {
			fs.rmSync(dest, { recursive: true, force: true });
		} catch {
			/* leave the debris rather than fail the failure */
		}
		return { ok: false, reason: cloneFailureReason(r) };
	}
	return { ok: true, dest };
}

function cloneFailureReason(r) {
	const err = `${r.stderr}\n${r.error ?? ''}`;
	if (/could not resolve host|Could not resolve/i.test(err)) return 'hôte introuvable (réseau ?)';
	if (/Authentication failed|could not read Username|Permission denied/i.test(err)) {
		return 'authentification refusée — dépôt privé ?';
	}
	if (/not found|Repository not found/i.test(err)) return 'dépôt introuvable';
	if (/timed out|ETIMEDOUT/i.test(err)) return 'délai dépassé';
	return (r.stderr || r.error || 'échec du clonage').split('\n').slice(-1)[0].slice(0, 200);
}
