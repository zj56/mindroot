import type { Plugin } from '../types'
import { syncPlugin } from './sync'
import { cloudPlugin } from './cloud'
import { aiPlugin } from './ai'
import { collabPlugin } from './collab'

/** Plugins that ship with the app. They use the same API as installed plugins. */
export const builtinPlugins: Plugin[] = [syncPlugin, cloudPlugin, aiPlugin, collabPlugin]
