# TunaTv for iPhone & iPad

A SwiftUI IPTV player for your own subscription — the iOS companion to the
Android TV app (T11). Xtream Codes login with M3U fallback, Live TV / Movies /
Series, search, favorites, Continue Watching, EPG now/next, and Skip Intro.
Dark cinematic glass UI with the Tuna logo. iOS 16+, iPhone + iPad.

**Privacy:** server/username/password are stored only in the device Keychain.
No channels or playlists are bundled. Nothing is logged or sent anywhere
except to your own server.

## What was built

- `TunaTv/` — complete Xcode project (SwiftUI, no third-party dependencies)
  - `TunaTv.xcodeproj` — ready to open in Xcode
  - `project.yml` — XcodeGen spec (CI regenerates the project from this)
  - `TunaTv/*.swift` — app source (login, catalog, search, detail, player)
- `.github/workflows/build-ipa.yml` — GitHub Actions (macOS runner) that builds
  an **unsigned IPA** and publishes it as a release asset + artifact.

### Features

- Xtream Codes login (Keychain-only credentials), M3U URL fallback
- Live TV / Movies / Series tabs, categories, poster grids with cached,
  downsampled artwork, lazy loading + "Show More" paging for huge catalogs
- Search-as-you-type across channels, movies, and series (background filtering)
- Movie detail (plot, cast, rating, resume), series detail (seasons with
  episode counts, episode list with progress)
- AVPlayer playback: HLS live streams, VOD with seek, ±10s, AirPlay,
  background audio, next/previous episode, channel up/down on live
- Skip Intro button on episodes/movies (default +85s, adjustable in Settings;
  the app also learns each series/season intro end from your skips)
- Favorites, Continue Watching with resume positions, recently watched channels
- EPG now/next on channel cards and in the player where the server provides it
  (`get_short_epg`), silently absent otherwise
- English + Arabic UI strings (follows device language), RTL-safe layouts
- ATS exception for http streams (most Xtream servers are http)

### Honest limitations

- AVPlayer only plays HLS/MP4/MOV. Movies/episodes in **MKV/AVI** containers
  will not play on iPhone/iPad (the app says so instead of failing silently).
  Live TV uses the `.m3u8` variant, so live works.
- No Picture-in-Picture yet (background audio works).
- Not tested on a real iPhone/iPad or simulator during development — the
  first real test is on your device.

## Install options (honest)

| Route | Cost | Result |
|---|---|---|
| **Sideloadly / AltStore + free Apple ID** | Free | App works, but Apple expires the signature every **7 days** — reconnect and re-sign weekly. Max 3 sideloaded apps. |
| **Apple Developer Program** | $99/year | TestFlight (90-day builds, easy updates) or App Store. No weekly re-signing. |
| **Xcode on a Mac** | Free Apple ID | Build & run directly; same 7-day limit with a free account. |

There is no way to install an IPA permanently for free without jailbreaking —
that is an Apple platform rule, not a TunaTv limit.

## التثبيت خطوة بخطوة (Sideloadly — الأسهل)

محتاج: كمبيوتر (ويندوز أو ماك)، كابل USB، وApple ID بتاعك (مجاني).

1. نزّل **Sideloadly** من sideloadly.io وثبّته على الكمبيوتر.
   (على ويندوز ممكن يطلب تثبيت iTunes من موقع Apple نفسه، مش من Microsoft Store.)
2. وصّل الآيفون/الآيباد بالكابل، وافتح القفل، ووافق على "Trust This Computer / الوثوق بهذا الكمبيوتر".
3. افتح Sideloadly، واسحب ملف `TunaTv-unsigned.ipa` جواه.
4. اكتب الـ Apple ID بتاعك (الإيميل بس في الأول)، واضغط **Start**.
5. لو طلب كلمة السر أو كود تحقق بخطوتين، دخّلهم — دي خطوة Apple الرسمية،
   وSideloadly بيوقّع التطبيق بحسابك انت.
6. استنى لما يخلص (دقيقة أو اتنين)، هتلاقي أيقونة **TunaTv** على الشاشة الرئيسية.
7. أول مرة بس: على الآيفون روح **الإعدادات ← عام ← VPN وإدارة الجهاز**،
   اختار الـ Apple ID بتاعك واضغط **Trust / وثوق**.
8. افتح TunaTv ودخّل بيانات اشتراكك (السيرفر واليوزر والباسورد) — بتتحفظ
   على جهازك بس.

⚠️ **مهم:** بالحساب المجاني التطبيق بيقف بعد **7 أيام**. الحل: وصّل الجهاز
بالكمبيوتر واعمل نفس خطوة Sideloadly تاني (بياناتك واشتراكك هيفضلوا زي ما هم).
لو الموضوع ده مضايقك، البديل الرسمي هو حساب مطور Apple بـ 99 دولار/سنة
(TestFlight من غير إعادة توقيع أسبوعية).

### AltStore (بديل)

1. نزّل AltServer من altstore.io على الكمبيوتر وثبّت AltStore على الجهاز.
2. من AltStore على الآيفون: **My Apps ← +** واختار ملف الـ IPA.
3. نفس قاعدة الـ 7 أيام، بس AltStore بيجدّد التوقيع لوحده لو الكمبيوتر
   والجهاز على نفس الواي فاي وAltServer شغال.

## Step-by-step (English, Sideloadly)

1. Install **Sideloadly** from sideloadly.io (on Windows, install iTunes from
   apple.com, not the Microsoft Store).
2. Connect the iPhone/iPad by USB, unlock it, tap **Trust This Computer**.
3. Drag `TunaTv-unsigned.ipa` into Sideloadly, enter your Apple ID email,
   click **Start**, and complete Apple's password/2FA prompt if asked.
4. When it finishes, open **Settings → General → VPN & Device Management** on
   the device and **Trust** your Apple ID (first time only).
5. Open TunaTv and enter your subscription details (stored on-device only).
6. Free Apple ID = re-sign every 7 days by repeating step 3; your data stays.

## Building yourself

```bash
cd TunaTv
open TunaTv.xcodeproj        # Xcode 15+, set your team under Signing
# or regenerate the project:
brew install xcodegen && xcodegen generate
```

Unsigned IPA (what CI does):

```bash
xcodebuild build -project TunaTv.xcodeproj -scheme TunaTv \
  -configuration Release -sdk iphoneos -derivedDataPath build \
  CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY=""
mkdir Payload && cp -R build/Build/Products/Release-iphoneos/TunaTv.app Payload/
zip -qry TunaTv-unsigned.ipa Payload
```
