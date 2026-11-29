# Daily Check-in (chechinapp)

A calm, private daily check-in for mood, sleep, medication and side effects, built for anyone who's struggling. It also works with an optional supporter (partner, friend, family member) who logs how the person seemed, side by side.

- Everyone picks their own names: the person checking in and, optionally, their supporter.
- The supporter can write a personal message that shows at the top of every check-in.
- Each entry can be shared fully, shared without the written notes, or kept "Only me".
- Several medications, each with its own start date; a day counter and before-vs-on-meds comparisons.
- 30-day mood chart, day-by-day timeline, and a "Copy summary for doctor".
- Safety prompts: worsening dark thoughts show 988 (Canada) and 911.
- Installable on a phone from the browser (PWA) and opens offline.

> Not a medical device and not for emergencies.

## Run it locally

Any static web server works. From this folder:

```sh
npx serve .          # or: python -m http.server 8080
```

Then open the address it prints. On a phone on the same Wi-Fi, open `http://<your-computer-ip>:<port>`. Installing to the home screen needs HTTPS, so use a real host for that (GitHub Pages works: Settings → Pages → Deploy from branch `main`).

## How storage works

`store.js` is the only file that talks to storage. It picks a backend:

| Backend    | When                                         | Where data lives                                   |
|------------|----------------------------------------------|----------------------------------------------------|
| `claude`   | Page runs as a claude.ai artifact            | Claude's shared artifact storage                   |
| `supabase` | `config.js` has a Supabase URL + key (default) | Supabase Postgres, privacy enforced by row-level security |
| `local`    | No Supabase config                           | This browser only (`localStorage`)                 |

With Supabase, people sign in with an emailed code (no passwords). The person checking in creates the journal and can invite one supporter with a one-time code. "Only me" entries and hidden words live in `private_entries`, which only their author can read, enforced by the database.

`config.js` holds the **publishable** key, which is meant to be public. Never put a secret or service-role key in this repo.

### Supabase setup (one time)

1. Run `supabase/schema.sql` in the SQL editor.
2. Authentication → Emails: add `{{ .Token }}` to the *Magic Link* and *Confirm signup* templates so the email includes a code.
3. Authentication → URL Configuration: set the Site URL to where the app is hosted; add `http://localhost:8765/**` to Redirect URLs for local testing.

### Privacy test

`node tests/rls-test.mjs` signs up three throwaway users (person checking in, supporter, outsider) and checks that the database blocks every way of reading or writing what they shouldn't. It needs anonymous sign-ins switched on while it runs.

## Roadmap

1. ~~Generalize: user-chosen names, optional supporter, editable supporter message~~ ✅
2. ~~PWA: manifest, icons, offline service worker~~ ✅
3. ~~Supabase backend: email-code sign-in, supporter invites, private entries enforced by row-level security~~ ✅
4. Customizable checklists (current ones become the default template).
5. Doctor summary as a PDF.
6. Before public launch: privacy policy and consent (health data, Canadian privacy law), crisis resources per region, data export and deletion, consider end-to-end encryption for notes.
7. App stores later via Expo / React Native if needed.

## Files

- `index.html`: page layout
- `styles.css`: styles (rose `--pt` = person checking in, blue `--sp` = supporter)
- `app.js`: app logic
- `store.js`: storage adapter (claude / supabase / local)
- `config.js`: Supabase project URL and publishable key
- `vendor/`: Supabase JS client, bundled so the app doesn't depend on a CDN
- `tests/rls-test.mjs`: database privacy test
- `sw.js`, `manifest.webmanifest`, `icons/`: installable app
- `supabase/schema.sql`: tables, privacy rules, create-journal and accept-invite functions
