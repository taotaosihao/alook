const { Miniflare, convertV4MiniflareOptions } = require('miniflare')
const { unstable_getMiniflareWorkerOptions: read } = require('wrangler')
const { buildSync, stop } = require('esbuild')
const fs = require('node:fs')
const path = require('node:path')

const stateDir = process.argv[2] || process.env.ALOOK_PRIVATE_STATE || process.env.ALOOK_SELF_HOSTED_DIR
if (!stateDir) throw new Error('Pass the prepared private Worker state directory')
const root = path.resolve(stateDir)
const ports = { web: 15210, 'email-worker': 15211, 'ws-do': 15212, 'queue-worker': 15213, api: 15214 }
const pageOrigin = process.env.ALOOK_PAGE_ORIGIN
const contentOrigin = process.env.ALOOK_CONTENT_ORIGIN
const pageHost = fs.existsSync(path.join(root, 'page-host')) || pageOrigin || contentOrigin
if (pageHost) {
  if (!pageOrigin || !contentOrigin) throw new Error('Set ALOOK_PAGE_ORIGIN and ALOOK_CONTENT_ORIGIN for the private Page hosts')
  ports['page-host'] = 15215
}
const publicUrl = process.env.ALOOK_PUBLIC_URL || read(path.join(root, 'api/wrangler.toml')).workerOptions.bindings?.ALOOK_PUBLIC_URL
if (!publicUrl || !['http:', 'https:'].includes(new URL(publicUrl).protocol)) throw new Error('Set ALOOK_PUBLIC_URL to the public HTTP(S) origin')
const workers = Object.entries(ports).map(([key, port]) => {
  const directory = path.join(root, key)
  const config = ['wrangler.toml', 'wrangler.jsonc'].map(name => path.join(directory, name)).find(fs.existsSync)
  if (!config) throw new Error(`Missing prepared ${key} Worker configuration`)
  const { main, workerOptions: options } = read(config)
  delete options.modulesRules
  const script = key === 'web' || key === 'page-host'
    ? buildSync({ entryPoints: [main], bundle: true, write: false, format: 'esm', platform: 'browser', external: ['node:*', 'cloudflare:*'] }).outputFiles[0].text
    : fs.readFileSync(main, 'utf8')
  options.bindings = { ...options.bindings, ALOOK_PUBLIC_URL: publicUrl }
  if (pageHost) Object.assign(options.bindings, { ALOOK_PAGE_ORIGIN: pageOrigin, ALOOK_CONTENT_ORIGIN: contentOrigin })
  else if (options.serviceBindings) delete options.serviceBindings.ALOOK_PAGE_HOST
  if (process.env.ALOOK_WEB_ORIGIN) options.bindings.ALOOK_WEB_ORIGIN = process.env.ALOOK_WEB_ORIGIN
  if (process.env.ALOOK_PUBLIC_SHARE_ORIGIN) options.bindings.ALOOK_PUBLIC_SHARE_ORIGIN = process.env.ALOOK_PUBLIC_SHARE_ORIGIN
  if (process.env.ALOOK_EMBED_ORIGINS) options.bindings.ALOOK_EMBED_ORIGINS = process.env.ALOOK_EMBED_ORIGINS
  const callSettings = key === 'api' ? /^(CALL_QUICK|SCREEN_(MODEL|LOCATE))_/ : key === 'ws-do' ? /^CALL_(QUICK|EARS|VOICE|LIVE)_/ : null
  if (callSettings) for (const [name, value] of Object.entries(process.env)) if (value && callSettings.test(name)) options.bindings[name] = value
  if ((key === 'api' || key === 'ws-do') && process.env.INSTABOX_API_KEY) {
    options.bindings.INSTABOX_API_KEY = process.env.INSTABOX_API_KEY
    if (process.env.INSTABOX_API_URL) options.bindings.INSTABOX_API_URL = process.env.INSTABOX_API_URL
  }
  if (key !== 'web') options.unsafeDirectSockets = [{ host: '127.0.0.1', port }]
  return { ...options, name: `alook-${key}`, modules: true, script, scriptPath: path.join(directory, 'worker.mjs') }
})
stop()
const config = convertV4MiniflareOptions({ workers, host: '127.0.0.1', port: ports.web, verbose: false })
const mf = new Miniflare({ ...config, resourcePersistencePath: path.join(root, 'web/.wrangler/state/v3'), logRequests: false })
const deviceFileCleanupIntervalMs = 15 * 60 * 1000
let deviceFileCleanupTimer
let stopping = false
async function cleanExpiredDeviceFiles() {
  try {
    const api = await mf.getWorker('alook-api')
    const result = await api.scheduled({ cron: '*/15 * * * *', scheduledTime: Date.now() })
    if (result.outcome !== 'ok') console.warn('Device file cleanup failed:', result.outcome)
  } catch (error) {
    if (!stopping) console.warn('Device file cleanup failed:', error.name)
  } finally {
    if (!stopping) deviceFileCleanupTimer = setTimeout(cleanExpiredDeviceFiles, deviceFileCleanupIntervalMs)
  }
}

mf.ready.then(() => {
  if (stopping) return
  console.log('Alook Workers ready')
  void cleanExpiredDeviceFiles()
}).catch(error => { console.error(error.name, String(error.message).slice(0,240)); process.exitCode = 1; return mf.dispose() })

for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => {
  if (stopping) return
  stopping = true
  clearTimeout(deviceFileCleanupTimer)
  void mf.dispose().finally(() => process.exit())
})
