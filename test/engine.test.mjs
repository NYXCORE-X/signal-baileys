import test from 'node:test'
import assert from 'node:assert/strict'
import { makeSignalSocket, jidNormalizedUser, isJidGroup, getContentType } from '../dist/index.js'

const logger = { info() {}, warn() {}, error() {}, debug() {} }

function fakeEngine(log, state = { receiveCalls: 0 }) {
  return {
    name: 'fake',
    async link() { return 'sgnl://linkdevice?uuid=x' },
    async finishLink() {},
    async receiveMessages(_p, cb) {
      state.receiveCalls++
      if (state.receiveCalls === 1) { cb({ text: 'ping', senderUuid: 'u1', timestamp: 1 }); throw new Error('boom') }
      cb({ text: 'again', senderUuid: 'u1', timestamp: 2 })
      await new Promise(() => {})
    },
    async stopReceiving() {},
    async sendMessage(_p, to, text) { log.push(['dm', to, text]); return { timestamp: 42 } },
    async sendGroupMessage(_p, g, text) { log.push(['grp', g, text]); return { timestamp: 43 } },
    async sendReaction(_p, to, e, t) { log.push(['react', to, e, t]) },
    async getProfile() { return { uuid: 'me', phoneNumber: '+1' } },
    async listContacts() { return [] },
    async listGroups() { return [{ id: 'g1', name: 'G', membersCount: 2 }] },
    async sendTyping(_p, r, s) { log.push(['typing', r, s]) },
  }
}

test('connect, receive, reconnect, send', async () => {
  const log = []
  const state = { receiveCalls: 0 }
  const sock = makeSignalSocket({ auth: '/tmp/signal-baileys-test', engine: fakeEngine(log, state), logger, reconnectDelayMs: 10 })
  const events = [], msgs = []
  sock.ev.on('connection.update', (u) => events.push(u.connection))
  sock.ev.on('messages.upsert', (m) => msgs.push(...m))
  await sock.connect()
  await new Promise((r) => setTimeout(r, 200))

  assert.deepEqual(events.slice(0, 2), ['connecting', 'open'])
  assert.equal(state.receiveCalls, 2, 'receive loop restarted once after the drop')
  assert.deepEqual(msgs.map((m) => m.message.conversation), ['ping', 'again'])

  assert.deepEqual(await sock.sendMessage('abc@s.signal', { text: 'hi' }), { timestamp: 42 })
  await sock.sendMessage('deadbeef@g.us', { text: 'yo' })
  await sock.sendMessage('abc@s.signal', { react: { text: '🔥', key: { id: '5' } } })
  await sock.sendTyping('abc@s.signal')
  assert.deepEqual(log, [
    ['dm', 'abc', 'hi'], ['grp', 'deadbeef', 'yo'], ['react', 'abc', '🔥', 5], ['typing', 'abc', true],
  ])
  await sock.end()
})

test('capabilities and missing-feature errors', async () => {
  const sock = makeSignalSocket({ auth: '/tmp/signal-baileys-test2', engine: fakeEngine([]), logger })
  await sock.connect()
  assert.equal(sock.capabilities.typing, true)
  assert.equal(sock.capabilities.download, false)
  await assert.rejects(() => sock.deleteMessage('abc', { id: '1' }), { code: 'ERR_SIGNAL_NATIVE_MISSING' })
  await assert.rejects(
    () => sock.downloadMediaMessage({ attachments: [{ contentType: 'image/png' }] }),
    { code: 'ERR_SIGNAL_ATTACHMENT_NATIVE_MISSING' }
  )
  await sock.end()
})

test('jid and message helpers', () => {
  assert.equal(jidNormalizedUser('abc'), 'abc@s.signal')
  assert.ok(isJidGroup('x@g.us'))
  assert.equal(getContentType({ conversation: 'hi' }), 'conversation')
})
