/**
 * The wire contract, transcribed from `src/model/world.mjs`.
 *
 * The daemon stays in plain `.mjs`: this file is the frontend's reading of the
 * projection it receives, not a shared source of truth. Nothing here is
 * enforced at runtime — if `world.mjs` changes shape, this must follow.
 */

/**
 * `orphan` is deliberately distinct from `idle`: idle means nothing to do,
 * orphan means there is something to do about it. It carries a wake affordance.
 */
export type AgentState =
  | 'working'
  | 'thinking'
  | 'idle'
  | 'blocked'
  | 'done'
  | 'preparing'
  | 'orphan'
  | 'crashed';

export type BlockerKind = 'question' | 'permission';

/**
 * Why an agent is waiting. `hash` is what makes one blocker one notification:
 * alerts fire on hash transition, never per tick (RFC §3.11).
 */
export interface Blocker {
  kind: BlockerKind;
  label: string;
  hash: string;
}

/** A subagent. Derived entirely from transcripts, never persisted. */
export interface Subagent {
  id: string;
  name: string;
  description: string;
  agentType: string;
  model: string;
  color: string;
  state: AgentState;
  action: string | null;
  ageMs: number;
  blocker: Blocker | null;
}

export interface Manager {
  id: string;
  sessionId: string;
  title: string | null;
  mission: string | null;
  branch: string | null;
  worktreePath: string | null;
  model: string | null;
  state: AgentState;
  action: string | null;
  ageMs: number;
  blocker: Blocker | null;
  color: string;
  /** False for sessions started outside the app: readable, not driveable. */
  driveable: boolean;
  subagents: Subagent[];
}

export interface Society {
  id: string;
  name: string;
  repoPath: string | null;
  origin: string | null;
  defaultBranch: string | null;
  /** False for the read-only buckets that group external sessions. */
  managed: boolean;
  /** Subagent templates this society hires with — a subset of the library. */
  agents?: string[];
  managers: Manager[];
}

export interface Counts {
  total: number;
  working: number;
  blocked: number;
  idle: number;
  done: number;
  thinking: number;
  preparing: number;
  orphan: number;
}

export interface World {
  now: number;
  societies: Society[];
  counts: Counts;
}

/** What the character component renders — a manager or a subagent alike. */
export interface Renderable {
  id: string;
  name: string;
  state: AgentState;
  action: string | null;
  color: string;
  blocker: Blocker | null;
  agentType?: string;
  model?: string | null;
  description?: string;
}

// ------------------------------------------------------------------ messages

export type OutboundMessage =
  | { type: 'ping' }
  | { type: 'society:list' }
  | { type: 'society:add'; target: string }
  | { type: 'society:remove'; id: string }
  | { type: 'society:setAgents'; societyId: string; names: string[] }
  | { type: 'manager:hire'; societyId: string; mission: string; agents?: string[] }
  | { type: 'manager:agents'; managerId: string }
  | { type: 'manager:agentAdd'; managerId: string; name: string }
  | { type: 'manager:agentRemove'; managerId: string; name: string }
  | { type: 'manager:reload'; managerId: string }
  | { type: 'agent:list' }
  | { type: 'agent:get'; name: string }
  | { type: 'agent:save'; agent: AgentTemplate }
  | { type: 'agent:remove'; name: string }
  | { type: 'agent:discover'; societyId: string }
  | { type: 'agent:import'; societyId: string; names: string[] }
  | { type: 'manager:stop'; managerId: string }
  | { type: 'manager:wake'; managerId: string }
  | { type: 'manager:summary'; managerId: string }
  | { type: 'manager:changes'; managerId: string }
  | { type: 'manager:tree'; managerId: string }
  | { type: 'manager:fileDiff'; managerId: string; path: string }
  | { type: 'manager:dismiss'; managerId: string; force?: boolean }
  | { type: 'pty:input'; managerId: string; data: string }
  | { type: 'pty:resize'; managerId: string; cols: number; rows: number }
  | { type: 'pty:attach'; managerId: string };

/**
 * A subagent template — the `.claude/agents/*.md` file, split for editing.
 * `raw` is the source of truth; the rest is what the form shows.
 */
export interface AgentTemplate {
  name: string;
  description: string;
  model: string;
  color: string;
  body: string;
  raw?: string;
}

export interface AgentListReply extends Reply {
  agents?: AgentTemplate[];
}

/** Every reply carries `ok`; the rest depends on the message. */
export interface Reply {
  ok: boolean;
  error?: string;
  [key: string]: unknown;
}

export interface SummaryReply extends Reply {
  branch?: string;
  commits?: string[];
  /** Committed work only: `base...HEAD`. Empty for a mission still in flight. */
  stat?: string;
  files?: string[];
  /** Staged and unstaged against HEAD — what the agent has done but not committed. */
  workingStat?: string;
  /** No diff will ever show these, so they are listed on their own. */
  untracked?: string[];
  dirty?: boolean;
  dirtyCount?: number;
}

export interface DismissReply extends Reply {
  needsConfirm?: boolean;
  reason?: 'dirty' | 'unmerged';
  count?: number;
}

/** `U` is untracked — a file git has never seen, so no diff mentions it. */
export type ChangeStatus = 'A' | 'M' | 'D' | 'R' | 'C' | 'U';

export interface ChangedFile {
  path: string;
  status: ChangeStatus;
  insertions: number | null;
  deletions: number | null;
  binary: boolean;
}

export interface ChangesReply extends Reply {
  base?: string;
  branch?: string;
  files?: ChangedFile[];
}

/** Every file in the project; `status` is present only on the changed ones. */
export interface TreeFile {
  path: string;
  status?: ChangeStatus;
  insertions?: number | null;
  deletions?: number | null;
}

export interface TreeReply extends Reply {
  base?: string;
  branch?: string;
  files?: TreeFile[];
  truncated?: boolean;
  total?: number;
}

export interface FileDiffReply extends Reply {
  path?: string;
  diff?: string;
  untracked?: boolean;
  tooLarge?: boolean;
  size?: number;
}

export interface AttachReply extends Reply {
  buffer?: string;
  live?: boolean;
}

export interface AddSocietyReply extends Reply {
  name?: string;
  cloned?: boolean;
}

/** A blocker worth telling the user about, pushed on the `alert` event. */
export interface AlertEvent {
  society: string;
  agent: string;
  blocker: Blocker;
}

/** What piled up while no page was open, replayed once on connect. */
export type BacklogEvent = AlertEvent[];

export interface PtyEvent {
  managerId: string;
  chunk: string;
}
