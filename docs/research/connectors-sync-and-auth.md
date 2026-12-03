# Data connectors, incremental sync and authentication for a local-first personal search app (as of 2026-11-24)

Source-marking convention: **[F]** means the page was fetched or searched in this session (2026-11-24) and the claim checked against it. **[K]** means the claim is cited to the canonical primary doc or RFC from background knowledge, without re-fetching it this session. Treat [K] items as needing a quick re-check before you rely on them in a final report.

## Q1. Google OAuth for an open source desktop app with restricted scopes (gmail.readonly, drive.readonly)

### Takeaway
An app shipped to the public with one shared OAuth client that requests gmail.readonly or drive.readonly needs Google verification plus an annual CASA security assessment. With no company behind the project, that is a recurring audit burden. The realistic free route is "bring your own OAuth client" (BYO client). Each user creates a Desktop OAuth client in their own Cloud project and leaves it in Testing or uses it at small scale. Testing mode makes refresh tokens expire after 7 days, so in practice the user has to publish the app ("In production", unverified) to avoid re-authorising every week. Rclone, gogcli and gws all use this pattern now, and rclone has gone as far as retiring its shared client.

### Cited Findings
- Restricted scopes (Gmail and Drive are the named examples) require: a demo video of the full OAuth flow showing the exact scopes, a justification that narrower scopes won't work, the Limited Use rules, and secure data handling. [F] — [Google Cloud Help: Restricted scope verification](https://support.google.com/cloud/answer/13464321)
- "Apps requesting access to restricted scopes must meet the additional requirement of secure data handling." These apps must be assessed by a Google-empanelled assessor, and the assessment must be repeated annually. [F] — [Google: Restricted scope verification](https://support.google.com/cloud/answer/13464321)
- CASA uses assurance levels AL1 and AL2, assigned "based on user count, requested scopes, and other app-specific signals". Apps are revalidated every year, the level can rise as the user base grows, and an app validated at AL2 stays at AL2. Google Trust and Safety starts the contact. The page gives no cost, fee waiver or on-device-only exemption. [F] — [Google: Security Assessment](https://support.google.com/cloud/answer/13465431)
- Cost is not published by Google. A vendor marketing page quotes US$15,000 to $75,000 for Tier 2, which is not authoritative. Community sources and a Cyberduck issue mention a "Tier 2 Self Scan Using Open Source Tool" option and cheaper authorised labs, with no price given. [F, low confidence] — [Cyberduck issue #16192](https://github.com/iterate-ch/cyberduck/issues/16192); [freeCodeCamp CASA article](https://www.freecodecamp.org/news/tier-casa-security-assessment); [Nango: Google security review](https://nango.dev/docs/api-integrations/google-shared/google-security-review)
- Some secondary sources claim CASA applies only when restricted data passes through or is stored on a server. Google's own page does not confirm a client-only exemption. [F, unconfirmed] — [Latenode community thread](https://community.latenode.com/t/is-casa-tier-2-assessment-necessary-for-all-gmail-api-apps-options-for-indie-developers/22861); [Google: Security Assessment](https://support.google.com/cloud/answer/13465431)
- Verification is not needed in these cases. [F] — [Google: When is verification not needed](https://support.google.com/cloud/answer/13464323)
  - **Personal mode:** "Personal mode apps are restricted exclusively to the creator's Google Account". They show no unverified warning, and the setting can't be converted later.
  - **Limited audience:** fewer than 100 users, who click through the "unverified app" warning.
  - **Dev, testing or staging:** the 100-user cap applies, and "This cap is removed only after an app has been successfully verified."
  - **Internal:** org-owned project with an Internal consent screen. There is no warning screen and no cap, but it only works for users in that Workspace org.
  - **Admin-trusted:** a Workspace admin can trust an unverified third-party app.
- "A Google Cloud Platform project with an OAuth consent screen configured for an external user type and a publishing status of 'Testing' is issued a refresh token expiring in 7 days". There is also "a limit of 100 refresh tokens per Google Account per OAuth 2.0 client ID". Tokens also expire after six months unused, and when "The user changed passwords and the refresh token contains Gmail scopes." [F] — [Google: Using OAuth 2.0 to Access Google APIs](https://developers.google.com/identity/protocols/oauth2)
- For installed apps, Google says the embedded client secret "is obviously not treated as a secret". Shipping a client ID and secret in open source code is technically allowed, but the shared client still counts toward verification and caps. [F] — [Google OAuth 2.0 overview](https://developers.google.com/identity/protocols/oauth2)
- **rclone:** "The shared client_id is being retired... creating one is now required rather than merely recommended." Each client_id gets a global query limit (default 10 TPS). Grants for apps left in "Testing" "will expire after a week", and publishing the app avoids that. Personal apps under 100 users need no verification but show the unverified warning. [F] — [rclone Google Drive docs](https://rclone.org/drive/)
- **gogcli:** bring your own OAuth client. Setup is `gog auth credentials set <client_secret.json>`, then `gog auth add <email> --services ...`. [F] — [openclaw/gogcli README](https://github.com/steipete/gogcli)
- **gws:** manual setup takes your own Desktop OAuth client JSON in `~/.config/gws/client_secret.json`, or `gws auth setup` creates the Cloud project via gcloud. [F] — [googleworkspace/cli README](https://github.com/googleworkspace/cli)
- **Thunderbird and mbsync:** Thunderbird ships Mozilla's own verified Google OAuth client for IMAP. mbsync/isync has no built-in OAuth; users plug in an external token helper (e.g. `PassCmd` with oauth2 helper scripts) using their own client. [K, not re-fetched] — [isync manual](https://isync.sourceforge.io/mbsync.html)
- **Home Assistant:** its Google integrations use "Application Credentials", meaning the user creates their own OAuth client in Google Cloud and pastes the ID and secret. [K] — [Home Assistant Application Credentials](https://www.home-assistant.io/integrations/application_credentials/)
- Narrower scopes, per rclone's descriptions of what each one sees:
  - **drive.file:** "Only files and folders rclone creates are visible". This is useless for indexing existing files unless paired with the Google Picker, where the user picks files one by one.
  - **drive.metadata.readonly:** "file names only, with no content download". It is useful for a filename-only catalog. It is a restricted scope, although Google has classed it as sensitive at times; verify the classification.
  - **drive.readonly:** full read.

  [F] — [rclone Drive scopes](https://rclone.org/drive/)
- **gmail.metadata:** headers and labels only, with no body or search `q`. It is a restricted scope. [K] — [Gmail API scopes](https://developers.google.com/workspace/gmail/api/auth/scopes)

### Inferences
- For a no-company open source app, a central verified Google client costs a recurring annual CASA cycle plus a privacy policy and domain verification. That is viable only if a sponsor pays, or if the free self-scan path really does apply. Plan v1 around BYO client with an in-app guided setup: create the project, enable Gmail and Drive APIs, configure the consent screen, publish to production, download the JSON. One user client can serve all 3 to 6 of their accounts, since each account can be added as a user, up to the 100-user cap.
- User friction from BYO client: about 10 to 15 minutes of Cloud Console clicking, a scary "Google hasn't verified this app" screen on each account sign-in, and 7-day re-auth if the user leaves the app in Testing. Publishing to production unverified avoids the 7-day expiry. That matches rclone's guidance.
- Personal mode doesn't fit: it covers only the creator's account, and the user has several accounts.
- Workspace accounts the user doesn't administer may block BYO clients entirely (see Q2). That is the strongest argument for IMAP or Takeout fallbacks.

### Gaps
- No official CASA price, and no confirmation that a self-scan with zero lab fee exists today. Secondary sources conflict.
- I didn't verify whether drive.metadata.readonly is currently "restricted" or "sensitive" on Google's scope list.
- I didn't verify the exact current wording for publishing an External app to "In production" with restricted scopes but no verification. Rclone's docs imply it works and shows the unverified warning under the 100-user cap.

## Q2. Google Workspace admin restrictions on third-party apps and IMAP

### Takeaway
An admin of a Workspace the user doesn't control can block the user's BYO OAuth client, or any unconfigured app, from Gmail and Drive restricted scopes. The admin can also disable IMAP. Since May 2025 Workspace no longer accepts plain-password IMAP, with app passwords as a remaining exception. So for NGO or client Workspace accounts, every route depends on admin policy, and the app needs a clear failure message plus a Takeout fallback.

### Cited Findings
- Admins set each app to Trusted, Limited (unrestricted services only), Specific Google data (listed scopes only) or Blocked, per organizational unit. [F] — [Workspace Admin: Control which apps access Workspace data](https://knowledge.workspace.google.com/admin/apps/control-which-apps-access-google-workspace-data) (page updated 2026-11-10)
- A service such as Gmail or Drive can be set to "Restricted", so that only Trusted or Specific Google data apps can reach its high-risk scopes. Switching to Restricted revokes tokens of previously installed untrusted apps. [F] — same page
- The setting for unconfigured third-party apps has three options: allow any app (the default), allow only basic sign-in, or "Block all third-party apps until they're configured". Users may be allowed to request access, and those requests land in "Apps pending review". [F] — same page
- A "Trust internal apps" checkbox lets apps built by the org reach restricted APIs. A personal BYO client from the user's own consumer Cloud project is not internal to the employer's org. [F] — same page
- "Starting May 1, 2025, Google Workspace accounts no longer support less secure apps... that ask you to sign in... with your username and password", covering IMAP, SMTP, POP, CalDAV and CardDAV. App passwords are still mentioned as an option for devices. The admin setting for less secure apps has been removed. An earlier Google guide gives 2025-03-14 for the OAuth requirement. [F] — [Control access to less secure apps](https://support.google.com/a/answer/6260879); [Transition from less secure apps to OAuth](https://knowledge.workspace.google.com/admin/sync/transition-from-less-secure-apps-to-oauth)
- Admins can turn IMAP/POP access on or off per org unit; see Google's "Recommendations for setting up IMAP". [F, title only] — [Google: Recommendations for setting up IMAP](https://support.google.com/a/answer/10547014)
- App passwords require 2-Step Verification. Workspace admins can disable them by policy, and they aren't available with Advanced Protection. [K] — [Google: Sign in with app passwords](https://support.google.com/accounts/answer/185833)

### Inferences
- IMAP with XOAUTH2 still goes through an OAuth client, so it is subject to the same third-party app controls as the Gmail API. IMAP doesn't route around an admin block. An app password does bypass OAuth app controls, but only when the admin allows app passwords and the user has 2SV. Many orgs disable them.
- Google Takeout can also be disabled by the admin per service, so it is not a guaranteed fallback. [K] — [Workspace: Allow users to use Takeout](https://support.google.com/a/answer/6396762)
- Google Drive for Desktop is a first-party Google client, so it usually works even where third-party apps are blocked. That makes "index the Drive for Desktop folder" the most admin-proof Drive route (see Q4).

### Gaps
- I didn't find a statement on whether new Workspace tenants in 2025 or 2026 default to blocking unconfigured apps. The fetched page says "Allow" is still the default.

## Q3. Gmail access routes compared

### Takeaway
The Gmail API with history.list is the cleanest incremental sync: 2 quota units per call, with history kept at least about a week. Older history returns a 404 and forces a full resync. IMAP over XOAUTH2 with Gmail's X-GM extensions is just as workable. Gmail's IMAP supports CONDSTORE but not QRESYNC, and it carries the same OAuth hurdles. Takeout mbox is a zero-API bootstrap, but it is manual and gives a one-off snapshot.

### Cited Findings
- **Full sync:** call messages.list, batch messages.get, and save the historyId of the newest message. **Partial sync:** call history.list with `startHistoryId`. History records are "typically available for at least one week", sometimes less. An out-of-range id returns HTTP 404, and the client must full-sync. [F] — [Gmail API: Synchronize clients](https://developers.google.com/workspace/gmail/api/guides/sync)
- Quota is 1,200,000 units per minute per project and 6,000 per minute per user per project. Unit costs: messages.get 20 (60 for full, raw or html formats), messages.list 5, history.list 2, threads.get 40 (120 full). The page warns: "Projects created on or after May 1, 2026 are subject to new API quotas", which it doesn't list. [F] — [Gmail API quota reference](https://developers.google.com/workspace/gmail/api/reference/quota)
- Google announced a new API quota tiering model starting 2026-05-01. Existing projects that used the APIs between November 2025 and April 2026 are treated separately. Exceeding quota limits is "planned to incur charges to your Google Cloud billing account later in 2026", and quota increase requests will require billing to be enabled. [F, partly via search snippets] — [Google Workspace: standardized model for agent tools and APIs](https://developers.google.com/workspace/tools-safety); [Gmail API release notes](https://developers.google.com/workspace/gmail/api/release-notes); third-party summary [Nylas: Gmail API quotas 2026](https://cli.nylas.com/guides/gmail-api-quotas-2026)
- Arithmetic from the figures above: at 6,000 units per user per minute and 60 units for each raw messages.get, one account can fetch about 100 raw messages a minute, or about 6,000 an hour. Bootstrapping a 100k-message mailbox takes roughly 17 hours of API time per account. [F, derived from the quota page]
- Gmail IMAP extensions are advertised under capability X-GM-EXT-1. [F] — [Gmail IMAP extensions](https://developers.google.com/workspace/gmail/imap/imap-extensions)
  - **X-GM-RAW:** Gmail search syntax inside SEARCH.
  - **X-GM-MSGID:** a 64-bit id stable across folders, the decimal form of the API's hex id.
  - **X-GM-THRID:** the thread id.
  - **X-GM-LABELS:** fetch, store and search labels. Gmail "treats labels as folders", so index only `[Gmail]/All Mail` and dedupe by X-GM-MSGID.
- Gmail supports base CONDSTORE but "not... nor is it planned" to support QRESYNC, per Mozilla Bugzilla threads from 2013 to 2015 (one last updated about 2 years ago). There is no current Google statement. [F, dated] — [Mozilla bug 1124569](https://bugzilla.mozilla.org/show_bug.cgi?id=1124569); [Mozilla bug 798667](https://bugzilla.mozilla.org/show_bug.cgi?id=798667)
- App passwords still exist for Google accounts with 2SV, as an exception to the password-IMAP ban. [F] — [Control access to less secure apps](https://support.google.com/a/answer/6260879)
- Google Takeout exports Gmail as mbox, with labels in an `X-Gmail-Labels` header. [K] — [Google Takeout help](https://support.google.com/accounts/answer/3024190)

### Inferences
- The Gmail API and IMAP need the same restricted OAuth scope: `https://mail.google.com/` for IMAP, which is even broader than gmail.readonly. IMAP therefore gives no relief on verification. Its advantages are a generic code path shared with other providers and no per-project quota or billing exposure. IMAP has its own bandwidth limits; Google documents about 2,500 MB per day of IMAP download [K, not re-verified — Gmail IMAP limits](https://support.google.com/a/answer/1071518).
- **Incremental IMAP on Gmail:** on All Mail, track UIDVALIDITY and UIDNEXT for new messages, and HIGHESTMODSEQ with CONDSTORE `CHANGEDSINCE` for flag and label changes. Without QRESYNC, expunges must be found by periodically diffing the UID set (`UID SEARCH ALL`, or `UID FETCH 1:* (UID)`).
- **Recommended v1:** App password with IMAP as the zero-Cloud-Console option for personal Gmail, where users have 2SV. BYO OAuth with the Gmail API, or IMAP with XOAUTH2, is the robust option. Takeout mbox import serves as a bootstrap and as the last resort for admin-locked accounts.

### Gaps
- The new post-2026-05-01 per-project quota numbers and the billing start date weren't confirmed from Google's own page.
- Current Gmail IMAP bandwidth limits weren't re-verified.

## Q4. Google Drive: changes.list, export, shared drives, shortcuts, alternatives

### Takeaway
Drive incremental sync is cheap and robust through changes.getStartPageToken and changes.list, with shared drives included via flags. The catch is that Google-native Docs, Sheets and Slides must be exported, capped at 10 MB of exported content. Indexing the Google Drive for Desktop folder avoids OAuth and admin blocks. The catch there is that native docs appear as small `.gdoc`/`.gsheet` pointer files with no text, so content search needs the API anyway.

### Cited Findings
- files.export: "the exported content is limited to 10 MB." [F] — [Drive API files.export](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/export)
- changes.getStartPageToken returns a token. changes.list with `pageToken` returns changes, then `nextPageToken`, and finally `newStartPageToken`. To cover shared drives, set `includeItemsFromAllDrives=true` and `supportsAllDrives=true`, or pass a per-drive `driveId`. Removed or permission-lost files arrive as `removed: true`. [K] — [Drive API: Retrieve changes](https://developers.google.com/workspace/drive/api/guides/manage-changes)
- Shortcuts have mimeType `application/vnd.google-apps.shortcut`, with `shortcutDetails.targetId`. Rclone shows file shortcuts as their target and offers `--drive-skip-shortcuts`. [F for rclone] — [rclone Drive docs](https://rclone.org/drive/); [K] [Drive shortcuts guide](https://developers.google.com/workspace/drive/api/guides/shortcuts)
- Rclone exports Google Docs by default as docx, xlsx, pptx or svg, and shows their size as -1. It notes they "may not download correctly through a mount". Rate is about 2 files per second, with undocumented daily limits of about 750 GiB uploaded and 10 TiB downloaded. A per-client_id limit defaults to 10 TPS. [F] — [rclone Drive docs](https://rclone.org/drive/)
- Rclone needs the user's own client_id, since the shared one is being retired. [F] — [rclone Drive docs](https://rclone.org/drive/)

### Inferences
- **Export formats for indexing:** text/plain for Docs, text/csv for Sheets (first sheet only), text/plain for Slides. Docs or Sheets above 10 MB of exported text fail. You can fall back to export as docx or xlsx via `exportLinks`, which has been observed to allow larger sizes but isn't documented, or index metadata only.
- **Drive for Desktop mount:** on macOS it lives in `~/Library/CloudStorage/GoogleDrive-<email>/` (File Provider); on Windows it is a virtual drive letter. Files in streaming mode are placeholders, so reading them triggers a download; the indexer should throttle, or only index files marked available offline. It supports multiple accounts. Native Google docs are pointer files. [K, not re-verified this session]
- Rclone as transport (`rclone lsjson`, `rclone copy`, or `rclone serve` with ChangeNotify polling) is mature and MIT-licensed. It still needs the BYO client, though, and the app has to drive Drive change tokens itself or rely on rclone's `--poll-interval` (for mount). Calling the Drive REST API directly from the app is simpler for incremental indexing.

### Gaps
- I didn't fetch the current Drive API per-user and per-project quota numbers.
- I didn't verify whether exportLinks downloads really bypass the 10 MB limit.

## Q5. State of `gws` and `gog`/gogcli; shelling out vs rclone vs direct API

### Takeaway
Both CLIs are active, BYO-client and JSON-output, so neither removes the OAuth problem. gws is Apache-2.0 under the googleworkspace GitHub org but not an official Google product, and it is pre-1.0 with breaking changes expected. gogcli is MIT under the openclaw org (moved from steipete), with multi-account support and keyring storage. Neither README documents first-class Drive change-token or Gmail history commands. For a shipped app, calling the REST APIs directly with a Google client library is less fragile than shelling out.

### Cited Findings
- gws (googleworkspace/cli) [F] — [GitHub: googleworkspace/cli](https://github.com/googleworkspace/cli)
  - Apache-2.0, and "not an officially supported Google product".
  - 32.5k stars and 284 commits. "Active development", with breaking changes before v1.0.
  - Commands are generated at runtime from the Discovery Service, so raw methods such as `drive changes list` and `gmail users history list` are probably reachable generically. The README doesn't confirm this.
  - JSON output, NDJSON with `--page-all`.
  - Credentials are AES-256-GCM encrypted with the key in the OS keyring.
  - The README doesn't mention multi-account profiles.
  - Distributed via npm, cargo, Homebrew, Nix and release binaries.
- gogcli [F] — [GitHub: openclaw/gogcli](https://github.com/steipete/gogcli)
  - Now at `github.com/openclaw/gogcli`; old `steipete` module paths should switch. MIT.
  - About 2,023 commits.
  - BYO OAuth client, multiple accounts via `--account` and aliases, platform keyring with an encrypted-file fallback.
  - `--json` and `--plain` TSV output, plus `gog mcp`, an MCP server.
  - Gmail `watch pull` via Pub/Sub exists. Gmail history and Drive changes commands aren't described.
  - The prebuilt macOS binary requires macOS 15 or later.

### Inferences
- Shelling out costs a second binary per platform, CLI version drift (gws expects breaking changes), auth state the app doesn't own, and parsing stdout. The only gain is avoiding a Google client library, and both CLIs still need the user's OAuth client. Recommendation: use the REST APIs directly (googleapis for Node, google-api-python-client, or plain HTTP), and use gws/gog only as dev or debug tools. Use rclone only if the app also wants many non-Google backends through one transport.

### Gaps
- I didn't confirm latest release versions or dates: the Releases sections didn't render in the fetch. I didn't verify gws `changes list` behaviour hands-on.

## Q6. Generic IMAP for non-Google providers; JMAP; incremental sync; libraries

### Takeaway
In 2026, Microsoft consumer (Outlook.com) and Microsoft 365 mailboxes need OAuth (XOAUTH2) for IMAP, which means registering an Entra app; app passwords no longer work for Outlook.com. Fastmail, iCloud, Zoho and self-hosted servers still accept app-specific passwords, which is the lowest-friction path. JMAP is mainly Fastmail and Stalwart. Use UIDVALIDITY, UIDNEXT and MODSEQ (CONDSTORE), plus QRESYNC where it is advertised, with IDLE optional for a periodic indexer.

### Cited Findings
- Microsoft "plans to fully remove support for Basic authentication from Outlook.com, and only rely on OAuth" (support page, updated Feb 2024). Users report app passwords failing with "NO LOGIN" on IMAP, and Mailbird says Microsoft "accelerated the deprecation" for personal accounts as of March 2026. IMAP must also be explicitly enabled in Outlook.com settings. There is no official firm date. [F, mixed quality] — [Microsoft Support: Outlook.com Basic auth](https://support.microsoft.com/office/outlook-and-other-apps-are-unable-to-connect-to-outlook-com-f4202ebf-89c6-4a8a-bec3-3d60cf7deaef); [Microsoft Q&A thread](https://learn.microsoft.com/en-nz/answers/questions/4726858/imap-and-app-passwords-not-working-anymore); [Mailbird help](https://support.getmailbird.com/hc/en-us/articles/39338899710743-Fix-Microsoft-Outlook-Hotmail-Authentication-Failures-in-Mailbird); [Thunderbird KB: Microsoft OAuth in 2026](https://support.mozilla.org/en-US/kb/microsoft-oauth-authentication-and-thunderbird-202)
- Exchange Online basic auth for IMAP and POP was disabled in 2022–2023. Tenant admins must allow user consent, or consent on the user's behalf, for a third-party Entra app with the `IMAP.AccessAsUser.All` or Graph `Mail.Read` scope. [K] — [Microsoft Learn: Authenticate IMAP with OAuth](https://learn.microsoft.com/en-us/exchange/client-developer/legacy-protocols/how-to-authenticate-an-imap-pop-smtp-application-by-using-oauth)
- Microsoft lets public desktop clients use a multi-tenant Entra app registration with no secret, using PKCE or device code flow. There is no CASA-equivalent paid audit, though publisher verification (MPN ID) affects the consent UI and whether users can consent at all in tenants with "verified publishers only" policies. [K] — [Microsoft identity platform: Publisher verification](https://learn.microsoft.com/en-us/entra/identity-platform/publisher-verification-overview)
- CONDSTORE and QRESYNC are defined in RFC 7162, which obsoletes RFC 5162. QRESYNC implies CONDSTORE. [F] — [RFC 7162](https://rfc-editor.org/rfc/rfc7162.html); [RFC 5162](https://www.rfc-editor.org/rfc/rfc5162)
- JMAP Core is RFC 8620 and JMAP Mail is RFC 8621. Sync uses `Email/changes` with state strings. Fastmail and Stalwart are the main implementations. [K] — [RFC 8620](https://www.rfc-editor.org/rfc/rfc8620); [RFC 8621](https://www.rfc-editor.org/rfc/rfc8621); [jmap.io software list](https://jmap.io/software.html)
- iCloud Mail needs an app-specific password over IMAP and has no OAuth for third parties. [K] — [Apple: app-specific passwords](https://support.apple.com/en-us/102654)
- IMAP libraries [K, check maintenance]:
  - **TypeScript:** ImapFlow, by the Nodemailer author, with CONDSTORE, QRESYNC, IDLE and XOAUTH2 ([imapflow.com](https://imapflow.com/)). Mailparser and postal-mime parse MIME.
  - **Python:** imaplib (stdlib, low level), IMAPClient (CONDSTORE support), aioimaplib.
  - **Rust:** async-imap, used by Delta Chat, and imap-codec/imap-next from duesee.
  - **Go:** emersion/go-imap v2, with CONDSTORE and QRESYNC in progress or partial. Check the [repo](https://github.com/emersion/go-imap).

### Inferences
- **Per-provider v1 matrix:**
  - Fastmail, iCloud, Zoho and self-hosted: IMAP with an app password. Easy.
  - Gmail: app password (if allowed) or BYO OAuth.
  - Outlook.com and M365: needs the project's own Entra app registration, which is free with no audit. You can ship a public client ID in the app, unlike Google, but tenant consent policies can still block it. Graph `Mail.Read` delta is a good alternative to IMAP for Microsoft.
- **Generic sync state per mailbox:** (UIDVALIDITY, UIDNEXT, HIGHESTMODSEQ, set of known UIDs). If UIDVALIDITY changes, re-index the folder. Fetch only `UID > lastUIDNEXT-1`, plus `CHANGEDSINCE modseq` for flags. Expunges come from QRESYNC VANISHED or from a periodic UID diff.

### Gaps
- I didn't re-verify the current CONDSTORE/QRESYNC status of iCloud, Outlook.com and Zoho, or the current go-imap v2 feature status.

## Q7. Reading local mail stores (Apple Mail, Thunderbird, Outlook, maildir)

### Takeaway
Indexing what an existing mail client already downloaded needs no auth and sidesteps Google, Microsoft and admin hurdles. That makes it a strong low-friction v1 connector on Mac and Linux, for Thunderbird and maildir users. On macOS it requires Full Disk Access. It is weak for "new Outlook" on Windows, which no longer keeps a full local PST/OST, and it only covers whatever the client has synced.

### Cited Findings (all [K]; not fetched this session)
- Apple Mail stores messages as `.emlx` under `~/Library/Mail/V10/...`, and metadata in an SQLite `Envelope Index`. The directory is TCC-protected and needs Full Disk Access for third-party apps. — [Apple Platform Security / TCC overview](https://support.apple.com/guide/security/welcome/web); format notes: [emlx format writeup (Library of Congress formats)](https://www.loc.gov/preservation/digital/formats/fdd/fdd000615.shtml)
- Thunderbird profiles store mail as mbox by default, with maildir optional. Gloda is the global search database (`global-messages-db.sqlite`). — [Thunderbird: Profiles](https://support.mozilla.org/kb/profiles-where-thunderbird-stores-user-data)
- Classic Outlook uses PST and OST. The "new Outlook for Windows" is web-based and keeps only a limited offline cache, without a PST/OST you can read. Libraries: libpff (C), pypff, and java-libpst. — [libpff](https://github.com/libyal/libpff); [Microsoft: new Outlook offline](https://support.microsoft.com/office/work-offline-in-the-new-outlook-for-windows)
- mbsync/isync and OfflineIMAP produce maildirs, and notmuch indexes maildir with Xapian. — [isync](https://isync.sourceforge.io/); [notmuch](https://notmuchmail.org/)

### Inferences
- **Viability ranking for "local mail store" connectors:**
  1. maildir (trivial, stable filenames).
  2. Thunderbird mbox or maildir (parse mbox safely, watch for compaction rewrites).
  3. Apple Mail emlx (FDA prompt; the V-number changes with macOS versions).
  4. Classic Outlook PST/OST (heavy parsing, OST often encrypted or compressible, and locked while Outlook runs).
  5. New Outlook (not viable).
- Gmail in Apple Mail or Thunderbird often downloads all messages for All Mail, so this connector can cover Gmail without any Google OAuth app. The mail client's own verified OAuth does the heavy lifting.

### Gaps
- I didn't verify the current Apple Mail directory version (V10 vs V11 on macOS 27).

## Q8. Other sources: Microsoft 365/OneDrive, Dropbox, iCloud Drive, Notion, Slack, WhatsApp, browser history

### Takeaway
OneDrive (Graph delta) and Dropbox (list_folder/continue cursors) both have clean delta APIs and no paid audit. They rank as the best v2 cloud connectors, though a local sync-folder index often suffices. iCloud Drive has no public API for third parties, so index the local folder. Notion, Slack and WhatsApp work best as export-file importers or user-token APIs. Browser history means reading local SQLite files.

### Cited Findings
- **Graph delta:** paginate `@odata.nextLink` until you get `@odata.deltaLink`, then reuse the deltaLink. `410 Gone` means a full resync. OneDrive and SharePoint support "sync from now" with `token=latest`. Replays and duplicates are possible. Outlook message delta tokens have no fixed lifetime, being evicted from a cache, with errors like `syncStateNotFound`. driveItem and message are both supported. [F] — [Microsoft Graph delta query overview](https://learn.microsoft.com/en-us/graph/delta-query-overview) (updated 2026-05-14)
- **Dropbox:** `files/list_folder` with `recursive=true` returns a cursor. `files/list_folder/continue` returns changes, `list_folder/longpoll` waits for changes, and `get_latest_cursor` gives a starting point. The app key can be shipped with PKCE (no secret). Apps beyond 50 users need "production" approval, which is a review but not a paid audit. [K] — [Dropbox HTTP API docs](https://www.dropbox.com/developers/documentation/http/documentation); [Dropbox: Production approval](https://www.dropbox.com/developers/reference/developer-guide)
- **iCloud Drive:** no public web API for third parties. The local path on macOS is `~/Library/Mobile Documents/com~apple~CloudDocs`; on Windows, iCloud for Windows creates a sync folder. [K] — [Apple: iCloud for Windows](https://support.apple.com/en-us/103232)
- **Notion:** internal integration tokens, created by the user, need no review. Public OAuth integrations need Notion review. There is no delta API; poll `search` sorted by `last_edited_time`. Workspace export to Markdown/HTML is available. [K] — [Notion API: Authorization](https://developers.notion.com/docs/authorization)
- **Slack:** user OAuth tokens need a Slack app installed in the workspace, often blocked by admins. The 2025 rate-limit changes for non-Marketplace apps on `conversations.history` sharply cut access for unlisted apps. Workspace exports are admin-only on free plans. [K, verify] — [Slack changelog: rate limit changes for non-Marketplace apps (2025)](https://api.slack.com/changelog)
- **WhatsApp:** there's no API for personal chats. Users can export a chat to a `.txt` plus media zip, one chat at a time. [K] — [WhatsApp Help: export chat history](https://faq.whatsapp.com/1180414079177245)
- **Browser history:** Chrome and Edge use `History` SQLite (`urls`, `visits`), Firefox uses `places.sqlite`, and Safari uses `~/Library/Safari/History.db` (FDA needed). The files are locked while the browser runs, so copy them before reading. [K] — [Mozilla: places.sqlite](https://support.mozilla.org/kb/profiles-where-firefox-stores-user-data)

### Inferences
- **Suggested roadmap ranking:**
  - v1: local folders and drives, local mail stores, IMAP with app password, Gmail and Drive through BYO OAuth, Takeout import, and sync folders (Drive for Desktop, OneDrive, Dropbox, iCloud) indexed as plain folders.
  - v2: Graph (OneDrive and mail), Dropbox API, browser history.
  - v3: Notion, Slack and WhatsApp import.

### Gaps
- I didn't fetch the Dropbox, Notion or Slack docs this session, and Slack's 2025 rate-limit change details need confirming.

## Q9. External and removable drives: identity, mount detection, offline catalogs

### Takeaway
Key each volume by its filesystem UUID where one exists (APFS, HFS+, ext4, NTFS volume serial, exFAT/FAT 32-bit serial), plus a fallback fingerprint (label, size, root inode or a marker file). Detect mounts with OS notifications. Keep catalog rows for offline volumes and mark them unavailable rather than deleting them. Git-annex and the catalog apps all follow this model.

### Cited Findings (all [K]; not fetched this session)
- **macOS:** DiskArbitration (`DADiskCopyDescription` → `kDADiskDescriptionVolumeUUIDKey`) and `NSWorkspace.didMountNotification`. — [Apple DiskArbitration](https://developer.apple.com/documentation/diskarbitration)
- **Windows:** `GetVolumeInformationW` returns the volume serial number, and `\\?\Volume{GUID}\` paths identify mounted volumes. `WM_DEVICECHANGE` with `DBT_DEVICEARRIVAL` signals mounts. — [GetVolumeInformationW](https://learn.microsoft.com/windows/win32/api/fileapi/nf-fileapi-getvolumeinformationw)
- **Linux:** `/dev/disk/by-uuid`, `blkid`, and `/dev/disk/by-partuuid` (GPT partition GUID). udev monitor or UDisks2 D-Bus signals mounts. — [UDisks2](https://storaged.org/doc/udisks2-api/latest/)
- **git-annex** gives each repository (including removable drives) a UUID stored in `.git/config`, and tracks "which repositories contain which file" in a location log. Data on a disconnected drive stays listed with its location. — [git-annex: how it works](https://git-annex.branchable.com/how_it_works/)
- **NeoFinder, DiskCatalogMaker and WinCatalog** are commercial catalogers that scan a volume into a catalog file and show it while the disk is offline. **Spacedrive** (open source, Rust) modelled "locations" on volumes with a library-wide content-addressed id (cas_id). Spacedrive development status in 2026 needs checking. — [NeoFinder](https://www.cdfinder.de/); [Spacedrive repo](https://github.com/spacedriveapp/spacedrive)

### Inferences
- FAT/exFAT serials change on reformat and can collide. NTFS serials can be cloned. Writing a small `.yourapp-volume-id` marker file (optional, with user consent) gives a robust identity. Store paths relative to the volume root, and keep (volume_id, relative_path, size, mtime, content hash) per file, so files can be matched after drive letters or mount points change.

### Gaps
- I didn't check whether Spacedrive is still maintained in late 2026.

## Q10. Token and credential storage per OS

### Takeaway
Use the OS keystore: macOS Keychain, Windows Credential Manager (DPAPI-backed), and Linux Secret Service (libsecret, GNOME Keyring or KWallet via its Secret Service API). Fall back to an encrypted file on headless Linux. Mature cross-platform libraries exist in every candidate language.

### Cited Findings
- gogcli stores tokens in the platform keyring by default, with an encrypted-file backend for headless systems. gws encrypts credentials with AES-256-GCM, keeping the key in the OS keyring or a file. [F] — [gogcli](https://github.com/steipete/gogcli); [gws](https://github.com/googleworkspace/cli)
- Libraries [K]:
  - Rust: `keyring` crate ([docs.rs/keyring](https://docs.rs/keyring)).
  - Python: `keyring` ([PyPI](https://pypi.org/project/keyring/)).
  - Go: `zalando/go-keyring` and `99designs/keyring`.
  - Node and Electron: `@napi-rs/keyring`, since `keytar` is archived, or Electron `safeStorage`, which wraps Keychain, DPAPI or libsecret ([Electron safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage)).
  - Tauri: `tauri-plugin-stronghold` or the keyring crate.
- Windows Credential Manager entries are limited to about 2.5 KB per secret (CRED_MAX_CREDENTIAL_BLOB_SIZE = 5×512 bytes). Store the refresh token, not large JSON blobs. [K] — [CREDENTIALW](https://learn.microsoft.com/windows/win32/api/wincred/ns-wincred-credentialw)

### Gaps
- I didn't verify keytar's archival date or @napi-rs/keyring's maturity.

## Q11. Connector frameworks in existing projects (Onyx, Airbyte, rclone, Khoj, MCP)

### Takeaway
No connector spec fits a local-first desktop app off the shelf. Onyx and Airbyte are server-centric Python/Docker stacks. Rclone's backend interface is a good model for a file-like transport. MCP servers are interactive tools rather than bulk sync sources. Adopt a small internal interface inspired by Onyx's load, poll and slim split, and keep per-connector checkpoint state.

### Cited Findings (all [K]; not fetched this session)
- Onyx (formerly Danswer) connectors implement `LoadConnector` (full load), `PollConnector` (`poll_source(start, end)` time window), and `SlimConnector` (ids only, for pruning deletes), with checkpointed variants. It has 40+ connectors including Gmail, Drive and IMAP, uses server-side OAuth, and is MIT-licensed except the EE parts. — [Onyx connectors source](https://github.com/onyx-dot-app/onyx/tree/main/backend/onyx/connectors)
- Airbyte's protocol has sources emitting RECORD and STATE messages over stdout, run as Docker images, with incremental sync via cursor fields and per-stream state. It's heavy for a desktop app. — [Airbyte Protocol](https://docs.airbyte.com/understanding-airbyte/airbyte-protocol)
- Rclone backends implement an `fs.Fs` interface (List, NewObject, Put, optional ChangeNotify), and there are 70+ backends. — [rclone docs](https://rclone.org/overview/)
- Khoj syncs content via desktop and Obsidian clients that push files to a server, plus Notion and GitHub integrations. — [Khoj docs](https://docs.khoj.dev/)
- MCP (Model Context Protocol) servers expose tools and resources for LLM agents. gogcli ships `gog mcp`. [F for gog mcp] — [gogcli](https://github.com/steipete/gogcli); [MCP spec](https://modelcontextprotocol.io/specification)

### Inferences
- **Suggested internal connector contract:** `listAccounts`, `fullSync(checkpoint)`, `incrementalSync(cursor) → {upserts, deletes, newCursor}`, `listIds()` for pruning, `fetchContent(id)`, and `authStatus()`. The opaque cursor is a Gmail historyId, Drive page token, Graph deltaLink, Dropbox cursor, or IMAP (UIDVALIDITY, MODSEQ, UIDNEXT). This maps one-to-one onto every API above.
- MCP as a data source is a poor fit for bulk incremental indexing: it has no standard change feed and adds a process per source. It could be offered later as an optional "query this source live" bridge.

### Gaps
- I didn't fetch Onyx or Nexus source this session. I didn't identify "Nexus" (the name is ambiguous), so it isn't covered.
