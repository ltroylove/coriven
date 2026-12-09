# coriven — the command

`@personal-assistant/cli` installs `coriven`, a command that reaches Coriven's agent routes from any
terminal. Claude Code is its main user: a `SessionStart` hook reads the day's summary, and a
session creates tasks and reminders, tells facts and recalls memories without the browser UI.

It speaks the fixed agent contract (`Docs/open-work.md`, "Decisions in force"):

- `POST /api/agent/tools/:name` → `{ content, is_error }`
- `POST /api/agent/tell` `{ text }` → `{ entities, facts, failed }`
- `GET /api/agent/context` → text, or JSON with `?format=json`

## Install

Node 22 or later. From the repository root:

```sh
npm install
npm run build --workspace=packages/cli
npm install -g ./packages/cli
```

The build bundles everything, the shared tool registry included, into one file,
`packages/cli/dist/coriven.js`. It runs with plain `node` from any folder, outside the monorepo.

## The token: `coriven token set`

```sh
coriven token set --url http://127.0.0.1:3202
```

- It reads the token from **stdin**, never from an argument, so the token stays out of shell
  history. Paste it and press Enter, or pipe it in. It refuses anything that doesn't start with
  `cvn_`, and never prints the token back.
- `--url <base>` stores the base URL beside it. Without one, the base URL already stored is kept;
  with none stored, it is `http://localhost:3201`.
- The file is user-level, outside every repository:
  - Windows: `%APPDATA%\coriven\config.json`;
  - elsewhere: `$XDG_CONFIG_HOME/coriven/config.json`, or `~/.config/coriven/config.json`.
- That file also holds the app's own settings and keys. `token set` changes only `token` and `url`
  and keeps every other key. It is written with mode `0600` where the OS supports that.
- `CORIVEN_TOKEN` and `CORIVEN_URL` override the file, for tests and one-off use.

## Commands

Run `coriven --help` for the list.

| Command | What it does |
|---|---|
| `coriven context` | Prints the session-start summary, as the server returns it. |
| `coriven context --hook` | The same, for the `SessionStart` hook. On any failure (no token, unreachable, a non-200 status, no answer within 5 s) it prints nothing to stdout, writes one line to stderr and exits 0, so a session always starts. |
| `coriven today` | Today's tasks and reminders, one per line. |
| `coriven task add "<title>" [--due <time>] [--priority low\|medium\|high\|urgent] [--description <text>]` | Creates a task (`create_task`) and prints it. |
| `coriven remind "<title>" --at <time> [--repeat none\|daily\|weekdays\|weekly\|monthly\|yearly]` | Creates a task with one reminder (`create_task`); `--repeat` defaults to `none`. |
| `coriven tell "<text>"` | Tells Coriven something to remember, and prints what was saved: entities, facts, and what failed. With no argument it reads the text from stdin. |
| `coriven recall "<query>" [--limit n]` | Searches what Coriven remembers (`recall_memories`). |
| `coriven token set [--url <base>]` | Stores the token, as above. |
| `coriven mcp` | Runs Coriven's MCP server over stdio, for Claude Code. See below. |

**Times.** `--due` and `--at` take ISO 8601. A time with no offset, such as `2026-12-05T15:00`, is
read as this machine's local time and sent with its offset (`2026-12-05T15:00:00-06:00`), so the
server never guesses the zone. A time with an offset or `Z` is sent unchanged. Anything else is
refused before a request is sent.

**Errors.** Each prints one line to stderr and exits 1:

- a tool error, or a blocked action, prints the tool's message;
- a 401 says the token is missing, wrong or revoked, and to run `coriven token set`;
- a 404 from the tools route names the unknown tool;
- a network error or a timeout says so, with the base URL.

No message ever holds the token.

## The MCP server: `coriven mcp`

`coriven mcp` runs an MCP server over stdio, built on `@modelcontextprotocol/sdk` and bundled
into `dist/coriven.js`. Claude Code starts it from its MCP configuration; it runs until its
stdin closes.

**Its tools:**

- every tool named in the shared registry's `ALL_TOOL_NAMES` (`@personal-assistant/types`), with
  the registry's own name, description and input schema. A tool added to the registry is listed
  on the next build. A call is sent as `POST /api/agent/tools/<name>` with the arguments as the
  body, and the route's `content` comes back as text, marked as an error when `is_error` is true;
- `coriven_tell` `{ text }`: tells Coriven facts about the user's life, people and plans
  (`POST /api/agent/tell`), and lists what was saved;
- `coriven_context`: the same summary the session started with (`GET /api/agent/context`), to
  fetch again when it may be stale.

It uses the same token and base URL as the other commands, read on every call. A 401, an
unreachable server, a timeout or any other status becomes an MCP error result, with the same
messages as above, and the server goes on answering. Stdout carries only MCP messages; anything
else goes to stderr, and nothing holds the token.

A sample Claude Code MCP entry, with `coriven` installed globally:

```json
{
  "mcpServers": {
    "coriven": {
      "command": "coriven",
      "args": ["mcp"]
    }
  }
}
```

Without the global install, run the bundle with node:
`"command": "node", "args": ["<path>/packages/cli/dist/coriven.js", "mcp"]`.

## Development

```sh
npm run typecheck --workspace=packages/cli
npm run test --workspace=packages/cli
npx vitest run packages/cli/src/__tests__/commands.test.ts
```

The tests run the CLI in-process against a stand-in `node:http` server on port 0
(`src/__tests__/stand-in.ts`), with a config folder under the OS temp folder. The MCP tests use
the SDK's in-memory client, and one runs the bundled bin as a child process over real stdio. They
never reach Coriven, and never read or write `%APPDATA%\coriven\`.
