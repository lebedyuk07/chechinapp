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

## How storage works right now

`store.js` is the only file that talks to storage. It picks a backend:

| Backend  | When                                  | Where data lives                           |
|----------|---------------------------------------|--------------------------------------------|
| `claude` | Page runs as a claude.ai artifact     | Claude's shared artifact storage           |
| `local`  | Anywhere else                         | This browser only (`localStorage`)         |

In `local` mode nothing leaves the device, but there are no accounts, so the supporter can't use their own phone yet. Server-enforced privacy comes with Supabase (below).

## Roadmap

1. ~~Generalize: user-chosen names, optional supporter, editable supporter message~~ ✅
2. ~~PWA: manifest, icons, offline service worker~~ ✅
3. **Supabase backend**: sign-in, invite a supporter with a code, private entries enforced by row-level security. Schema draft: [`supabase/schema.sql`](supabase/schema.sql).
4. Customizable checklists (current ones become the default template).
5. Doctor summary as a PDF.
6. Before public launch: privacy policy and consent (health data, Canadian privacy law), crisis resources per region, data export and deletion, consider end-to-end encryption for notes.
7. App stores later via Expo / React Native if needed.

## Files

- `index.html`: page layout
- `styles.css`: styles (rose `--pt` = person checking in, blue `--sp` = supporter)
- `app.js`: app logic
- `store.js`: storage adapter
- `sw.js`, `manifest.webmanifest`, `icons/`: installable app
- `supabase/schema.sql`: database plan for accounts and sharing
