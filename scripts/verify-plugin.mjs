#!/usr/bin/env node
/**
 * DSH plugin preflight verifier for @local/dsh-stock-watch.
 *
 * Checks:
 *  1. package.json manifest, exports, files, and dsh.bundle / dsh.client fields
 *  2. cordis.patch.yml syntax/contract and package name consistency
 *  3. client.js module loader id consistency
 *  4. locale/*.json schema and icon.svg validity
 *  5. Node syntax check (`node --check`) on index.js, client.js, and lib/*.js
 *  6. Dynamic ESM import of index.js (`apply`, `inject`)
 *  7. Optional `--pack` mode: `npm pack` tarball content hygiene & unpacked import check
 */

import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const CHECK_PACK = process.argv.includes('--pack')

const failures = []
const notes = []

function check(label, fn) {
  try {
    fn()
    notes.push(`PASS  ${label}`)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    failures.push(`FAIL  ${label}: ${message}`)
  }
}

async function checkAsync(label, fn) {
  try {
    await fn()
    notes.push(`PASS  ${label}`)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    failures.push(`FAIL  ${label}: ${message}`)
  }
}

function readJson(relPath) {
  const full = path.join(ROOT, relPath)
  assert.ok(existsSync(full), `${relPath} does not exist`)
  return JSON.parse(readFileSync(full, 'utf8'))
}

let pkg = null

check('package.json manifest & DSH metadata', () => {
  pkg = readJson('package.json')
  assert.ok(typeof pkg.name === 'string' && pkg.name.length > 0, 'name is required')
  assert.match(pkg.version || '', /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/, `invalid semver version: ${pkg.version}`)
  assert.equal(pkg.type, 'module', 'type must be "module"')
  assert.ok(pkg.exports && typeof pkg.exports === 'object', 'exports is required')
  assert.ok(Array.isArray(pkg.files) && pkg.files.length > 0, 'files array is required')
  assert.ok(pkg.dsh && typeof pkg.dsh === 'object', 'dsh field is required')
  assert.ok(typeof pkg.dsh.bundle?.patch === 'string', 'dsh.bundle.patch is required')
  assert.equal(pkg.dsh.client?.platform, 'web', 'dsh.client.platform must be "web"')
})

check('package.json exports resolve to real files', () => {
  assert.ok(pkg, 'package.json not loaded')
  for (const [key, target] of Object.entries(pkg.exports)) {
    assert.equal(typeof target, 'string', `export ${key} must map to a string path`)
    if (target.includes('*')) {
      const dir = path.dirname(target)
      const ext = path.extname(target)
      const fullDir = path.join(ROOT, dir)
      assert.ok(existsSync(fullDir), `export directory missing: ${dir}`)
      const matches = readdirSync(fullDir).filter((file) => file.endsWith(ext))
      assert.ok(matches.length > 0, `export glob matched no files: ${target}`)
    } else {
      assert.ok(existsSync(path.join(ROOT, target)), `export target missing: ${target}`)
    }
  }
})

check('cordis.patch.yml matches package name and defines plugin id', () => {
  assert.ok(pkg, 'package.json not loaded')
  const patchRel = pkg.dsh.bundle.patch
  const patchPath = path.join(ROOT, patchRel)
  assert.ok(existsSync(patchPath), `${patchRel} does not exist`)
  const yaml = readFileSync(patchPath, 'utf8')
  assert.match(yaml, /^\s*-\s*insert\s*:/m, 'cordis.patch.yml must contain an insert entry')
  const idMatch = yaml.match(/^\s*-?\s*id\s*:\s*['"]?([^\s'"]+)['"]?/m)
  const nameMatch = yaml.match(/^\s*name\s*:\s*['"]?([^\s'"]+)['"]?/m)
  assert.ok(idMatch?.[1], 'cordis.patch.yml must declare plugin id')
  assert.ok(nameMatch?.[1], 'cordis.patch.yml must declare plugin name')
  assert.equal(
    nameMatch[1],
    pkg.name,
    `cordis.patch.yml name (${nameMatch[1]}) must equal package.json name (${pkg.name})`,
  )
})

check('client.js registers matching module loader id', () => {
  assert.ok(pkg, 'package.json not loaded')
  const clientPath = path.join(ROOT, 'client.js')
  assert.ok(existsSync(clientPath), 'client.js does not exist')
  const source = readFileSync(clientPath, 'utf8')
  const match = source.match(/window\.__ModuleLoader__\.load\(\s*\{[\s\S]*?\bid\s*:\s*['"]([^'"]+)['"]/)
  assert.ok(match?.[1], 'client.js must call window.__ModuleLoader__.load({ id: ... })')
  assert.equal(
    match[1],
    pkg.name,
    `client.js loader id (${match[1]}) must equal package.json name (${pkg.name})`,
  )
})

check('locale/*.json files are valid and contain meta.title / meta.description', () => {
  const localeDir = path.join(ROOT, 'locale')
  assert.ok(existsSync(localeDir), 'locale directory does not exist')
  const files = readdirSync(localeDir).filter((file) => file.endsWith('.json'))
  assert.ok(files.includes('en.json'), 'locale/en.json is required')
  assert.ok(files.includes('zh.json'), 'locale/zh.json is required')
  for (const file of files) {
    const data = readJson(path.join('locale', file))
    assert.ok(typeof data.meta?.title === 'string' && data.meta.title.trim(), `${file} missing meta.title`)
    assert.ok(
      typeof data.meta?.description === 'string' && data.meta.description.trim(),
      `${file} missing meta.description`,
    )
  }
})

check('icon.svg is present and valid SVG', () => {
  const svgPath = path.join(ROOT, 'icon.svg')
  assert.ok(existsSync(svgPath), 'icon.svg does not exist')
  const svg = readFileSync(svgPath, 'utf8')
  assert.match(svg, /<svg\b[^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/, 'icon.svg missing svg xmlns')
  assert.match(svg, /<\/svg>\s*$/, 'icon.svg missing closing </svg>')
})

check('JS syntax check (index.js, client.js, lib/*.js)', () => {
  const libDir = path.join(ROOT, 'lib')
  const libFiles = readdirSync(libDir)
    .filter((file) => file.endsWith('.js'))
    .sort()
    .map((file) => path.join('lib', file))
  const targets = ['index.js', 'client.js', ...libFiles]
  for (const rel of targets) {
    const result = spawnSync(process.execPath, ['--check', path.join(ROOT, rel)], {
      encoding: 'utf8',
    })
    assert.equal(result.status, 0, `${rel} failed syntax check:\n${result.stderr || result.stdout}`)
  }
})

await checkAsync('Host entry index.js imports cleanly and exports apply/inject', async () => {
  const mod = await import(pathToFileURL(path.join(ROOT, 'index.js')).href)
  assert.equal(typeof mod.apply, 'function', 'index.js must export function apply(ctx)')
  assert.ok(Array.isArray(mod.inject), 'index.js must export array inject')
  assert.ok(mod.inject.includes('webServer'), 'index.js inject must include webServer')
})

if (CHECK_PACK) {
  await checkAsync('npm pack tarball hygiene and unpacked import', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'dsh-stock-watch-pack-'))
    try {
      const packArgs = ['pack', '--pack-destination', tmpDir, '--json']
      const raw = process.env.npm_execpath
        ? execFileSync(process.execPath, [process.env.npm_execpath, ...packArgs], {
            cwd: ROOT,
            encoding: 'utf8',
          })
        : process.platform === 'win32'
          ? execFileSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npm', ...packArgs], {
              cwd: ROOT,
              encoding: 'utf8',
            })
          : execFileSync('npm', packArgs, {
              cwd: ROOT,
              encoding: 'utf8',
            })
      const packed = JSON.parse(raw)
      assert.ok(Array.isArray(packed) && packed.length === 1, 'npm pack must produce one tarball')
      const entry = packed[0]
      const filePaths = new Set((entry.files || []).map((f) => f.path))

      const required = [
        'package.json',
        'index.js',
        'client.js',
        'cordis.patch.yml',
        'icon.svg',
        'locale/en.json',
        'locale/zh.json',
        'README.md',
      ]
      for (const req of required) {
        assert.ok(filePaths.has(req), `tarball missing required file: ${req}`)
      }

      const libJsFiles = readdirSync(path.join(ROOT, 'lib')).filter((f) => f.endsWith('.js'))
      for (const f of libJsFiles) {
        assert.ok(filePaths.has(`lib/${f}`), `tarball missing lib/${f}`)
      }

      const forbiddenPrefixes = ['.github/', 'scripts/', 'test/', 'reports/', 'uploads/', 'data/']
      const forbiddenExact = new Set(['state.json'])
      for (const p of filePaths) {
        assert.ok(!forbiddenExact.has(p), `tarball must not include runtime state: ${p}`)
        for (const prefix of forbiddenPrefixes) {
          assert.ok(!p.startsWith(prefix), `tarball must not include dev/runtime file: ${p}`)
        }
      }

      const tarballPath = path.join(tmpDir, entry.filename)
      const unpackDir = path.join(tmpDir, 'unpacked')
      execFileSync('tar', ['-xzf', tarballPath, '-C', tmpDir])
      const unpackedIndex = path.join(tmpDir, 'package', 'index.js')
      assert.ok(existsSync(unpackedIndex), 'unpacked package/index.js missing')
      const mod = await import(`${pathToFileURL(unpackedIndex).href}?t=${Date.now()}`)
      assert.equal(typeof mod.apply, 'function', 'unpacked index.js must export apply')
      void unpackDir
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
}

for (const line of notes) console.log(line)
if (failures.length > 0) {
  for (const line of failures) console.error(line)
  process.exit(1)
}
console.log(`\nVerified ${notes.length} checks successfully.`)
