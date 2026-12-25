# serenedge

The CLI and MCP server for the [SerenEdge](https://github.com/SerenEdge/serenedge-platform) delivery platform. It's how your coding agent claims, works and submits tasks: `serenedge` signs your machine in once via a device-flow login, then `serenedge install <agent>` wires an MCP server and a command pack into Claude Code, Codex, Cursor, Gemini CLI, Antigravity, Windsurf, opencode or VS Code Copilot so your agent can talk to your SerenEdge projects directly.

There's no platform AI. Every generative step (drafting a task, planning a revision, writing a knowledge-base proposal, summarising risk) happens inside your own coding agent, under your own subscription. This tool is a thin, open client: every command is a plain HTTP call to your SerenEdge instance's API, authenticated with a token scoped to your account. It holds no server-side logic and no direct database access.

## Install (build from source)

There's no published package yet - build it from this repository. The steps are the same shape on every OS; only how you get Node and pnpm differs.

Two things first, on every OS:

- Node.js 22 or newer
- pnpm 9, enabled through Corepack, which ships with Node

### Windows (PowerShell)

```powershell
# 1. Install Node.js 22+: https://nodejs.org, or:
winget install OpenJS.NodeJS.LTS

# 2. Enable pnpm
corepack enable
corepack prepare pnpm@9.15.9 --activate

# 3. Get the code and build
git clone https://github.com/SerenEdge/serenedge-platform-cli-tool.git
cd serenedge-platform-cli-tool
pnpm install
pnpm build

# 4. Make `serenedge` available everywhere
pnpm link --global
```

If PowerShell says "serenedge is not recognized" afterward, run `pnpm setup` once (it adds pnpm's global bin folder to your PATH) and open a new terminal.

### macOS (Terminal)

```bash
# 1. Install Node.js 22+
brew install node@22
echo 'export PATH="/opt/homebrew/opt/node@22/bin:$PATH"' >> ~/.zshrc && source ~/.zshrc
# (Intel Macs: /usr/local/opt/node@22/bin instead of /opt/homebrew/...)

# 2. Enable pnpm
corepack enable
corepack prepare pnpm@9.15.9 --activate

# 3. Get the code and build
git clone https://github.com/SerenEdge/serenedge-platform-cli-tool.git
cd serenedge-platform-cli-tool
pnpm install
pnpm build

# 4. Make `serenedge` available everywhere
pnpm link --global
```

No Homebrew? Use nvm instead: install it from [nvm-sh/nvm](https://github.com/nvm-sh/nvm) (its README has the current one-line installer), then `nvm install 22 && nvm use 22` before step 2. If "command not found" after linking, run `pnpm setup`, then `source ~/.zshrc` or open a new terminal.

### Linux (bash/zsh)

```bash
# 1. Install Node.js 22+ - nvm is the most reliable across distros:
#    https://github.com/nvm-sh/nvm (README has the current one-line installer)
#    then, in a new shell:
nvm install 22

# 2. Enable pnpm
corepack enable
corepack prepare pnpm@9.15.9 --activate

# 3. Get the code and build
git clone https://github.com/SerenEdge/serenedge-platform-cli-tool.git
cd serenedge-platform-cli-tool
pnpm install
pnpm build

# 4. Make `serenedge` available everywhere
pnpm link --global
```

Your distro's own package manager (`apt`, `dnf`, ...) often ships an older Node than 22 - nvm avoids that. If "command not found" after linking, run `pnpm setup`, then `source ~/.bashrc` (or your shell's rc file) or open a new terminal.

Verify it worked:

```
serenedge --version
```

Rebuilding after a `git pull` is just `pnpm install` then `pnpm build` again - the global link stays put.

## Usage

Sign in once, then install the command pack for your agent:

```
serenedge login --url https://your-serenedge-instance.example
serenedge install claude-code
```

For Codex, run `serenedge install codex` instead: it merges an MCP server block into `~/.codex/config.toml` and prints an `AGENTS.md` snippet describing the claim, work and submit loop to add to your repo.

Other agents (`cursor`, `gemini`, `antigravity`, `windsurf`, `opencode`, `copilot` for VS Code) get the `serenedge` MCP server added to their own config file (`~/.cursor/mcp.json`, `~/.gemini/settings.json`, `~/.gemini/config/mcp_config.json`, `~/.codeium/windsurf/mcp_config.json`, `~/.config/opencode/opencode.json`, VS Code's user `mcp.json`). Other settings are left alone, and a file with comments is not rewritten: the entry is printed for you to paste. Restart the agent afterwards. Their workflow instructions come from the repo's `AGENTS.md`, `GEMINI.md` and `.github/copilot-instructions.md`, which a Project Head writes with `serenedge repo init`. The slash commands are Claude Code only.

For Claude Code, `install claude-code` copies the plugin locally, registers it as a marketplace, and installs it from there (or prints the two commands if Claude Code isn't on your `PATH`). It registers the `serenedge` MCP server and this command pack:

| Command                | What it does                                                          |
| ---------------------- | --------------------------------------------------------------------- |
| `/serenedge:plan`      | Draft or change the task plan as a draft a person approves (Project Head). |
| `/serenedge:run`       | Build the open iteration's tasks with the builder and reviewer agents until nothing is workable. |
| `/serenedge:kb`        | Remember or forget a project rule, add to, update or ask the project knowledge base, or ask linked projects. |
| `/serenedge:project`   | Show or switch the project this repo is mapped to.                    |
| `/serenedge:setup`     | Set up SerenEdge on this machine and map this repo to a project.      |

Project rules are the owner's standing instructions for a project. Tell your agent "remember that ..." to save one. The plugin loads them at the start of every session, and `serenedge rules` prints them.

When the project owner turns on Auto Mode (Settings, People on the web), the platform approves and merges each task the reviewer agent passes, once every check passes. `/serenedge:run` then waits for those merges and goes on with the tasks they make ready. Needs CLI 1.6.0.

The plugin also ships two subagents, `builder` and `reviewer`, that `/serenedge:run` drives. The v1 commands (`next`, `done`, `rework`, `context`, `ask`, `revise`, `update`, `risk`, `linked`, `release`, `auto`, `graph`, `review`) are gone in 1.4.0. The Codex pack stays on the v1 flow.

Other commands:

| Command                                          | What it does                                                    |
| ------------------------------------------------- | ------------------------------------------------------------------ |
| `serenedge whoami`                               | Show the signed-in user.                                        |
| `serenedge logout`                               | Remove the stored token.                                        |
| `serenedge mcp`                                  | Start the MCP server over stdio (your agent runs this for you). |
| `serenedge env check --project <slug> --env <n>` | Report which required environment variables are missing.        |
| `serenedge update <id> [--set <file>]`           | Fetch a draft client update to rewrite, or post the rewrite back. |
| `serenedge ci [--quick] [--dry-run]`             | Run the repo's local CI (`.serenedge/ci.json`) and upload the report. |
| `serenedge status [--offline] [--json]`          | Sign-in state, mapped project, and this CLI's version against the server minimum. |
| `serenedge self-update`                          | In a git clone of this repo: `git pull --ff-only`, `pnpm install`, `pnpm build`. Then rerun `serenedge install <agent>` and restart the agent session. |

MCP tools in 1.4.0 follow the v2 flow (plan drafts, runs, the knowledge base); `delete_task` and `report_ci_escape` are no longer agent tools.

### Version gate

Every CLI and MCP call sends its version in the `X-Serenedge-Cli-Version` header. A server whose minimum is newer answers `426` with a message to run `serenedge self-update` and restart the agent session; the CLI records that minimum so `serenedge status` and the session-start hook warn before the next refusal. 1.4.0 is the first version a current server accepts.

Every call is authenticated with your device token and checked by the same permission engine as the web app: you only ever see tasks your roles can work. Signed-in devices show up under Settings, Connected devices, on the web app, where you can revoke one at any time.

## Repository layout

```
src/
  index.ts     CLI entry point (login, whoami, install, mcp, env, update)
  config.ts    Reads/writes the local token at ~/.config/serenedge/config.json
  mcp/
    index.ts   The MCP server: wraps the platform's /api/agent/* HTTP API as MCP tools
plugins/
  claude-code/ Command pack + plugin manifest for Claude Code
  codex/       MCP config block + AGENTS.md snippet for Codex
```

This is a standalone mirror of the CLI shipped from [SerenEdge/serenedge-platform](https://github.com/SerenEdge/serenedge-platform) (`packages/cli` and `packages/mcp-server`), split out so it can be built and distributed on its own without the rest of the platform's private source.
