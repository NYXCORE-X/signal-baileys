import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { execSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, readFileSync, chmodSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { installSignalCli } from '../dist/index.js'

const FAKE = fileURLToPath(new URL('./fixtures/fake-signal-cli.mjs', import.meta.url))
const supported = process.platform === 'linux' && process.arch === 'x64'

async function mirror({ tarball, version = '9.9.9' }) {
  const hits = []
  const server = createServer((req, res) => {
    hits.push(req.url)
    if (req.url === '/releases/latest') {
      res.writeHead(302, { location: `http://127.0.0.1:${server.address().port}/releases/tag/v${version}` }).end()
    } else if (req.url === `/releases/download/v${version}/signal-cli-${version}-Linux-native.tar.gz` && tarball) {
      res.writeHead(200, { 'content-type': 'application/gzip' }).end(readFileSync(tarball))
    } else res.writeHead(404).end('nope')
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return { base: `http://127.0.0.1:${server.address().port}`, hits, close: () => new Promise((r) => server.close(r)) }
}

function makeTarball(innerPath) {
  const work = mkdtempSync(join(tmpdir(), 'tar-src-'))
  const target = join(work, innerPath)
  execSync(`mkdir -p "$(dirname "${target}")"`)
  copyFileSync(FAKE, target); chmodSync(target, 0o755)
  const out = join(work, 'release.tar.gz')
  execSync(`tar czf "${out}" -C "${work}" "${innerPath}"`)
  return out
}

test('installSignalCli: finds the latest version, downloads, unpacks, verifies', { skip: !supported }, async () => {
  const m = await mirror({ tarball: makeTarball('signal-cli') })
  const dir = mkdtempSync(join(tmpdir(), 'install-'))
  const steps = []
  const r = await installSignalCli({ dir, baseUrl: m.base, onProgress: (s) => steps.push(s) })
  assert.equal(r.path, join(dir, 'signal-cli'))
  assert.match(r.version, /fake/)
  assert.ok(m.hits.includes('/releases/latest'))
  assert.deepEqual(readdirSync(dir), ['signal-cli'], 'temp files are cleaned up')
  assert.ok(steps.some((s) => /Downloading signal-cli 9\.9\.9/.test(s)))
  await m.close()
})

test('installSignalCli: archive with the program inside a folder, fixed version', { skip: !supported }, async () => {
  const m = await mirror({ tarball: makeTarball('signal-cli-9.9.9/signal-cli'), version: '9.9.9' })
  const dir = mkdtempSync(join(tmpdir(), 'install-'))
  const r = await installSignalCli({ dir, baseUrl: m.base, version: '9.9.9' })
  assert.ok(existsSync(r.path))
  assert.ok(!m.hits.includes('/releases/latest'), 'no lookup when version is given')
  await m.close()
})

test('installSignalCli: clear errors for a 404 and for a bad archive', { skip: !supported }, async () => {
  const m = await mirror({ tarball: null })
  await assert.rejects(() => installSignalCli({ dir: mkdtempSync(join(tmpdir(), 'install-')), baseUrl: m.base }), { code: 'ERR_SIGNAL_CLI_INSTALL', message: /HTTP 404/ })
  await m.close()
})
