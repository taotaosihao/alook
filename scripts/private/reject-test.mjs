import { strict as assert } from 'node:assert'
import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdtempSync, symlinkSync, mkdirSync, writeFileSync, copyFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const root=mkdtempSync(join(tmpdir(),'alook-test-'))
try {
  const bundle=join(root,'releases/1.0.0')
  mkdirSync(bundle,{recursive:true})
  symlinkSync(bundle,join(root,'runtime'))
  copyFileSync(new URL('./update.mjs',import.meta.url),join(bundle,'update.mjs'))
  const {publicKey,privateKey}=generateKeyPairSync('ed25519')
  writeFileSync(join(bundle,'daemon.pub'),publicKey.export({format:'pem',type:'spki'}))
  writeFileSync(join(bundle,'package.json'),'{"version":"1.0.0"}')
  const sha256='a'.repeat(64)
  const signature=sign(null,Buffer.from('alook-daemon\n1.0.1\n'+sha256),privateKey).toString('base64')
  process.argv=[process.execPath,'update.mjs','exec','--yes','--no-audit','--package=@alook/daemon@latest','--','alook-daemon','daemon','replace']
  for (const version of ['1.0.2','1.0.1']) {
    globalThis.fetch=async url=>{
      const data=url.endsWith('latest-version')?JSON.stringify({version,sha256,signature}):'broken'
      return new Response(data,{headers:{'Content-Length':String(data.length)}})
    }
    await assert.rejects(import(join(bundle,'update.mjs')+'?'+version),version==='1.0.2'?/invalid private release signature/:/strictly equal/)
  }
  console.log('tampered manifest and payload rejected')
} finally {rmSync(root,{recursive:true,force:true})}
