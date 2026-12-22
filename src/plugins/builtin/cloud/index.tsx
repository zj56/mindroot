import type { Plugin } from '../../types'
import { CloudController, getCloudController, setCloudController } from './controller'
import { CloudPanel } from './CloudPanel'
import { CloudStatus } from './CloudStatus'

/** Keeps your maps in step on every device through a Mindroot account (or a server your organisation runs). Works in the browser and in the app. */
export const cloudPlugin: Plugin = {
  manifest: {
    id: 'mindroot.cloud',
    name: '云同步',
    version: '1.0.0',
    description: '通过 Mindroot 账户在手机、平板和电脑之间保持导图同步。离线也能编辑：重新联网后会自动合并更改。',
    permissions: ['secrets'],
  },
  async activate(ctx) {
    const c = new CloudController(ctx)
    setCloudController(c)
    ctx.settingsPanel.register({ title: '云同步', render: () => <CloudPanel /> })
    ctx.status.register({ id: 'status', order: 11, render: () => <CloudStatus /> })
    await c.init()
  },
  deactivate() {
    getCloudController()?.dispose()
    setCloudController(null)
  },
}
