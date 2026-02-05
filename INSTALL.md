# Installing the Review Extension

## Option 1: Development Mode (Recommended for Testing)

1. Open this folder in VS Code/Cursor
2. Press `F5` or go to **Run > Start Debugging**
3. A new Extension Development Host window will open
4. The extension will be active in that window
5. Test it by opening a multi-root workspace with at least 2 folders

## Option 2: Package and Install Locally

### Step 1: Install dependencies and build
```bash
bun install
bun run compile
```

### Step 2: Package the extension
```bash
bun run package
```
This creates a `.vsix` file in the project root.

### Step 3: Install the extension
```bash
code --install-extension review-ext-0.0.1.vsix
```

Or use the convenience script:
```bash
bun run install-extension
```

## Option 3: Install from GitHub (After Publishing)

Once published to the VS Code Marketplace, you can install it via:
```bash
code --install-extension msviderok.review-ext
```

Or search for "Review Extension" in the VS Code Extensions marketplace.

## Usage

1. Open a multi-root workspace with at least 2 workspace folders (e.g., `packages/react` and `packages/solid`)
2. Ensure at least one workspace folder has a git repository
3. Open a file while reviewing GitHub changes
4. The extension will automatically find and open counterpart files in neighbor workspaces

## Configuration

Open VS Code settings and search for "Review Extension" to configure:
- `reviewExt.enabled`: Enable/disable the extension
- `reviewExt.leftPaneRatio`: Left pane width ratio (default: 0.4)
- `reviewExt.rightPaneRatio`: Right pane width ratio (default: 0.6)

## Toggle Diff Mode

Use Command Palette (`Cmd+Shift+P` / `Ctrl+Shift+P`) and search for:
**"Review Extension: Toggle Inline Diff Mode"**

This switches between side-by-side view and inline diff view.
