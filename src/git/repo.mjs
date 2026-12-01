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
 * Who signs a commit we make on the user's behalf.
 *
 * A daemon has no tty, so an unconfigured identity is not a prompt — it is a
 * failed commit. Only the missing half is supplied, so a user who set their
 * name but not their email keeps their name.
 */
async function identityArgs(dir) {
	const [name, email] = await Promise.all([
		git(['config', '--get', 'user.name'], { cwd: dir }),
		git(['config', '--get', 'user.email'], { cwd: dir }),
	]);
	const args = [];
	if (!(name.ok && name.stdout)) args.push('-c', 'user.name=agent-village');
	if (!(email.ok && email.stdout)) args.push('-c', 'user.email=agent-village@localhost');
	return args;
}

/**
 * Turn a plain folder into a repository, so it can become a society.
 *
 * A local project with no remote has always been welcome — `readRepoInfo`
 * returns `origin: null` for it. Having no git at all is the real obstacle,
 * and it is not a formality: the whole isolation model is `git worktree`, one
 * workspace per manager carved from HEAD. No git, nowhere for an agent to work.
 *
 * WHICH IS WHY THE FIRST COMMIT IS PART OF THIS. A repository without a HEAD
 * is worse than no repository: `worktree add` refuses it outright, and a
 * worktree carved from an empty tree would hand the agent an empty project
 * while looking like it worked. So the files that are already there are
 * committed — respecting any .gitignore, since staging is git's own `add -A`.
 *
 * On failure the folder is left exactly as it was found: a half-made `.git`
 * next to an error message is a trap for the next attempt.
 */
export async function initRepo(dir) {
	const gitDir = path.join(dir, '.git');
	const preexisting = fs.existsSync(gitDir);

	const init = await git(['init', '-q', '-b', 'main'], { cwd: dir, timeout: 60_000 });
	// `-b` arrived in git 2.28. An older git still initialises, just on whatever
	// default branch name it was built with — which defaultBranchOf will read.
	if (!init.ok) {
		const plain = await git(['init', '-q'], { cwd: dir, timeout: 60_000 });
		if (!plain.ok) {
			return { ok: false, reason: shortGitError(plain, 'git init a échoué') };
		}
	}

	const undo = () => {
		if (preexisting) return;
		try {
			fs.rmSync(gitDir, { recursive: true, force: true });
		} catch {
			/* better a stray .git than a failure that fails */
		}
	};

	// Staging a project that ships its node_modules is minutes of work, not
	// seconds; the default two-minute budget is not enough to be sure.
	const add = await git(['add', '-A'], { cwd: dir, timeout: 10 * 60_000 });
	if (!add.ok) {
		undo();
		return { ok: false, reason: shortGitError(add, 'aucun fichier n’a pu être ajouté') };
	}

	// --allow-empty covers the empty folder, which is the common case for a
	// project that is about to be started rather than adopted.
	const commit = await git(
		[...(await identityArgs(dir)), 'commit', '-q', '--allow-empty', '-m', 'Initial commit'],
		{ cwd: dir, timeout: 10 * 60_000 },
	);
	if (!commit.ok) {
		undo();
		return { ok: false, reason: shortGitError(commit, 'le commit initial a échoué') };
	}

	const files = await git(['ls-files'], { cwd: dir });
	return {
		ok: true,
		initialised: true,
		committed: files.ok && files.stdout ? files.stdout.split('\n').filter(Boolean).length : 0,
	};
}

/** git's last line, which is the one that says what went wrong. */
function shortGitError(r, fallback) {
	const raw = (r.stderr || r.error || '').split('\n').filter(Boolean).pop();
	return raw ? `${fallback} : ${raw.slice(0, 200)}` : fallback;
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
