import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../src/app.js'

export const PASSWORD = 'secret'
export const MINUTE = 60_000
const AUTH = `Basic ${Buffer.from(`anyone:${PASSWORD}`).toString('base64')}`

// Starts the real handler on port 0 with a temp data dir and a settable clock.
export async function startApp(t, options = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'rvt-'))
  let clock = Date.UTC(2026, 0, 1)
  const handler = createApp({ dataDir, adminPassword: PASSWORD, now: () => clock, ...options })
  const server = createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.closeAllConnections()
    server.close()
    handler.close()
    rmSync(dataDir, { recursive: true, force: true })
  })
  const base = `http://127.0.0.1:${server.address().port}`
  const request = (path, init) => fetch(base + path, init)
  const admin = (path, init = {}) =>
    request(path, { ...init, headers: { authorization: AUTH, ...init.headers } })
  const adminHtml = async () => (await admin('/admin')).text()

  return {
    base,
    request,
    admin,
    adminHtml,
    advance: (ms) => {
      clock += ms
    },
    async createCandidate(name = 'Teszt Elek', email = 'teszt@example.com', headers = {}) {
      return admin('/admin/candidates', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
        body: new URLSearchParams({ name, email }),
        redirect: 'manual',
      })
    },
    // Creates a candidate and returns { token, id } of the newest row.
    async newCandidate(name, email) {
      await this.createCandidate(name, email)
      const html = await adminHtml()
      return {
        id: html.match(/data-id="(\d+)"/)[1],
        token: html.match(/\/i\/([\w-]{43})/)[1],
      }
    },
    async statusOf(id) {
      return (await adminHtml()).match(new RegExp(`data-id="${id}" data-status="([^"]+)"`))[1]
    },
    start(token, mimeType = 'video/webm;codecs=vp9,opus') {
      return request(`/i/${token}/start`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mimeType }),
      })
    },
    async started(token) {
      return (await this.start(token)).json()
    },
    put(token, n, uploadKey, body) {
      const headers = uploadKey ? { 'x-upload-key': uploadKey } : {}
      return request(`/i/${token}/chunks/${n}`, { method: 'PUT', headers, body })
    },
    finish(token, uploadKey) {
      return request(`/i/${token}/finish`, {
        method: 'POST',
        headers: { 'x-upload-key': uploadKey },
      })
    },
    async video(id) {
      return Buffer.from(await (await admin(`/admin/videos/${id}`)).arrayBuffer())
    },
  }
}
