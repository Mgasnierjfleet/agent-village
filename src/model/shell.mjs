/**
 * A real shell, in a manager's worktree.
 *
 * THE TERMINAL IN THIS APP IS NOT A SHELL. It is the agent's Claude Code
 * session: what you type there is a message to the agent, not a command. So
 * when an agent ends its work with "now run `git push -u origin …`", there was
 * nowhere in the whole application to run it — the one thing the PRD promised
 * would never happen ("piloter sans quitter l'app").
 *
 * The fix costs almost nothing, because the daemon already owns a pool of
 * pseudo-terminals and the page already knows how to draw one: a shell is just
 * another process in that pool, under an id of its own.
 */
import { onPath } from './open.mjs';

/**
 * The shell's id in the PTY pool.
 *
 * Prefixed, and that prefix is load-bearing: `livePtys` is compared against
 * MANAGER ids to decide who is orphaned, and a shell answering to its
 * manager's id would make a dead session look alive.
 */
export function shellId(managerId) {
	return `sh:${managerId}`;
}

export function isShellId(id) {
	return typeof id === 'string' && id.startsWith('sh:');
}

export function managerOfShell(id) {
	return isShellId(id) ? id.slice(3) : null;
}

/**
 * Which shell to start.
 *
 * PowerShell on Windows rather than `cmd.exe`: it is what this machine's user
 * already types, and the agents' instructions are written for it. `-NoLogo`
 * because a copyright banner is not information. Elsewhere, whatever `$SHELL`
 * says, interactive so that the profile and the prompt are there.
 */
export function resolveShell({ platform = process.platform, env = process.env } = {}) {
	if (platform === 'win32') {
		if (onPath('pwsh')) return { bin: 'pwsh.exe', args: ['-NoLogo'] };
		return { bin: 'powershell.exe', args: ['-NoLogo'] };
	}
	return { bin: env.SHELL || '/bin/bash', args: ['-i'] };
}
