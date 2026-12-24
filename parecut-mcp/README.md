# Parecut MCP Server (`parecut-mcp`)

Zero-dependency local MCP server for [Parecut](https://parecut.com). Lets AI agents (Claude Desktop, Cursor, Antigravity, OpenCode, Windsurf) upload raw audio/video straight from your local disk, run Parecut's AI audio restoration (**Sidon 48 kHz + De-Reverb + condenser voicing**), standalone **DeepFilterNet3** noise reduction, stem separation, and bilingual Arabic/English transcription, edit transcripts & speaker roles, read `ROUGH-CUT.md`, and download processed stems back to your local project folder.

## Setup

1. Create a personal API key in **https://parecut.com/settings** (`parecut_sk_...`).
2. Add this server to your MCP client config (e.g. `claude_desktop_config.json`, Cursor MCP settings, or Antigravity `mcp_config.json`):

```json
{
  "mcpServers": {
    "parecut": {
      "command": "npx",
      "args": ["-y", "parecut-mcp"],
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
| `parecut_balance` | Check account info, defaults, and available credit balance |
| `parecut_list_projects` | List recent projects and their artifacts |
| `parecut_upload_project` | Upload a local audio/video file directly to R2 and create a draft project (`0 cr`) |
| `parecut_apply_effect` | Run `noise_reduction` (DeepFilterNet3), `enhance` (standalone Sidon 48 kHz + De-Reverb + condenser voicing), `separate_music`, `separate_speakers`, or `transcribe` (`ar`/`en` + 6 Arabic dialects + DeepSeek editing) |
| `parecut_job_status` | Poll status, warnings, speaker roles, and artifacts for a project or effect job |
| `parecut_get_rough_cut` | Fetch the latest `ROUGH-CUT.md` directly into the agent's context |
| `parecut_edit_transcript` | Persist caption/transcript edits and regenerate `ROUGH-CUT.md` & cut outputs |
| `parecut_update_speaker_roles` | Assign `presenter` / `cohost` / `feeder` speaker roles and regenerate cuts |
| `parecut_download_artifact` | Download any processed audio/stem/markdown artifact (defaults to latest matching run) to a local file or folder |
| `parecut_delete_artifact` | Delete a generated track/artifact from a project |
