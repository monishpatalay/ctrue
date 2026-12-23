# Ctrue

A free, open-source assistant for macOS and Windows for practice and for calls where help is welcome. Press a shortcut and a private, see-through pop-up transcribes what is being said, reads what is on your screen, and drafts an answer using your own OpenAI API key.

**Website:** [ctrue.monishpatalay.dev](https://ctrue.monishpatalay.dev)

**Download:** [ctrue.monishpatalay.dev/downloads](https://ctrue.monishpatalay.dev/downloads) · macOS on Apple Silicon (M1 and later) · Windows 10 and 11 (64-bit) · [all releases](https://github.com/monishpatalay/ctrue/releases)

## Get started

1. **Install.** Open the DMG and drag Ctrue into Applications. Then eject the installer: in Finder's sidebar, click the eject button (⏏) next to **Ctrue**. Always open Ctrue from Applications, not from the installer.
2. **First launch.** Ctrue is not notarized by Apple yet. When macOS says it couldn't verify the app, click **Done**, then go to **System Settings → Privacy & Security** and click **Open Anyway**.
3. **Allow screen and audio access.** Ctrue opens the right page in System Settings for you. Turn on **Ctrue** under **Screen & System Audio Recording**.
4. **Restart Ctrue.** macOS only applies the permission after a restart. Click **Restart Ctrue** in the app (or **Quit & Reopen** if macOS offers it). If it still asks for permission, quit Ctrue completely (Ctrue menu → **Quit**, not just closing the window) and open it again from Applications.
5. **Allow access to saved data.** If macOS asks for your password so Ctrue can use "@ctrue/desktop Safe Storage", enter it and click **Always Allow** (not just Allow). This is where Ctrue keeps your sign-in and API key encrypted.
6. **Sign in** with Google from the app and click **Connect desktop** on the website.
7. **Add your OpenAI API key** when the app asks ([create one here](https://platform.openai.com/api-keys); your OpenAI account needs credit). The key stays encrypted on your Mac.

**On Windows:** run the installer. Ctrue is not signed by Microsoft yet, so if Windows says it protected your PC, click **More info**, then **Run anyway**. Then sign in and add your key (steps 6 and 7). Windows asks no screen permission; if Ctrue cannot hear your microphone, allow it under **Settings → Privacy & security → Microphone**.

**Updates** install themselves from version 0.1.6 on (Windows from its first version): Ctrue downloads new versions in the background and shows **Restart to update**, and your permissions carry over. Coming from 0.1.5 or earlier, install 0.1.6 by hand once and repeat steps 1 to 5.

**Still asked for permission after turning it on?** An older copy of Ctrue may own the switch. Remove **Ctrue** from the Screen & System Audio Recording list with the **−** button (or run `tccutil reset ScreenCapture dev.ctrue.desktop` in Terminal), then repeat steps 3 and 4.

## Shortcuts

| Shortcut | What it does |
| --- | --- |
| ⌘L | Listen to the call and answer each question when the speaker stops |
| ⌘J | Screenshot the screen under your pointer and answer it (with recent speech, if listening) |
| ⌘⇧J | Add a screenshot without answering, for problems that need scrolling; ⌘J then answers with all of them |
| ⌘↩ | Answer what was just said |
| ⌘H | Show or hide the pop-up |
| ⌥⇧N / ⌥⇧B | Walkthrough mode: next / previous step |

On Windows, ⌘ is Ctrl and ⌥ is Alt. Change any shortcut in **Preferences** by pressing the new keys.

## Privacy

### Protected / Not Protected

| Area | Protected | Not protected |
| --- | --- | --- |
| Popup and input | Opening the always-on-top panel requests no focus. It rejects keyboard events while hidden or unfocused. Blur releases the follow-up field. | Typing still goes to whichever app has focus. Click the field before typing. Configured global actions remain active outside Ctrue. The OS can reject a shortcut or route it to another app. |
| Clipboard | Copy buttons require a trusted click or keyboard activation in a focused document. Ctrue does not read or restore the clipboard. Markdown renders as text. | Explicit copies replace clipboard contents. Other apps, clipboard history and sync may retain them. Normal system copy and paste still work. |
| Local recovery | Electron safeStorage encrypts the current call’s finalized transcript and answers, desktop credentials and saved API key. Writes replace files with encrypted temporary copies. | Anyone with access to an unlocked session may see content. Preferences, shortcut mappings and usage totals are ordinary local settings. Encryption does not protect in-memory content, backups or OS crash dumps. |
| Capture | Both windows request OS content protection by default. You can change it in Preferences. Audio and screenshots are excluded from the saved call. | Capture software may record either window. Results depend on the OS, capture method and sharing app. Text derived from screenshots can appear in saved answers. |
| IPC and permissions | The popup has a restricted bridge. Only the main window can request display capture and microphone access. | The main renderer still needs access to the current call and API key. Separate Ctrue logins sharing an OS profile do not have separate OS vaults. |
| Network and logs | The API requests no caching and uses fixed diagnostic messages for provider failures. Ctrue does not intentionally save the key, audio, screenshots or conversation on its servers. | The Ctrue API processes your key and requests in transit. OpenAI processes audio, attached images, questions and relevant context. Provider retention rules apply. Reviewed profile facts and session metadata are saved with your account. |

**Clearing a call.** Ending a session keeps the encrypted copy. Starting another call after ending one, choosing Start fresh, clearing session context or signing out requests deletion. Ctrue checks for calls older than 24 hours when it opens. Local deletion does not erase existing backups. Remove your saved key when signing out on a shared computer.

### Limitations

Ctrue cannot guarantee invisibility from external monitoring, websites, OS telemetry, network logs or institutional device controls. It does not control what other applications record. The automated checks use local fixtures and a mock keychain. They do not certify real screen-sharing exclusion, hardware permissions, OS keychain behavior or shortcut routing on macOS Apple Silicon or Windows x64.

## Use it responsibly

Only capture or transcribe other people when they know and have agreed; many places require everyone's consent. Don't use Ctrue in exams, proctored assessments or interviews whose rules forbid outside help. Its screen-capture exclusion depends on macOS and the sharing app and is not a guarantee.

## Project layout

| Path | What it is |
| --- | --- |
| `apps/desktop` | Electron app: main window, pop-up, capture and shortcuts |
| `apps/web` | Next.js website: sign-in (Neon Auth with Google), dashboard, downloads, legal pages |
| `apps/api` | Node API: sessions, desktop sign-in handoff, transcription relay and answer streaming |
| `database` | PostgreSQL migrations and tests |

## Run it yourself

Requires Node 24.

```sh
npm ci
npm run dev:demo   # simulated answers, no accounts or keys needed
```

Website at http://localhost:3000, API at http://localhost:4318. In the desktop app choose **Try local demo**.

For the real thing:

1. Create a [Neon](https://neon.com) project with Auth enabled and the Google provider, then apply `database/migrations/*.sql` in order.
2. Copy each app's `.env.example` to `.env` (the website uses `.env.local`) and fill in `DATABASE_URL`, `NEON_AUTH_BASE_URL`, `NEON_AUTH_COOKIE_SECRET` and an `OPENAI_API_KEY` for the owner account. Set `METERING=false` for the free, bring-your-own-key mode.
3. Run `npm run dev`.

To deploy, `render.yaml` describes the API for [Render](https://render.com) and `apps/web` deploys to Vercel. Build the Mac app with `npm run package:mac`, setting `CTRUE_API_URL` and `CTRUE_WEBSITE_URL` to your deployed addresses.

## Checks

```sh
npm run typecheck
npm test                 # unit tests (npm run test:coverage adds a coverage report)
npm run test:smoke       # demo API over HTTP, SSE and WebSocket, CORS, startup checks
npm run test:database    # disposable PostgreSQL, then the API contract suite; needs Postgres installed
npm run test:e2e         # Playwright: website, desktop renderer, pop-up and the Electron app (macOS)
npm run test:load        # live users against a 70 ms database round trip
npm run test:ai          # real OpenAI calls with CTRUE_TEST_OPENAI_KEY (costs a few cents; macOS)
npm run test:hearing     # how well Ctrue hears: spoken questions at 5 volumes/conditions, scored (same key; macOS)
npm run verify:release   # a built macOS release, before publishing (add -- --published after)
npm run probe:production # read-only checks of the live site and API
```

Results and what is still pending: [docs/VERIFICATION.md](docs/VERIFICATION.md). Findings: [docs/TEST-FINDINGS.md](docs/TEST-FINDINGS.md). Hands-on checks: [docs/CAPTURE-MATRIX.md](docs/CAPTURE-MATRIX.md). Before the first `npm run test:e2e`, run `npx playwright install chromium`.

## License

[MIT](LICENSE)
