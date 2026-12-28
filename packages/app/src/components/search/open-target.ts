import type { CommandLog } from '@wdio/devtools-shared'

import { emit } from '../../controller/keyboard.js'

/** Makes `command` the shown action, as a click on its row does; the player's clock follows it. */
export const showCommand = (command: CommandLog): void =>
  emit('show-command', { command })
