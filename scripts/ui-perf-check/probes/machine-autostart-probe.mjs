import { settleFrames } from '../lib.mjs'
import { withAlookCdpTrace } from './shell-and-channel-probes.mjs'

export async function runMachineAutostartProbe({ page, cdp, coveredSurfaces, scenarioTraces }) {
  const trigger = page.getByRole('button', { name: 'Start with computer', exact: true }).first()
  await trigger.waitFor({ state: 'visible', timeout: 15000 })
  const { analysis } = await withAlookCdpTrace(cdp, page, 'machine_autostart_dialog', async () => {
    await trigger.click()
    const dialog = page.getByTestId('machine-autostart-dialog')
    await dialog.waitFor({ state: 'visible' })
    const toggle = dialog.getByRole('switch')
    for (const state of ['true', 'false']) {
      await toggle.click()
      await dialog.locator(`[role="switch"][aria-checked="${state}"]`).waitFor()
    }
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    const actionsBtn = page.getByRole('button', { name: 'Machine actions' }).first()
    await actionsBtn.click()
    await page.getByRole('menuitem', { name: /Instabox environment/i }).click()
    const cloudEnvDialog = page.getByTestId('machine-cloud-env-dialog')
    await cloudEnvDialog.waitFor({ state: 'visible' })
    await page.keyboard.press('Escape')
    await cloudEnvDialog.waitFor({ state: 'hidden' })
    await settleFrames(page, 2)
  })
  scenarioTraces.push(analysis)
  coveredSurfaces.add('machine_autostart')
}

export function machineAutostartInitScript({ machineId, ownerUserId }) {
  return `(() => {
    const { machineId, ownerUserId } = ${JSON.stringify({ machineId, ownerUserId })}
    let startup = { machineId, supported: true, provider: 'launchd', installed: false, enabled: false, running: true, issue: null }
    const invoke = async (command, args) => {
      if (command === 'daemon_local_machines') return [{ machineId, ownerUserId, running: true, busy: false, hasLaunchRecord: true }]
      if (command === 'daemon_runtime_capability') return { available: true, reason: null, nodeVersion: '24.15.0' }
      if (command === 'daemon_autostart_status') return startup
      if (command === 'daemon_autostart_change') {
        if (args.machineId !== machineId || args.ownerUserId !== ownerUserId) throw new Error('Unexpected startup owner')
        startup = { ...startup, installed: args.action !== 'uninstall', enabled: ['install', 'enable'].includes(args.action) }
        return startup
      }
      if (command.startsWith('plugin:event|')) return 1
      throw new Error("Unavailable in the isolated startup perf fixture: " + command)
    }
    window.__ALOOK_NATIVE_RUNTIME__ = { formFactor: 'desktop' }
    window.__TAURI__ = { core: { invoke } }
    window.__TAURI_INTERNALS__ = { invoke, transformCallback: () => 1, unregisterCallback: () => {} }
  })()`
}

export async function runMachineAutostartScenario({ page, baseUrl, dataset, coveredSurfaces, scenarioTraces }) {
  if (!dataset.offlineMachineId || !dataset.ownerUserId) throw new Error('Startup probe requires the seeded owner and machine')
  const context = await page.context().browser().newContext({ storageState: await page.context().storageState(), viewport: { width: 1024, height: 800 } })
  try {
    await context.addInitScript({ content: machineAutostartInitScript({ machineId: dataset.offlineMachineId, ownerUserId: dataset.ownerUserId }) })
    const isolated = await context.newPage()
    await isolated.goto(`${baseUrl}/c/me/machines`, { waitUntil: 'domcontentloaded' })
    const cdp = await context.newCDPSession(isolated)
    await cdp.send('Performance.enable')
    await runMachineAutostartProbe({ page: isolated, cdp, coveredSurfaces, scenarioTraces })
  } finally { await context.close() }
}
