# <img src="src/logo.svg" alt="" height="32"> Hardcopy

Backup and restore data using printable sheets. Are you digital disruption ready?

Store text, files and folders on paper, and scan them back. Everything happens in the browser: nothing is uploaded, and it works offline.

After printing, scan your sheets once to check them before you rely on them.

## Use it

- **Phone:** open the hosted site, then add it to your home screen. Open it once from there while online. After that it works offline.
- **Computer:** download [hardcopy.html](hardcopy.html) and open it in a browser. Keep a copy on a USB stick with your sheets.

Each sheet holds about 9 KB. The compression level changes that: 5, 9, 16, 24, 48 or 97 KB for levels 1 to 6. Higher levels print smaller squares, so they need a sharper camera and a better printer; levels 5 and 6 are scanned one half or quarter of a sheet at a time. Sheets can be scanned in any order, and spare sheets cover lost ones.

**Photos:** choose a photo under "Disguise as a photo" and the data is hidden in its dots. The sheet looks like a black and white print with a small dot near each corner. It holds about 2, 3 or 6 KB for levels 1 to 3, a little less for narrow or square photos. Level 1 looks best. Print it at 100% on a black and white laser printer. To scan, get the whole photo and all four dots in view. This is a disguise, not protection: add a password if the contents are private.

**QR codes:** tick "Use QR codes" to make sheets the 1994 way. Any QR app can read those, but they cope less well with angles, blur and damage. Sheets made with either method, including older ones, scan the same way.

**Passwords:** without one, anyone holding the sheets can read them. With one, everything is encrypted, including file names, using AES-256-GCM with a key made by Argon2id. Those are symmetric methods, which quantum computers are not expected to break, so the password is the weak point: use a long one, and keep it apart from the sheets. There is no reset.

## How it works

Files are packed, compressed and split across sheets, with Reed-Solomon spare sheets so some can be lost.

Each sheet is one grid of black and white squares. A marker every 48 squares has a pattern found nowhere else on the page, so any part of the sheet in view shows where it belongs, even when tilted or curled. The data is scattered over the whole page and protected by an LDPC code that uses how dark each square looks, not just black or white, and adds up evidence from several pictures. The reader measures the blur in each picture and removes it, and the code's own checks tell it how far to trust each picture. About a third of a sheet can be missing in a clean scan; the app promises a quarter.

In a photo, the squares come in pairs: one is printed darker than the photo and the other lighter by the same amount, so the picture keeps its tones, and which of the two is darker is the data. The difference is smallest where the picture is calm. Levels 1 and 2 print every bit in three or two places, so each can be fainter. The markers are hidden the same way. The app makes its own 600 dpi halftone, lined up with the squares, so the printer does not add one. It keeps to middle greys and to dots that are the same at 300 dpi, because many printers print too light or too dark.

Every PDF starts with a recovery guide that describes the format in full, including the source of a working decoder, so sheets can be read without this app. A test runs that printed decoder.

The format lives in `src/page.js` and `src/ldpc.js`; `src/photo.js` draws photos. Changing any number there makes printed sheets unreadable.

## Develop

```
npm ci
npm test
npm run build
```

The build writes `hardcopy.html` (one self-contained file) and `site/` (the installable version). Pushing to `main` deploys `site/` to GitHub Pages.

## License

[GNU Affero General Public License v3](LICENSE). The open source parts it includes keep their own licenses, listed in [src/site/licenses.txt](src/site/licenses.txt).
