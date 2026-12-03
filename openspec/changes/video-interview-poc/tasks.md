# Tasks

Every scenario in `specs/` gets a failing test first, then the minimal code that passes it. Tests
start the real request handler on port 0 with a temporary data directory and an injected clock.

## 1. Setup

- [x] 1.1 Raise `engines.node` in `package.json` to `>=22.13` and add a `start` script running `src/server.js`; verify `npm pkg get engines.node scripts.start` prints both values
- [x] 1.2 Add `data/` to `.gitignore`; verify `git status` stays clean after creating `data/x`
- [x] 1.3 Add `content.json` with a Hungarian sample job guide and 3-4 sample questions; verify it parses with `node -e "JSON.parse(require('fs').readFileSync('content.json'))"`
- [x] 1.4 Add a test helper that starts `createApp` on port 0 with a temp directory and a settable clock and removes the directory afterwards; verify a smoke test using it passes

## 2. Admin area

- [x] 2.1 Admin password: tests for correct, missing and wrong password on `GET /admin`, and for `createApp` throwing when the password is empty; implement Basic auth with constant-time comparison; verify tests pass
- [x] 2.2 Create candidate: tests for a created candidate with status "not started" and a visible link, for rejected empty name or e-mail, for two different links from identical input, and for a refused cross-site post; implement the table, token generation and `POST /admin/candidates`; verify tests pass
- [x] 2.3 Candidate list: tests for newest-first order, the three statuses including an abandoned recording past the limit, the link shown only before start, and a name containing HTML rendered as text; implement the list page and the derived status; verify tests pass
- [x] 2.4 Document in `README.md` how to set `ADMIN_PASSWORD`, start the server and open `/admin`; verify the documented commands run as written

## 3. Interview link and start

- [x] 3.1 Interview page: tests for a valid link showing guide, every question, time limit, one-attempt warning and consent notice, for an unknown token returning 404, for repeated opening leaving the status "not started", and for the `Referrer-Policy` header; implement `GET /i/:token`; verify tests pass
- [x] 3.2 Start: tests for a first start returning an upload credential and recording the start time, a second start rejected, two simultaneous starts yielding exactly one success, a rejected media type outside the allowlist, and a used link showing the "already taken" page; implement the atomic start; verify tests pass

## 4. Upload, time limit, finish

- [x] 4.1 Ordered pieces: tests for pieces 0-2 stored byte-for-byte in order, a repeated piece leaving the file unchanged, a skipped piece rejected, and a wrong or missing upload credential rejected (including a request with only the link token); implement `PUT /i/:token/chunks/:n`; verify tests pass
- [x] 4.2 Size limits: tests for an oversized piece and an exceeded total both rejected with the file unchanged; implement the limits while reading the body; verify tests pass
- [x] 4.3 Time limit: tests with the injected clock for a piece at 9 minutes stored and a piece at 11 minutes rejected; implement the deadline check; verify tests pass
- [x] 4.4 Finish: tests for Finish marking the interview finished, a piece after Finish rejected, and an abandoned recording keeping its pieces and counting as finished after the limit; implement `POST /i/:token/finish`; verify tests pass

## 5. Video playback

- [x] 5.1 Tests for a finished video served with its recorded media type and `nosniff`, a byte range served exactly, a not-started candidate returning 404, and the video refused without the admin password even with a valid link token; implement `GET /admin/videos/:id` and the player link in the list; verify tests pass

## 6. Candidate page in the browser

- [x] 6.1 Implement `src/public/interview.js`: camera and microphone request with live preview, Start usable only after access is granted, a clear message when access is denied or recording is unsupported; verify by opening an unused link in Chromium and seeing the preview, and by denying access and seeing the message with the link still unused in `/admin`
- [x] 6.2 Implement recording and upload: media type selection, 5-second pieces, one-at-a-time upload with retry until the deadline, countdown, Finish button, automatic stop at zero, close-tab warning, confirmation screen; verify by recording 20 seconds, pressing Finish and playing the video in `/admin`
- [x] 6.3 Verify the interrupted case by closing the tab mid-recording: the link shows "already taken" and the partial video plays in `/admin` after the limit

## 7. Integration

- [x] 7.1 Run `npm run gates` (lint, all tests, secret scan, `openspec validate --all`) and verify it is green
- [x] 7.2 Start the server on `0.0.0.0:3000` and hand the user the URL from `$DEV_SERVE_URLS` for the end-to-end check in Chrome/Firefox and, if available, Safari; record the Safari result in `design.md` under Risks

## Workflow follow-up

- Review round for T2: `/review`, `/codex`, `/cso`.
- Archive the change with `/opsx:archive` after the user has reviewed the PoC.
