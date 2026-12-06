import type { SignalEngine } from './types.js'
import { createSignalCliEngine } from './signalcli.js'

/** The default engine drives signal-cli (https://github.com/AsamK/signal-cli). */
export function createDefaultEngine(): SignalEngine {
  return createSignalCliEngine()
}

/** Engines that discover optional features lazily can expose `__probe`; run it if present. */
export async function probeEngine(engine: SignalEngine): Promise<void> {
  const probe = (engine as unknown as { __probe?: () => Promise<void> }).__probe
  if (typeof probe === 'function') await probe()
}
