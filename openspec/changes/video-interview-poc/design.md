# Design

## Context

The repository is an empty scaffold: Node (ESM, `node --test`, Biome), no runtime code, no
dependencies. CI runs Node 22; the devcontainer runs Node 24, where `node:sqlite` was confirmed to
work without a flag. Port 3000 is the container's published dev port. See `proposal.md` for the
motivation and the out-of-scope list.

## Goals / Non-Goals

**Goals:**
- The whole flow works end to end with zero npm dependencies and no build step.
- Everything the specs require of the server is testable with `node --test` against a real HTTP
  server on a temporary data directory, with an injectable clock.
- A recording survives a closed tab, and the one-attempt rule holds under concurrent requests.

**Non-Goals:**
- A front-end framework, TypeScript, a bundler, an ORM, or a migration system.
- Background jobs, queues, or timers on the server.
- Good seeking in the stored video, or one uniform video format.
- Horizontal scaling: one process, one disk.

## Decisions

### 1. Node built-ins only
`node:http` for the server, `node:sqlite` for data, `node:crypto` for tokens, `node:fs` for videos.
*Alternative:* Express + better-sqlite3 + multer — three dependencies to save roughly 60 lines.
*Alternative:* a JSON file instead of SQLite — but the one-attempt rule needs an atomic
"start if not started", which SQLite gives in one statement.

### 2. Layout

```
content.json            job guide + questions (Hungarian, edited by hand)
src/server.js           reads env, calls createApp, listens on 0.0.0.0:PORT (default 3000)
src/app.js              createApp({ dataDir, adminPassword, now }) -> request handler
src/public/interview.js candidate page logic (camera, recorder, upload, timer)
data/                   app.db + videos/<id>   (git-ignored)
```

`createApp` takes `now` (default `Date.now`) so time-limit tests do not sleep. Pages are rendered
by the server as HTML strings, with one escaping helper used for every value that came from a
person. Only `interview.js` is a static file.

### 3. One table, status derived from timestamps

```
candidates(id, token UNIQUE, name, email, created_at,
           started_at, finished_at, upload_key, mime_type,
           next_chunk DEFAULT 0, bytes DEFAULT 0)
```

```
not started : started_at IS NULL
finished    : finished_at IS NOT NULL  OR  now > started_at + limit + allowance
recording   : otherwise
```

Deriving "finished" on read is what makes an abandoned recording end without any background job.
*Alternative:* a stored status column plus a sweeper timer — more moving parts, same result.

### 4. The link is used up at Start, by one atomic statement

`UPDATE candidates SET started_at=?, upload_key=?, mime_type=? WHERE token=? AND started_at IS NULL`
and the start succeeds only if exactly one row changed. This is the whole one-attempt rule and it is
race-free.

*Alternative considered:* use the link up when the page is opened, as the original request literally
says. Rejected: mail scanners and chat apps open links to build previews, and an accidental reload
would lock the candidate out. Since the questions are shown before Start anyway, burning on open
would not stop anyone from preparing.

### 5. Token in the URL, separate upload credential after Start
- Token: 32 random bytes, base64url, stored as-is so the admin list can show the link again.
- Start returns a second random value, the upload credential, kept only in the page's memory and
  sent as the `X-Upload-Key` header with every piece and with Finish.

Without the second value, anyone who later sees the link (mail archive, browser history) could
append to or overwrite a recording in progress. A reload loses the credential, which is the intended
behaviour: the attempt is over.

### 6. Routes

| Route | Purpose | Notable responses |
|---|---|---|
| `GET /i/:token` | interview page, or "already taken" page | 404 unknown token |
| `POST /i/:token/start` `{mimeType}` | use the link up | 200 `{uploadKey, limitSeconds}`, 409 already started, 400 bad type |
| `PUT /i/:token/chunks/:n` (raw body) | store piece `n` | 204, 403 bad key, 409 gap, 410 too late or finished, 413 too big |
| `POST /i/:token/finish` | mark finished | 204, 403 bad key |
| `GET /admin` | candidate list + create form | 401 without password |
| `POST /admin/candidates` | create candidate | 303 back to `/admin`, 400 invalid |
| `GET /admin/videos/:id` | the video, single byte range supported | 404 no video |
| `GET /interview.js` | static script | |

### 7. Ordered pieces, appended to one file
The browser records with `MediaRecorder.start(5000)` at about 1 Mbit/s video, so a piece is roughly
0.7 MB and ten minutes about 80 MB. Pieces are uploaded one at a time, in order.

On the server, for piece `n`:
- `n < next_chunk` → already stored, answer 204 and do nothing (safe retry);
- `n > next_chunk` → 409;
- `n == next_chunk` → truncate the file to `bytes` (drops a half-written piece left by a crash),
  append, then update `next_chunk` and `bytes`.

Limits, enforced while reading the body: 8 MB per piece, 300 MB per video.
*Alternative:* one upload at the end — simpler, but a closed tab in minute 9 loses everything while
the link is already used.

### 8. Time limit
`limit = 600 s`, `allowance = 15 s`. A piece or a Finish arriving after
`started_at + limit + allowance` gets 410. The page counts down from `limitSeconds` and stops the
recorder at zero; the server check is the one that counts.

### 9. Video format: store what the browser records
The page picks the first supported of `video/webm;codecs=vp9,opus`, `video/webm;codecs=vp8,opus`,
`video/webm`, `video/mp4`. The server accepts only a type starting with `video/webm` or `video/mp4`,
stores the bare type, and serves the file with exactly that `Content-Type` plus
`X-Content-Type-Options: nosniff`.

The allowlist matters: the video is served from the admin's origin, so a candidate-chosen type such
as `text/html` would be stored script execution in the admin area.
*Alternative:* transcode everything to MP4 with ffmpeg — a system dependency, not needed to prove
the flow.

### 10. Admin protection
HTTP Basic authentication; any user name, password from `ADMIN_PASSWORD`, compared in constant time.
The server exits at start-up if the variable is empty. `POST /admin/candidates` is refused when the
browser marks the request as cross-site (`Sec-Fetch-Site` present and not `same-origin`), because a
browser attaches Basic credentials to cross-site form posts on its own.
*Alternative:* a login form with sessions — more code, no gain for one shared password.

### 11. Small hardening that costs one line each
- The candidate page sends `Referrer-Policy: no-referrer`, so the token does not leak to other sites.
- The server does not log request URLs, because they contain tokens.
- The page warns before closing the tab while recording.

## Risks / Trade-offs

- [The joined WebM has no duration or seek index, so scrubbing in the admin player is poor] →
  Accepted for the PoC. Fix later by remuxing once with ffmpeg after Finish.
- [Safari records MP4; whether its 5-second pieces play back when joined is unverified] → Covered by
  the manual browser check in tasks. If it fails, Safari is declared unsupported in the PoC and the
  page says so. *Result (2026-12-03):* Chromium verified end to end (record, finish, closed tab,
  denied camera, joined WebM plays in `/admin`); Safari not yet checked — no Safari in the
  devcontainer, left to the user's manual check.
- [The admin's browser may not play the format the candidate's browser recorded] → Accepted; the
  video can still be downloaded. Transcoding would remove this.
- [Tokens are stored in clear text; a leaked database exposes unused links] → Accepted: the same
  disk holds the videos themselves. Hash the tokens if the links ever outlive a PoC.
- [Basic authentication sends the password with every request] → Only acceptable over HTTPS or
  localhost, which the camera requires anyway.
- [A network drop longer than the time limit loses the pieces not yet uploaded] → The page retries
  each piece until the deadline; what was uploaded before stays.
- [`node:sqlite` is still marked experimental and prints a warning] → Its API surface used here is
  three calls; swapping to another SQLite binding is contained in `src/app.js`.
- [Video of a person is personal data and the PoC has no consent record, retention or erasure] →
  Test only with our own faces. Deleting a candidate means removing the row and the file by hand.

## Migration Plan

Nothing is deployed and nothing existing changes. Rollback is deleting the branch; all runtime state
lives in the git-ignored `data/` directory.
