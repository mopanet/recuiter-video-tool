# recuiter-video-tool

One-way video interview proof of concept: a recruiter creates a candidate, the candidate opens a
personal link, reads the job guide and questions, and records one answer video (max 10 minutes)
that the recruiter plays back later. Node 22.13+, no dependencies.

## Run it

```bash
echo 'ADMIN_PASSWORD=choose-a-password' > .env   # required; .env is git-ignored
npm start                                        # listens on 0.0.0.0:3000 (PORT to change)
```

Open `http://localhost:3000/admin` (any user name, the password above), create a candidate and
send them the interview link shown in the list. The camera only works over HTTPS or on
`localhost`. Data (SQLite + videos) lives in `data/` (git-ignored, `DATA_DIR` to change) — it is
personal data: test with your own face only. The job guide and questions are in `content.json`.

Built with the risk-tiered, two-gate agentic workflow (gstack + OpenSpec for large changes + TDD).
See `.dev/guide.md` for the full process (the root `CLAUDE.md` imports it). Engineering
source-of-truth: `openspec/`.

## How development works
Every task is tiered by risk: **T0** (trivial — just do it), **T1** (small feature — short plan,
you approve at **GATE 1**, build with tests, one review, PR) or **T2** (large/risky — full
OpenSpec loop with TDD, triple review and a **GATE 2** go-live approval). You never run
npm/git/tests by hand.

```bash
npm test          # run the scenario tests
npm run gates     # check + test + secret-scan + openspec validate
```

Start a slice — T1 (default): just describe it; T2 (large/risky):
```text
/opsx:propose "<your idea>"
```
