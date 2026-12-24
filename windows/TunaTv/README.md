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
- الترجمة العربي التلقائية ومزامنة التلفزيونين وتنبيهات الماتشات لسه في نسخة
  التلفزيون بس؛ نسخة الويندوز دي هي الأساسيات كاملة.
- جودة الصورة أصلية زي ما السيرفر بيبعتها، من غير أي معالجة.

- **MKV / AVI** files usually **will not play**: the Chromium engine inside
  the app does not support them. The app shows a clear error if that happens.
  Use an MP4/HLS copy of the title, or the TV app. Live (HLS) and MP4 work.
- **In-app updates (2.8+):** on startup (delayed) and from Settings →
  "Check for updates", the app reads the public manifest
  `windows-version.json` on the pairing site. If a newer version exists, a
  side-card dialog offers «حدّث دلوقتي»; the new portable exe downloads with
  progress, replaces the running exe file in place, and relaunches — login
  and settings (in userData) are kept. No manual re-download needed.
  Release flow for future versions: bump version in package.json / main.js /
  preload.js / index.html, push (CI republishes the exe), then update
  `windows-version.json` in the repo root with the new version + notes.
- Auto Arabic subtitles, TV sync, and match alerts are TV-app features for now;
  this Windows build covers the full core.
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

النسخة: **3.6** — قائمة عائمة فوق المحتوى ولوحة تصنيفات عائمة، وبلاير شيك بثيم التطبيق الفحمي والأحمر (ترجمة/صوتيات/حلقات)، ومشغل MKV بيملأ الشاشة لوحده من غير بلاير تاني وراه.
