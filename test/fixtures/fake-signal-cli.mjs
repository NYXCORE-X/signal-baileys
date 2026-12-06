#!/usr/bin/env node
// A pretend `signal-cli` for tests. Speaks JSON-RPC over stdin/stdout like the real one.
//   multi-account mode (no -a):  startLink, finishLink, listAccounts, register, verify
//   single-account mode (-a N):  send, sendReaction, sendTyping, sendReceipt, remoteDelete,
//                                listGroups, listContacts, getAttachment  + `receive` notifications
// Test controls (files inside --config DIR):
//   inbox.jsonl   every appended line is emitted as an incoming envelope
//   crash         if this file appears, the process exits with code 3 (and removes the file)
// Calls are logged to DIR/calls.jsonl
import { createInterface } from 'node:readline'
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync, openSync, readSync, closeSync } from 'node:fs'
import { join } from 'node:path'

const argv = process.argv.slice(2)
if (argv.includes('--version')) { console.log('signal-cli 0.99.0-fake'); process.exit(0) }

const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined }
const dir = opt('--config')
const account = opt('-a')
mkdirSync(join(dir, 'data'), { recursive: true })
const accountsFile = join(dir, 'data', 'accounts.json')
const NUMBER = '+15550001111'
const UUID = '11111111-2222-3333-4444-555555555555'

const log = (entry) => appendFileSync(join(dir, 'calls.jsonl'), JSON.stringify(entry) + '\n')
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', result, id }) + '\n')
const fail = (id, message, code = -32602) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', error: { code, message }, id }) + '\n')
const accounts = () => (existsSync(accountsFile) ? JSON.parse(readFileSync(accountsFile, 'utf8')).accounts : [])

process.stderr.write('INFO fake signal-cli started\n')

let linkUri = null
const needRecipient = (p) => (Array.isArray(p.recipient) && p.recipient.length) || typeof p.groupId === 'string'

const handlers = {
  startLink: (id) => { linkUri = 'sgnl://linkdevice?uuid=FAKEUUID&pub_key=FAKEKEY'; reply(id, { deviceLinkUri: linkUri }) },
  finishLink: (id, p) => {
    if (p.deviceLinkUri !== linkUri) return fail(id, 'unknown link uri')
    setTimeout(() => {
      if (!process.env.FAKE_NO_ACCOUNTS_FILE) writeFileSync(accountsFile, JSON.stringify({ accounts: [{ path: 'x', environment: 'LIVE', number: NUMBER, uuid: UUID }], version: 2 }))
      else writeFileSync(join(dir, 'hidden-account'), NUMBER)
      log({ method: 'finishLink', params: p })
      reply(id, { deviceLinkUri: linkUri })
    }, 100)
  },
  listAccounts: (id) => {
    const hidden = existsSync(join(dir, 'hidden-account'))
    reply(id, hidden ? [{ number: NUMBER }] : accounts().map((a) => ({ number: a.number })))
  },
  register: (id, p) => { log({ method: 'register', params: p }); reply(id, {}) },
  verify: (id, p) => {
    log({ method: 'verify', params: p })
    writeFileSync(accountsFile, JSON.stringify({ accounts: [{ number: p.account, uuid: UUID }], version: 2 }))
    reply(id, {})
  },
  send: (id, p) => {
    if (!needRecipient(p)) return fail(id, 'No recipient given')
    if (!p.message && !p.attachment) return fail(id, 'Message or attachment required')
    log({ method: 'send', params: p })
    reply(id, { timestamp: Date.now(), results: [] })
  },
  sendReaction: (id, p) => {
    if (!needRecipient(p) || !p.emoji || !p.targetAuthor || !p.targetTimestamp) return fail(id, 'Missing reaction parameter')
    log({ method: 'sendReaction', params: p }); reply(id, { timestamp: Date.now() })
  },
  sendTyping: (id, p) => { if (!needRecipient(p)) return fail(id, 'No recipient'); log({ method: 'sendTyping', params: p }); reply(id, {}) },
  sendReceipt: (id, p) => { if (!p.recipient || p.type !== 'read' || !p.targetTimestamp) return fail(id, 'Bad receipt'); log({ method: 'sendReceipt', params: p }); reply(id, {}) },
  remoteDelete: (id, p) => { if (!needRecipient(p) || !p.targetTimestamp) return fail(id, 'Bad delete'); log({ method: 'remoteDelete', params: p }); reply(id, { timestamp: Date.now() }) },
  listGroups: (id) => reply(id, [{ id: 'R3JvdXBJZEJhc2U2NEdyb3VwSWRCYXNlNjQ9', name: 'Test Group', description: 'desc', members: [{ uuid: 'a' }, { uuid: 'b' }, { uuid: 'c' }], admins: [] }]),
  listContacts: (id) => reply(id, [{ number: '+15552223333', uuid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', name: 'Ada', profileName: 'Ada L' }, { number: null, uuid: 'ffffffff-bbbb-cccc-dddd-eeeeeeeeeeee', name: '', profileName: 'Bob' }]),
  getAttachment: (id, p) => { if (p.id === 'missing') return fail(id, 'Attachment not found'); reply(id, { data: Buffer.from(`file:${p.id}`).toString('base64') }) },
}

createInterface({ input: process.stdin }).on('line', (line) => {
  let req
  try { req = JSON.parse(line) } catch { return }
  const h = handlers[req.method]
  if (!h) return fail(req.id, `Method not found: ${req.method}`, -32601)
  const multi = !account
  const multiOnly = ['startLink', 'finishLink', 'listAccounts', 'register', 'verify']
  if (multiOnly.includes(req.method) !== multi && !(req.method === 'listAccounts')) return fail(req.id, `${req.method} is not available in ${multi ? 'multi' : 'single'}-account mode`, -32601)
  h(req.id, req.params ?? {})
})
process.stdin.on('end', () => process.exit(0))

// --- incoming envelopes + crash switch (single-account mode only) ---
if (account) {
  const inbox = join(dir, 'inbox.jsonl')
  const crash = join(dir, 'crash')
  let offset = existsSync(inbox) ? statSync(inbox).size : 0
  setInterval(() => {
    if (existsSync(crash)) { unlinkSync(crash); process.exit(3) }
    if (!existsSync(inbox)) return
    const size = statSync(inbox).size
    if (size <= offset) return
    const fd = openSync(inbox, 'r'); const buf = Buffer.alloc(size - offset)
    readSync(fd, buf, 0, buf.length, offset); closeSync(fd); offset = size
    for (const l of buf.toString('utf8').split('\n').filter(Boolean)) {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'receive', params: { envelope: JSON.parse(l) } }) + '\n')
    }
  }, 20)
}
