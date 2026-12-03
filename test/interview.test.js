import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { startApp } from './helper.js'

const content = JSON.parse(readFileSync(new URL('../content.json', import.meta.url)))
const escaped = (s) => s.replaceAll('&', '&amp;').replaceAll('"', '&quot;')

test('page: a valid link shows guide, questions, limit, one-attempt and consent', async (t) => {
  const app = await startApp(t)
  const { token } = await app.newCandidate()
  const res = await app.request(`/i/${token}`)
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer')
  const html = await res.text()
  for (const p of content.guide) assert.ok(html.includes(escaped(p)), p)
  for (const q of content.questions) assert.ok(html.includes(escaped(q)), q)
  assert.match(html, /10 perc/)
  assert.match(html, /csak egyszer/)
  assert.match(html, /hozzájárulsz/)
  assert.match(html, /<script src="\/interview\.js"/)
})

test('page: an unknown token is not found', async (t) => {
  const app = await startApp(t)
  await app.newCandidate('Kiss Anna')
  const res = await app.request(`/i/${'x'.repeat(43)}`)
  assert.equal(res.status, 404)
  assert.doesNotMatch(await res.text(), /Anna/)
})

test('page: opening three times leaves the link unused', async (t) => {
  const app = await startApp(t)
  const { id, token } = await app.newCandidate()
  for (let i = 0; i < 3; i++) {
    assert.match(await (await app.request(`/i/${token}`)).text(), /id="start"/)
  }
  assert.equal(await app.statusOf(id), 'not started')
})

test('start: first start returns an upload credential and starts the recording', async (t) => {
  const app = await startApp(t)
  const { id, token } = await app.newCandidate()
  const res = await app.start(token)
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.match(body.uploadKey, /^[\w-]{43}$/)
  assert.equal(body.limitSeconds, 600)
  assert.equal(await app.statusOf(id), 'recording')
})

test('start: a second start is rejected and changes nothing', async (t) => {
  const app = await startApp(t)
  const { id, token } = await app.newCandidate()
  const { uploadKey } = await app.started(token)
  await app.put(token, 0, uploadKey, 'abc')
  assert.equal((await app.start(token)).status, 409)
  assert.equal((await app.put(token, 1, uploadKey, 'def')).status, 204)
  assert.equal((await app.video(id)).toString(), 'abcdef')
})

test('start: two simultaneous starts yield exactly one success', async (t) => {
  const app = await startApp(t)
  const { token } = await app.newCandidate()
  const results = await Promise.all([app.start(token), app.start(token)])
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409])
})

test('start: a non-video format is rejected and the link stays unused', async (t) => {
  const app = await startApp(t)
  const { id, token } = await app.newCandidate()
  for (const mimeType of ['text/html', 'video/webmx', '', 42]) {
    assert.equal((await app.start(token, mimeType)).status, 400, String(mimeType))
  }
  assert.equal(await app.statusOf(id), 'not started')
})

test('start: an unknown token is not found', async (t) => {
  const app = await startApp(t)
  assert.equal((await app.start('x'.repeat(43))).status, 404)
})

test('page: a used link says the interview was already taken', async (t) => {
  const app = await startApp(t)
  const { token } = await app.newCandidate()
  await app.started(token)
  const html = await (await app.request(`/i/${token}`)).text()
  assert.match(html, /már felvették/)
  assert.doesNotMatch(html, /interview\.js|id="start"/)
})

test('static: the candidate script is served', async (t) => {
  const app = await startApp(t)
  const res = await app.request('/interview.js')
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-type'), /javascript/)
})

test('page ui: brand logo in the header and the brand mark as favicon', async (t) => {
  const app = await startApp(t)
  const { token } = await app.newCandidate()
  const html = await (await app.request(`/i/${token}`)).text()
  assert.match(html, /<link rel="icon" type="image\/svg\+xml" href="data:image\/svg\+xml,%3Csvg/)
  assert.match(
    html,
    /<header class="top">[\s\S]*aria-label="Játéktesztelő"[\s\S]*<svg[\s\S]*<\/header>/,
  )
})

test('page ui: the questions sit in the recorder section, so they stay visible while recording', async (t) => {
  const app = await startApp(t)
  const { token } = await app.newCandidate()
  const html = await (await app.request(`/i/${token}`)).text()
  const recorder = html.match(/<section id="recorder"[\s\S]*?<\/section>/)[0]
  for (const q of content.questions) assert.ok(recorder.includes(escaped(q)), q)
  assert.doesNotMatch(html.match(/<main id="intro"[\s\S]*?<\/main>/)?.[0] ?? '', /<ol/)
})
