# Parecut MCP Server (`@parecut/mcp`)

Zero-dependency local MCP server for [Parecut](https://parecut.com). Lets AI agents (Claude Desktop, Cursor, Antigravity, Windsurf) upload raw audio/video straight from your local disk, run Parecut's AI audio & transcription effects, read `ROUGH-CUT.md`, and download processed stems back to your local project folder.

## Setup

1. Create a personal API key in **https://parecut.com/settings** (`parecut_sk_...`).
2. Add this server to your MCP client config (e.g. `claude_desktop_config.json`, Cursor MCP settings, or Antigravity `mcp_config.json`):

```json
{
  "mcpServers": {
    "parecut": {
      "command": "node",
      "args": ["F:/parecut/parecut-mcp/index.mjs"],
      "env": {
        "PARECUT_API_KEY": "parecut_sk_YOUR_KEY_HERE",
        "PARECUT_BASE_URL": "https://parecut.com"
      }
    }
  }
}
```

## Available Tools

| Tool | What it does |
| :--- | :--- |
| `parecut_balance` | Check account info and available credit balance |
| `parecut_list_projects` | List recent projects and their artifacts |
| `parecut_upload_project` | Upload a local audio/video file directly to R2 and create a draft project (`0 cr`) |
| `parecut_apply_effect` | Run `noise_reduction`, `enhance`, `separate_music`, `separate_speakers`, or `transcribe` (`ar`/`en` + dialect) |
| `parecut_job_status` | Poll status & artifacts for a project or effect job |
| `parecut_get_rough_cut` | Fetch `ROUGH-CUT.md` directly into the agent's context |
| `parecut_download_artifact` | Download any processed audio/stem/markdown artifact to a local file or folder |
