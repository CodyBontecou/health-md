// Setup and checks for ios-schedule-restored-after-4-1-2.yaml. Simulator only: it reinstalls
// Health.md and rewrites its preferences. STEP selects the action.
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { join } from 'node:path'

const udid = process.env.ARGENT_DEVICE_ID
const app = 'com.codybontecou.obsidianhealth'
const port = Number(process.env.PORT ?? 8791)
const envelopeKey = 'exportProfiles.v2.envelope'
const entriesKey = 'scheduledExportEntries.list'
const endpointsKey = 'exportProfileDestinations.apiEndpoints'
const appleEpoch = 978307200

const simctl = (...args) => execFileSync('xcrun', ['simctl', ...args], { encoding: 'utf8', maxBuffer: 1 << 26 })
if (!JSON.parse(simctl('list', 'devices', '-j')).devices ||
    !simctl('list', 'devices').includes(udid)) throw new Error('ARGENT_DEVICE_ID must be a simulator')
const quiet = fn => { try { return fn() } catch { return undefined } }
const sleep = ms => new Promise(r => setTimeout(r, ms))
const appleTime = (date = new Date()) => date.getTime() / 1000 - appleEpoch
const daysAgo = n => appleTime(new Date(Date.now() - n * 86400_000))

// By bundle ID, `defaults` would use a device-level file the app does not read first.
const domain = () => join(simctl('get_app_container', udid, app, 'data').trim(), 'Library/Preferences', app)
const read = key => {
  const xml = simctl('spawn', udid, 'defaults', 'export', domain(), '-')
  const match = xml.match(new RegExp(`<key>${key.replaceAll('.', '\\.')}</key>\\s*<data>([^<]*)</data>`))
  return match ? JSON.parse(Buffer.from(match[1].replace(/\s/g, ''), 'base64').toString()) : undefined
}
const write = (key, value) =>
  simctl('spawn', udid, 'defaults', 'write', domain(), key, '-data', Buffer.from(JSON.stringify(value)).toString('hex'))
const entry = () => read(entriesKey)?.[0]
const setEntry = patch => write(entriesKey, [{ ...entry(), ...patch }])

async function until(check, what, ms = 25_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) {
    const value = check()
    if (value) return value
  }
  throw new Error(`Timed out waiting for ${what}`)
}

const steps = {
  // Fresh install of the old build. The keychain holds the free-export count, so reset it too.
  async installOld() {
    quiet(() => simctl('uninstall', udid, app))
    simctl('keychain', udid, 'reset')
    simctl('install', udid, process.env.OLD_APP)
    simctl('spawn', udid, 'defaults', 'write', domain(), 'hasCompletedOnboarding', '-bool', 'true')
  },
  // A 4.1.1 profile (`"filenamePrefix": ""` makes 4.1.2 hide it) with a daily run overdue.
  async seed() {
    const envelope = await until(() => read(envelopeKey), 'the Default profile')
    quiet(() => simctl('terminate', udid, app))
    const profile = envelope.records[0]
    const endpoint = { id: crypto.randomUUID().toUpperCase(), name: 'QA', endpointURLString: `http://127.0.0.1:${port}/ingest`, createdAt: daysAgo(30) }
    profile.settings.filenamePrefix = ''
    profile.target = 'apiEndpoint'
    profile.apiEndpointID = endpoint.id
    write(endpointsKey, [endpoint])
    write(envelopeKey, envelope)
    write(entriesKey, [{
      id: crypto.randomUUID().toUpperCase(), profileID: profile.id, isEnabled: true, enabledAt: daysAgo(30),
      frequency: 'Daily', customInterval: 1, customUnit: 'day', customAnchorDate: daysAgo(30),
      preferredHour: 0, preferredMinute: 1, weekday: 1, lookbackDays: 1, includeToday: true,
      todayRefreshEnabled: false, todayRefreshIntervalHours: 3, onlyUpdateChangedDays: false,
      lastExportDate: daysAgo(3), recoveryGeneration: 0,
    }])
  },
  async expectSwitchedOff() {
    quiet(() => simctl('terminate', udid, app))
    simctl('launch', udid, app) // Health updates arrive at launch once access is granted
    await until(() => entry()?.isEnabled === false, 'the old build to switch the schedule off')
    await sleep(2000) // let the coverage ledger reach disk
    quiet(() => simctl('terminate', udid, app))
  },
  async installNew() { simctl('install', udid, process.env.NEW_APP) }, // over the old one; data stays
  // Launches the app with a local stand-in for the API endpoint and waits for the overdue run.
  // Health updates start it, the same path as in the background.
  async launchAndCheckExport() {
    const before = entry().lastExportDate
    let requests = 0
    const seen = []
    const server = createServer((req, res) => {
      let bytes = 0
      req.on('data', c => (bytes += c.length)).on('end', () => {
        seen.push(`${req.method} ${req.url} ${bytes}B ${req.headers['user-agent'] ?? ''}`)
        if (req.method === 'POST' && req.url === '/ingest') requests++
        res.writeHead(200).end('{}')
      })
    })
    await new Promise((ok, fail) => server.once('error', fail).listen(port, '127.0.0.1', ok))
    try {
      quiet(() => simctl('terminate', udid, app))
      simctl('launch', udid, app)
      const ran = () => entry().lastExportDate > before + 60
      await until(() => ran() && requests > 0, 'the overdue export', 45_000)
      if (!entry().isEnabled) throw new Error('the schedule is off')
      globalThis.output.export = { requests, isEnabled: entry().isEnabled, seen }
      console.log(JSON.stringify(globalThis.output.export))
    } finally { server.closeAllConnections(); server.close() }
  },
}
globalThis.output ??= {}
if (!steps[process.env.STEP]) throw new Error(`Unknown STEP ${process.env.STEP}`)
await steps[process.env.STEP]()
