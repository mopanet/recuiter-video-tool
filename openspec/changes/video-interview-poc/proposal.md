# Proposal

**Tier: T2** — introduces the data model, access tokens, an admin password and stored personal
data (video of a candidate).

## Why

We want to screen job candidates with a one-way video interview: the candidate opens a personal
link, reads about the job, and records one answer video that a recruiter watches later. Commercial
tools exist (Willo, Hireflix, Spark Hire, HireVue), but no maintained open-source one does, and we
want to see how small a self-hosted version can be before deciding to buy or build. This change is
that proof of concept: the simplest thing that runs the whole flow end to end.

## What Changes

- An admin creates a candidate (name, email) and gets a personal interview link with an
  unguessable token.
- The candidate page shows the job guide and the interview questions, and has a camera and
  microphone check.
- Pressing **Start** uses the link up — a link can start exactly one recording, ever. Opening the
  page beforehand does not use it up.
- The browser records camera and microphone for at most 10 minutes. The candidate can finish
  earlier; at 10 minutes the recording stops by itself.
- The video is uploaded in small pieces while recording, so a closed tab or a crash keeps
  everything recorded up to that point.
- The server enforces the 10-minute limit itself and does not trust the browser's clock.
- The admin sees all candidates with their status and can play each video. The admin area is
  protected by a password.
- One job guide and one question list for the whole PoC, kept in an editable content file.

Out of scope for the PoC: sending e-mails, several jobs or question sets, per-question recording,
retakes, resetting a used link, deleting candidates, scoring or AI analysis, cloud storage, video
transcoding, user accounts, and GDPR tooling (consent records, retention, erasure). Only test with
our own faces until those exist.

## Capabilities

### New Capabilities

- `candidate-interview`: the candidate's side — opening a personal link, reading the guide and
  questions, starting the one allowed recording, uploading it, and finishing within the time limit.
- `interview-admin`: the recruiter's side — the password-protected area for creating candidates,
  seeing their interview status, and playing recorded videos.

### Modified Capabilities

None — the repository has no specs yet.

## Impact

- **Code:** first real code in the repo — an HTTP server and three static pages under `src/`,
  tests under `test/`.
- **Dependencies:** none added. Node built-ins only (`node:http`, `node:sqlite`, `node:crypto`,
  `node:fs`). `node:sqlite` needs Node 22.13 or newer; `package.json` `engines` is raised to match.
- **Data:** a new `data/` directory (SQLite file and video files), git-ignored. It holds personal
  data.
- **Configuration:** `ADMIN_PASSWORD` environment variable, required to start the server.
- **Runtime:** listens on `0.0.0.0:3000`. The camera only works over HTTPS or on `localhost`, so
  the app must be reached through one of those.
