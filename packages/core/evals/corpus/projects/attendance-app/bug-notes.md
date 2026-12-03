# Attendance app: bug notes

## BUG-12: duplicate attendance after offline sync
Reported by Priya on 9 September 2026. On Wednesday the internet was down in the hall. She marked attendance on the tablet. When the tablet came online, three children showed up twice for the same date.

Cause: the client retries the sync request when the response times out, and the server inserts a new row each time. The request did reach the server the first time; only the response was lost.

Fix: each attendance mark gets a client generated UUID. The server table has a unique constraint on that UUID and uses insert on conflict do nothing. Deployed 12 September.

## BUG-13: wrong date near midnight
The server stored dates in UTC. A class that ended at 7 pm was fine, but a test entry at 11:50 pm IST showed up on the previous day. Fix: store the local date as a plain date column calculated on the device, plus the full timestamp in UTC.

## BUG-14: Marathi names sorted strangely
Names in Devanagari came after all English names and were in a confusing order. Switched to Intl.Collator with the "mr" locale on the client. Server side sort removed.

## BUG-15: login code SMS not arriving
Some volunteer phones block messages from new senders. Added a fallback where the coordinator can generate a one time code from the admin screen.

## Open
- BUG-16: export to spreadsheet cuts long names at 30 characters. Not yet looked at.
