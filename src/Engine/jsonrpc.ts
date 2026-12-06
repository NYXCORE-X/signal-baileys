import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { createInterface } from 'node:readline'

export interface RpcNotification {
  method: string
  params?: any
}

interface Pending {
  resolve: (v: any) => void
  reject: (e: Error) => void
  timer: ReturnType<typeof setTimeout>
  method: string
}

export class SignalCliError extends Error {
  code: string
  rpcCode?: number
  constructor(message: string, code = 'ERR_SIGNAL_CLI', rpcCode?: number) {
    super(message)
    this.name = 'SignalCliError'
    this.code = code
    this.rpcCode = rpcCode
  }
}

/**
 * A signal-cli process speaking JSON-RPC 2.0 over stdin/stdout, one JSON object per line.
 * Emits:  'notification' (RpcNotification)   and   'exit' (code, signal)
 */
export class RpcProcess extends EventEmitter {
  private child: ChildProcessWithoutNullStreams
  private pending = new Map<string, Pending>()
  private nextId = 1
  private stderrTail: string[] = []
  private exited = false
  readonly exitPromise: Promise<void>

  constructor(binary: string, args: string[], env?: NodeJS.ProcessEnv) {
    super()
    this.child = spawn(binary, args, { stdio: ['pipe', 'pipe', 'pipe'], env: env ?? process.env })

    this.exitPromise = new Promise<void>((resolve) => {
      this.once('exit', () => resolve())
    })

    this.child.on('error', (err: NodeJS.ErrnoException) => {
      const e =
        err.code === 'ENOENT'
          ? new SignalCliError(
              `Could not start "${binary}": program not found. Install signal-cli or set SIGNAL_CLI_PATH.`,
              'ERR_SIGNAL_CLI_MISSING'
            )
          : new SignalCliError(`Could not start "${binary}": ${err.message}`, 'ERR_SIGNAL_CLI_SPAWN')
      this.finish(null, null, e)
    })
    this.child.on('exit', (code, signal) => this.finish(code, signal))

    // an EPIPE on stdin must not crash the host process
    this.child.stdin.on('error', () => {})

    createInterface({ input: this.child.stdout }).on('line', (line) => this.onLine(line))
    createInterface({ input: this.child.stderr }).on('line', (line) => {
      this.stderrTail.push(line)
      if (this.stderrTail.length > 40) this.stderrTail.shift()
    })
  }

  get alive(): boolean {
    return !this.exited
  }

  tail(): string {
    return this.stderrTail.slice(-8).join('\n')
  }

  private finish(code: number | null, signal: NodeJS.Signals | null, err?: Error) {
    if (this.exited) return
    this.exited = true
    const reason =
      err ??
      new SignalCliError(
        `signal-cli stopped (${signal ?? `exit code ${code}`})${this.tail() ? `:\n${this.tail()}` : ''}`,
        'ERR_SIGNAL_CLI_EXITED'
      )
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer)
      p.reject(reason)
      this.pending.delete(id)
    }
    this.emit('exit', code, signal, reason)
  }

  private onLine(line: string) {
    const text = line.trim()
    if (!text || text[0] !== '{') return
    let msg: any
    try {
      msg = JSON.parse(text)
    } catch {
      return
    }
    if (msg.id !== undefined && msg.id !== null && (msg.result !== undefined || msg.error !== undefined)) {
      const p = this.pending.get(String(msg.id))
      if (!p) return
      this.pending.delete(String(msg.id))
      clearTimeout(p.timer)
      if (msg.error) {
        p.reject(new SignalCliError(`${p.method}: ${msg.error.message ?? 'error'}`, 'ERR_SIGNAL_CLI_RPC', msg.error.code))
      } else {
        p.resolve(msg.result)
      }
      return
    }
    if (typeof msg.method === 'string') {
      this.emit('notification', { method: msg.method, params: msg.params } as RpcNotification)
    }
  }

  request<T = any>(method: string, params: Record<string, unknown> = {}, timeoutMs = 60_000): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (this.exited) {
        reject(new SignalCliError('signal-cli is not running', 'ERR_SIGNAL_CLI_EXITED'))
        return
      }
      const id = String(this.nextId++)
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new SignalCliError(`${method}: no answer from signal-cli after ${Math.round(timeoutMs / 1000)}s`, 'ERR_SIGNAL_CLI_TIMEOUT'))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer, method })
      const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params })
      this.child.stdin.write(payload + '\n')
    })
  }

  async close(): Promise<void> {
    if (this.exited) return
    this.child.kill('SIGTERM')
    const killer = setTimeout(() => this.child.kill('SIGKILL'), 4000)
    await this.exitPromise
    clearTimeout(killer)
  }
}
