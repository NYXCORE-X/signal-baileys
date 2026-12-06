import type { SignalEngine } from './types.js'

/**
 * Built-in engine: loads the optional native package lazily, so it is only needed
 * when you do NOT pass your own `engine`. Install with: npm i @milady/signal-native
 */
const NATIVE_PACKAGE = '@milady/signal-native'

export function createDefaultEngine(): SignalEngine {
  let mod: any = null
  const load = async () => {
    if (mod) return mod
    try {
      // variable specifier: no hard dependency, resolved at runtime only
      mod = await import(NATIVE_PACKAGE)
    } catch (cause) {
      const err = new Error(
        'No Signal engine available. Pass your own `engine` to makeSignalSocket, ' +
          `or install the default one: npm install ${NATIVE_PACKAGE}`
      )
      ;(err as any).code = 'ERR_SIGNAL_NO_ENGINE'
      ;(err as any).cause = cause
      throw err
    }
    return mod
  }
  const call =
    (fn: string) =>
    async (...args: any[]) =>
      (await load())[fn](...args)
  const optional = (fn: string) => {
    // cannot know synchronously whether the native build has it; resolved via probeEngine()
    return call(fn)
  }

  const engine: SignalEngine = {
    name: 'native-default',
    link: call('linkDevice'),
    finishLink: call('finishLink'),
    register: call('register'),
    confirmRegistration: call('confirmRegistration'),
    receiveMessages: call('receiveMessages'),
    stopReceiving: call('stopReceiving'),
    sendMessage: call('sendMessage'),
    sendGroupMessage: call('sendGroupMessage'),
    sendReaction: call('sendReaction'),
    getProfile: call('getProfile'),
    listContacts: call('listContacts'),
    listGroups: call('listGroups'),
  }

  // Optional methods are attached only after we know the native build really has them.
  ;(engine as any).__probe = async () => {
    const m = await load()
    for (const fn of [
      'downloadAttachment',
      'sendMessageWithAttachment',
      'sendGroupMessageWithAttachment',
      'sendTyping',
      'sendReadReceipt',
      'sendDeleteMessage',
    ]) {
      if (typeof m[fn] === 'function') (engine as any)[fn] = optional(fn)
    }
  }
  return engine
}

/** Run an engine's optional-feature probe, if it has one (the default engine does). */
export async function probeEngine(engine: SignalEngine): Promise<void> {
  const probe = (engine as any).__probe
  if (typeof probe === 'function') await probe()
}
