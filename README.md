# <img src="src/logo.svg" alt="" height="32"> Hardcopy

Backup and restore data using printable sheets of QR codes. Are you digital disruption ready?

Store text, files and folders on paper as QR codes, and scan them back. Everything happens in the browser: nothing is uploaded, and it works offline.

After printing, scan your sheets once to check them before you rely on them.

## Use it

- **Phone:** open the hosted site, then add it to your home screen. Open it once from there while online. After that it works offline.
- **Computer:** download [hardcopy.html](hardcopy.html) and open it in a browser. Keep a copy on a USB stick with your sheets.

Sheets hold about 7.5 KB each at the default size, before spare codes. **They are not encrypted:** anyone holding them can read them.

## How it works

Files are packed, compressed and split across QR codes, with Reed-Solomon spare codes so some can be lost. Codes can be scanned in any order, several at a time. Each code is plain text that any QR reader can read, and every PDF starts with a page describing the format in full, so a new decoder can be written without this app.

## Develop

```
npm ci
npm test
npm run build
```

The build writes `hardcopy.html` (one self-contained file) and `site/` (the installable version). Pushing to `main` deploys `site/` to GitHub Pages.

## License

[GNU Affero General Public License v3](LICENSE). The open source parts it includes keep their own licenses, listed in [src/site/licenses.txt](src/site/licenses.txt).
