# KDC STK Count

> **User guide (workflow and how to use):** [open online](https://kiml3ank.github.io/KDC-STK-Count/guide.html) · or download [KDC STK Count - Guide.html](KDC%20STK%20Count%20-%20Guide.html) and open it in any browser.

A stock-count app for a car yard. Type the **last 6 characters of a frame number**, tap the car, and it's ticked off the ERP stock list. It's built for checkers walking a yard of hundreds of cars, often with weak signal.

**Workflow:** [WORKFLOW.md](WORKFLOW.md), from the ERP file to the closed count.

**Live demo:** https://kiml3ank.github.io/KDC-STK-Count/. Type any name, then tap **Try with sample data**. The demo uses 220 made-up cars, and everything stays in your browser. To test a newer ERP file mid-count, tap **Load next sample ERP file**.

![Count screen, car panel and report](docs/screenshots/overview.jpg)

## What it does
- **Import the ERP list.** It reads the Excel stock report (`.xls` / `.xlsx`) and finds the columns on its own. It shows what changed since the last import: new frames, updated cars, cars gone from the ERP.
- **Count by showroom.** Pick one or more showrooms and start a count. Each showroom can have only one open count, so ticks never split between two lists.
- **Type 6, tap once.** On the 6th character the app shows the matching car. Check it and tap its box to mark it found where the ERP says it is. The message that appears has Undo and Change spot. When several cars share the same last 6, the app lists them.
- **Wrong park.** If a car is found in a different showroom from the ERP's, it's flagged. When the count is closed, it goes on a correction list for the ERP. The next import marks the correction done once the ERP agrees.
- **Motorbikes by quantity.** Electric scooters are counted per model with − / +, not frame by frame.
- **Report.** Totals, missing cars, wrong park and motorbikes by model. It exports Excel in the same columns as the ERP, a PDF summary, and a short text for the director.
- **Lao / English.** Everything switches with one button.
- **Offline-safe.** Each tap gets an ID and a device time, so a resend is ignored. A late tap from a phone that was offline can't undo a newer one.

## Two ways to run it
| | Web app + server | Android app (APK) |
|---|---|---|
| Where | iPad / phone browser on the office Wi-Fi | One phone, no Wi-Fi or internet needed |
| Data | `prototype/server.js` with SQLite, shared live by several checkers | Saved on the phone (IndexedDB) |
| Logins | Admin / checker / manager | Just your name |
| Run | `prototype/start.bat` (Node 22.5+, no npm packages) | Install the APK from [Releases](../../releases) |

The live demo is the `gh-pages` branch, a copy of `prototype/public`. To update it after a change, run `git subtree push --prefix prototype/public origin gh-pages`.

Both use the same screens (`prototype/public/index.html`). In the APK and on the demo, `local-api.js` takes the server's place and runs the same logic in the browser.

## Project layout
```
prototype/
  server.js          Node HTTP server + built-in SQLite (node:sqlite); tables follow the MySQL schema
  start.bat          starts the server on port 8080
  public/
    index.html       the whole app (no framework): screens, offline queue, Excel/PDF export
    local-api.js     phone-only mode: the server's API on IndexedDB, plus the demo data
    vendor/          SheetJS (xlsx), jsPDF + autotable
android/             small WebView app (Java, no AndroidX) that serves public/ from the APK
  build-apk.bat      builds "KDC STK Count.apk"
docs/screenshots/
```

## Tech
JavaScript, HTML / CSS, Node.js, SQLite, IndexedDB, PWA / service worker, Android WebView (Java), SheetJS, jsPDF, GitHub Pages.

## Run locally
```
cd prototype
node server.js          # http://localhost:8080, the first visit creates the admin
```
Open `http://localhost:8080/?demo=1` to try the phone-only demo mode on a computer.
