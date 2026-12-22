const { Miniflare, convertV4MiniflareOptions } = require('miniflare')
const { unstable_getMiniflareWorkerOptions: read } = require('wrangler')
const { buildSync, stop } = require('esbuild')
const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(process.argv[2] || process.env.ALOOK_PRIVATE_STATE || '')
if (!process.argv[2] && !process.env.ALOOK_PRIVATE_STATE) throw new Error('Pass the prepared private Worker state directory')
const ports = { web: 15210, 'email-worker': 15211, 'ws-do': 15212, 'queue-worker': 15213, api: 15214, 'page-host': 15215 }
const publicUrl = process.env.ALOOK_PUBLIC_URL
if (!publicUrl || !['http:', 'https:'].includes(new URL(publicUrl).protocol)) throw new Error('Set ALOOK_PUBLIC_URL to the public HTTP(S) origin')
const pageOrigin = process.env.ALOOK_PAGE_ORIGIN
const contentOrigin = process.env.ALOOK_CONTENT_ORIGIN
if (!pageOrigin || !contentOrigin) throw new Error('Set ALOOK_PAGE_ORIGIN and ALOOK_CONTENT_ORIGIN for the private Page hosts')
const workers = Object.entries(ports).map(([key, port]) => {
  const directory = path.join(root, key)
  const config = ['wrangler.toml', 'wrangler.jsonc'].map(name => path.join(directory, name)).find(fs.existsSync)
  if (!config) throw new Error(`Missing prepared ${key} Worker configuration`)
  const { main, workerOptions: options } = read(config)
  delete options.modulesRules
  const script = key === 'web' || key === 'page-host'
    ? buildSync({ entryPoints: [main], bundle: true, write: false, format: 'esm', platform: 'browser', external: ['node:*', 'cloudflare:*'] }).outputFiles[0].text
    : fs.readFileSync(main, 'utf8')
  options.bindings = { ...options.bindings, ALOOK_PUBLIC_URL: publicUrl, ALOOK_PAGE_ORIGIN: pageOrigin, ALOOK_CONTENT_ORIGIN: contentOrigin }
  if (process.env.ALOOK_WEB_ORIGIN) options.bindings.ALOOK_WEB_ORIGIN = process.env.ALOOK_WEB_ORIGIN
  if (process.env.ALOOK_PUBLIC_SHARE_ORIGIN) options.bindings.ALOOK_PUBLIC_SHARE_ORIGIN = process.env.ALOOK_PUBLIC_SHARE_ORIGIN
  if (process.env.ALOOK_EMBED_ORIGINS) options.bindings.ALOOK_EMBED_ORIGINS = process.env.ALOOK_EMBED_ORIGINS
  if (key !== 'web') options.unsafeDirectSockets = [{ host: '127.0.0.1', port }]
  return { ...options, name: `alook-${key}`, modules: true, script, scriptPath: path.join(directory, 'worker.mjs') }
})
stop()
const config = convertV4MiniflareOptions({ workers, host: '127.0.0.1', port: ports.web, verbose: false })
const mf = new Miniflare({ ...config, resourcePersistencePath: path.join(root, 'web/.wrangler/state/v3'), logRequests: false })
mf.ready.then(() => console.log('Alook private Workers ready, including Page host')).catch(error => { console.error(error.name, String(error.message).slice(0,240)); process.exitCode = 1; return mf.dispose() })
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => mf.dispose().finally(() => process.exit()))
