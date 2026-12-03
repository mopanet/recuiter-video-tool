import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { appendFileSync, createReadStream, mkdirSync, readFileSync, truncateSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export const LIMIT_SECONDS = 600
const ALLOWANCE_MS = 15_000
const VIDEO_TYPES = /^video\/(webm|mp4)$/
const TOKEN = '[\\w-]{43}'

const content = JSON.parse(readFileSync(new URL('../content.json', import.meta.url)))
const script = readFileSync(new URL('./public/interview.js', import.meta.url))

export function createApp({
  dataDir,
  adminPassword,
  now = Date.now,
  maxPieceBytes = 8 * 1024 * 1024,
  maxVideoBytes = 300 * 1024 * 1024,
}) {
  if (!adminPassword) throw new Error('ADMIN_PASSWORD must be set')
  const videoDir = join(dataDir, 'videos')
  mkdirSync(videoDir, { recursive: true })
  const db = new DatabaseSync(join(dataDir, 'app.db'))
  db.exec(`CREATE TABLE IF NOT EXISTS candidates (
    id INTEGER PRIMARY KEY, token TEXT UNIQUE NOT NULL, name TEXT NOT NULL, email TEXT NOT NULL,
    created_at INTEGER NOT NULL, started_at INTEGER, finished_at INTEGER,
    upload_key TEXT, mime_type TEXT, next_chunk INTEGER NOT NULL DEFAULT 0,
    bytes INTEGER NOT NULL DEFAULT 0)`)
  const byToken = db.prepare('SELECT * FROM candidates WHERE token = ?')
  const byId = db.prepare('SELECT * FROM candidates WHERE id = ?')

  const deadline = (c) => c.started_at + LIMIT_SECONDS * 1000 + ALLOWANCE_MS
  const status = (c) => {
    if (c.started_at == null) return 'not started'
    if (c.finished_at != null || now() > deadline(c)) return 'finished'
    return 'recording'
  }
  const isAdmin = (req) => {
    const [scheme, encoded = ''] = (req.headers.authorization ?? '').split(' ')
    const decoded = Buffer.from(encoded, 'base64').toString()
    const given = decoded.slice(decoded.indexOf(':') + 1)
    return scheme === 'Basic' && decoded.includes(':') && sameSecret(given, adminPassword)
  }
  const hasUploadKey = (req, c) =>
    c.upload_key != null && sameSecret(req.headers['x-upload-key'] ?? '', c.upload_key)

  const routes = [
    ['GET', `^/i/(${TOKEN})$`, interviewPage],
    ['POST', `^/i/(${TOKEN})/start$`, start],
    ['PUT', `^/i/(${TOKEN})/chunks/(\\d{1,6})$`, chunk],
    ['POST', `^/i/(${TOKEN})/finish$`, finish],
    ['GET', '^/interview\\.js$', (_req, res) => send(res, 200, script, 'text/javascript')],
    ['GET', '^/$', (_req, res) => redirect(res, '/admin')],
    ['GET', '^/admin$', adminPage, true],
    ['POST', '^/admin/candidates$', createCandidate, true],
    ['GET', '^/admin/videos/(\\d{1,12})$', video, true],
  ].map(([method, pattern, fn, admin]) => ({ method, re: new RegExp(pattern), fn, admin }))

  async function handler(req, res) {
    try {
      const { pathname } = new URL(req.url, 'http://x')
      for (const route of routes) {
        const match = req.method === route.method && pathname.match(route.re)
        if (!match) continue
        if (route.admin && !isAdmin(req)) {
          res.setHeader('www-authenticate', 'Basic realm="admin", charset="UTF-8"')
          return send(res, 401, 'Jelszó szükséges.')
        }
        return await route.fn(req, res, ...match.slice(1))
      }
      send(res, 404, 'Nem található.')
    } catch (err) {
      // URLs are never logged: they contain interview tokens.
      console.error(`${req.method} failed:`, err.message)
      if (!res.headersSent) send(res, 500, 'Hiba történt.')
      else res.destroy()
    }
  }
  handler.close = () => db.close()

  function interviewPage(_req, res, token) {
    const c = byToken.get(token)
    if (!c) return send(res, 404, 'Nem található.')
    res.setHeader('referrer-policy', 'no-referrer')
    res.setHeader('cache-control', 'no-store')
    if (c.started_at != null) {
      return html(
        res,
        200,
        page(
          content.title,
          '<p class="done">Ezt az interjút már felvették. A linkkel nem lehet újra felvételt indítani.</p>',
        ),
      )
    }
    html(res, 200, interviewHtml())
  }

  async function start(req, res, token) {
    const { mimeType } = await readJson(req)
    const type = typeof mimeType === 'string' ? mimeType.split(';')[0].trim() : ''
    if (!byToken.get(token)) return send(res, 404, 'Nem található.')
    if (!VIDEO_TYPES.test(type)) return send(res, 400, 'Nem támogatott videóformátum.')
    const uploadKey = randomBytes(32).toString('base64url')
    const { changes } = db
      .prepare(
        'UPDATE candidates SET started_at = ?, upload_key = ?, mime_type = ? WHERE token = ? AND started_at IS NULL',
      )
      .run(now(), uploadKey, type, token)
    if (changes !== 1) return send(res, 409, 'Ezt az interjút már elkezdték.')
    json(res, 200, { uploadKey, limitSeconds: LIMIT_SECONDS })
  }

  async function chunk(req, res, token, nText) {
    const n = Number(nText)
    let c = byToken.get(token)
    if (!c) return send(res, 404, 'Nem található.')
    if (!hasUploadKey(req, c)) return send(res, 403, 'Érvénytelen feltöltési kulcs.')
    if (status(c) === 'finished') return send(res, 410, 'Az interjú már lezárult.')
    if (n < c.next_chunk) return send(res, 204)
    if (n > c.next_chunk) return send(res, 409, 'Hiányzó előző darab.')
    const body = await readBody(req, Math.min(maxPieceBytes, maxVideoBytes - c.bytes))
    if (!body) return send(res, 413, 'Túl nagy feltöltés.')
    // Re-check after the async body read: another request for this piece may have won.
    c = byId.get(c.id)
    if (status(c) === 'finished') return send(res, 410, 'Az interjú már lezárult.')
    if (n < c.next_chunk) return send(res, 204)
    if (n > c.next_chunk) return send(res, 409, 'Hiányzó előző darab.')
    const file = join(videoDir, String(c.id))
    appendFileSync(file, '')
    truncateSync(file, c.bytes) // drops a half-written piece left by a crash
    appendFileSync(file, body)
    db.prepare('UPDATE candidates SET next_chunk = ?, bytes = ? WHERE id = ?').run(
      n + 1,
      c.bytes + body.length,
      c.id,
    )
    send(res, 204)
  }

  function finish(req, res, token) {
    const c = byToken.get(token)
    if (!c) return send(res, 404, 'Nem található.')
    if (!hasUploadKey(req, c)) return send(res, 403, 'Érvénytelen feltöltési kulcs.')
    if (c.finished_at == null && now() > deadline(c)) {
      return send(res, 410, 'Az interjú már lezárult.')
    }
    db.prepare('UPDATE candidates SET finished_at = ? WHERE id = ? AND finished_at IS NULL').run(
      now(),
      c.id,
    )
    send(res, 204)
  }

  function adminPage(_req, res) {
    const rows = db.prepare('SELECT * FROM candidates ORDER BY created_at DESC, id DESC').all()
    html(res, 200, adminHtml(rows, status))
  }

  async function createCandidate(req, res) {
    const site = req.headers['sec-fetch-site']
    if (site && site !== 'same-origin') return send(res, 403, 'Más oldalról érkező kérés.')
    const form = new URLSearchParams((await readBody(req, 10_000))?.toString() ?? '')
    const name = form.get('name')?.trim()
    const email = form.get('email')?.trim()
    if (!name || !email) return send(res, 400, 'A név és az e-mail cím kötelező.')
    db.prepare('INSERT INTO candidates (token, name, email, created_at) VALUES (?, ?, ?, ?)').run(
      randomBytes(32).toString('base64url'),
      name,
      email,
      now(),
    )
    redirect(res, '/admin')
  }

  function video(req, res, id) {
    const c = byId.get(Number(id))
    if (!c?.bytes) return send(res, 404, 'Nincs videó.')
    const size = c.bytes
    res.setHeader('content-type', c.mime_type)
    res.setHeader('x-content-type-options', 'nosniff')
    res.setHeader('accept-ranges', 'bytes')
    res.setHeader('cache-control', 'no-store')
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '')
    let first = 0
    let last = size - 1
    if (range && (range[1] || range[2])) {
      first = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]))
      last = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1
      if (first > last || first >= size) {
        res.setHeader('content-range', `bytes */${size}`)
        return send(res, 416)
      }
      res.statusCode = 206
      res.setHeader('content-range', `bytes ${first}-${last}/${size}`)
    }
    res.setHeader('content-length', last - first + 1)
    createReadStream(join(videoDir, String(c.id)), { start: first, end: last }).pipe(res)
  }

  return handler
}

function sameSecret(given, expected) {
  const hash = (s) => createHash('sha256').update(String(s)).digest()
  return timingSafeEqual(hash(given), hash(expected))
}

// Resolves to the body, or null once it grows past `limit` (the rest is discarded by Node).
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    if (Number(req.headers['content-length']) > limit) return resolve(null)
    const parts = []
    let size = 0
    req.on('data', (part) => {
      size += part.length
      if (size > limit) {
        req.removeAllListeners('data')
        req.resume()
        resolve(null)
      } else parts.push(part)
    })
    req.on('end', () => resolve(Buffer.concat(parts)))
    req.on('error', reject)
  })
}

async function readJson(req) {
  try {
    return JSON.parse((await readBody(req, 10_000))?.toString() || '{}') ?? {}
  } catch {
    return {}
  }
}

function send(res, code, text = '', type = 'text/plain; charset=utf-8') {
  res.statusCode = code
  if (code !== 204 && code !== 416) res.setHeader('content-type', type)
  res.end(code === 204 ? undefined : text)
}
const html = (res, code, body) => send(res, code, body, 'text/html; charset=utf-8')
const json = (res, code, value) => send(res, code, JSON.stringify(value), 'application/json')
function redirect(res, location) {
  res.statusCode = 303
  res.setHeader('location', location)
  res.end()
}

const esc = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch],
  )

const STYLE = `
  body{font-family:system-ui,sans-serif;max-width:52rem;margin:2rem auto;padding:0 1rem;line-height:1.5;color:#1d1d1f}
  h1{font-size:1.6rem} table{border-collapse:collapse;width:100%} td,th{border-bottom:1px solid #ddd;padding:.5rem;text-align:left;vertical-align:top}
  button{font-size:1rem;padding:.6rem 1.4rem;border-radius:.4rem;border:0;background:#0a66c2;color:#fff;cursor:pointer}
  button:disabled{background:#999;cursor:not-allowed} input{font-size:1rem;padding:.4rem;margin-right:.5rem}
  video{max-width:100%;background:#000;border-radius:.4rem} .rules{background:#f3f6f9;padding:1rem 1.5rem;border-radius:.4rem}
  .msg{color:#b00020;font-weight:600} .timer{font-size:2rem;font-variant-numeric:tabular-nums} .done{font-size:1.2rem}
  .status-recording{color:#b05e00} .status-finished{color:#0a7a2f} code{word-break:break-all}`

function page(title, body) {
  return `<!doctype html><html lang="hu"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>${STYLE}</style></head><body>${body}</body></html>`
}

function interviewHtml() {
  const minutes = LIMIT_SECONDS / 60
  return page(
    content.title,
    `<h1>${esc(content.title)}</h1>
<main id="intro">
${content.guide.map((p) => `<p>${esc(p)}</p>`).join('\n')}
<h2>A kérdések</h2>
<ol>${content.questions.map((q) => `<li>${esc(q)}</li>`).join('')}</ol>
<div class="rules">
<p><strong>Időkorlát:</strong> legfeljebb ${minutes} perc. Bármikor befejezheted előbb; ${minutes} perc után a felvétel magától leáll.</p>
<p><strong>A felvételt csak egyszer indíthatod el.</strong> A Start gomb megnyomása után a link felhasználódik, újrakezdésre nincs lehetőség.</p>
<p><strong>Hozzájárulás:</strong> a Start gomb megnyomásával hozzájárulsz, hogy kép- és hangfelvétel készüljön rólad, amelyet a toborzónk megtekint.</p>
</div>
</main>
<section id="recorder">
<video id="preview" autoplay muted playsinline width="480"></video>
<p id="message" class="msg" role="alert"></p>
<p><span id="timer" class="timer" aria-live="polite"></span></p>
<button id="start" disabled>Start</button> <button id="finish" hidden>Befejezés</button>
</section>
<p id="done" class="done" hidden role="status"></p>
<script src="/interview.js"></script>`,
  )
}

function adminHtml(rows, status) {
  const label = {
    'not started': 'nem kezdte el',
    recording: 'felvétel folyamatban',
    finished: 'befejezve',
  }
  const date = (ms) => new Date(ms).toLocaleString('hu-HU', { timeZone: 'Europe/Budapest' })
  const row = (c) => {
    const s = status(c)
    const link = `/i/${c.token}`
    const detail =
      s === 'not started'
        ? `<a href="${link}">Interjú link</a><br><code>${link}</code>`
        : c.bytes
          ? `<video controls preload="none" width="320" src="/admin/videos/${c.id}"></video><br><a href="/admin/videos/${c.id}" download>Letöltés</a>`
          : 'nincs feltöltött videó'
    return `<tr data-id="${c.id}" data-status="${s}"><td>${esc(c.name)}</td><td>${esc(c.email)}</td>
<td>${date(c.created_at)}</td><td class="status-${s.replace(' ', '-')}">${label[s]}</td><td>${detail}</td></tr>`
  }
  return page(
    'Videóinterjú – admin',
    `<h1>Videóinterjú – jelöltek</h1>
<form method="post" action="/admin/candidates">
<input name="name" placeholder="Név" required aria-label="Név">
<input name="email" type="email" placeholder="E-mail" required aria-label="E-mail">
<button>Jelölt létrehozása</button></form>
<table><thead><tr><th>Név</th><th>E-mail</th><th>Létrehozva</th><th>Állapot</th><th>Link / videó</th></tr></thead>
<tbody>${rows.map(row).join('')}</tbody></table>`,
  )
}
