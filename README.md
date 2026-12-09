# Fathom

A daily answer-rarity trivia game. Each day has seven prompts. Every right answer counts, and the rarer it is, the deeper you dive.

| Tier | Points |
|---|---|
| Miss | 0 |
| Sardine | 10 |
| Sneaky | 15 |
| School | 30 |
| Rare find | 60 |
| Deep gem | 85 |
| One in a Fathom | 100 |

Modes: Daily dive, Unlimited, Pass the urchin (party), Archive, Themed packs, Profile, Friends.

## Run locally
    npm install
    npm start        # http://localhost:3000

## Editing the daily questions
Press the **PIN** button (top right), and type the code: the value of `ADMIN_PIN`. You can also go straight to `/#host`. Pick a day and write its seven questions, or press **Use built-in** to go back to the built-in ones.
The server checks the code before saving, so only someone with the code can change questions for everyone. Five wrong tries lock that visitor out for 5 minutes.
Set the code with the `ADMIN_PIN` environment variable in Render. It is checked on the server and appears nowhere in the code, so changing it needs no code change. If `ADMIN_PIN` isn't set, the editor is off.

## Answer checking
Answers on the built-in lists, and close misspellings of them, are recognized on their own. To accept *any* correct answer, give the server an AI key:
- **Free:** get a Google Gemini API key at https://aistudio.google.com/apikey and set `GEMINI_API_KEY`. The free tier has rate limits, and Google may use free-tier requests to improve its products. `GEMINI_MODEL` overrides the model; give one name, or several separated by commas to try in order.
- **Paid:** set `ANTHROPIC_API_KEY` to have Claude check answers. `CLAUDE_MODEL` overrides the model, which defaults to `claude-opus-5-5`. If both keys are set, Claude is used.

Checked answers are saved and reused. Without a key, answers that aren't recognized are turned down, and questions you write yourself need a key, because they have no built-in answer list.

## Friends
Everyone who plays on the same site is in the same crew. Each player's answers are saved on the server, so an answer gets rarer when fewer friends give it. Players set their display name in Options.

## Keeping data
Everything is saved to `data.json` in `DATA_DIR`, which defaults to the app folder.
On Render's free plan that folder resets on every redeploy or restart. To keep data:
- Use a paid instance with a persistent disk mounted at, say, `/var/data`, and set `DATA_DIR=/var/data`.
- Or, to keep only your questions, open `/api/backup` with the `x-admin-pin` header, copy its `questions` object into `questions.json` in the repo, and push. Days in that file are loaded at start-up.

## Deploy on Render
`render.yaml` sets up a free web service named `fathom`. Set `ADMIN_PIN` and, if you want any-answer checking, `ANTHROPIC_API_KEY`.
