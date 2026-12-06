import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, rm } from 'node:fs/promises'
import { makeSignalSocket, makeInMemoryStore, createCommandRouter, parseArgs } from '../dist/index.js'

const logger = { info() {}, warn() {}, error() {}, debug() {} }
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

// engine whose incoming messages we push by hand
function makeHarness(extra = {}) {
  const sent = []
  const h = { push: null, sent }
  const engine = {
    name: 'harness',
    async link() { return 'sgnl://x' },
    async finishLink() {},
    async receiveMessages(_p, cb) { h.push = cb; await new Promise(() => {}) },
    async stopReceiving() {},
    async sendMessage(_p, to, text) { sent.push({ to, text, at: Date.now() }); if (extra.failFor === to) throw new Error('nope'); return { timestamp: sent.length } },
    async sendGroupMessage(_p, g, text) { sent.push({ to: g, text, at: Date.now() }); return { timestamp: sent.length } },
    async sendReaction() {},
    async getProfile() { return { uuid: 'me' } },
    async listContacts() { return [{ uuid: 'u1', name: 'Ann' }] },
    async listGroups() { return [{ id: 'g1', name: 'Team', membersCount: 3 }] },
  }
  return { h, engine }
}
async function boot(config = {}, extra) {
  const { h, engine } = makeHarness(extra)
  const sock = makeSignalSocket({ auth: '/tmp/sb-test', engine, logger, ...config })
  await sock.connect()
  await wait(20)
  return { sock, h }
}

test('dedupe drops repeated envelopes, keeps distinct ones', async () => {
  const { sock, h } = await boot()
  const got = []
  sock.ev.on('messages.upsert', (m) => got.push(...m))
  h.push({ text: 'a', senderUuid: 'u1', timestamp: 100 })
  h.push({ text: 'a', senderUuid: 'u1', timestamp: 100 })
  h.push({ text: 'b', senderUuid: 'u1', timestamp: 101 })
  assert.equal(got.length, 2)
  await sock.end()
})

test('waitForReply resolves for the right person, times out otherwise', async () => {
  const { sock, h } = await boot()
  const p = sock.waitForReply('u1@s.signal', 'u1', { timeout: 500 })
  h.push({ text: 'not me', senderUuid: 'u2', timestamp: 1 })
  h.push({ text: 'yes', senderUuid: 'u1', timestamp: 2 })
  const r = await p
  assert.equal(r.text, 'yes')
  assert.equal(await sock.waitForReply('u1@s.signal', 'u1', { timeout: 50 }), null)
  await sock.end()
})

test('waitForReaction matches target and emoji', async () => {
  const { sock, h } = await boot()
  const p = sock.waitForReaction({ id: '77' }, { emoji: '🔥', timeout: 500 })
  h.push({ isReaction: true, reactionEmoji: '👍', reactionTargetTimestamp: 77, senderUuid: 'u1', timestamp: 5 })
  h.push({ isReaction: true, reactionEmoji: '🔥', reactionTargetTimestamp: 77, senderUuid: 'u2', timestamp: 6 })
  assert.deepEqual(await p, { emoji: '🔥', from: 'u2' })
  await sock.end()
})

test('sendQueued spaces sends; sendBulk reports per-chat results', async () => {
  const { sock, h } = await boot({}, { failFor: 'bad' })
  await Promise.all([1, 2, 3].map((i) => sock.sendQueued('abc@s.signal', { text: String(i) }, { minGap: 40, jitter: 0 })))
  const t = h.sent.map((s) => s.at)
  assert.deepEqual(h.sent.map((s) => s.text), ['1', '2', '3'])
  assert.ok(t[1] - t[0] >= 35 && t[2] - t[1] >= 35, 'gap respected')
  const res = await sock.sendBulk(['a@s.signal', 'bad@s.signal', 'c@s.signal'], { text: 'hi' }, { delay: 5 })
  assert.deepEqual(res.map((r) => r.ok), [true, false, true])
  await sock.end()
})

test('diagnose reports health', async () => {
  const { sock } = await boot()
  const d = sock.diagnose()
  assert.equal(d.healthy, true)
  assert.equal(d.engine, 'harness')
  await sock.end()
  assert.equal(sock.diagnose().healthy, false)
})

test('store keeps messages, contacts, groups and survives a file round-trip', async () => {
  const { sock, h } = await boot({}, {})
  const store = makeInMemoryStore({ maxMessagesPerChat: 2 })
  store.bind(sock.ev)
  await sock.connect().catch(() => {})
  h.push({ text: 'one', senderUuid: 'u1', timestamp: 1 })
  h.push({ text: 'two', senderUuid: 'u1', timestamp: 2 })
  h.push({ text: 'three', senderUuid: 'u1', timestamp: 3 })
  const chat = 'u1@s.signal'
  assert.deepEqual(store.loadMessages(chat).map((m) => m.message.conversation), ['two', 'three'])
  assert.equal(store.getMessage(chat, '3').message.conversation, 'three')
  const file = '/tmp/sb-store-test.json'
  await store.writeToFile(file)
  const again = makeInMemoryStore()
  await again.readFromFile(file)
  assert.equal(again.loadMessages(chat).length, 2)
  await again.readFromFile('/tmp/does-not-exist.json') // must not throw
  await rm(file)
  await sock.end()
})

test('parseArgs handles quotes', () => {
  assert.deepEqual(parseArgs('say "hello world" now'), ['say', 'hello world', 'now'])
})

test('command router: prefix, aliases, args, owner/group rules, cooldown, errors', async () => {
  const { sock, h } = await boot()
  const denied = []
  const router = createCommandRouter(sock, { prefix: ['!', '/'], owners: ['boss'], onDenied: (r) => denied.push(r), onError: () => {} })
  router
    .command({ name: 'echo', aliases: ['say'], description: 'repeat', run: (c) => c.reply(c.args.join('|')) })
    .command({ name: 'secret', ownerOnly: true, run: (c) => c.reply('ok') })
    .command({ name: 'grp', groupOnly: true, run: (c) => c.reply('group!') })
    .command({ name: 'slow', cooldownMs: 10_000, run: (c) => c.reply('once') })
    .command({ name: 'boom', run: () => { throw new Error('x') } })
    .bind()
  const say = async (text, from = 'u1', ts = Math.random()) => { h.push({ text, senderUuid: from, timestamp: ts }); await wait(15) }

  await say('!echo hi "big world"')
  await say('/say yo')
  await say('hello there')           // no prefix -> ignored
  await say('!secret')               // not owner
  await say('!secret', 'boss')
  await say('!grp')                  // DM, group-only
  await say('!slow'); await say('!slow')
  await say('!boom')                 // handled, no crash
  assert.deepEqual(h.sent.map((s) => s.text), ['hi|big world', 'yo', 'ok', 'once'])
  assert.deepEqual(denied, ['owner', 'group', 'cooldown'])
  assert.match(router.helpText(), /!echo – repeat/)
  await sock.end()
})
