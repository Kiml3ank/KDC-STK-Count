# KDC STK Count: workflow

> **User guide (workflow and how to use):** [open online](https://kiml3ank.github.io/KDC-STK-Count/guide.html) · or download [KDC STK Count - Guide.html](KDC%20STK%20Count%20-%20Guide.html) and open it in any browser.

## The cycle

```mermaid
flowchart TD
    A[ERP: export the stock report<br/>Main Stock Report ERP end DD.MM.YYYY.xls] --> B[Admin: upload the file in the app]
    B --> C{Preview}
    C -->|check the counts: new, updated, gone| D[Import]
    D --> E{Is a count already open?}
    E -->|yes, option ticked| F[The open count moves to the new list<br/>ticks are kept]
    E -->|no| G[Pick showrooms, then Start count]
    F --> H
    G --> H[Checkers: type the last 6 of the frame number]
    H --> I{How many cars match?}
    I -->|one| T[Check the car, tap its box]
    T --> J[Marked found where the ERP says<br/>Undo or Change spot if needed]
    I -->|several| K[Tap the right car]
    I -->|none| L[Check the frame plate again]
    K --> J
    J --> M{Is it in the ERP's showroom?}
    M -->|yes| N[Found]
    M -->|no| O[Change spot: Wrong park]
    N --> P[Report: missing, wrong park, motorbikes]
    O --> P
    P --> Q[Admin: Close count]
    Q --> R[Export Excel / PDF / correction list<br/>send the summary to the Director]
    R --> S[ERP team: fix the wrong-park showrooms]
    S --> A
```

## Step by step

### 1. Before the count (admin)
1. Export **Main Stock Report** from the ERP, the evening before or the morning of the count.
2. In the app, tap **Upload** and pick the file.
3. Check the preview:
   - **Columns matched**: Frame# and ShowRoom must be found.
   - **What changes** since the last file: new frames, updated cars, cars gone from the ERP.
   - **Warnings**: duplicate frames, or frame numbers that aren't 17 characters.
4. Under **Where will you check?** tick the places to count, and the count starts right after the import. Leave it empty to only save the list.
5. Tap **Import**.
   - If a count is still open, leave **Move the open count to this file** ticked. The count switches to the new list, and every car already ticked stays ticked.

### 2. Start a count (admin or checker)
1. On the home screen, tick the showrooms to count. Each card shows how many cars it has. A showroom with both cars and motorbikes has two cards, e.g. **TP CAR** and **TP MC**.
2. Tap **Start count**.
   - Each showroom can be in only one open count. If one is already open, the app opens it instead of making a second one.
   - To continue later, tap the **Continue** card. It shows when the count was started and by whom.
3. **To add a showroom to a count that's running** (e.g. TP is open and you want SRM too):
   - **Inside the count:** tap **＋ Showroom** at the top, pick SRM, then tap **Add**.
   - **Or on the home screen:** tick SRM, then tap **Add to TP, +N cars**.

   The cars join the same list, the ticks so far stay, and phones already counting get the new cars on their own.
4. **Drag and drop on the home screen:** hold a showroom folder until it lifts, then drag it.
   - **Free folder (from New count) onto a count, or onto a folder marked counting:** that showroom joins the count. If you ticked several free folders first, drag one of them and they all go in together (the folder shows +N).
   - **Counting folder onto another count:** the two counts **merge into one**. All ticks and motorbike counts are kept. Phones that were on the old count are moved to the merged one, and taps still waiting to send land there too.
   - **Free folder onto a free folder:** both get ticked, ready for one new count.
   - **Drop anywhere else:** the folder springs back.

### 3. Count in the yard (checkers)
1. Find the frame plate and type the **last 6 characters**.
2. What happens next:
   - **One car matches:** check the model and color, then **tap its box** to mark it **found** where the ERP says. A message shows **Undo** and **Change spot**.
   - **Several cars match:** they're listed. Tap the right one.
   - **No car matches:** "not on this list". Check the plate again.
3. If the car is in a **different showroom** from the ERP's, tap **Change spot** and pick where it really is. It becomes **Wrong park**.
4. **Motorbikes** are counted by model: open the **Motorbikes** tab and use − / +.
5. Use the filters to see what's left: **Missing**, **Found**, **Wrong park**.
6. With weak signal the taps wait on the phone and send themselves later. A double tap or a resend never counts twice.

### 4. Finish (admin)
1. Open **Report** and check missing, wrong park and motorbikes.
2. Tap **Close count**, then tap it again to confirm. The count is locked and moves to **Closed counts**.
3. Export:
   - **Excel**, in the same columns as the ERP. CHECK is FOUND or MISSING, and REMARK holds where the car was found.
   - **PDF summary**.
   - **Correction list**: wrong-park cars for the ERP team.
   - **Share summary**: a short text and the PDF for the Director.

### 5. After the count (ERP team)
1. Fix the showrooms in the ERP from the correction list.
2. At the next upload, the app marks each correction **Fixed in ERP** once the new file shows the right showroom.

## Rules to remember
| Situation | What to do |
|---|---|
| A new ERP file arrives during a count | Upload it with the option ticked. The count moves to the new list and keeps its ticks. |
| Another showroom must join a count that's running | In the count tap **＋ Showroom**, or tick it on the home screen › **Add to …**. Don't start a second count. |
| A count was started by mistake | Tap the 🗑 button next to its card on the home screen, then tap **Delete?** to confirm. Or use Report › **Delete this count**. Only open counts can be deleted. |
| Ticked the wrong car | Tap **Undo** in the message, or open the car › **Not found**. |
| Old ERP data should go | Tap the 🗑 button next to **ERP list** on the home screen, then tap **Delete?** to confirm, and upload the new file. Counts and reports stay, and files on the phone are not touched. |
| Closed counts | They're kept as history and can't be changed or deleted. |
| Android app (APK) | Each phone keeps its own data. Split the showrooms between checkers. Uninstalling deletes the data; installing a new APK over the old one keeps it. |

## Who can do what (web app with server)
| | Admin | Checker | Manager |
|---|:-:|:-:|:-:|
| Upload or delete the ERP list | ✓ | | |
| Start a count, tick cars | ✓ | ✓ | |
| See counts and reports | ✓ | ✓ | ✓ |
| Close or delete a count, correction list | ✓ | | |
| Add users | ✓ | | |

The Android app has no logins. Whoever uses the phone can do everything.
