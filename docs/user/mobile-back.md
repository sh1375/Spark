# Mobile Back: Spark browser-history behavior

| From | First hardware/gesture Back |
| --- | --- |
| Reports, approval inbox, decisions, calendar, or another main section | The last visited Spark section, not a hard-coded home page |
| Reports → minutes A → minutes B | Minutes A with its own record ID and tab |
| Minutes detail → another detail tab | The previously selected tab |
| Minutes detail → edit | The original minutes detail; if edits exist, Cancel keeps the form and Discard returns |
| Calendar → create/edit meeting drawer | Close the editor and leave the calendar in place, after confirming unsaved changes |
| Calendar meeting → register minutes | Return to the calendar; the replaced meeting overlay is not reopened |
| Mobile menu, notifications, profile menu, decision drawer, or pending meetings dialog | Close the top registered overlay; the underlying page remains |
| Portal configuration section | Return to the General pane after any open navigation drawer is closed |
| Mobile landing page | Ask before traversing to the previous browser page, when that history entry exists |

Ordinary page navigation and browser Forward keep the appropriate record identity; application access checks still run on restored pages. The application does not sign out or close the browser window on Back. A browser or standalone PWA may leave/close the browsing context itself when it has no traversable history or has not yet allowed script dialogs.

Meeting and minutes drafts are not autosaved by Back. Cancelling the warning preserves the current form in memory; confirmation discards unsaved edits. During a save, the tracked meeting and minutes forms cannot be dismissed by Back. Successful saves clear the warning. Failed saves leave the edits available. Standard unload warnings are enabled while a tracked draft is dirty; some mobile browsers suppress them on closing the app or tab.

## Acceptance checks

On Android Chrome and iOS Safari, sign in, tap into a section, open a record, and use the actual OS/browser Back control (and the iOS edge swipe). Repeat with two different minutes IDs, a tab change, a registered drawer, a new meeting and unsaved minutes. Verify Cancel leaves values untouched, Discard returns, and save does not prompt. Check the same path using browser Forward and reload a minutes detail to verify the route and record remain aligned. At the landing page use Back once and cancel the exit prompt, then confirm on a separate attempt. Repeat in standalone mode; browser-owned controls can behave differently there.
