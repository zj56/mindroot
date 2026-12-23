import type { Plugin } from '../../types'
import { GitHubController, getGitHubController, setGitHubController } from './controller'
import { GitHubPanel } from './GitHubPanel'
import { GitHubStatus } from './GitHubStatus'

/** Keeps the maps in step with a GitHub repository using the user's own token. Works in the browser (IndexedDB). */
export const githubPlugin: Plugin = {
  manifest: {
    id: 'mindroot.github',
    name: 'GitHub 同步',
    version: '1.0.0',
    description: '把导图保存到自己的 GitHub 仓库：网页里的修改可以提交回仓库，也能拉取仓库中的最新版本并合并更改。',
    permissions: ['net', 'secrets'],
  },
  async activate(ctx) {
    const c = new GitHubController(ctx)
    setGitHubController(c)
    ctx.settingsPanel.register({ title: 'GitHub 同步', render: () => <GitHubPanel /> })
    ctx.status.register({ id: 'status', order: 12, render: () => <GitHubStatus /> })
    await c.init()
  },
  deactivate() {
    getGitHubController()?.dispose()
    setGitHubController(null)
  },
}
