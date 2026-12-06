import { createRequire } from 'node:module'
import pino from 'pino'

export const DEFAULT_CONNECTION_CONFIG = {
  version: [0, 1, 0] as [number, number, number],
  browser: ['Signal Baileys', 'Chrome', '1.0.0'] as [string, string, string],
  printQRInTerminal: false,
  markOnlineOnConnect: true,
}

/** pino-pretty is an optionalDependency; only use it when it is actually installed. */
function hasPinoPretty(): boolean {
  try {
    createRequire(import.meta.url).resolve('pino-pretty')
    return true
  } catch {
    return false
  }
}

export function makeLogger(level: pino.Level = 'info') {
  const pretty = process.env.NODE_ENV !== 'production' && hasPinoPretty()
  return pino({
    level,
    transport: pretty ? { target: 'pino-pretty', options: { colorize: true } } : undefined,
  })
}
