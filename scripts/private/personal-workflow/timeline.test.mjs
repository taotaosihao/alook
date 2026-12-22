import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { chromium } from '../../../src/web/node_modules/@playwright/test/index.mjs'

const html = readFileSync(new URL('index.html', import.meta.url), 'utf8')
const sample = readFileSync(new URL('sample.txt', import.meta.url), 'utf8')

function python(input, ...filters) {
  return JSON.parse(
    execFileSync('python3', [fileURLToPath(new URL('timeline.py', import.meta.url)), ...filters], {
      input,
    }),
  )
}

test('device-only and updated timeline match the Python batch results', async (t) => {
  const browser = await chromium.launch({ channel: process.env.CHROMIUM_CHANNEL || 'chrome' })
  t.after(() => browser.close())
  for (const withTask of [false, true]) {
    const page = await browser.newPage({ viewport: { width: 320, height: 740 } })
    await page.setContent(withTask ? html : html.replace("['device', 'task']", "['device']"))
    const data = python(sample, '--device', 'M02', ...(withTask ? ['--task', 'A'] : []))
    assert.deepEqual(data.invalidLines, [4])
    assert.deepEqual(
      data.rows.map((row) => row.line),
      withTask ? [1, 3, 5] : [1, 3, 5, 6],
    )
    await page.fill('textarea', sample)
    await page.selectOption('[name=device]', 'M02')
    if (withTask) await page.selectOption('[name=task]', 'A')
    assert.equal(await page.locator('li').count(), data.count)
    assert.deepEqual(
      await page.locator('time').allTextContents(),
      data.rows.map((r) => r.time + ' · 第 ' + r.line + ' 行'),
    )
    assert.equal(await page.textContent('#invalid'), '格式异常 1 行 · 原文第 4 行')
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await page.close()
  }
})

test('malformed time is reported and log text stays inert', async (t) => {
  const input = '\n2026-02-29 00:00:00 M02 A invalid\n2026-02-28 00:00:00 M02 A <img src=x>'
  assert.deepEqual(python(input).invalidLines, [2])
  const browser = await chromium.launch({ channel: process.env.CHROMIUM_CHANNEL || 'chrome' })
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.setContent(html)
  await page.fill('textarea', input)
  assert.equal(await page.textContent('#invalid'), '格式异常 1 行 · 原文第 2 行')
  assert.match(await page.textContent('li'), /<img src=x>/)
  assert.equal(await page.locator('img').count(), 0)
})

test('HTML and Python apply literal keyword filters to the same source rows', async (t) => {
  const browser = await chromium.launch({ channel: process.env.CHROMIUM_CHANNEL || 'chrome' })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 740 } })
  await page.setContent(html)
  await page.fill('textarea', sample)
  await page.selectOption('[name=device]', 'M02')
  await page.selectOption('[name=task]', 'A')
  for (const [query, lines] of [
    ['超时', [5]],
    ['.*', []],
    ['', [1, 3, 5]],
  ]) {
    await page.fill('input[type=search]', query)
    const result = JSON.parse(
      execFileSync(
        'python3',
        [fileURLToPath(new URL('timeline.py', import.meta.url)), '--device', 'M02', '--task', 'A', '--contains', query],
        { input: sample },
      ),
    )
    assert.deepEqual(
      result.rows.map((r) => r.line),
      lines,
    )
    assert.deepEqual(result.invalidLines, [4])
    assert.deepEqual(
      await page.locator('time').allTextContents(),
      result.rows.map((r) => r.time + ' · 第 ' + r.line + ' 行'),
    )
  }
})
