/**
 * Example: command bot with the router, store and wait-for-reply
 *
 * Run: npx tsx examples/command-bot.ts
 */
import {
  makeSignalSocket,
  useMultiFileAuthState,
  makeInMemoryStore,
  createCommandRouter,
} from '../src/index.js'

async function main() {
  const { state, saveCreds } = await useMultiFileAuthState('./signal-data')
  const sock = makeSignalSocket({ auth: state, deviceName: 'Command Bot', printQRInTerminal: true })
  sock.ev.on('creds.update', saveCreds)

  const store = makeInMemoryStore()
  store.bind(sock.ev)
  await store.readFromFile('./signal-data/store.json')
  setInterval(() => store.writeToFile('./signal-data/store.json'), 30_000)

  const router = createCommandRouter(sock, { prefix: '!', cooldownMs: 1500 })

  router
    .command({ name: 'ping', description: 'check the bot is alive', run: (c) => c.reply('pong') })
    .command({
      name: 'echo',
      usage: '<text>',
      description: 'repeat your text',
      run: (c) => c.reply(c.text || 'Nothing to echo'),
    })
    .command({
      name: 'name',
      description: 'asks your name, then waits for your answer',
      run: async (c) => {
        await c.reply('What is your name?')
        const answer = await sock.waitForReply(c.jid, c.sender, { timeout: 20_000 })
        await c.reply(answer ? `Nice to meet you, ${answer.text}!` : 'Too slow :)')
      },
    })
    .command({
      name: 'groups',
      description: 'list the groups this account is in',
      run: (c) => c.reply([...store.groups.values()].map((g) => `• ${g.name} (${g.membersCount})`).join('\n') || 'No groups'),
    })
    .command({ name: 'status', description: 'bot health', run: (c) => c.reply(JSON.stringify(sock.diagnose(), null, 2)) })
    .command({ name: 'help', run: (c) => c.reply(router.helpText('NYXCORE Signal bot')) })
    .bind()

  await sock.connect()
}

main().catch(console.error)
