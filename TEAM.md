# Teams: a template that runs its own bots

Since schema 4 a template can bring a **team**: bots that run on a schedule and a dashboard that Mux Bot draws natively. The split is fixed:

- **The project** (the template's web app, running as its live preview) decides everything that changes: which bots there are, what each one is asked and with what data, the order they run in, how often, and what the dashboard shows. It also runs its own rules (a trading desk's simulated trades, for example).
- **darkmux** owns each bot's role: its prompt, its model and what it may do. The roles ship in the project, under `.darkmux/roles`, and darkmux reads them for that project's runs only.
- **Mux Bot** runs one fixed loop, draws the dashboard, animates the team and asks you to approve changes. It holds no business logic for any template.

A playbook turns this on with one header key, `team: /api/team`, the path of the team description on the project's own server.

## Roles

Each bot is a darkmux role in the project: `.darkmux/roles/<id>.json` and `<id>.md`, in darkmux's role format. Every team role extends `advisor`, darkmux's role with no tools that answers only from its message, and takes its permissions, tools and model binding from it. A project role that sets a permission key is refused by darkmux, and Mux Bot refuses a team whose role extends any other role, before its first run, as the validator does. So a project can change what a bot is told, never what it may do. This needs a darkmux that has the `advisor` role and project roles.

The `.json` holds only `schema_version` (optional, `"1.0"`), `id` (the file's name), `description` and `extends`; the `.md` is the prompt. darkmux reads the role from the work copy's latest commit and records its commit and file hashes with each run. It runs a role only if that version was approved: as the project started, or saved through darkmux when you approved its Change card (below). A version a run changed is refused until then. A role shows as `<project>/<id>` in darkmux's viewer and logs.

## The loop

While the project is started, Mux Bot keeps its preview running and, at each scheduled time:

1. `POST /api/tick`. The project fetches what it needs and runs its rules, catching up on any hours it missed.
2. Walks the steps that are due, one at a time, each after the due steps its `after` names have ended (done, skipped, failed or stopped). For each step: `GET /api/brief/<step>`, then a darkmux run with `project_role` set to the step's bot, the project's `workspace` and that `message` (the role's model comes from the base role's binding), then `POST /api/answer/<step>` with what came back. A run that hasn't ended after 10 minutes is stopped and answered as `stopped`.
3. If the team names a `dashboard`, gets it and redraws it.

A step that fails or is slow never blocks the project's rules, and the next tick goes on. Days are UTC days: a `day` step is due at the first tick of each. Mux Bot fetches and posts, not the bot, so a bot never needs network access. Every answer is sent back to the project as text; the project decides what, if anything, it does with it.

## The endpoints

The paths are fixed, except the team's (the playbook's `team`) and the dashboard's. Every response is JSON with `"schema": 1`, errors too: `{ "schema": 1, "error": "<a plain sentence>" }` with `400` (a bad request), `403` (see below), `404` (an unknown step or change), `409` (the project isn't started yet, or a change is already waiting), `413` (too large), `415` (not JSON) or `500`. Mux Bot refuses a response with no schema, a newer one, an unknown key or a missing required key, naming the key, and never guesses. Every text is shown as plain text, never as HTML, and no response is larger than 1 MB: a dashboard that would be larger sends fewer points. Times are ISO 8601 in UTC, like `2027-01-01T04:00:00Z`.

Mux Bot sends every body as `Content-Type: application/json`, and with no `Origin` header. The project refuses a `POST` that isn't JSON (`415`) and a request whose `Origin` is not the project's own page (`403`), so another web page open in a browser can't drive it. Anyone who can reach the preview's port can still call it, so a team must not hold anything that matters outside the project: the trading desk's trades are simulated.

### `GET /api/team`

```json
{
  "schema": 1,
  "bots": [
    { "role": "market-analyst", "name": "Market Analyst", "does": "Reads the prices and the news after each check." },
    { "role": "risk-watch", "name": "Risk Watch", "does": "Says whether the desk is taking too much risk." },
    { "role": "reviewer", "name": "Reviewer", "does": "Looks back over the day's trades." }
  ],
  "steps": [
    { "id": "market", "bot": "market-analyst" },
    { "id": "risk", "bot": "risk-watch", "after": ["market"] },
    { "id": "review", "bot": "reviewer", "every": "day" }
  ],
  "schedule": { "every": "hour" },
  "dashboard": "/api/dashboard"
}
```

| Key | Required | What it is |
|---|---|---|
| `bots[].role` | yes | A role id in `.darkmux/roles` (lowercase letters, digits, `-` and `_`). |
| `bots[].name` | yes | What Mux Bot calls the bot. |
| `bots[].does` | yes | One sentence, shown in the team view. |
| `steps[].id` | yes | Unique, same characters as a role id. The path segment of its brief and answer. |
| `steps[].bot` | yes | One of `bots[].role`. |
| `steps[].after` | no | Step ids that run first when they're due in the same tick. A cycle, or an unknown id, is refused. |
| `steps[].every` | no | `hour` (each tick, the default) or `day` (the first tick of each day). |
| `schedule.every` | yes | `hour`. The only value for now. |
| `dashboard` | no | The path of the dashboard. |

### `POST /api/tick`

Body: `{ "schema": 1, "at": "2027-01-01T04:00:00Z" }`. Answer: `{ "schema": 1, "through": "2027-01-01T04:00:00Z" }`, the last hour the project has now run. The project's own rules run here, with no model involved.

### `GET /api/brief/<step>`

Answer: `{ "schema": 1, "message": "…" }`, the whole message for this run (the task and the data, at most 64 KB in UTF-8), or `{ "schema": 1, "skip": "Nothing new since the last check." }` to skip the step this tick.

### `POST /api/answer/<step>`

Body:

```json
{ "schema": 1, "at": "2027-01-01T04:00:12Z", "status": "done", "answer": "…", "model": "Qwen4 35B · Genie" }
```

`status` is `done`, `failed` or `stopped`; `answer` is there only when it's `done`, and `model` (what it ran on, as Mux Bot shows it) is optional. Answer: `{ "schema": 1 }`.

### `GET /api/dashboard`

```json
{
  "schema": 1,
  "title": "Trading desk",
  "sample": true,
  "notice": "Simulated trades only. No real money is used.",
  "figures": [
    { "id": "value", "label": "Account value", "value": 100266.84, "unit": "usd", "change": 0.0027 },
    { "id": "fall", "label": "Largest fall", "value": -0.031, "unit": "percent" }
  ],
  "charts": [
    {
      "id": "account",
      "title": "Account value",
      "unit": "usd",
      "series": [
        { "id": "value", "label": "Account", "kind": "line", "points": [[1767225600, 100000], [1767229200, 100120.5]] },
        { "id": "btc", "label": "BTC", "kind": "candles", "points": [[1767225600, 94000, 94410, 93880, 94200]] }
      ],
      "markers": [{ "t": 1767229200, "series": "btc", "kind": "buy", "label": "Bought BTC" }],
      "lines": [{ "value": 95000, "label": "Loss limit" }]
    }
  ],
  "tables": [
    {
      "id": "trades",
      "title": "Trades",
      "columns": [
        { "id": "time", "label": "When", "kind": "time" },
        { "id": "coin", "label": "Coin", "kind": "text" },
        { "id": "result", "label": "Gain or loss", "kind": "usd" }
      ],
      "rows": [{ "time": "2027-01-01T03:00:00Z", "coin": "BTC", "result": -12.4 }]
    }
  ],
  "feed": [{ "at": "2027-01-01T04:00:12Z", "bot": "risk-watch", "text": "Risk is within the limits." }]
}
```

| Key | Required | What it is |
|---|---|---|
| `title` | yes | Shown above the dashboard. |
| `sample` | yes | `true` while the figures come from made-up prices; every figure is then tagged "Sample data". |
| `notice` | no | A line that stays on screen, such as a risk notice. It's shown as well as, never instead of, any notice Mux Bot itself shows for that kind of project. |
| `figures[]` | no | `id`, `label`, `value`, `unit`, and optionally `change` (a fraction). |
| `charts[]` | no | `id`, `title`, `unit`, `series[]`, optionally `markers[]` and `lines[]`. Drawn natively. |
| `series[]` | yes | `id`, `label`, `kind` and `points`. `kind` is `line`, with `[t, value]` points, or `candles`, with `[t, open, high, low, close]`. `t` is seconds since 1970, in order. At most 10,000 points a series. |
| `markers[]` | no | `t`, `series` (a series id), `kind` (`buy`, `sell` or `note`) and `label`. |
| `lines[]` | no | A level across the chart: `value` and `label`. |
| `tables[]` | no | `id`, `title`, `columns[]` (`id`, `label`, `kind`) and `rows[]` keyed by column id. |
| `feed[]` | no | `at`, `bot` (a role id from the team) and `text`, newest first. At most 200. |
| `figures[].unit`, `charts[].unit` | | `usd`, `percent` (a fraction), `number` or `count`. |
| `columns[].kind` | | Those four, or `text` or `time`. |

### Changes you approve

Settings and strategy edits made on the project's own pages are **pending** until you approve them in Mux Bot, and so are prompt edits.

- `GET /api/pending` answers `{ "schema": 1, "change": null }` or the one change waiting: `{ "id", "title", "summary", "settings"?, "files"? }`. `id` uses a role id's characters, at most 64. `settings` is `{ "before": {…}, "after": {…} }`, shown side by side. `files` is a list of `{ "path", "text" }`, and each `path` must be exactly `.darkmux/roles/<role>.md` for a role in `bots[]`: Mux Bot refuses the whole change for any other path, and the card shows each prompt's whole new text. While a change waits, a new one is refused with `409`.
- `POST /api/replay` with `{ "schema": 1, "change": "<id>" }` answers how the current and the new settings would have done on the same past prices: `{ "schema": 1, "from", "to", "current": { "change", "largest_fall", "trades" }, "proposed": { … } }`, all required: `from` and `to` are times, `change` is the account's change and `largest_fall` its largest fall (fractions, a fall negative), and `trades` a count. Mux Bot puts both on the Change card.
- On Approve, Mux Bot saves any `files` into the work copy through darkmux (`POST /client/workspaces/<name>/file`: a commit, with Undo, which also approves that version of a role), then calls `POST /api/pending/<id>/apply`. On Cancel, `POST /api/pending/<id>/discard`. Both answer `{ "schema": 1 }`.

A change to the project's code (a Coder run) is committed like any run, with Undo. Its pages may show it at once; its server takes it up when the preview starts again. A run that changes a role's files gets that role refused by darkmux until you approve that version.

## Running data

What the project keeps while it runs (its trade record, its settings) is data, not code, so it never shows up as a pending change: keep it in a `data/` folder that `.gitignore` lists. A later version will point the project at a folder darkmux keeps for it, so it survives a new work copy.
