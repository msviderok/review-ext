# Review Extension

A VS Code/Cursor extension that automatically opens counterpart files from neighbor workspaces when reviewing GitHub changes.

## Features

- Automatically detects when you open a file while the Source Control (Git) view is active
- Finds counterpart files in neighbor workspaces (e.g., `packages/react/src/...` → `packages/solid/src/...`)
- Opens counterpart files side-by-side with configurable pane ratios (default: 40% left, 60% right)
- Toggle inline diff mode to view changes in a single file with red/green indicators

## Usage

1. Open a multi-root workspace with at least two workspace folders (e.g., `packages/react` and `packages/solid`)
2. Ensure the Source Control view is active (Git provider detected)
3. Open a file from the GitHub changes review sidebar or any file while SCM is active
4. The extension will automatically find and open the counterpart file in the neighbor workspace
5. Use the command `Review Extension: Toggle Inline Diff Mode` (via Command Palette) to switch between side-by-side and inline diff views

## How It Works

- The extension monitors when files are opened while the Git SCM provider is active
- When a file is opened, it calculates the relative path within its workspace folder
- It then searches other workspace folders for a file at the same relative path
- If found, it opens the counterpart file either:
  - **Side-by-side mode**: Opens both files in split panes (default)
  - **Inline diff mode**: Opens a unified diff view showing changes with red/green indicators

## Configuration

- `reviewExt.enabled`: Enable/disable the extension (default: true)
- `reviewExt.leftPaneRatio`: Left pane width ratio (default: 0.4)
- `reviewExt.rightPaneRatio`: Right pane width ratio (default: 0.6)

Note: VS Code doesn't provide a direct API for exact pane ratios, so the extension attempts to approximate the configured ratios.

## Development

```bash
bun install
bun run compile
bun run watch
```

Press F5 to run the extension in a new Extension Development Host window.

## Requirements

- VS Code 1.74.0 or higher
- Multi-root workspace with at least 2 workspace folders
- Git SCM provider active
