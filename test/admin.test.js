import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { createApp } from '../src/app.js'
import { MINUTE, startApp } from './helper.js'

test('smoke: the helper serves the app', async (t) => {
  const app = await startApp(t)
  assert.equal((await app.request('/nope')).status, 404)
})

test('admin: correct password is served', async (t) => {
  const app = await startApp(t)
  const res = await app.admin('/admin')
  assert.equal(res.status, 200)
  assert.match(await res.text(), /<form[^>]+action="\/admin\/candidates"/)
})

test('admin: missing or wrong password is refused without candidate data', async (t) => {
  const app = await startApp(t)
  await app.createCandidate('Titkos Tamás', 'tamas@example.com')
  for (const headers of [{}, { authorization: `Basic ${btoa('x:wrong')}` }]) {
    const res = await app.request('/admin', { headers })
    assert.equal(res.status, 401)
    assert.match(res.headers.get('www-authenticate'), /^Basic/)
    assert.doesNotMatch(await res.text(), /Tamás/)
  }
})

test('admin: createApp throws without a password', () => {
  assert.throws(() => createApp({ dataDir: '/nonexistent', adminPassword: '' }), /ADMIN_PASSWORD/)
})

test('admin: the server exits naming ADMIN_PASSWORD when it is missing', () => {
  const run = spawnSync(process.execPath, ['src/server.js'], {
    env: { ...process.env, ADMIN_PASSWORD: '', PORT: '0' },
    encoding: 'utf8',
    timeout: 5000,
  })
  assert.equal(run.status, 1)
  assert.match(run.stderr, /ADMIN_PASSWORD/)
})

test('create: candidate appears as not started with a visible link', async (t) => {
  const app = await startApp(t)
  const res = await app.createCandidate('Kiss Anna', 'anna@example.com')
  assert.equal(res.status, 303)
  assert.equal(res.headers.get('location'), '/admin')
  const html = await app.adminHtml()
  assert.match(html, /Kiss Anna/)
  assert.match(html, /anna@example\.com/)
  assert.match(html, /data-status="not started"/)
  assert.match(html, /\/i\/[\w-]{43}/)
})

test('create: empty name or e-mail is rejected', async (t) => {
  const app = await startApp(t)
  assert.equal((await app.createCandidate('  ', 'a@example.com')).status, 400)
  assert.equal((await app.createCandidate('Anna', '')).status, 400)
  assert.doesNotMatch(await app.adminHtml(), /data-id=/)
})

test('create: a cross-site form post is refused', async (t) => {
  const app = await startApp(t)
  const res = await app.createCandidate('Anna', 'a@example.com', { 'sec-fetch-site': 'cross-site' })
  assert.equal(res.status, 403)
  assert.doesNotMatch(await app.adminHtml(), /data-id=/)
  const same = await app.createCandidate('Anna', 'a@example.com', {
    'sec-fetch-site': 'same-origin',
  })
  assert.equal(same.status, 303)
})

test('create: identical input yields two different links', async (t) => {
  const app = await startApp(t)
  const a = await app.newCandidate('Anna', 'a@example.com')
  const b = await app.newCandidate('Anna', 'a@example.com')
  assert.notEqual(a.token, b.token)
})

test('list: newest first', async (t) => {
  const app = await startApp(t)
  await app.createCandidate('Első Ernő', 'e@example.com')
  app.advance(MINUTE)
  await app.createCandidate('Második Márta', 'm@example.com')
  const html = await app.adminHtml()
  assert.ok(html.indexOf('Második Márta') < html.indexOf('Első Ernő'))
})

test('list: statuses over an interview, link only before start', async (t) => {
  const app = await startApp(t)
  const { id, token } = await app.newCandidate()
  assert.equal(await app.statusOf(id), 'not started')
  const { uploadKey } = await app.started(token)
  assert.equal(await app.statusOf(id), 'recording')
  assert.ok(!(await app.adminHtml()).includes(token))
  assert.equal((await app.finish(token, uploadKey)).status, 204)
  assert.equal(await app.statusOf(id), 'finished')
})

test('list: an abandoned recording is finished after the limit', async (t) => {
  const app = await startApp(t)
  const { id, token } = await app.newCandidate()
  await app.started(token)
  app.advance(9 * MINUTE)
  assert.equal(await app.statusOf(id), 'recording')
  app.advance(2 * MINUTE)
  assert.equal(await app.statusOf(id), 'finished')
})

test('list: HTML in a name is shown as text', async (t) => {
  const app = await startApp(t)
  await app.createCandidate('<b onclick="x">Bold</b>', 'b@example.com')
  const html = await app.adminHtml()
  assert.match(html, /&lt;b onclick=&quot;x&quot;&gt;Bold&lt;\/b&gt;/)
  assert.doesNotMatch(html, /<b onclick/)
})

test('admin ui: labelled fields, empty state, then a copy-link button per unstarted row', async (t) => {
  const app = await startApp(t)
  let html = await app.adminHtml()
  assert.match(html, /<label for="name">/)
  assert.match(html, /<label for="email">/)
  assert.match(html, /Még nincs jelölt/)
  await app.newCandidate('Kiss Anna')
  html = await app.adminHtml()
  assert.doesNotMatch(html, /Még nincs jelölt/)
  assert.match(html, /<button[^>]+data-copy="\/i\/[\w-]{43}"/)
})
