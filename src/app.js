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
const asset = (name) => readFileSync(new URL(`./public/${name}`, import.meta.url), 'utf8').trim()
const logo = asset('logo.svg')
const favicon = `data:image/svg+xml,${encodeURIComponent(asset('favicon.svg'))}`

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
          `<section class="card notice"><h1>Ezt az interjút már felvették.</h1>
<p>A linkkel nem lehet újra felvételt indítani. Ha kérdésed van, keresd a toborzót, aki a linket küldte.</p></section>`,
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

// Same look as jatektesztelo.com: dark violet ground, #6D4AE0 accent, lavender mono labels, Manrope.
const STYLE = `
:root{--w:60rem;--bg:#14101F;--surface:#1F1830;--surface-2:#2A2140;--card:#221A33;--line:#3A2F52;--field:#4B3F68;
  --ink:#F4F1FA;--ink-dim:#C9C2D9;--muted:#A79FBA;--accent:#6D4AE0;--accent-hover:#7C5CF0;--lavender:#B79CFF;--lavender-2:#D6C8FF;
  --ok:#5EE0A0;--warn:#FF8A5C;--err:#FF6B8A;--r:14px;--r-card:20px;
  --font:"Manrope",-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;
  --mono:"JetBrains Mono",ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color-scheme:dark}
*{box-sizing:border-box} [hidden]{display:none!important}
body{margin:0;min-height:100vh;background:var(--bg);color:var(--ink);font:16px/1.55 var(--font);-webkit-font-smoothing:antialiased;position:relative;isolation:isolate}
body::after{content:"";position:fixed;inset:0;z-index:-1;pointer-events:none;
  background-image:radial-gradient(rgba(183,156,255,.18) 1px,transparent 1.5px);background-size:26px 26px;
  -webkit-mask-image:radial-gradient(720px 480px at 65% 220px,#000 15%,transparent 100%);mask-image:radial-gradient(720px 480px at 65% 220px,#000 15%,transparent 100%)}
body::before{content:"";position:fixed;inset:0;z-index:-1;pointer-events:none;
  background:radial-gradient(1100px 680px at 70% 0,rgba(109,74,224,.36),transparent 70%),radial-gradient(900px 760px at 4% 30%,rgba(109,74,224,.15),transparent 70%),
  radial-gradient(900px 760px at 96% 62%,rgba(124,92,240,.14),transparent 70%),radial-gradient(1200px 520px at 50% 100%,rgba(109,74,224,.16),transparent 70%)}
body.wide{--w:72rem}
.top{position:sticky;top:0;z-index:20;background:rgba(20,16,31,.78);-webkit-backdrop-filter:blur(12px) saturate(140%);backdrop-filter:blur(12px) saturate(140%);border-bottom:1px solid rgba(58,47,82,.7)}
.top>div,.wrap{max-width:var(--w);margin:0 auto;padding-left:20px;padding-right:20px}
.top>div{display:flex;justify-content:space-between;align-items:center;height:60px}
.brand svg{display:block;height:32px;width:auto} .top span+span{color:var(--muted);font:500 12px/1 var(--mono);letter-spacing:.08em;text-transform:uppercase}
.wrap{padding-top:40px;padding-bottom:72px}
h1{font-size:clamp(26px,4vw,34px);line-height:1.15;letter-spacing:-.02em;font-weight:800;margin:0 0 16px;text-wrap:balance}
h2{font:500 13px/1 var(--mono);letter-spacing:.08em;text-transform:uppercase;color:var(--muted);margin:0 0 16px}
p{margin:0 0 12px} a{color:var(--lavender);text-underline-offset:2px}
.lead{max-width:42rem;color:var(--ink-dim)} .sub{color:var(--muted);font-size:14px}
.card{background:var(--surface);border:1px solid var(--line);border-radius:var(--r-card);padding:22px}
:focus-visible{outline:2px solid var(--lavender);outline-offset:2px}
button{font:700 16px/1.2 var(--font);min-height:52px;padding:0 24px;border-radius:var(--r);border:1px solid var(--accent);background:var(--accent);color:#fff;cursor:pointer;
  box-shadow:0 16px 32px -16px rgba(109,74,224,.75),inset 0 1px 0 rgba(255,255,255,.14);transition:background-color .15s ease,border-color .15s ease,transform .15s ease}
button:hover{background:var(--accent-hover);border-color:var(--accent-hover);transform:translateY(-1px)}
button:disabled{opacity:.45;cursor:not-allowed;transform:none}
button.secondary{background:transparent;color:var(--ink-dim);border-color:var(--field);box-shadow:none}
button.secondary:hover{color:var(--ink);background:rgba(109,74,224,.1);border-color:var(--accent-hover)}
button.small{font-size:14.5px;min-height:40px;padding:0 16px;border-radius:11px}
.steps{display:flex;flex-wrap:wrap;gap:8px;list-style:none;padding:0;margin:0 0 28px;font-size:14px;font-weight:600;color:var(--muted)}
.steps li{display:flex;align-items:center;gap:10px}
.steps li+li::before{content:"";width:28px;height:1px;background:var(--field)}
.steps b{display:inline-grid;place-items:center;width:28px;height:28px;border-radius:50%;border:1px solid var(--field);font-size:13px;font-weight:800}
.steps [aria-current]{color:var(--ink)} .steps [aria-current] b{background:var(--accent);border-color:var(--accent);color:#fff}
.steps .past b{font-size:0;border-color:var(--ok)} .steps .past b::after{content:"✓";font-size:13px;color:var(--ok)}
.facts{display:grid;grid-template-columns:repeat(3,1fr);margin:28px 0;background:var(--surface);border:1px solid var(--line);border-radius:var(--r-card)}
.facts div{padding:18px 20px} .facts div+div{border-left:1px solid var(--line)}
.facts dt{font:500 12px/1 var(--mono);letter-spacing:.08em;text-transform:uppercase;color:var(--muted);margin-bottom:8px}
.facts dd{margin:0;font-weight:800} .facts small{display:block;margin-top:4px;font-weight:500;font-size:14px;color:var(--ink-dim)}
.stage{display:grid;grid-template-columns:3fr 2fr;gap:20px;align-items:start}
.cam{position:relative;aspect-ratio:4/3;background:#0D0A15;border:1px solid var(--line);border-radius:var(--r-card);overflow:hidden}
.cam video{display:block;width:100%;height:100%;object-fit:cover;transform:scaleX(-1)}
.rec{position:absolute;top:14px;left:14px;display:flex;align-items:center;gap:8px;padding:6px 10px;color:var(--lavender-2);
  font:700 11.5px/1 var(--mono);letter-spacing:.08em;text-transform:uppercase;background:rgba(0,0,0,.45);border:1px solid rgba(183,156,255,.3);border-radius:8px}
.rec::before{content:"";width:8px;height:8px;border-radius:50%;background:var(--err)}
.check{margin:12px 0 0;font-size:14px;color:var(--muted)} .check.ok{color:var(--ok)}
.qs ol{margin:0;padding-left:22px;color:var(--ink-dim)} .qs li{margin-bottom:14px} .qs li:last-child{margin-bottom:0}
.qs li::marker{color:var(--lavender);font-weight:800}
.msg{margin:20px 0 0;padding:14px 18px;border:1px solid rgba(255,107,138,.35);border-radius:var(--r);background:rgba(255,107,138,.1);color:var(--err)}
.msg:empty{display:none}
.actions{display:flex;align-items:center;justify-content:space-between;gap:24px;margin-top:24px;padding-top:22px;border-top:1px solid var(--line)}
.actions>div{display:flex;gap:12px;margin-left:auto}
.consent{margin:0;max-width:36rem;font-size:14px;color:var(--muted)}
.timer{font:700 30px/1 var(--mono);letter-spacing:-.02em;font-variant-numeric:tabular-nums} .timer.low{color:var(--warn)}
.timer:empty{display:none}
.notice{max-width:36rem;margin:24px auto 0;padding:44px 32px;text-align:center;background:var(--card);
  box-shadow:0 0 0 6px rgba(109,74,224,.08),0 40px 90px -40px rgba(0,0,0,.9)}
.notice h1{font-size:24px} .notice p{color:var(--ink-dim);margin:0}
.head{display:flex;align-items:baseline;gap:12px;margin-bottom:20px} .head h1{margin:0}
.count{color:var(--lavender);font:700 15px/1 var(--mono)}
.create{display:flex;flex-wrap:wrap;align-items:end;gap:12px;margin-bottom:24px}
.field{display:flex;flex-direction:column;gap:8px;flex:1 1 14rem} label{font-size:14px;font-weight:700;color:var(--ink-dim)}
input{font:500 16px var(--font);min-height:52px;padding:0 16px;border:1px solid var(--field);border-radius:var(--r);background:var(--bg);color:var(--ink)}
input:focus-visible{outline-offset:0;border-color:var(--accent-hover)}
.table{padding:0;overflow-x:auto} table{width:100%;border-collapse:collapse}
th{padding:12px 22px;text-align:left;font:500 12px/1 var(--mono);letter-spacing:.08em;text-transform:uppercase;color:var(--muted);background:var(--card);border-bottom:1px solid var(--line)}
td{padding:16px 22px;vertical-align:top;border-bottom:1px solid var(--line)} tr:last-child td{border-bottom:0}
.name{font-weight:700} .act{display:flex;flex-wrap:wrap;gap:14px;align-items:center}
.badge{display:inline-flex;align-items:center;gap:7px;padding:5px 9px;border:1px solid var(--field);border-radius:8px;
  font:700 11.5px/1 var(--mono);letter-spacing:.06em;text-transform:uppercase;white-space:nowrap}
.badge::before{content:"";width:7px;height:7px;border-radius:50%;background:currentColor}
.s-not-started{color:var(--muted)} .s-recording{color:var(--warn);background:rgba(255,138,92,.1);border-color:rgba(255,138,92,.35)}
.s-finished{color:var(--ok);background:rgba(94,224,160,.12);border-color:rgba(94,224,160,.35)}
summary{cursor:pointer;color:var(--lavender);font-size:14px;font-weight:700}
details video{display:block;width:380px;max-width:100%;margin:12px 0 8px;border-radius:var(--r);background:#0D0A15}
.empty{padding:48px 20px;text-align:center;color:var(--muted)}
@media (max-width:760px){.stage{grid-template-columns:1fr} .facts{grid-template-columns:1fr}
  .facts div+div{border-left:0;border-top:1px solid var(--line)} .actions{flex-direction:column;align-items:stretch}
  .actions>div{margin-left:0} .actions button{flex:1} .wrap{padding-top:28px}}`

function page(title, body, bodyClass = '') {
  return `<!doctype html><html lang="hu"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<meta name="theme-color" content="#14101F"><link rel="icon" type="image/svg+xml" href="${favicon}">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Manrope:wght@500;600;700;800&amp;family=JetBrains+Mono:wght@500;700&amp;display=swap">
<style>${STYLE}</style></head><body class="${bodyClass}">
<header class="top"><div><span class="brand" role="img" aria-label="Játéktesztelő">${logo}</span><span>${bodyClass === 'wide' ? 'Videóinterjú · Admin' : 'Videóinterjú'}</span></div></header>
<div class="wrap">${body}</div></body></html>`
}

function interviewHtml() {
  const minutes = LIMIT_SECONDS / 60
  return page(
    content.title,
    `<ol class="steps" aria-label="Lépések"><li aria-current="step"><b>1</b>Felkészülés</li><li><b>2</b>Felvétel</li><li><b>3</b>Kész</li></ol>
<h1>${esc(content.title.split(' – ').at(-1))}</h1>
<main id="intro">
<div class="lead">${content.guide.map((p) => `<p>${esc(p)}</p>`).join('\n')}</div>
<dl class="facts">
<div><dt>Időkorlát</dt><dd>legfeljebb ${minutes} perc<small>Előbb is befejezheted; ${minutes} perc után magától leáll.</small></dd></div>
<div><dt>Próbálkozás</dt><dd>csak egyszer indítható<small>Indítás után a link felhasználódik, újrakezdés nincs.</small></dd></div>
<div><dt>Eszköz</dt><dd>kamera és mikrofon<small>Telefonon is megy: felvétel közben ne zárd le a képernyőt, és ne válts másik alkalmazásra.</small></dd></div>
</dl>
</main>
<section id="recorder">
<div class="stage">
<div><div class="cam"><video id="preview" autoplay muted playsinline></video><span id="rec" class="rec" hidden>Felvétel</span></div>
<p id="check" class="check">Kamera és mikrofon indítása…</p></div>
<div class="card qs"><h2>A kérdések</h2><ol>${content.questions.map((q) => `<li>${esc(q)}</li>`).join('')}</ol></div>
</div>
<p id="message" class="msg" role="alert"></p>
<div class="actions">
<p id="consent" class="consent">A felvételt csak egyszer indíthatod el. A „Felvétel indítása” gombbal hozzájárulsz, hogy kép- és hangfelvétel készüljön rólad, amelyet a toborzónk megtekint.</p>
<span id="timer" class="timer" aria-live="polite"></span>
<div><button id="finish" class="secondary" hidden>Felvétel befejezése</button><button id="start" disabled>Felvétel indítása</button></div>
</div>
</section>
<section id="done" class="card notice" hidden role="status"><h1 id="done-title"></h1><p id="done-text"></p></section>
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
        ? `<button type="button" class="secondary small" data-copy="${link}">Link másolása</button><a class="sub" href="${link}" target="_blank" rel="noopener">Megnyitás</a>`
        : c.bytes
          ? `<details><summary>Videó megtekintése</summary><video controls preload="none" src="/admin/videos/${c.id}"></video><a class="sub" href="/admin/videos/${c.id}" download>Letöltés</a></details>`
          : '<span class="sub">Nincs feltöltött videó</span>'
    return `<tr data-id="${c.id}" data-status="${s}"><td><div class="name">${esc(c.name)}</div><div class="sub">${esc(c.email)}</div></td>
<td class="sub">${date(c.created_at)}</td><td><span class="badge s-${s.replace(' ', '-')}">${label[s]}</span></td><td><div class="act">${detail}</div></td></tr>`
  }
  const list = rows.length
    ? `<div class="card table"><table><thead><tr><th>Jelölt</th><th>Létrehozva</th><th>Állapot</th><th><span hidden>Művelet</span></th></tr></thead>
<tbody>${rows.map(row).join('')}</tbody></table></div>`
    : '<p class="card empty">Még nincs jelölt. Add hozzá az elsőt a fenti űrlappal.</p>'
  return page(
    'Videóinterjú – admin',
    `<div class="head"><h1>Jelöltek</h1><span class="count">${rows.length}</span></div>
<form class="card create" method="post" action="/admin/candidates">
<div class="field"><label for="name">Név</label><input id="name" name="name" required autocomplete="off"></div>
<div class="field"><label for="email">E-mail</label><input id="email" name="email" type="email" required autocomplete="off"></div>
<button>Jelölt hozzáadása</button></form>
${list}
<script>${COPY_SCRIPT}</script>`,
    'wide',
  )
}

// Copies the full interview URL; falls back to a prompt where the clipboard API is unavailable (plain http).
const COPY_SCRIPT = `document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-copy]'); if (!b) return
  const url = new URL(b.dataset.copy, location).href
  try { await navigator.clipboard.writeText(url) } catch { return prompt('Másold ki a linket:', url) }
  b.textContent = 'Másolva ✓'; setTimeout(() => { b.textContent = 'Link másolása' }, 2000)
})`
