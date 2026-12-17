# KDC STK Count – web app and server

## Run
Double-click `start.bat`, or run `node server.js`. It needs Node 22.5+ and no npm packages.
It prints the addresses to open, for example `http://192.168.1.20:8080` for phones on the same Wi-Fi.
On the first visit you create the admin account. The admin can then add checkers and managers under Account.

The data is saved in `data-v2.sqlite` next to `server.js`. To back it up, copy that file while the server is stopped.

## Daily flow
1. Admin: upload the ERP Excel file and check the preview, then tap Import.
2. Pick showrooms, then tap Start count.
3. Type the last 6 characters of a frame number. Check the car shown, then tap its box to mark it found.
4. Report: export Excel / PDF. The admin closes the count, and wrong-park cars become ERP corrections.
5. Next time: close the old count first, then upload the new ERP file and start a new count.

## Phone-only mode
`public/local-api.js` runs the same API in the browser on IndexedDB. It's used:
- by the Android app;
- on GitHub Pages (the live demo, with sample data);
- on any computer with `?local=1`, or `?demo=1` for the sample data button.
