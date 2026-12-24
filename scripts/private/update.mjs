import { createHash, verify } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { strict as assert } from 'node:assert'

process.umask(0o077)
const origin = 'https://agents.gewulogic.com'
const current = realpathSync(import.meta.dirname)
const releases = dirname(current)
const link = join(dirname(releases), 'runtime')
const valid = /^\d{1,8}\.\d{1,8}\.\d{1,8}$/
const versionOf = dir => JSON.parse(readFileSync(join(dir, 'package.json'))).version
const args = process.argv.slice(2)
const spec = args[3]?.match(/^--package=@alook\/daemon@(.+)$/)?.[1]
const cli = args.slice(6)
assert.equal(cli[0], 'daemon')
const run = dir => execFileSync(process.execPath, [join(dir, 'dist/cli/index.js'), ...cli], {stdio:'inherit'})
async function download(path, limit) {
  const res = await fetch(origin + path, {redirect:'error', signal:AbortSignal.timeout(30000)})
  assert.equal(res.status, 200)
  const length = Number(res.headers.get('content-length'))
  assert(length > 0 && length <= limit)
  const bytes = Buffer.from(await res.arrayBuffer())
  assert.equal(bytes.length, length)
  return bytes
}
if (cli[1] === 'resume') {
  assert(valid.test(spec))
  run(join(releases, spec))
} else {
  assert.equal(cli[1], 'replace')
  assert.equal(spec, 'latest')
  assert.equal(realpathSync(link), current)
  const {version, sha256, signature} = JSON.parse(await download('/api/daemon/latest-version', 4096))
  assert(valid.test(version) && /^[a-f0-9]{64}$/.test(sha256))
  const signed = Buffer.from('alook-daemon\n' + version + '\n' + sha256)
  assert(verify(null, signed, readFileSync(join(current,'daemon.pub')), Buffer.from(signature,'base64')), 'invalid private release signature')
  const previous = versionOf(current).split('.').map(Number)
  const diff = version.split('.').map((n,i) => Number(n)-previous[i]).find(n => n !== 0)
  if (!diff || diff < 0) run(current)
  else {
    const archive = await download('/private-updates/' + version + '/daemon.tgz', 64000000)
    assert.equal(createHash('sha256').update(archive).digest('hex'), sha256)
    const stage = mkdtempSync(join(releases,'.stage-'))
    const next = join(releases, version)
    try {
      execFileSync('/usr/bin/tar', ['-xzf','-','-C',stage], {input:archive})
      assert.equal(versionOf(stage), version)
      if (existsSync(next)) assert.equal(versionOf(next), version)
      else renameSync(stage,next)
      const tmp = link + '.' + process.pid
      symlinkSync(next,tmp)
      try {
        run(next)
        const base = cli[cli.indexOf('--base-dir')+1]
        const id = cli[cli.indexOf('--id')+1]
        const saved = JSON.parse(readFileSync(join(base,'daemons', id+'.credential.json')))
        assert.equal(saved.daemonVersion, version)
        renameSync(tmp,link)
      } finally { rmSync(tmp,{force:true}) }
    } finally { rmSync(stage,{recursive:true,force:true}) }
  }
}
