# Chrome Web Store listing (draft)

Texts and answers to paste into the Chrome Web Store developer dashboard. English only.
`preview.html` shows them laid out as a listing; the images are made by `npm run store`.

**Still open** (the texts below already assume them):
- Licensing is not built yet. The price lines describe the plan: €5 a year, nothing blocked without a licence.
- The 7-day free trial is a proposal, not a decision. Without it, drop "Free for 7 days" from the summary and the Price section.
- The store title is the manifest's `name`, and the summary is the manifest's `description`
  (`scripts/build.mjs`): change them there when these texts are final.

## Store listing tab

**Title** (manifest `name`, 75 characters at most)

    AdNone – Adblock for YouTube and every site

**Summary** (manifest `description`, 132 characters at most)

    Ad-free YouTube videos and a web without ads or trackers. Free for 7 days, then €5 a year.

**Description**

    YouTube without the ads. And the rest of the web too.

    AdNone plays YouTube videos in a clean player, with no ads before or during the video, and blocks ads and trackers on every other site.

    ON YOUTUBE
    • No ads in videos
    • A fixed quality of your choice, up to 4K
    • The keyboard shortcuts you know from YouTube, plus frame-by-frame stepping
    • Volume and subtitles stay the way you left them
    • Shorts hidden, if you like

    EVERYWHERE ELSE
    • Ads and trackers blocked with the EasyList, EasyList Italy, EasyPrivacy and uBlock filter lists
    • One click to pause AdNone on a site

    PRIVACY
    No account, no tracking. Blocking happens in your browser. The only thing AdNone ever sends is your licence key, to check that it is valid.

    PRICE
    Free for 7 days, then €5 a year. Without an active licence AdNone blocks nothing.

    GOOD TO KNOW
    AdNone works on desktop. A few videos whose owners do not allow embedding play in YouTube's own player.

    AdNone is not affiliated with YouTube or Google. Filter lists: EasyList, EasyList Italy, EasyPrivacy (GPLv3 / CC BY-SA 3.0), uBlock filters (GPLv3).

**Category**: Privacy & Security  
**Language**: English

**Images**

| File | Size | Where it goes |
| --- | --- | --- |
| `extension/icons/icon-128.png` | 128×128 | Store icon |
| `screenshot-1.png` … `screenshot-5.png` | 1280×800 | Screenshots, in this order |
| `tile-440x280.png` | 440×280 | Small promo tile |
| `marquee-1400x560.png` | 1400×560 | Marquee promo tile (optional) |

The video in the screenshots is Big Buck Bunny, © Blender Foundation, Creative Commons Attribution 3.0.
`node scripts/store-shots.mjs --video=<id> --at=<seconds>` takes them on another video.
The news page in screenshot 2 is made up (`demo-site.html`); AdNone's own filters remove its ad slots.

## Privacy tab

**Single purpose**

    AdNone blocks advertising: it removes ads and trackers from web pages and plays YouTube videos without ads.

**Permission justifications**

| Permission | Justification |
| --- | --- |
| `declarativeNetRequest` | Blocks requests to advertising and tracking servers with the bundled filter lists, and sets the referrer of the embedded YouTube player that AdNone opens. |
| `storage` | Saves the user's settings on the device: on/off, sites where AdNone is paused, video quality, volume, subtitles. |
| `activeTab` | Lets the popup read the address of the current tab, to show and change whether AdNone is paused on that site. |
| `webNavigation` | Tells which tabs a page opened by itself, so that ad pop-ups and pop-unders can be closed; tabs the user opens are left alone. |
| Host permission `*://*.youtube.com/*` | Replaces YouTube's player on watch pages with the ad-free player and controls the embedded video. |
| Content scripts on all sites | Hides the empty boxes left by blocked ads, and tells the toolbar icon whether AdNone is paused on the site. |

**Remote code**: No. All code is in the package; filter lists are bundled at build time.

**Data usage**: AdNone collects no user data. Once licensing is in: the licence key is sent to the payment
provider (Lemon Squeezy) to activate and re-check it; declare it as "authentication information" used
only for the extension's single purpose, not sold or transferred.

**Privacy policy URL**: to be published on the product site.
