# Spec Delta

## Purpose

Lets a job candidate open a personal link, read about the job and the questions, and record one
time-limited answer video that is stored with their candidate record.

## ADDED Requirements

### Requirement: Personal interview link
The system SHALL give each candidate one interview link containing an unguessable token, and SHALL
serve the interview page only for a token that belongs to a candidate.

#### Scenario: Valid link
- **WHEN** a visitor opens a link whose token belongs to a candidate who has not started
- **THEN** the system shows the interview page for that candidate

#### Scenario: Unknown token
- **WHEN** a visitor opens a link whose token belongs to no candidate
- **THEN** the system responds with "not found" and reveals nothing about any candidate

### Requirement: Guide and questions before recording
Before recording starts, the interview page SHALL show the job guide, the interview questions, the
10-minute limit, the fact that recording can be started only once, and a notice that pressing Start
means consenting to being recorded.

#### Scenario: Candidate reads the page
- **WHEN** a candidate opens an unused link
- **THEN** the page shows the job guide, every interview question, the time limit, the
  one-attempt warning and the recording consent notice

### Requirement: Opening the link does not use it up
The system SHALL allow an unused link to be opened any number of times; only starting a recording
uses the link up.

#### Scenario: Link opened repeatedly
- **WHEN** an unused link is opened three times without pressing Start
- **THEN** each time the interview page is shown and the candidate's status stays "not started"

### Requirement: Camera check before start
The interview page SHALL let the candidate start only after the browser has granted access to both
camera and microphone and the candidate sees their own camera preview.

#### Scenario: Access granted
- **WHEN** the candidate grants camera and microphone access
- **THEN** the page shows the live camera preview and the Start control becomes usable

#### Scenario: Access denied or unsupported
- **WHEN** the candidate denies access, or the browser cannot record video
- **THEN** the page explains the problem, the Start control stays unusable, and the link stays
  unused

### Requirement: A link starts exactly one recording
The system SHALL accept exactly one start per link. Starting SHALL record the start time on the
server and return an upload credential that is given out only once.

#### Scenario: First start
- **WHEN** the candidate presses Start on an unused link
- **THEN** the system marks the link as used, records the start time, and returns the upload
  credential

#### Scenario: Second start
- **WHEN** a start is requested for a link that was already started
- **THEN** the system rejects it and no existing recording is changed

#### Scenario: Two starts at the same moment
- **WHEN** two start requests for the same unused link arrive simultaneously
- **THEN** exactly one succeeds and the other is rejected

#### Scenario: Start with a non-video format
- **WHEN** a start request declares a recording format that is not an accepted video format
- **THEN** the system rejects it and the link stays unused

#### Scenario: Used link opened again
- **WHEN** a link that was already started is opened
- **THEN** the page says the interview was already taken and offers no way to record

### Requirement: Upload during recording
The system SHALL accept the recording as ordered pieces while it is being recorded and SHALL store
them in order as one video. Only a request carrying the upload credential of that start SHALL be
accepted.

#### Scenario: Pieces arrive in order
- **WHEN** pieces 0, 1 and 2 are uploaded with the correct upload credential
- **THEN** the stored video is exactly pieces 0, 1 and 2 joined in that order

#### Scenario: A piece is sent again
- **WHEN** a piece that was already stored is uploaded again
- **THEN** the system reports success and the stored video is unchanged

#### Scenario: A piece is skipped
- **WHEN** a piece arrives whose number is higher than the next expected one
- **THEN** the system rejects it and the stored video is unchanged

#### Scenario: Wrong or missing credential
- **WHEN** a piece is uploaded with only the link token, or with a wrong upload credential
- **THEN** the system rejects it and the stored video is unchanged

#### Scenario: Oversized upload
- **WHEN** a single piece, or the video in total, exceeds the size limit
- **THEN** the system rejects the piece and the stored video is unchanged

### Requirement: Ten-minute limit enforced by the server
The system SHALL stop accepting pieces 10 minutes after the recorded start time, plus a short
allowance for the last piece in transit, regardless of what the browser reports.

#### Scenario: Piece within the limit
- **WHEN** a piece arrives 9 minutes after the start
- **THEN** the system stores it

#### Scenario: Piece after the limit
- **WHEN** a piece arrives 11 minutes after the start
- **THEN** the system rejects it and the stored video is unchanged

### Requirement: Recording ends by choice or by time
The interview page SHALL show the remaining time, let the candidate finish early, and stop
recording by itself when 10 minutes have passed. After either, the candidate SHALL see a
confirmation that the video was saved.

#### Scenario: Candidate finishes early
- **WHEN** the candidate presses Finish after 4 minutes
- **THEN** the remaining pieces are uploaded, the interview is marked finished, and the candidate
  sees the confirmation

#### Scenario: Time runs out
- **WHEN** 10 minutes pass without the candidate pressing Finish
- **THEN** recording stops by itself, the remaining pieces are uploaded, the interview is marked
  finished, and the candidate sees the confirmation

#### Scenario: Upload after finishing
- **WHEN** a piece is uploaded after the interview was marked finished
- **THEN** the system rejects it

### Requirement: An interrupted recording is kept
If the candidate's browser disappears mid-recording, the system SHALL keep every piece already
stored and SHALL treat the interview as finished once the time limit has passed. The link SHALL
stay used.

#### Scenario: Tab closed mid-recording
- **WHEN** the candidate closes the tab 3 minutes into the recording and the time limit then passes
- **THEN** the pieces uploaded in those 3 minutes are kept as the candidate's video, the interview
  counts as finished, and the link cannot start a new recording
