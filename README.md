# Ballpark

A daily estimation game. Five numbers a day; score by how close you get.

## Run locally
    npm install
    npm start        # http://localhost:3000

## Editing questions (PIN)
Set the `ADMIN_PIN` environment variable. A PIN box sits at the top of the site; the right PIN opens an editor where you can:
- **Questions by date:** pick a date and write that day's questions. **Go back to bank questions** removes them again.
- **Question bank:** edit the pool that days without their own questions draw from.
- **Download backup:** save everything as one JSON file.

Five wrong PINs from one visitor lock that visitor out for 5 minutes. If `ADMIN_PIN` isn't set, the editor is off.

### Keeping edits
Edits are saved to `questions.json` and `daily.json` in `DATA_DIR`, which defaults to the app folder.
On Render's free plan that folder resets on every redeploy or restart, so edits made in the browser can disappear.
To keep them, do one of these:
- Use a paid instance with a persistent disk mounted at, say, `/var/data`, and set `DATA_DIR=/var/data`.
- Or, after editing, click **Download backup**, then copy the `bank` and `daily` parts into `questions.json` and `daily.json` in the repo and push.

## Choosing the day's questions
- By default each day's questions come from `questions.json`, the built-in bank.
- To set the questions for a specific day, add the date (YYYY-MM-DD, UTC) to `daily.json`:

      "2026-12-08": [
        { "q": "How tall is ...?", "a": 1234, "unit": "m" },
        ...
      ]

  `a` must be a positive number. Any number of questions works, but 5 is typical.
  Days with no entry in `daily.json` use the built-in bank.
- The server reads `daily.json` again on every request, so there's no need to restart it.
  On Render, commit and push the change; Render redeploys on its own.

## Deploy to Render
Push this folder to GitHub, then in Render choose **New → Blueprint** and pick the repo (it reads `render.yaml`).
