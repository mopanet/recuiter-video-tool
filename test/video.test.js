import assert from 'node:assert/strict'
import { test } from 'node:test'
import { startApp } from './helper.js'

async function withVideo(t) {
  const app = await startApp(t)
  const { id, token } = await app.newCandidate()
  const { uploadKey } = await app.started(token)
  await app.put(token, 0, uploadKey, '0123456789')
  await app.finish(token, uploadKey)
  return { app, id, token }
}

test('video: served with its recorded media type and nosniff', async (t) => {
  const { app, id } = await withVideo(t)
  const res = await app.admin(`/admin/videos/${id}`)
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-type'), 'video/webm')
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(res.headers.get('accept-ranges'), 'bytes')
  assert.equal(await res.text(), '0123456789')
  assert.match(await app.adminHtml(), new RegExp(`<video[^>]+src="/admin/videos/${id}"`))
})

test('video: a byte range is served exactly', async (t) => {
  const { app, id } = await withVideo(t)
  const res = await app.admin(`/admin/videos/${id}`, { headers: { range: 'bytes=2-5' } })
  assert.equal(res.status, 206)
  assert.equal(res.headers.get('content-range'), 'bytes 2-5/10')
  assert.equal(await res.text(), '2345')
  const open = await app.admin(`/admin/videos/${id}`, { headers: { range: 'bytes=7-' } })
  assert.equal(await open.text(), '789')
  const bad = await app.admin(`/admin/videos/${id}`, { headers: { range: 'bytes=20-30' } })
  assert.equal(bad.status, 416)
})

test('video: a not-started candidate has no video', async (t) => {
  const app = await startApp(t)
  const { id } = await app.newCandidate()
  assert.equal((await app.admin(`/admin/videos/${id}`)).status, 404)
  assert.equal((await app.admin('/admin/videos/999')).status, 404)
})

test('video: refused without the admin password, even with the link token', async (t) => {
  const { app, id, token } = await withVideo(t)
  const res = await app.request(`/admin/videos/${id}?token=${token}`, {
    headers: { 'x-upload-key': token },
  })
  assert.equal(res.status, 401)
})
