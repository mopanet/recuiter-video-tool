import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MINUTE, startApp } from './helper.js'

async function recording(t, options) {
  const app = await startApp(t, options)
  const { id, token } = await app.newCandidate()
  const { uploadKey } = await app.started(token)
  return { app, id, token, uploadKey }
}

test('pieces: 0, 1, 2 are stored byte-for-byte in order', async (t) => {
  const { app, id, token, uploadKey } = await recording(t)
  const pieces = [Buffer.from([0, 1, 2, 255]), Buffer.from('második'), Buffer.from([9, 9])]
  for (const [n, piece] of pieces.entries()) {
    assert.equal((await app.put(token, n, uploadKey, piece)).status, 204)
  }
  assert.deepEqual(await app.video(id), Buffer.concat(pieces))
})

test('pieces: a repeated piece succeeds and leaves the video unchanged', async (t) => {
  const { app, id, token, uploadKey } = await recording(t)
  await app.put(token, 0, uploadKey, 'aa')
  await app.put(token, 1, uploadKey, 'bb')
  assert.equal((await app.put(token, 1, uploadKey, 'XX')).status, 204)
  assert.equal((await app.put(token, 0, uploadKey, 'YY')).status, 204)
  assert.equal((await app.video(id)).toString(), 'aabb')
})

test('pieces: a skipped piece is rejected', async (t) => {
  const { app, id, token, uploadKey } = await recording(t)
  await app.put(token, 0, uploadKey, 'aa')
  assert.equal((await app.put(token, 2, uploadKey, 'cc')).status, 409)
  assert.equal((await app.video(id)).toString(), 'aa')
})

test('pieces: a wrong or missing upload credential is rejected', async (t) => {
  const { app, id, token, uploadKey } = await recording(t)
  await app.put(token, 0, uploadKey, 'aa')
  assert.equal((await app.put(token, 1, null, 'bb')).status, 403)
  assert.equal((await app.put(token, 1, `${uploadKey.slice(1)}x`, 'bb')).status, 403)
  assert.equal((await app.put(token, 1, token, 'bb')).status, 403)
  assert.equal((await app.finish(token, 'wrong')).status, 403)
  assert.equal((await app.video(id)).toString(), 'aa')
})

test('pieces: an unstarted link cannot upload', async (t) => {
  const app = await startApp(t)
  const { token } = await app.newCandidate()
  assert.equal((await app.put(token, 0, null, 'aa')).status, 403)
})

test('limits: an oversized piece is rejected', async (t) => {
  const { app, id, token, uploadKey } = await recording(t, { maxPieceBytes: 4 })
  await app.put(token, 0, uploadKey, 'aaaa')
  assert.equal((await app.put(token, 1, uploadKey, 'bbbbb')).status, 413)
  assert.equal((await app.video(id)).toString(), 'aaaa')
})

test('limits: an exceeded total is rejected', async (t) => {
  const { app, id, token, uploadKey } = await recording(t, { maxPieceBytes: 4, maxVideoBytes: 6 })
  await app.put(token, 0, uploadKey, 'aaaa')
  assert.equal((await app.put(token, 1, uploadKey, 'bbb')).status, 413)
  assert.equal((await app.put(token, 1, uploadKey, 'bb')).status, 204)
  assert.equal((await app.video(id)).toString(), 'aaaabb')
})

test('time: a piece at 9 minutes is stored, at 11 minutes rejected', async (t) => {
  const { app, id, token, uploadKey } = await recording(t)
  app.advance(9 * MINUTE)
  assert.equal((await app.put(token, 0, uploadKey, 'aa')).status, 204)
  app.advance(2 * MINUTE)
  assert.equal((await app.put(token, 1, uploadKey, 'bb')).status, 410)
  assert.equal((await app.video(id)).toString(), 'aa')
})

test('finish: marks finished; later pieces are rejected', async (t) => {
  const { app, id, token, uploadKey } = await recording(t)
  await app.put(token, 0, uploadKey, 'aa')
  assert.equal((await app.finish(token, uploadKey)).status, 204)
  assert.equal(await app.statusOf(id), 'finished')
  assert.equal((await app.put(token, 1, uploadKey, 'bb')).status, 410)
  assert.equal((await app.finish(token, uploadKey)).status, 204)
  assert.equal((await app.video(id)).toString(), 'aa')
})

test('interrupted: pieces are kept, finished after the limit, link stays used', async (t) => {
  const { app, id, token, uploadKey } = await recording(t)
  await app.put(token, 0, uploadKey, 'aa')
  app.advance(MINUTE)
  await app.put(token, 1, uploadKey, 'bb')
  app.advance(10 * MINUTE)
  assert.equal(await app.statusOf(id), 'finished')
  assert.equal((await app.video(id)).toString(), 'aabb')
  assert.equal((await app.start(token)).status, 409)
})
