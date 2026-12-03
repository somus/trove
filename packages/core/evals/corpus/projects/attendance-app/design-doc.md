# Hajri: attendance and progress app for Akshar Saathi

Author: Rohan Deshpande
Reviewers: Meera Kulkarni (coordinator), Farhan Shaikh (volunteer, backend developer), Priya Nair (volunteer, main user)
Status: approved, version 1.3
Last updated: 20 November 2026

## 1. Background

Akshar Saathi runs an after school learning centre for about 54 children. Attendance is currently written in a paper register by whichever volunteer is in charge that day. Once a month, Meera copies the register into a spreadsheet so that she can report attendance to donors and follow up with families of children who stop coming.

This process has several problems:

1. The register is sometimes left at a volunteer's home, and that day's attendance is written on a loose sheet that gets lost.
2. Copying 54 names by 13 sessions a month into a spreadsheet takes Meera about three hours every month.
3. Nobody notices quickly when a child stops coming. By the time the monthly spreadsheet is ready, a child may have missed three weeks.
4. Learning levels (for example, the reading levels from our reading checks) are kept in a different spreadsheet, so we cannot easily see whether children who attend more also progress more.
5. Volunteers change often, and each new volunteer has to be shown where everything is.

The goal of this project is a small, reliable app that volunteers can use on the centre's tablets and on their own phones to mark attendance in under two minutes, that warns the coordinator when a child is missing too often, and that keeps reading and maths levels in the same place.

## 2. Goals and non-goals

### Goals
- Mark attendance for a session in under two minutes for 40 children.
- Work fully without internet in the hall, and sync later.
- Let the coordinator see attendance per child, per month and per group.
- Flag children who have missed four or more sessions in a row.
- Record learning levels from the twice yearly reading check and the maths check.
- Export data to a spreadsheet for donor reports.
- Be cheap to run: under Rs 500 per month for hosting.
- Be maintainable by one volunteer developer in their spare time.

### Non-goals
- Not a full school management system. No fees, no timetables, no report cards.
- No parent facing app in this version. Parents do not all have smartphones, and we do not want to collect more personal data than needed.
- No photographs of children stored in the app.
- No integration with government school systems.

## 3. Users

**Volunteers** mark attendance and, occasionally, enter learning levels after a check. They use either the centre's Android tablets or their own phones. Many volunteers are not technical. Some are comfortable only in Marathi or Hindi.

**The coordinator** (Meera, and in future the coordinator of any new centre) adds and removes children, assigns them to groups, sees reports, and follows up on absences.

**The treasurer** (Deepak) needs only the monthly attendance numbers for donor reports and grant reporting.

## 4. Requirements in detail

### 4.1 Attendance
- A session belongs to a date and one or more groups.
- Default state for each child is "absent"; the volunteer taps children who are present. During testing with paper, we found that tapping present children is faster because attendance is usually 70 to 80 percent, but the list is ordered so that regular attenders are at the top.
- A volunteer can correct attendance for the same day until midnight. After that, only the coordinator can change it.
- Late arrival is recorded as present. We do not track exact times.

### 4.2 Children
- Fields: name (in Devanagari and Latin script), year of birth, gender, school name, school class, group, parent's name, one phone number, date joined, date left, notes.
- Aadhaar numbers are not stored. We collected them on paper in the past for school admission help, but they are not needed in this app.
- A child is never deleted, only marked as left, so that history is kept for reports.

### 4.3 Learning levels
- Reading level on a five step scale: cannot read letters, letters, words, paragraph, story with understanding.
- Maths level on a five step scale: number recognition, addition and subtraction, multiplication, division, fractions and word problems.
- Each check has a date and the volunteer who did it.

### 4.4 Alerts
- A child who misses four sessions in a row appears on the coordinator's home screen with the parent's phone number and a "called" checkbox.
- No SMS or WhatsApp is sent automatically. The coordinator decides whom to call.

### 4.5 Reports
- Monthly attendance per child and per group, as a table and as a spreadsheet export.
- Average attendance per session for the month.
- Learning level change between two checks for each child.

### 4.6 Languages
The interface must be available in English, Marathi and Hindi. Children's names are entered in Devanagari and optionally in Latin script, and the list is sorted correctly for each.

## 5. Constraints

- The hall has weak mobile signal and no WiFi. Internet works only near the entrance, and not always.
- The centre's tablets are low end Android devices with 3 GB RAM.
- The team has one regular developer (me) and one occasional reviewer (Farhan).
- Budget for hosting and services: under Rs 500 per month. Donated cloud credits may be available but cannot be relied on.
- Personal data of children must be protected. The data stays in India where possible.

## 6. Options considered

### 6.1 A shared spreadsheet with a form
A form on the phone that writes to an online spreadsheet.
Pros: no development, everyone understands spreadsheets.
Cons: does not work offline in the hall; anyone with the link can see all children's data; marking 40 children in a form is slow; no alerts.
Rejected.

### 6.2 An existing school management product
We looked at three free or low cost products used by schools.
Pros: ready made, support available.
Cons: built for schools with fees and timetables; two needed internet to work; the third stored data outside India and had a confusing interface; none supported Marathi.
Rejected.

### 6.3 A native Android app
Pros: best offline support and performance on the tablets.
Cons: I would need to learn Kotlin properly; volunteers on iPhones could not use it; updates require reinstalling or a store listing.
Rejected for now.

### 6.4 An offline first web app (chosen)
A progressive web app that installs on the home screen, stores data locally in the browser, and syncs to a small server when the internet is available.
Pros: works on Android and iPhone; I already know TypeScript; updates happen automatically; one codebase.
Cons: browser storage can be cleared by the user or the system; background sync is limited on iPhones; needs careful conflict handling.
Chosen, with mitigations described below.

## 7. Architecture

### 7.1 Overview
- **Client:** a TypeScript web app built with a light framework, installed as a progressive web app. Local data in IndexedDB. A service worker caches the app shell so that it opens without internet.
- **Server:** a small TypeScript API running on Bun, with SQLite as the database, on a low cost virtual server in an Indian data centre. Nightly backup of the database file to object storage with 30 days of history.
- **Sync:** the client keeps a queue of changes. When online, it sends the queue to the server and pulls changes made by others since its last sync.

### 7.2 Why SQLite
The data is tiny: a few hundred children over several years, a few thousand sessions, and tens of thousands of attendance marks. SQLite on a single server is simpler to run, back up and restore than a managed database, and costs nothing extra. If we ever need more than one server, which is unlikely, we can move to Postgres.

### 7.3 Data model

```
child(id, name_dev, name_lat, birth_year, gender, school, school_class,
      group_id, parent_name, phone, joined_on, left_on, notes)
group(id, name, centre_id, active)
centre(id, name, address)
session(id, centre_id, date, group_ids, created_by)
mark(id uuid, session_id, child_id, present, marked_by, marked_at, local_date)
level_check(id, child_id, kind, level, checked_on, checked_by)
user(id, name, phone, role, centre_id, language)
alert_call(id, child_id, called_on, called_by, note)
```

Each mark has a UUID created on the device. The server enforces uniqueness on this UUID. This makes the sync idempotent: if the same mark is sent twice because a response was lost, the second insert does nothing.

### 7.4 Sync protocol
1. Each device stores a "last synced" server timestamp.
2. On sync, the device sends all local changes not yet acknowledged, each with its UUID and a local timestamp.
3. The server writes the changes in one transaction and returns the IDs it accepted.
4. The device then asks for all changes on the server since its last synced timestamp and applies them locally.
5. Conflicts: for attendance marks, the latest change by local timestamp wins, but only within the same day. For child records, edits are allowed only by the coordinator, so conflicts are rare; when they happen, the server version wins and the device shows a notice.

### 7.5 Authentication
- Volunteers log in with their phone number and a six digit code. The code is sent by SMS through a low cost SMS provider.
- The coordinator can also generate a one time code from the admin screen for volunteers whose phones block SMS from unknown senders.
- Sessions last 90 days on a device. The coordinator can sign out any device remotely.
- Roles: volunteer, coordinator, treasurer. Volunteers see only children in their centre. The treasurer sees reports but not phone numbers.

### 7.6 Privacy and security
- Only the minimum data needed is stored. No Aadhaar, no photos, no addresses.
- Data on the server is encrypted at rest using the disk encryption of the hosting provider. Backups are encrypted with a separate key that only Meera and I hold.
- All traffic uses HTTPS.
- Exports are generated on demand and not stored on the server.
- Access logs are kept for 90 days to see who viewed or changed what.
- The child protection policy of the organisation applies to the data as well: data about a child is not shared outside the organisation without the coordinator's written approval.

## 8. User interface

### 8.1 Marking attendance
The main screen shows today's session for the volunteer's group. Children are shown as large name tiles in a grid, three per row on a phone and five per row on a tablet. Tapping a tile turns it green. A counter at the top shows "present 31 of 42". A "save" button stores the session locally, and a small cloud icon shows whether it has synced.

We tested this layout with paper prototypes with four volunteers. Average time to mark 40 children was 74 seconds, against about four minutes with the paper register including writing the date and signature.

### 8.2 Coordinator home
The coordinator sees three cards: children to call (missed four or more sessions), this month's attendance by group, and upcoming level checks.

### 8.3 Language
The language switch is on the profile page. Volunteers choose once and the app remembers it. Children's names always show in the script they were entered in, with Devanagari first if both exist.

### 8.4 Accessibility
Large tap targets, high contrast colours, no information shown only by colour (present tiles also show a tick mark), and support for the phone's text size setting.

## 9. Testing

- Unit tests for the sync logic, especially for repeated and out of order requests.
- An end to end test that runs the app in a browser with the network switched off, marks attendance, switches the network on and checks that the server has exactly one mark per child.
- Manual testing on the two oldest tablets at the centre.
- A test week in which Priya and Neha use both the app and the paper register, so that we can compare.

## 10. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Browser clears local data before sync | Sync on every save when online; show a warning if unsynced data is older than 3 days |
| Volunteers forget to sync | Sync automatically when the app opens with internet; the coordinator sees which devices are behind |
| SMS codes not delivered | Coordinator generated codes |
| The developer (me) becomes unavailable | Code in a shared repository; a short handover document; Farhan has admin access |
| Server failure | Nightly backups, tested restore every quarter |
| Data leak | Minimum data, roles, encrypted backups, logs |

## 11. Costs

| Item | Monthly cost (Rs) |
|---|---|
| Virtual server (1 vCPU, 1 GB RAM) | 350 |
| Object storage for backups | 40 |
| SMS codes (about 100 per month) | 25 |
| Domain name (yearly, spread per month) | 70 |
| Total | 485 |

## 12. Milestones

1. Data model, server and sync: October 2026 (done)
2. Attendance screen and offline support: November 2026 (done)
3. Coordinator screens, alerts and export: December 2026
4. Marathi and Hindi translations: December 2026, with help from Sunil and Anjali
5. Learning levels: January 2027

## 13. Open questions

- Should volunteers be able to see the learning levels of children, or only the coordinator? Meera prefers that volunteers see only their own group.
- Do we need a way to record why a child was absent (sick, travelling, working)? It would help follow up, but it adds work for volunteers.
- Should the app support a second centre from the beginning? The data model includes a centre table, so the cost is low.

## 14. Rollout plan

The rollout will be gradual so that the paper register remains the source of truth until we trust the app.

**Pilot.** The pilot begins on Monday 11 January 2027 at the Chandan Nagar centre, with only the Monday and Wednesday groups for the younger children (about 22 children). Priya Nair will be the pilot lead and the first volunteer to use the app for every session. Neha Joshi will continue to keep the paper register for the same groups during the pilot, so that the two records can be compared at the end of each week. The pilot will run for six weeks, until 19 February 2027.

**Success criteria for the pilot.**
- Attendance in the app matches the paper register for at least 98 percent of marks.
- Volunteers take less than two minutes to mark a session.
- No data is lost, even on days without internet.
- Meera can produce the monthly report from the app in under 15 minutes.

**Full rollout.** If the pilot meets these criteria, all groups move to the app from 1 March 2027, and the paper register is kept as a backup for one more month before being retired.

**Training.** A one hour training session for all volunteers on Saturday 9 January 2027, two days before the pilot, with a printed one page guide in English, Marathi and Hindi.

**Feedback.** A short form for volunteers at the end of every pilot week, and a review meeting with Meera, Priya, Neha and me on 20 February 2027 to decide on the full rollout.

## 15. Approval

Approved by Meera Kulkarni on behalf of the managing committee on 20 November 2026, with the condition that no child's data is entered into the app until the parents meeting has been informed about it.
