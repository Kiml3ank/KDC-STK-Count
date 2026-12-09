# KDC STK Count – Android app (APK)

The app works on the phone by itself. It needs no server, no Wi-Fi and no internet.
- The screens are the same as the iPad web app. Each build copies them from `../prototype/public` into the APK.
- The data is saved on the phone: the ERP list, counts, ticks and reports. It stays when the app is closed or the phone restarts.
- The first launch asks for your name, which is shown on the cars you check.
- `local-api.js` does the server's job inside the app. It switches on only inside the APK. On a computer, open `http://localhost:8080/?local=1` to try it.

## Build the APK
1. Install Android Studio and accept its licence during setup.
2. In Android Studio, choose **Open** and pick this `android` folder. Wait for "Gradle sync" to finish. The first time, it downloads Gradle.
3. Choose **Build → Build App Bundle(s) / APK(s) → Build APK(s)**.
4. The APK is at `app/build/outputs/apk/debug/app-debug.apk`.

## Install on a phone
Copy the APK to the phone by USB, LINE or Google Drive, then open it. The first time, Android asks you to allow "Install unknown apps".

## Notes
- Each phone has its own data. Two phones don't see each other's ticks. To combine counts, export each phone's Excel.
- **Uninstalling the app deletes its data.** So does Settings → Apps → KDC STK Count → Clear storage. Updating it with a newer APK keeps the data.
- Excel and PDF exports are saved to the phone's Downloads folder.
- The APK is signed with the debug key. Sign it with a real key before you give it out widely or put it on the Play Store.
