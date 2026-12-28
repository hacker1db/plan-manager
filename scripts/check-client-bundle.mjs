// Fails the web build if server-only code, secret variable names, or source maps
// reach browser assets. Source maps would publish the original server-adjacent source.
// Besides the fixed list below, every secret name in config/env.contract.json and its CI fixture
// value are forbidden, so a CI fixture build catches a secret value inlined into the client.
import { loadContract } from './env-contract.mjs'
import { access, readdir, readFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const client = resolve(root, process.argv[2] ?? '.svelte-kit/output/client')
const STATIC_FORBIDDEN = [
  'CLERK_SECRET_KEY',
  'WORKOS_API_KEY',
  'WORKOS_COOKIE_PASSWORD',
  'PLAN_MANAGER_OWNER_WORKOS_USER_IDS',
  'PLAN_MANAGER_TOKEN_PEPPER',
  'DATABASE_URL',
  'BLOB_READ_WRITE_TOKEN',
  'PLAN_MANAGER_OAUTH_CLIENT_ID',
  'PLAN_MANAGER_OWNER_CLERK_USER',
  'authenticateRequest',
  'secret_hash',
  'renderToStaticMarkup',
  '@neondatabase',
]
const secrets = loadContract().variables.filter(variable => variable.sensitivity === 'secret')
const FORBIDDEN = [...new Set([
  ...STATIC_FORBIDDEN,
  ...secrets.map(variable => variable.name),
  ...secrets.map(variable => variable.ciFixture).filter(value => typeof value === 'string'),
])]

async function* files(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) yield* files(path)
    else yield path
  }
}

const problems = []
let scanned = 0
for await (const file of files(client)) {
  if (/\.map$/i.test(file)) {
    problems.push(`${relative(root, file)}: source map`)
    continue
  }
  if (!/\.(js|mjs|css|html|json)$/.test(file)) continue
  scanned++
  const source = await readFile(file, 'utf8')
  for (const needle of FORBIDDEN) if (source.includes(needle)) problems.push(`${relative(root, file)}: ${needle}`)
  if (/[#@]\s*sourceMappingURL=/.test(source)) problems.push(`${relative(root, file)}: sourceMappingURL`)
}
// Pages load only these scripts (src/lib/hosted/client-entry.ts); without them they do nothing.
const entries = process.argv[2] ? [] : ['_app/library.js', '_app/plan.js', '_app/diagrams.js']
for (const entry of entries) {
  if (!await access(join(client, entry)).then(() => true, () => false)) problems.push(`${entry}: missing client entry`)
}
if (scanned === 0) throw new Error(`No client assets found in ${client}`)
if (problems.length) {
  process.stderr.write(`Client bundle check failed (server-only code, source maps, or a missing entry):\n${problems.join('\n')}\n`)
  process.exit(1)
}
process.stdout.write(`Client bundle check passed (${scanned} files).\n`)
