import { create } from 'zustand'
import type { GitHubSyncResult } from '../../../sync/github'

export interface GitHubSettings {
  owner: string
  repo: string
  branch: string
  /** Folder in the repository for map files; images go to `<dir>/assets/`. */
  dir: string
  /** Master switch for automatic sync. */
  enabled: boolean
  /** Keep the token in this browser (localStorage) so it survives a restart. Off: only this tab (sessionStorage). */
  rememberToken: boolean
  /** Minutes between automatic syncs. 0 = never on a timer. */
  intervalMin: number
  /** Sync about a minute after you stop editing. */
  onChange: boolean
}

export const DEFAULTS: GitHubSettings = {
  owner: 'zj56',
  repo: 'mindroot',
  branch: 'main',
  dir: 'maps',
  enabled: false,
  rememberToken: true,
  intervalMin: 0,
  onChange: true,
}

export type GitHubPhase = 'off' | 'idle' | 'syncing' | 'error'

interface GitHubState {
  settings: GitHubSettings
  loaded: boolean
  /** A token is available for this tab (in the tab session or, when remembered, in this browser). */
  hasToken: boolean
  phase: GitHubPhase
  /** What the current run is doing, shown while syncing. */
  progress: string | null
  lastSyncAt: number | null
  lastResult: GitHubSyncResult | null
  error: string | null
}

export const useGitHub = create<GitHubState>(() => ({
  settings: DEFAULTS,
  loaded: false,
  hasToken: false,
  phase: 'off',
  progress: null,
  lastSyncAt: null,
  lastResult: null,
  error: null,
}))

export const TOKEN_KEY = 'token'
export const TOKEN_STORAGE_KEY = 'mr.github.token'

/** Repository/branch/folder the merge bases belong to. */
export function namespaceOf(s: Pick<GitHubSettings, 'owner' | 'repo' | 'branch' | 'dir'>): string {
  return `${s.owner}/${s.repo}@${s.branch}:${s.dir}`
}
