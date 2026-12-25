# TunaTv for Windows 🐾 — نسخة الويندوز

مشغّل IPTV لاشتراكك انت بس (Xtream Codes أو M3U) — زي نسخة التلفزيون بالظبط في الروح:
Live / Movies / Series، بحث بالعربي والإنجليزي، صفحة تفاصيل بالديسكربشن وزرار التريلر،
حلقات بالمواسم، Skip Intro، Continue Watching، وMy List.

An IPTV player for **your own subscription only** (Xtream Codes or M3U):
Live / Movies / Series, Arabic-friendly search, detail pages with description +
trailer button, seasons/episodes, Skip Intro, Continue Watching, favorites.
TunaTv bundles **no channels and no playlist** — it plays only what your
subscription provides.

## التشغيل / How to run

1. نزّل ملف **`TunaTv-portable.exe`** من صفحة الـReleases.
2. شغّله على طول — مفيش تثبيت ولا صلاحيات أدمن (نسخة Portable).
3. أول مرة الويندوز ممكن يطلع تحذير **SmartScreen** لأن الملف مش موقّع رقمياً
   (التوقيع بيكلف فلوس سنوية): دوس **More info** وبعدين **Run anyway**.
4. سجّل دخول ببيانات اشتراكك (Server / Username / Password) أو لينك M3U.

1. Download **`TunaTv-portable.exe`** from the Releases page.
2. Run it directly — no installer, no admin rights (portable build).
3. Windows **SmartScreen** may warn on first run because the exe is unsigned
   (code-signing certificates cost money yearly): click **More info → Run anyway**.
4. Log in with your subscription (Server / Username / Password) or an M3U URL.

## الأمان / Safety

- بيانات الدخول بتتحفظ **على جهازك بس** (localStorage جوه التطبيق)، ومش بتتبعت
  لأي حد غير سيرفر اشتراكك نفسه.
- مفيش قنوات مقرصنة ولا بلاي ليست جاهزة جوه التطبيق.
- الكود كله مفتوح في المشروع ده تقدر تراجعه.

- Your login is stored **only on this PC** (app localStorage) and is sent only
  to your own subscription server.
- No bundled/pirated channels or playlists.
- The full source is in this project folder — review it any time.

## حدود بصراحة / Honest limits

- ملفات **MKV / AVI** غالباً **مش هتشتغل**: محرك Chromium اللي جوه التطبيق
  مش بيدعمها. التطبيق هيقولك كده بوضوح لو حصل. الحل: نسخة MP4/HLS من نفس
  العنوان، أو المشاهدة على نسخة التلفزيون. الـLive (HLS) والـMP4 بيشتغلوا تمام.
- الترجمة العربي التلقائية ومزامنة التلفزيونين لسه في نسخة
  التلفزيون بس؛ نسخة الويندوز دي هي الأساسيات كاملة.
- جودة الصورة أصلية زي ما السيرفر بيبعتها، من غير أي معالجة.

- **MKV / AVI** files usually **will not play**: the Chromium engine inside
  the app does not support them. The app shows a clear error if that happens.
  Use an MP4/HLS copy of the title, or the TV app. Live (HLS) and MP4 work.
- **In-app updates (2.8+):** on startup (delayed) and from Settings →
  "Check for updates", the app reads the public manifest
  `windows-version.json` on the pairing site. If a newer version exists, a
  side-card dialog offers «حدّث دلوقتي». The update is hash-gated and
  fail-safe: the manifest MUST carry the new exe's `sha256`; the download
  is verified against it before anything is replaced (missing/mismatched
  hash = stop, nothing replaced, user told why). A detached helper then
  waits for the app and the portable stub to fully release the exe, swaps
  it in place by rename keeping `<exe>.tunatv-old` as backup, and
  relaunches. The new version confirms itself on startup (only then is
  the backup deleted); on any failure the old exe is restored/relaunched
  and the failure reason is shown in the app — never a silent old version.
  Login and settings (in userData) are kept; helper log is
  `userData/update-helper.log`.
  Release flow for future versions: bump version in package.json / main.js /
  preload.js / index.html, push (CI republishes the exe), compute the
  sha256 of the published `TunaTv-portable.exe`, then update
  `windows-version.json` in the repo root with the new version + notes +
  `"sha256": "<hex>"`. Without the hash the app refuses to auto-update.
  Note: builds before 3.7 carry the old helper, so updating FROM them may
  still fail silently — install 3.7 manually once (download, replace the
  old exe file); every update after that uses the fail-safe path.
- Auto Arabic subtitles and TV sync are TV-app features for now;
  this Windows build covers the full core.
- **Radio (3.9.6)** from radio-browser.info and **Podcasts & audio stories
  (3.9.7)**: Arabic/stories-first discovery via Apple's free iTunes Search
  API, episodes streamed from each show's own public RSS feed (nothing
  bundled), subscriptions with resume-where-you-left-off, smart sleep
  (end of episode / minutes / clock time, with a volume fade), and Windows
  notifications for new episodes and for matches of teams you follow
  (fixtures from TheSportsDB's free tier — away fixtures may be missing
  for some teams on the free key).
- Picture quality is passed through untouched, exactly as your server sends it.

## اختصارات الكيبورد / Keyboard

`Space` تشغيل/إيقاف · `←/→` تقديم وتأخير 10 ثواني · `↑/↓` الصوت ·
`F` ملء الشاشة · `M` كتم · `Esc` رجوع

## للمطور / For developers

Electron + electron-builder (portable target), no framework in the renderer,
hls.js bundled locally in `vendor/` (works without CDN).

```
npm install
npm start          # run in dev
npm run dist       # build dist/TunaTv-portable.exe (on Windows)
```

CORS note: Xtream APIs rarely send CORS headers and streams are usually plain
http. API calls therefore go through the Electron main process (`net` module,
IPC `net-fetch` in `main.js`); the renderer loads only local bundled files,
with `nodeIntegration` off and `contextIsolation` on, while `webSecurity` is
disabled so http streams play and cross-origin media is not blocked. External
links open in the system browser; navigation away from the local UI is blocked.

النسخة: **3.9.7** — بودكاست وحكايات صوتية (اكتشاف عربي/حكايات أولاً عبر iTunes Search، والحلقات من RSS الرسمي لكل برنامج، اشتراك وتكملة من مكان الوقوف)، وضع نوم ذكي (بعد الحلقة أو دقائق أو ساعة محددة مع fade للصوت)، وتنبيهات ويندوز للحلقات الجديدة وماتشات فرقك (TheSportsDB المجاني)، فوق راديو 3.9.6 (radio-browser.info، مصر والعربي أولاً) وقائمة عائمة ولوحة تصنيفات عائمة وبلاير شيك بثيم التطبيق الفحمي والأحمر.
