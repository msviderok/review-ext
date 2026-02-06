import * as path from "path";
import * as vscode from "vscode";

let isDiffMode = false;
let isExtensionEnabled = false;
let disposables: vscode.Disposable[] = [];
let lastOpenedUri: vscode.Uri | undefined;
let outputChannel: vscode.OutputChannel | undefined;
let isOpeningCounterpart = false;
let cachedWorkspaceRoot: string | null = null;
let cachedWorkspacePackages: WorkspacePackage[] | null = null;
let statusBarItem: vscode.StatusBarItem | undefined;
let previousColorCustomizations: Record<string, unknown> | null | undefined;
let previousWindowTitle: string | undefined;
let extensionContext: vscode.ExtensionContext | undefined;
let activePairUris: Set<string> = new Set();
let knownOpenTabUris: Set<string> = new Set();

const ACCENT = "#175676";
const TEXT = "#ffffff";

const reviewColorCustomizations = {
  "statusBar.background": ACCENT,
  "statusBar.noFolderBackground": ACCENT,
  "statusBar.foreground": TEXT,
  "statusBarItem.foreground": TEXT,
  "statusBarItem.hoverForeground": TEXT,
  "statusBar.border": ACCENT,
  "sideBar.border": ACCENT,
  "window.activeBorder": ACCENT,
  "window.inactiveBorder": ACCENT,
  "titleBar.activeBackground": ACCENT,
  "titleBar.activeForeground": TEXT,
  "titleBar.inactiveBackground": ACCENT,
  "titleBar.inactiveForeground": TEXT,
  "titleBar.border": ACCENT,
};

const reviewModeWindowTitle =
  "IN REVIEW MODE ${activeEditorShort}${separator}${rootName}${separator}${profileName}";

const previousColorCustomizationsKey = "reviewExt.previousColorCustomizations";
const previousWindowTitleKey = "reviewExt.previousWindowTitle";
const modeEnabledKey = "reviewExt.modeEnabled";

interface WorkspacePackage {
  path: string;
  name?: string;
}

interface GitExtension {
  getAPI(version: number): GitApi | undefined;
}

interface GitApi {
  repositories: GitRepository[];
  toGitUri(uri: vscode.Uri, ref: string): vscode.Uri;
  getRepository(uri: vscode.Uri): GitRepository | null;
}

interface GitRepository {
  rootUri: vscode.Uri;
  state: GitRepositoryState;
}

interface GitRepositoryState {
  workingTreeChanges: GitResourceState[];
  indexChanges: GitResourceState[];
  mergeChanges: GitResourceState[];
}

interface GitResourceState {
  uri: vscode.Uri;
  originalUri: vscode.Uri;
}

function log(message: string) {
  const timestamp = new Date().toISOString();
  const logMessage = `[${timestamp}] ${message}`;

  if (outputChannel) {
    outputChannel.appendLine(logMessage);
  } else {
    console.log(`[Reflectwin] ${logMessage}`);
  }
}

function updateStatusBar() {
  if (!statusBarItem) {
    return;
  }
  if (isExtensionEnabled) {
    statusBarItem.text = "$(eye) Reflectwin: On";
    statusBarItem.tooltip = "Click to disable Reflectwin";
    statusBarItem.command = "reviewExt.disable";
    statusBarItem.show();
  } else {
    statusBarItem.tooltip = "Activate Reflectwin";
    statusBarItem.hide();
  }
}

async function setModeEnabled(value: boolean) {
  if (!extensionContext) return;
  if (isExtensionEnabled === value) return;
  isExtensionEnabled = value;
  await extensionContext.globalState.update(modeEnabledKey, isExtensionEnabled);
  updateStatusBar();
  if (isExtensionEnabled) {
    await enableCustomStyles();
    vscode.window.showInformationMessage("Reflectwin enabled");
    log("Reflectwin enabled");
  } else {
    isDiffMode = false;
    activePairUris.clear();
    await disableCustomStyles();
    vscode.window.showInformationMessage("Reflectwin disabled");
    log("Reflectwin disabled");
  }
  await updateCommands();
}

async function updateCommands() {
  if (!extensionContext) return;
  await vscode.commands.executeCommand("setContext", "reviewExt.modeEnabled", isExtensionEnabled);
}

async function enableCustomStyles() {
  const config = vscode.workspace.getConfiguration("workbench");
  const current = config.get<Record<string, unknown>>("colorCustomizations") ?? {};

  const areStylesAlreadyApplied = Object.keys(reviewColorCustomizations).every(
    (key) =>
      current[key] === reviewColorCustomizations[key as keyof typeof reviewColorCustomizations]
  );

  if (!areStylesAlreadyApplied) {
    const snapshot: Record<string, unknown> = {};
    for (const key of Object.keys(reviewColorCustomizations)) {
      if (
        key in current &&
        current[key] !== reviewColorCustomizations[key as keyof typeof reviewColorCustomizations]
      ) {
        snapshot[key] = current[key];
      }
    }
    previousColorCustomizations = snapshot;
    await extensionContext?.globalState.update(previousColorCustomizationsKey, snapshot);
  } else {
    previousColorCustomizations =
      extensionContext?.globalState.get<Record<string, unknown>>(previousColorCustomizationsKey) ??
      {};
  }

  await config.update(
    "colorCustomizations",
    {
      ...current,
      ...reviewColorCustomizations,
    },
    vscode.ConfigurationTarget.Global
  );

  const windowConfig = vscode.workspace.getConfiguration("window");
  const currentTitle = windowConfig.get<string>("title");
  if (currentTitle !== reviewModeWindowTitle) {
    previousWindowTitle = currentTitle;
    await extensionContext?.globalState.update(previousWindowTitleKey, currentTitle);
    await windowConfig.update("title", reviewModeWindowTitle, vscode.ConfigurationTarget.Global);
  } else {
    previousWindowTitle = extensionContext?.globalState.get<string>(previousWindowTitleKey);
  }
}
async function disableCustomStyles() {
  const config = vscode.workspace.getConfiguration("workbench");
  const current = config.get<Record<string, unknown>>("colorCustomizations") ?? {};

  const snapshot =
    previousColorCustomizations ??
    extensionContext?.globalState.get<Record<string, unknown>>(previousColorCustomizationsKey) ??
    {};

  const next = { ...current };

  for (const key of Object.keys(reviewColorCustomizations)) {
    if (key in snapshot && snapshot[key] !== undefined) {
      next[key] = snapshot[key];
    } else {
      delete next[key];
    }
  }

  await config.update("colorCustomizations", next, vscode.ConfigurationTarget.Global);

  previousColorCustomizations = undefined;
  await extensionContext?.globalState.update(previousColorCustomizationsKey, undefined);

  const savedTitle =
    previousWindowTitle ?? extensionContext?.globalState.get<string>(previousWindowTitleKey);
  if (savedTitle !== undefined) {
    await vscode.workspace
      .getConfiguration("window")
      .update("title", savedTitle, vscode.ConfigurationTarget.Global);
    previousWindowTitle = undefined;
    await extensionContext?.globalState.update(previousWindowTitleKey, undefined);
  }
}

async function findWorkspaceRoot(startPath: string): Promise<string | null> {
  if (cachedWorkspaceRoot) {
    return cachedWorkspaceRoot;
  }

  const workspaceFolders = vscode.workspace.workspaceFolders;
  const searchPaths: string[] = [];

  if (workspaceFolders && workspaceFolders.length > 0) {
    for (const folder of workspaceFolders) {
      searchPaths.push(folder.uri.fsPath);
    }
  }
  searchPaths.push(startPath);

  for (const searchPath of searchPaths) {
    let currentPath = searchPath;
    while (currentPath !== path.dirname(currentPath)) {
      const pnpmWorkspacePath = path.join(currentPath, "pnpm-workspace.yaml");
      const packageJsonPath = path.join(currentPath, "package.json");

      try {
        const pnpmExists = await vscode.workspace.fs.stat(vscode.Uri.file(pnpmWorkspacePath));
        if (pnpmExists) {
          cachedWorkspaceRoot = currentPath;
          return currentPath;
        }
      } catch {}

      try {
        const packageJsonExists = await vscode.workspace.fs.stat(vscode.Uri.file(packageJsonPath));
        if (packageJsonExists) {
          const packageJsonContent = await vscode.workspace.fs.readFile(
            vscode.Uri.file(packageJsonPath)
          );
          const packageJson = JSON.parse(packageJsonContent.toString());
          if (
            packageJson.workspaces &&
            Array.isArray(packageJson.workspaces) &&
            packageJson.workspaces.length > 0
          ) {
            cachedWorkspaceRoot = currentPath;
            return currentPath;
          }
        }
      } catch {}

      currentPath = path.dirname(currentPath);
    }
  }
  return null;
}

async function getPnpmWorkspacePackages(workspaceRoot: string): Promise<WorkspacePackage[]> {
  const workspaceFile = path.join(workspaceRoot, "pnpm-workspace.yaml");
  try {
    const content = await vscode.workspace.fs.readFile(vscode.Uri.file(workspaceFile));
    const text = content.toString();
    const packages: string[] = [];

    for (const line of text.split("\n")) {
      const trimmed = line.trim();
      if (
        trimmed.startsWith("-") ||
        (!trimmed.startsWith("#") && trimmed.length > 0 && !trimmed.startsWith("packages:"))
      ) {
        const pattern = trimmed.replace(/^-\s*/, "").trim();
        if (pattern) {
          packages.push(pattern);
        }
      }
    }

    return resolveWorkspacePatterns(workspaceRoot, packages);
  } catch (error) {
    log(`Error reading pnpm-workspace.yaml: ${error}`);
    return [];
  }
}

async function getBunWorkspacePackages(workspaceRoot: string): Promise<WorkspacePackage[]> {
  const packageJsonPath = path.join(workspaceRoot, "package.json");
  try {
    const content = await vscode.workspace.fs.readFile(vscode.Uri.file(packageJsonPath));
    const packageJson = JSON.parse(content.toString());

    if (packageJson.workspaces && Array.isArray(packageJson.workspaces)) {
      return resolveWorkspacePatterns(workspaceRoot, packageJson.workspaces);
    }
    return [];
  } catch (error) {
    log(`Error reading package.json workspaces: ${error}`);
    return [];
  }
}

async function resolveWorkspacePatterns(
  workspaceRoot: string,
  patterns: string[]
): Promise<WorkspacePackage[]> {
  const packages: WorkspacePackage[] = [];

  for (const pattern of patterns) {
    const normalizedPattern = pattern.replace(/\/\*$/, "");
    const fullPatternPath = path.join(workspaceRoot, normalizedPattern);

    try {
      const stat = await vscode.workspace.fs.stat(vscode.Uri.file(fullPatternPath));
      if (stat.type === vscode.FileType.Directory) {
        const entries = await vscode.workspace.fs.readDirectory(vscode.Uri.file(fullPatternPath));

        for (const [name, type] of entries) {
          if (type === vscode.FileType.Directory) {
            const packagePath = path.join(fullPatternPath, name);
            const packageJsonPath = path.join(packagePath, "package.json");

            try {
              await vscode.workspace.fs.stat(vscode.Uri.file(packageJsonPath));
              let packageName: string | undefined;
              try {
                const packageJsonContent = await vscode.workspace.fs.readFile(
                  vscode.Uri.file(packageJsonPath)
                );
                const packageJson = JSON.parse(packageJsonContent.toString());
                packageName = packageJson.name;
              } catch {}

              packages.push({ path: packagePath, name: packageName });
            } catch {}
          }
        }
      }
    } catch (error) {
      log(`Error resolving pattern ${pattern}: ${error}`);
    }
  }

  return packages;
}

async function getWorkspacePackages(filePath: string): Promise<WorkspacePackage[]> {
  if (cachedWorkspacePackages) {
    return cachedWorkspacePackages;
  }

  const workspaceRoot = await findWorkspaceRoot(filePath);
  if (!workspaceRoot) {
    return [];
  }

  const pnpmWorkspaceFile = path.join(workspaceRoot, "pnpm-workspace.yaml");
  try {
    await vscode.workspace.fs.stat(vscode.Uri.file(pnpmWorkspaceFile));
    cachedWorkspacePackages = await getPnpmWorkspacePackages(workspaceRoot);
    return cachedWorkspacePackages;
  } catch {
    cachedWorkspacePackages = await getBunWorkspacePackages(workspaceRoot);
    return cachedWorkspacePackages;
  }
}

async function hasGitRepository(dirPath: string): Promise<boolean> {
  try {
    const gitPath = path.join(dirPath, ".git");
    const stat = await vscode.workspace.fs.stat(vscode.Uri.file(gitPath));
    return stat.type === vscode.FileType.Directory || stat.type === vscode.FileType.File;
  } catch {
    return false;
  }
}

async function isScmActive(filePath: string): Promise<boolean> {
  const workspaceRoot = await findWorkspaceRoot(filePath);
  if (!workspaceRoot) {
    return false;
  }
  return await hasGitRepository(workspaceRoot);
}

export async function activate(context: vscode.ExtensionContext) {
  try {
    extensionContext = context;
    outputChannel = vscode.window.createOutputChannel("Reflectwin");
    context.subscriptions.push(outputChannel);

    log("Extension activating...");
    outputChannel.show(false);

    statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
    context.subscriptions.push(statusBarItem);

    const savedModeEnabled = context.globalState.get<boolean>(modeEnabledKey, false);
    isExtensionEnabled = savedModeEnabled;

    await vscode.commands.executeCommand("setContext", "reviewExt.modeEnabled", isExtensionEnabled);

    if (isExtensionEnabled) {
      await enableCustomStyles();
    } else {
      await disableCustomStyles();
    }

    updateStatusBar();
    await updateCommands();

    context.subscriptions.push(
      vscode.commands.registerCommand("reviewExt.enable", () => setModeEnabled(true))
    );
    context.subscriptions.push(
      vscode.commands.registerCommand("reviewExt.disable", () => setModeEnabled(false))
    );

    const onDidChangeActiveEditor = vscode.window.onDidChangeActiveTextEditor(async (editor) => {
      try {
        if (!isExtensionEnabled) {
          return;
        }
        if (isOpeningCounterpart) {
          return;
        }

        if (!editor) {
          lastOpenedUri = undefined;
          return;
        }

        const document = editor.document;
        if (document.uri.scheme !== "file") {
          return;
        }

        if (document.uri.toString() === lastOpenedUri?.toString()) {
          return;
        }

        // Skip if this file is part of the active pair (user clicking between panes)
        if (activePairUris.has(document.uri.toString())) {
          log("Skipping: File is part of the active pair, user switching between panes");
          return;
        }

        // Skip if this file was already open before this event fired —
        // the user is just clicking on an existing editor, not opening a new file from sidebar.
        // knownOpenTabUris is a snapshot taken BEFORE tab changes.
        if (knownOpenTabUris.has(document.uri.toString())) {
          log("Skipping: File was already open in a tab, not a new sidebar open");
          return;
        }

        const hasUnsavedDocuments = vscode.workspace.textDocuments.some(
          (doc) => doc.isDirty && doc.uri.toString() !== document.uri.toString()
        );
        if (hasUnsavedDocuments) {
          vscode.window.showWarningMessage("Save your changes before opening another file.", {
            modal: true,
          });
          log("Skipping: Unsaved documents detected");
          return;
        }

        const gitChange = await getGitChange(document.uri);
        if (!gitChange) {
          return;
        }

        const filePath = document.uri.fsPath;
        const workspacePackages = await getWorkspacePackages(filePath);
        if (workspacePackages.length < 2) {
          log(`Skipping: Only ${workspacePackages.length} workspace package(s) found`);
          return;
        }

        const scmActive = await isScmActive(filePath);
        if (!scmActive) {
          log("Skipping: No git repository detected");
          return;
        }

        log(`File opened: ${filePath}`);
        lastOpenedUri = document.uri;

        setTimeout(async () => {
          try {
            await handleFileOpen(document.uri, gitChange, editor.viewColumn);
          } finally {
            knownOpenTabUris = snapshotOpenTabUris();
          }
        }, 100);
      } catch (error) {
        log(`Error in onDidChangeActiveEditor: ${error}`);
      }
    });

    context.subscriptions.push(onDidChangeActiveEditor);

    // Keep a snapshot of open tab URIs so we can tell whether an editor
    // change is a NEW file open (from sidebar) vs clicking an existing tab.
    // We update it on tab changes (debounced to avoid racing with the editor
    // change handler), and after handleFileOpen finishes.
    knownOpenTabUris = snapshotOpenTabUris();
    let tabSnapshotTimer: ReturnType<typeof setTimeout> | undefined;
    context.subscriptions.push(
      vscode.window.tabGroups.onDidChangeTabs(() => {
        if (!isOpeningCounterpart) {
          clearTimeout(tabSnapshotTimer);
          tabSnapshotTimer = setTimeout(() => {
            knownOpenTabUris = snapshotOpenTabUris();
          }, 300);
        }
      })
    );

    disposables = context.subscriptions;
  } catch (error) {
    const errorMessage = `Error activating extension: ${error}`;
    console.error(errorMessage);
    if (outputChannel) {
      outputChannel.appendLine(errorMessage);
      outputChannel.show(false);
    }
    vscode.window.showErrorMessage(`Reflectwin failed to activate: ${error}`);
  }
}

async function handleFileOpen(
  uri: vscode.Uri,
  change?: GitResourceState,
  activeViewColumn?: vscode.ViewColumn
): Promise<void> {
  try {
    isOpeningCounterpart = true;
    activePairUris.clear();
    activePairUris.add(uri.toString());
    const currentPath = uri.fsPath;
    const workspacePackages = await getWorkspacePackages(currentPath);

    if (workspacePackages.length < 2) {
      log(`handleFileOpen: Not enough workspace packages (found ${workspacePackages.length})`);
      return;
    }

    let currentPackage: WorkspacePackage | null = null;
    for (const pkg of workspacePackages) {
      if (currentPath.startsWith(pkg.path)) {
        currentPackage = pkg;
        break;
      }
    }

    if (!currentPackage) {
      log("handleFileOpen: Could not determine current workspace package");
      return;
    }

    const relativePath = path.relative(currentPackage.path, currentPath);
    log(
      `Looking for counterpart files. Current package: ${
        currentPackage.name || currentPackage.path
      }, Relative path: ${relativePath}`
    );

    const isDeleted = await isDeletedChange(change);
    let counterpartFound = false;
    let counterpartUri: vscode.Uri | null = null;
    for (const pkg of workspacePackages) {
      if (pkg.path === currentPackage.path) {
        continue;
      }

      const counterpartPath = path.join(pkg.path, relativePath);
      const candidateUri = vscode.Uri.file(counterpartPath);

      if (isDeleted) {
        try {
          await vscode.workspace.fs.delete(candidateUri);
          log(`Deleted counterpart in ${pkg.name || pkg.path}: ${counterpartPath}`);
          counterpartFound = true;
        } catch (error) {
          log(`Counterpart not found to delete at ${counterpartPath}: ${error}`);
        }
        continue;
      }

      try {
        await vscode.workspace.fs.stat(candidateUri);
        log(`Found counterpart in ${pkg.name || pkg.path}: ${counterpartPath}`);
        counterpartUri = candidateUri;
        counterpartFound = true;
        break;
      } catch (error) {
        log(`Counterpart not found at ${counterpartPath}: ${error}`);
      }
    }

    if (isDeleted) {
      if (!isDiffMode) {
        await closeRightPane();
        log("Deleted counterpart. Right pane closed.");
      }
      return;
    }

    if (!counterpartFound) {
      const targetPackage = workspacePackages.find((pkg) => pkg.path !== currentPackage!.path);
      if (targetPackage) {
        const counterpartPath = path.join(targetPackage.path, relativePath);
        const counterpartDir = path.dirname(counterpartPath);
        try {
          const content = await vscode.workspace.fs.readFile(uri);
          await vscode.workspace.fs.createDirectory(vscode.Uri.file(counterpartDir));
          await vscode.workspace.fs.writeFile(vscode.Uri.file(counterpartPath), content);
          counterpartUri = vscode.Uri.file(counterpartPath);
          counterpartFound = true;
          log(`Created counterpart at ${counterpartPath}`);
        } catch (error) {
          log(`Failed to create counterpart at ${counterpartPath}: ${error}`);
        }
      }
    }

    if (!counterpartFound) {
      await openInLeftPane(uri);
      if (!isDiffMode) {
        await closeRightPane();
        log("No counterpart found. Right pane closed.");
      }
      return;
    }

    if (counterpartUri) {
      activePairUris.add(counterpartUri.toString());
    }

    await openWorktreeDiff(uri, change);

    if (isDiffMode && counterpartUri) {
      await openInlineDiff(uri, counterpartUri);
    } else if (counterpartUri) {
      if (
        activeViewColumn &&
        isUriOpenInColumn(uri, activeViewColumn) &&
        isUriOpenInColumn(
          counterpartUri,
          activeViewColumn === vscode.ViewColumn.Two ? vscode.ViewColumn.One : vscode.ViewColumn.Two
        )
      ) {
        log("Counterpart already open in opposite pane");
        return;
      }
      await openSideBySide(uri, counterpartUri, activeViewColumn);
    }
  } catch (error) {
    log(`Error in handleFileOpen: ${error}`);
  } finally {
    isOpeningCounterpart = false;
  }
}

async function openSideBySide(
  originalUri: vscode.Uri,
  counterpartUri: vscode.Uri,
  activeViewColumn?: vscode.ViewColumn
): Promise<void> {
  try {
    const targetColumn =
      activeViewColumn === vscode.ViewColumn.Two ? vscode.ViewColumn.One : vscode.ViewColumn.Two;
    log(`Opening counterpart in pane ${targetColumn === vscode.ViewColumn.One ? "left" : "right"}`);

    const counterpartDoc = await vscode.workspace.openTextDocument(counterpartUri);
    await vscode.window.showTextDocument(counterpartDoc, {
      viewColumn: targetColumn,
      preserveFocus: true,
    });

    await closeOtherTabsInGroup(targetColumn, counterpartUri);
    log("Files opened side by side");

    setTimeout(async () => {
      const currentTabGroups = vscode.window.tabGroups.all;
      if (currentTabGroups.length >= 2) {
        await vscode.commands.executeCommand("workbench.action.evenEditorWidths");
      }
    }, 200);
  } catch (error) {
    log(`Error in openSideBySide: ${error}`);
  }
}

async function openInlineDiff(originalUri: vscode.Uri, counterpartUri: vscode.Uri): Promise<void> {
  try {
    log("Opening inline diff view");
    const originalDoc = await vscode.workspace.openTextDocument(originalUri);
    const counterpartDoc = await vscode.workspace.openTextDocument(counterpartUri);

    await vscode.commands.executeCommand(
      "vscode.diff",
      originalUri.toString(),
      counterpartUri.toString(),
      `${path.basename(originalUri.fsPath)} ↔ ${path.basename(counterpartUri.fsPath)}`
    );
    log("Inline diff opened");
  } catch (error) {
    log(`Error in openInlineDiff: ${error}`);
  }
}

async function openWorktreeDiff(uri: vscode.Uri, change?: GitResourceState): Promise<void> {
  const gitChange = change ?? (await getGitChange(uri));
  if (!gitChange) {
    await openInLeftPane(uri);
    return;
  }

  let originalUri = gitChange.originalUri;
  if (originalUri.toString() === uri.toString()) {
    const gitApi = await getGitApi();
    if (gitApi) {
      try {
        originalUri = gitApi.toGitUri(uri, "HEAD");
      } catch (error) {
        log(`Failed to resolve git original URI: ${error}`);
      }
    }
  }

  if (originalUri.toString() === uri.toString()) {
    await openInLeftPane(uri);
    return;
  }

  try {
    await vscode.workspace.openTextDocument(originalUri);
  } catch (error) {
    log(`Original file missing for diff, opening file: ${error}`);
    await openInLeftPane(uri);
    return;
  }

  log("Opening worktree diff in left pane");
  await vscode.commands.executeCommand(
    "vscode.diff",
    originalUri,
    uri,
    `${path.basename(uri.fsPath)} (Working Tree)`,
    {
      viewColumn: vscode.ViewColumn.One,
      preserveFocus: false,
    }
  );
  await closeOtherTabsInGroup(vscode.ViewColumn.One, undefined, {
    original: originalUri,
    modified: uri,
  });
}

async function openInLeftPane(uri: vscode.Uri): Promise<void> {
  const doc = await vscode.workspace.openTextDocument(uri);
  await vscode.window.showTextDocument(doc, {
    viewColumn: vscode.ViewColumn.One,
    preserveFocus: false,
  });
  await closeOtherTabsInGroup(vscode.ViewColumn.One, uri);
}

function isUriOpenInColumn(uri: vscode.Uri, viewColumn: vscode.ViewColumn): boolean {
  const group = vscode.window.tabGroups.all.find((tabGroup) => tabGroup.viewColumn === viewColumn);
  if (!group) {
    return false;
  }
  const uriString = uri.toString();
  return group.tabs.some(
    (tab) => tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === uriString
  );
}

function snapshotOpenTabUris(): Set<string> {
  const uris = new Set<string>();
  for (const group of vscode.window.tabGroups.all) {
    for (const tab of group.tabs) {
      if (tab.input instanceof vscode.TabInputText) {
        uris.add(tab.input.uri.toString());
      }
      if (tab.input instanceof vscode.TabInputTextDiff) {
        uris.add(tab.input.original.toString());
        uris.add(tab.input.modified.toString());
      }
    }
  }
  return uris;
}

async function closeOtherTabsInGroup(
  viewColumn: vscode.ViewColumn,
  keepUri?: vscode.Uri,
  keepDiff?: { original: vscode.Uri; modified: vscode.Uri }
): Promise<void> {
  const group = vscode.window.tabGroups.all.find((tabGroup) => tabGroup.viewColumn === viewColumn);
  if (!group) {
    return;
  }

  const tabsToClose = group.tabs.filter((tab) => {
    if (keepDiff && tab.input instanceof vscode.TabInputTextDiff) {
      return (
        tab.input.original.toString() !== keepDiff.original.toString() ||
        tab.input.modified.toString() !== keepDiff.modified.toString()
      );
    }

    if (keepUri && tab.input instanceof vscode.TabInputText) {
      return tab.input.uri.toString() !== keepUri.toString();
    }

    return true;
  });

  if (tabsToClose.length > 0) {
    await vscode.window.tabGroups.close(tabsToClose, true);
  }
}

async function closeRightPane(): Promise<void> {
  const rightGroup = vscode.window.tabGroups.all.find(
    (tabGroup) => tabGroup.viewColumn === vscode.ViewColumn.Two
  );

  if (!rightGroup || rightGroup.tabs.length === 0) {
    return;
  }

  await vscode.window.tabGroups.close(rightGroup.tabs, true);
}

async function isUriInGitReview(uri: vscode.Uri): Promise<boolean> {
  const gitChange = await getGitChange(uri);
  return Boolean(gitChange);
}

async function getGitChange(uri: vscode.Uri): Promise<GitResourceState | null> {
  const gitApi = await getGitApi();
  if (!gitApi || gitApi.repositories.length === 0) {
    return null;
  }

  for (const repository of gitApi.repositories) {
    const changes = [
      ...repository.state.workingTreeChanges,
      ...repository.state.indexChanges,
      ...repository.state.mergeChanges,
    ];
    const change = changes.find((item) => item.uri.fsPath === uri.fsPath);
    if (change) {
      return change;
    }
  }

  return null;
}

async function getGitApi(): Promise<GitApi | null> {
  const gitExtension = vscode.extensions.getExtension<GitExtension>("vscode.git");
  if (!gitExtension) {
    return null;
  }

  if (!gitExtension.isActive) {
    await gitExtension.activate();
  }

  return gitExtension.exports?.getAPI(1) ?? null;
}

async function isDeletedChange(change?: GitResourceState): Promise<boolean> {
  if (!change) {
    return false;
  }
  if (change.uri.scheme !== "file") {
    return false;
  }
  try {
    await vscode.workspace.fs.stat(change.uri);
    return false;
  } catch {
    return true;
  }
}

export function deactivate() {
  if (isExtensionEnabled) {
    isExtensionEnabled = false;
    void disableCustomStyles();
  }
  disposables.forEach((d) => d.dispose());
}
