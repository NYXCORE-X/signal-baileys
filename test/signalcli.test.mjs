import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, appendFileSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { makeSignalSocket, createSignalCliEngine, signalCliVersion, looksLikeGroupId } from '../dist/index.js'

const FAKE = fileURLToPath(new URL('./fixtures/fake-signal-cli.mjs', import.meta.url))
const logger = { info() {}, warn() {}, error() {}, debug() {}, trace() {}, child() { return this } }
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (fn, ms = 4000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = fn(); if (v) return v; await wait(20) } throw new Error('timed out waiting') }

const openSockets = []
after(async () => { for (const s of openSockets) await s.end().catch(() => {}) })

const GROUP = 'R3JvdXBJZEJhc2U2NEdyb3VwSWRCYXNlNjQ9'
const ME = '+15550001111'

function setup(env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'sc-test-'))
  const engine = createSignalCliEngine({ binary: FAKE, env: { ...process.env, ...env } })
  const sock = makeSignalSocket({ auth: dir, engine, logger, reconnectDelayMs: 30 })
  const cfg = join(dir, 'signal-cli')
  const calls = () => (existsSync(join(cfg, 'calls.jsonl')) ? readFileSync(join(cfg, 'calls.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
  const inbox = (env) => appendFileSync(join(cfg, 'inbox.jsonl'), JSON.stringify(env) + '\n')
  openSockets.push(sock)
  const got = []
  const events = []
  sock.ev.on('messages.upsert', (m) => got.push(...m))
  sock.ev.on('connection.update', (u) => events.push(u))
  return { dir, cfg, engine, sock, calls, inbox, got, events }
}

async function linked(env) {
  const t = setup(env)
  await t.sock.connect()
  await until(() => t.events.some((e) => e.connection === 'open'))
  return t
}

test('signalCliVersion and a missing program', async () => {
  assert.match(await signalCliVersion(FAKE), /fake/)
  await assert.rejects(() => signalCliVersion('/no/such/signal-cli'), { code: 'ERR_SIGNAL_CLI_MISSING' })
})

test('looksLikeGroupId tells groups from people', () => {
  assert.equal(looksLikeGroupId(GROUP), true)
  assert.equal(looksLikeGroupId('+15551234567'), false)
  assert.equal(looksLikeGroupId('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'), false)
})

test('linking: QR url is emitted, account is saved, session opens', async () => {
  const t = await linked()
  const qr = t.events.find((e) => e.qr)
  assert.match(qr.qr, /^sgnl:\/\/linkdevice\?uuid=/)
  assert.equal(t.events.at(-1).connection, 'open')
  assert.ok(t.events.some((e) => e.isNewLogin))
  assert.equal(t.sock.user?.phoneNumber, ME)
  const saved = JSON.parse(readFileSync(join(t.dir, 'signal-cli-account.json'), 'utf8'))
  assert.equal(saved.number, ME)
  assert.equal(t.calls().find((c) => c.method === 'finishLink').params.deviceName, 'Signal Baileys')
  await t.sock.end()
})

test('linking works when accounts.json is not available (listAccounts fallback)', async () => {
  const t = await linked({ FAKE_NO_ACCOUNTS_FILE: '1' })
  assert.equal(t.sock.user?.phoneNumber, ME)
  await t.sock.end()
})

test('restart: an existing session reopens without a new QR', async () => {
  const t = await linked()
  await t.sock.end()
  const engine2 = createSignalCliEngine({ binary: FAKE })
  const sock2 = makeSignalSocket({ auth: t.dir, engine: engine2, logger })
  const ev2 = []
  sock2.ev.on('connection.update', (u) => ev2.push(u))
  await sock2.connect()
  await until(() => ev2.some((e) => e.connection === 'open'))
  assert.equal(ev2.some((e) => e.qr), false)
  assert.equal(ev2.some((e) => e.isNewLogin), false)
  await sock2.end()
})

test('receive: text, group text, reaction, attachment; ignores typing, receipts and own sync', async () => {
  const t = await linked()
  t.inbox({ sourceUuid: 'u-ann', sourceNumber: '+15552223333', timestamp: 1000, dataMessage: { timestamp: 1000, message: 'hello' } })
  t.inbox({ sourceUuid: 'u-ann', timestamp: 1001, dataMessage: { timestamp: 1001, message: 'hi group', groupInfo: { groupId: GROUP, type: 'DELIVER' } } })
  t.inbox({ sourceUuid: 'u-bob', timestamp: 1002, dataMessage: { timestamp: 1002, reaction: { emoji: '🔥', targetAuthorUuid: 'u-ann', targetSentTimestamp: 1000, isRemove: false } } })
  t.inbox({ sourceUuid: 'u-bob', timestamp: 1003, dataMessage: { timestamp: 1003, reaction: { emoji: '🔥', targetSentTimestamp: 1000, isRemove: true } } })
  t.inbox({ sourceUuid: 'u-ann', timestamp: 1004, typingMessage: { action: 'STARTED' } })
  t.inbox({ sourceUuid: 'u-ann', timestamp: 1005, receiptMessage: { type: 'READ', timestamps: [1000] } })
  t.inbox({ sourceUuid: ME, timestamp: 1006, syncMessage: { sentMessage: { destination: 'x', message: 'from my phone' } } })
  t.inbox({ sourceUuid: 'u-ann', timestamp: 1007, dataMessage: { timestamp: 1007, attachments: [{ contentType: 'image/png', filename: 'a.png', size: 42, id: 'att-1' }] } })
  await until(() => t.got.length >= 4)
  await wait(100)
  assert.equal(t.got.length, 4, 'exactly text, group text, one reaction, one attachment')
  const [dm, grp, react, att] = t.got
  assert.equal(dm.message.conversation, 'hello')
  assert.equal(dm.key.remoteJid, 'u-ann@s.signal')
  assert.equal(grp.key.remoteJid, `${GROUP}@g.us`)
  assert.equal(react.isReaction, true)
  assert.equal(react.message.reactionMessage.text, '🔥')
  assert.equal(react.message.reactionMessage.key.id, '1000')
  assert.equal(att.message.imageMessage.fileName, 'a.png')
  assert.equal(att.attachments[0].downloadAvailable, true)
  await t.sock.end()
})

test('send: direct, group, reaction (author lookup), typing, read receipt, delete', async () => {
  const t = await linked()
  const r = await t.sock.sendMessage('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee@s.signal', { text: 'hey' })
  assert.ok(r.timestamp > 0)
  await t.sock.sendMessage(`${GROUP}@g.us`, { text: 'to group' })
  t.inbox({ sourceUuid: 'u-ann', timestamp: 2000, dataMessage: { timestamp: 2000, message: 'react to me', groupInfo: { groupId: GROUP } } })
  await until(() => t.got.length === 1)
  await t.sock.sendMessage(`${GROUP}@g.us`, { react: { text: '👍', key: { id: '2000', remoteJid: `${GROUP}@g.us` } } })
  await t.sock.sendMessage('u-ann@s.signal', { react: { text: '❤️', key: { id: '2000', remoteJid: 'u-ann@s.signal' } } })
  await t.sock.sendTyping('u-ann@s.signal', true)
  await t.sock.sendTyping(`${GROUP}@g.us`, false)
  await t.sock.readMessages([{ remoteJid: 'u-ann@s.signal', id: '2000' }])
  await t.sock.deleteMessage('u-ann@s.signal', { id: String(r.timestamp) })
  const c = t.calls()
  const by = (m) => c.filter((x) => x.method === m).map((x) => x.params)
  assert.deepEqual(by('send')[0], { recipient: ['aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'], message: 'hey' })
  assert.deepEqual(by('send')[1], { groupId: GROUP, message: 'to group' })
  assert.deepEqual(by('sendReaction')[0], { groupId: GROUP, emoji: '👍', targetAuthor: 'u-ann', targetTimestamp: 2000 })
  assert.deepEqual(by('sendReaction')[1], { recipient: ['u-ann'], emoji: '❤️', targetAuthor: 'u-ann', targetTimestamp: 2000 })
  assert.deepEqual(by('sendTyping'), [{ recipient: ['u-ann'], stop: false }, { groupId: GROUP, stop: true }])
  assert.deepEqual(by('sendReceipt'), [{ recipient: ['u-ann'], targetTimestamp: [2000], type: 'read' }])
  assert.equal(by('remoteDelete')[0].targetTimestamp, r.timestamp)
  assert.equal(t.sock.capabilities.typing && t.sock.capabilities.readReceipts && t.sock.capabilities.delete, true)
  await t.sock.end()
})

test('reacting in a group to a message we never saw explains why it cannot', async () => {
  const t = await linked()
  await assert.rejects(
    () => t.sock.sendMessage(`${GROUP}@g.us`, { react: { text: '👍', key: { id: '999', remoteJid: `${GROUP}@g.us` } } }),
    { code: 'ERR_SIGNAL_REACTION_TARGET' }
  )
  await t.sock.end()
})

test('errors from signal-cli reach the caller', async () => {
  const t = await linked()
  await assert.rejects(() => t.sock.downloadAttachment({ contentType: 'image/png', raw: { id: 'missing' } }), /ENOENT|not found/i)
  await t.sock.end()
})

test('contacts and groups are mapped', async () => {
  const t = await linked()
  const contacts = await t.sock.fetchContacts()
  assert.deepEqual(contacts[0], { uuid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', phoneNumber: '+15552223333', name: 'Ada' })
  assert.equal(contacts[1].name, 'Bob')
  const groups = await t.sock.fetchGroups()
  assert.deepEqual(groups[0], { id: GROUP, name: 'Test Group', description: 'desc', membersCount: 3 })
  await t.sock.end()
})

test('attachments: download through signal-cli, send files', async () => {
  const t = await linked()
  const buf = await t.sock.downloadAttachment({ contentType: 'image/png', fileName: 'a.png', size: 5, raw: { id: 'att-9' } })
  assert.equal(buf.toString(), 'file:att-9')
  const file = join(t.dir, 'pic.png'); writeFileSync(file, 'x')
  assert.equal(t.sock.capabilities.upload, true)
  await t.sock.sendMessage('u-ann@s.signal', { image: { url: file }, caption: 'look' })
  await t.sock.sendMessage(`${GROUP}@g.us`, { document: { url: file, fileName: 'pic.png' } })
  const sends = t.calls().filter((c) => c.method === 'send').map((c) => c.params)
  assert.equal(sends[0].message, 'look')
  assert.equal(sends[0].attachment.length, 1)
  assert.equal(sends[1].groupId, GROUP)
  assert.equal(sends[1].message, undefined)
  await t.sock.end()
})

test('signal-cli crashes: the socket reconnects and keeps receiving', async () => {
  const t = await linked()
  t.inbox({ sourceUuid: 'u-ann', timestamp: 3000, dataMessage: { timestamp: 3000, message: 'before' } })
  await until(() => t.got.length === 1)
  writeFileSync(join(t.cfg, 'crash'), '1')
  await until(() => t.events.some((e) => e.connection === 'connecting' && e.lastDisconnect))
  await until(() => t.events.at(-1).connection === 'open', 6000)
  t.inbox({ sourceUuid: 'u-ann', timestamp: 3001, dataMessage: { timestamp: 3001, message: 'after' } })
  await until(() => t.got.length === 2)
  assert.equal(t.got[1].message.conversation, 'after')
  const r = await t.sock.sendMessage('u-ann@s.signal', { text: 'works again' })
  assert.ok(r.timestamp > 0)
  await t.sock.end()
})

test('end() stops the signal-cli process', async () => {
  const t = await linked()
  // the [f] trick stops pgrep from matching its own command line
  const find = () => execSync(`pgrep -f "[f]ake-signal-cli.mjs --config ${t.cfg}" || true`).toString().trim()
  assert.notEqual(find(), '', 'signal-cli is running')
  await t.sock.end()
  await wait(300)
  assert.equal(find(), '', 'no signal-cli left behind')
})

test('primary registration: register then verify', async () => {
  const t = setup()
  await t.engine.register(t.dir, '+15559998888', true)
  await t.engine.confirmRegistration(t.dir, '123-456')
  const calls = t.calls()
  assert.deepEqual(calls.find((c) => c.method === 'register').params, { account: '+15559998888', voice: true })
  assert.deepEqual(calls.find((c) => c.method === 'verify').params, { account: '+15559998888', verificationCode: '123456' })
  assert.equal((await t.engine.getProfile(t.dir)).phoneNumber, '+15559998888')
})

test('no signal-cli installed: connect fails with a clear message', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sc-test-'))
  const sock = makeSignalSocket({ auth: dir, engine: createSignalCliEngine({ binary: '/no/such/signal-cli' }), logger })
  const ev = []
  sock.ev.on('connection.update', (u) => ev.push(u))
  await sock.connect().catch(() => {})
  await until(() => ev.some((e) => e.connection === 'close'))
  assert.equal(ev.at(-1).lastDisconnect.error.code, 'ERR_SIGNAL_CLI_MISSING')
  await sock.end()
})
