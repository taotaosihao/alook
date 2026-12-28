import { settleFrames } from '../lib.mjs'
import { withAlookCdpTrace } from './shell-and-channel-probes.mjs'

export async function runPersonalToolsProbe({ page, cdp, baseUrl, coveredSurfaces, scenarioTraces }) {
  for (const [path, label, surface] of [
    ['/c/me/machines?tool=pages', 'Pin page', 'workbench_pages'],
    ['/c/me/schedule?tab=tasks', 'New to-do', 'workbench_todos'],
    ['/c/me/schedule?tab=notes', 'New note', 'workbench_notes'],
  ]) {
    await page.goto(`${baseUrl}${path}`, { waitUntil: 'domcontentloaded' })
    const button = page.getByRole('button', { name: label, exact: true })
    await button.waitFor({ state: 'visible' })
    const dialog = page.getByRole('dialog', { name: label, exact: true })
    const { analysis } = await withAlookCdpTrace(cdp, page, surface, async () => {
      await button.click()
      await dialog.waitFor({ state: 'visible' })
      await dialog.getByRole('textbox').first().fill('Tool probe')
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'hidden' })
      await settleFrames(page, 2)
    })
    scenarioTraces.push(analysis)
    coveredSurfaces.add(surface)
  }
}
