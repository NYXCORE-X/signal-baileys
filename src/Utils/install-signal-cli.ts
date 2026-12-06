import { execFile } from 'node:child_process'
import { chmod, mkdir, rm, readdir, rename, stat } from 'node:fs/promises'
import { createWriteStream } from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { signalCliVersion, SignalCliError } from '../Engine/signalcli.js'

export interface InstallSignalCliOptions {
  /** Folder to put the program in (created if needed). The result is <dir>/signal-cli */
  dir: string
  /** Version like "0.14.0". Default: the latest GitHub release. */
  version?: string
  /** Base GitHub URL. Only change this for tests or a mirror. */
  baseUrl?: string
  /** Called with short progress messages. */
  onProgress?: (message: string) => void
}

const DEFAULT_BASE = 'https://github.com/AsamK/signal-cli'

async function latestVersion(base: string): Promise<string> {
  const res = await fetch(`${base}/releases/latest`, { redirect: 'manual' })
  const location = res.headers.get('location') ?? ''
  const m = location.match(/\/tag\/v?([0-9][^/?#]*)$/)
  if (!m) {
    throw new SignalCliError(`Could not find the latest signal-cli version (HTTP ${res.status}).`, 'ERR_SIGNAL_CLI_INSTALL')
  }
  return m[1]
}

function run(cmd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, (err, _out, stderr) => (err ? reject(new Error(String(stderr || err.message).trim())) : resolve()))
  })
}

/**
 * Download the single-file Linux build of signal-cli (no Java needed) into `dir`.
 * Only works on Linux x86_64. On other systems install signal-cli yourself (see docs/SIGNAL-CLI.md).
 * Returns the path to the program and its version.
 */
export async function installSignalCli(options: InstallSignalCliOptions): Promise<{ path: string; version: string }> {
  const say = options.onProgress ?? (() => {})
  if (process.platform !== 'linux' || process.arch !== 'x64') {
    throw new SignalCliError(
      `Automatic install only supports Linux x86_64 (this is ${process.platform} ${process.arch}). Install signal-cli yourself and set SIGNAL_CLI_PATH. See docs/SIGNAL-CLI.md.`,
      'ERR_SIGNAL_CLI_INSTALL'
    )
  }
  const base = options.baseUrl ?? DEFAULT_BASE
  await mkdir(options.dir, { recursive: true })

  const version = options.version ?? (say('Looking up the latest signal-cli…'), await latestVersion(base))
  const url = `${base}/releases/download/v${version}/signal-cli-${version}-Linux-native.tar.gz`
  say(`Downloading signal-cli ${version}…`)
  const res = await fetch(url)
  if (!res.ok || !res.body) {
    throw new SignalCliError(`Download failed (HTTP ${res.status}) from ${url}`, 'ERR_SIGNAL_CLI_INSTALL')
  }

  const tarPath = join(options.dir, `signal-cli-${version}.tar.gz`)
  const extractDir = join(options.dir, `.extract-${process.pid}`)
  try {
    await pipeline(Readable.fromWeb(res.body as any), createWriteStream(tarPath))
    say('Unpacking…')
    await rm(extractDir, { recursive: true, force: true })
    await mkdir(extractDir, { recursive: true })
    await run('tar', ['xzf', tarPath, '-C', extractDir])

    // the archive holds one file called "signal-cli" (possibly inside a folder)
    const found = await findFile(extractDir, 'signal-cli')
    if (!found) throw new SignalCliError('The download did not contain a "signal-cli" program.', 'ERR_SIGNAL_CLI_INSTALL')
    const target = join(options.dir, 'signal-cli')
    await rm(target, { force: true })
    await rename(found, target)
    await chmod(target, 0o755)

    const installed = await signalCliVersion(target)
    say(`Installed ${installed}`)
    return { path: target, version: installed }
  } finally {
    await rm(tarPath, { force: true }).catch(() => {})
    await rm(extractDir, { recursive: true, force: true }).catch(() => {})
  }
}

async function findFile(dir: string, name: string): Promise<string | null> {
  for (const entry of await readdir(dir)) {
    const p = join(dir, entry)
    const st = await stat(p)
    if (st.isDirectory()) {
      const inner = await findFile(p, name)
      if (inner) return inner
    } else if (entry === name) return p
  }
  return null
}
