# Spec Delta

## Purpose

Lets a recruiter create candidates with personal interview links, follow each candidate's
interview status, and watch the recorded videos, behind a password.

## ADDED Requirements

### Requirement: Admin area requires a password
Every admin page, admin action and recorded video SHALL be available only to a request that
presents the configured admin password. The system SHALL refuse to start when no admin password is
configured.

#### Scenario: Correct password
- **WHEN** a request to the admin area presents the configured password
- **THEN** the system serves it

#### Scenario: Missing or wrong password
- **WHEN** a request to the admin area presents no password or a wrong one
- **THEN** the system refuses it and returns no candidate data

#### Scenario: Video requested without the password
- **WHEN** a recorded video is requested without the admin password, even with a valid interview
  link token
- **THEN** the system refuses it

#### Scenario: No password configured
- **WHEN** the system is started without an admin password configured
- **THEN** it exits with an error that names the missing setting and serves nothing

### Requirement: Create a candidate
The admin SHALL be able to create a candidate from a name and an e-mail address. The system SHALL
generate a new interview link for that candidate and show it to the admin.

#### Scenario: Candidate created
- **WHEN** the admin submits a name and an e-mail address
- **THEN** a candidate with status "not started" exists and the admin sees their interview link

#### Scenario: Missing name or e-mail
- **WHEN** the admin submits the form with an empty name or an empty e-mail address
- **THEN** the system rejects it and no candidate is created

#### Scenario: Request forged from another website
- **WHEN** another website makes the admin's browser submit the create form
- **THEN** the system refuses it and no candidate is created

#### Scenario: Every link is different
- **WHEN** the admin creates two candidates, even with identical name and e-mail
- **THEN** the two interview links differ

### Requirement: Candidate list with status
The admin SHALL see all candidates, newest first, each with name, e-mail, creation time and one
status: "not started", "recording" or "finished". For a candidate who has not started, the list
SHALL show the interview link.

#### Scenario: Statuses over an interview's life
- **WHEN** the admin views the list before a candidate starts, during the recording, and after it
  finished
- **THEN** that candidate's status reads "not started", then "recording", then "finished"

#### Scenario: Abandoned recording
- **WHEN** a candidate started but never finished and the time limit has passed
- **THEN** that candidate's status reads "finished"

#### Scenario: Candidate text is shown as text
- **WHEN** a candidate's name contains HTML markup
- **THEN** the list shows it as plain text and does not interpret it

### Requirement: Watch a recorded video
The admin SHALL be able to play the video of any candidate whose interview has stored video, in the
browser, in the format the candidate's browser recorded it.

#### Scenario: Finished interview
- **WHEN** the admin opens a finished candidate's video
- **THEN** the system serves the stored video with the media type it was recorded in

#### Scenario: Part of the video requested
- **WHEN** the browser asks for a byte range of the video
- **THEN** the system serves exactly that range

#### Scenario: No video yet
- **WHEN** the admin requests the video of a candidate who has not started
- **THEN** the system responds with "not found"
