// Candidate page: camera check, one recording, 5-second pieces uploaded in order.
const TYPES = [
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
  'video/mp4',
]
const ALLOWANCE_MS = 15_000
const token = location.pathname.split('/')[2]
const $ = (id) => document.getElementById(id)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const showError = (text) => {
  $('message').textContent = text
}
const step = (n) =>
  document.querySelectorAll('.steps li').forEach((li, i) => {
    li.classList.toggle('past', i < n - 1)
    if (i === n - 1) li.setAttribute('aria-current', 'step')
    else li.removeAttribute('aria-current')
  })

let stream
let recorder
let uploadKey
let deadline
let next = 0
let uploading = false
let stopped = false
let lost = false
const queue = []

const mimeType = window.MediaRecorder && TYPES.find((t) => MediaRecorder.isTypeSupported(t))

if (!navigator.mediaDevices?.getUserMedia || !mimeType) {
  $('check').textContent = ''
  showError(
    'Ez a böngésző nem tud videót felvenni. Kérjük, nyisd meg a linket Chrome-ban vagy Firefoxban.',
  )
} else {
  navigator.mediaDevices
    .getUserMedia({ video: true, audio: true })
    .then((s) => {
      stream = s
      $('preview').srcObject = s
      $('check').textContent = '✓ Kamera és mikrofon rendben'
      $('check').classList.add('ok')
      $('start').disabled = false
    })
    .catch(() => {
      $('check').textContent = ''
      showError(
        'Nem kaptunk hozzáférést a kamerához és a mikrofonhoz. Engedélyezd őket a böngésző címsorában, majd töltsd újra az oldalt. A link nem használódott el.',
      )
    })
}

const warnBeforeClose = (event) => {
  event.preventDefault()
  event.returnValue = ''
}

$('start').addEventListener('click', async () => {
  $('start').disabled = true
  showError('')
  let res
  try {
    res = await fetch(`/i/${token}/start`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mimeType }),
    })
  } catch {
    $('start').disabled = false
    return showError(
      'Nem sikerült kapcsolódni a szerverhez. Ellenőrizd az internetkapcsolatot, és próbáld újra.',
    )
  }
  if (!res.ok) {
    return showError(
      res.status === 409
        ? 'Ezt az interjút már felvették.'
        : 'Nem sikerült elindítani a felvételt.',
    )
  }
  const body = await res.json()
  uploadKey = body.uploadKey
  deadline = Date.now() + body.limitSeconds * 1000

  recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 1_000_000 })
  recorder.addEventListener('dataavailable', (event) => {
    if (event.data.size > 0) queue.push(event.data)
    pump()
  })
  recorder.addEventListener('stop', () => {
    stopped = true
    for (const track of stream.getTracks()) track.stop()
    pump()
  })
  recorder.start(5000)
  window.addEventListener('beforeunload', warnBeforeClose)
  $('intro').hidden = true
  $('consent').hidden = true
  $('check').hidden = true
  $('start').hidden = true
  $('finish').hidden = false
  $('rec').hidden = false
  step(2)
  tick()
})

$('finish').addEventListener('click', () => stopRecording())

function stopRecording() {
  $('finish').disabled = true
  $('rec').hidden = true
  $('timer').classList.remove('low')
  $('timer').textContent = 'Feltöltés…'
  if (recorder.state !== 'inactive') recorder.stop()
}

function tick() {
  if (stopped) return
  const left = Math.max(0, deadline - Date.now())
  const s = Math.ceil(left / 1000)
  $('timer').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
  $('timer').classList.toggle('low', s <= 60)
  if (left === 0) return stopRecording()
  setTimeout(tick, 250)
}

// Uploads queued pieces one at a time, in order; finishes once the recorder stopped.
async function pump() {
  if (uploading) return
  uploading = true
  while (queue.length > 0) {
    if (!lost && !(await upload(next, queue[0]))) lost = true
    queue.shift()
    next++
  }
  uploading = false
  if (stopped) await finish()
}

async function upload(n, blob) {
  while (Date.now() < deadline + ALLOWANCE_MS) {
    try {
      const res = await fetch(`/i/${token}/chunks/${n}`, {
        method: 'PUT',
        headers: { 'x-upload-key': uploadKey },
        body: blob,
      })
      if (res.ok) return true
      if (res.status < 500 && res.status !== 408 && res.status !== 429) return false
    } catch {
      // network error: retry below
    }
    await sleep(2000)
  }
  return false
}

let finishing = false
async function finish() {
  if (finishing) return
  finishing = true
  for (let i = 0; i < 5; i++) {
    try {
      const res = await fetch(`/i/${token}/finish`, {
        method: 'POST',
        headers: { 'x-upload-key': uploadKey },
      })
      if (res.ok || res.status === 410) break
    } catch {
      // network error: retry below
    }
    await sleep(2000)
  }
  window.removeEventListener('beforeunload', warnBeforeClose)
  $('recorder').hidden = true
  $('done').hidden = false
  step(3)
  $('done-title').textContent = lost ? 'A felvétel véget ért' : 'Köszönjük, megkaptuk a videódat'
  $('done-text').textContent = lost
    ? 'A videód egy részét nem sikerült feltölteni, de amit felküldtünk, el van mentve. Ezt az ablakot bezárhatod.'
    : 'A toborzónk hamarosan megnézi. Ezt az ablakot bezárhatod.'
}
