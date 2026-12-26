import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseFrontmatter } from '../../src/lib/metadata.ts'

test('parseFrontmatter extracts meta and body', () => {
  const content = `---\nid: abc\ntitle: Test\nstatus: active\n---\n\nBody here\n`
  const { meta, body } = parseFrontmatter(content)
  assert.equal(meta.id, 'abc')
  assert.equal(meta.title, 'Test')
  assert.equal(body.trim(), 'Body here')
})

test('parseFrontmatter handles missing frontmatter', () => {
  const content = 'Just body content'
  const { meta, body } = parseFrontmatter(content)
  assert.deepEqual(meta, {})
  assert.equal(body, 'Just body content')
})
