import * as vscode from 'vscode';
import * as path from 'path';

let isDiffMode = false;
let disposables: vscode.Disposable[] = [];
let lastOpenedUri: vscode.Uri | undefined;

async function hasGitRepository(workspaceFolder: vscode.WorkspaceFolder): Promise<boolean> {
  try {
    const gitPath = path.join(workspaceFolder.uri.fsPath, '.git');
    const stat = await vscode.workspace.fs.stat(vscode.Uri.file(gitPath));
    return stat.type === vscode.FileType.Directory || stat.type === vscode.FileType.File;
  } catch {
    return false;
  }
}

async function isScmActive(): Promise<boolean> {
  const workspaceFolders = vscode.workspace.workspaceFolders;
  if (!workspaceFolders || workspaceFolders.length === 0) {
    return false;
  }

  for (const folder of workspaceFolders) {
    if (await hasGitRepository(folder)) {
      return true;
    }
  }
  return false;
}

export function activate(context: vscode.ExtensionContext) {
  const config = vscode.workspace.getConfiguration('reviewExt');
  if (!config.get<boolean>('enabled', true)) {
    return;
  }

  const toggleDiffCommand = vscode.commands.registerCommand('reviewExt.toggleDiffMode', () => {
    isDiffMode = !isDiffMode;
    vscode.window.showInformationMessage(
      `Inline diff mode ${isDiffMode ? 'enabled' : 'disabled'}`
    );
  });
  context.subscriptions.push(toggleDiffCommand);

  const onDidChangeActiveEditor = vscode.window.onDidChangeActiveTextEditor(async (editor) => {
    if (!editor) {
      return;
    }

    const document = editor.document;
    if (document.uri.scheme !== 'file') {
      return;
    }

    if (document.uri.toString() === lastOpenedUri?.toString()) {
      return;
    }

    const workspaceFolders = vscode.workspace.workspaceFolders;
    if (!workspaceFolders || workspaceFolders.length < 2) {
      return;
    }

    if (!(await isScmActive())) {
      return;
    }

    lastOpenedUri = document.uri;
    
    setTimeout(async () => {
      await handleFileOpen(document.uri);
    }, 100);
  });

  context.subscriptions.push(onDidChangeActiveEditor);

  disposables = context.subscriptions;
}

async function handleFileOpen(uri: vscode.Uri): Promise<void> {
  const workspaceFolders = vscode.workspace.workspaceFolders;
  if (!workspaceFolders || workspaceFolders.length < 2) {
    return;
  }

  const currentWorkspace = vscode.workspace.getWorkspaceFolder(uri);
  if (!currentWorkspace) {
    return;
  }

  const currentPath = uri.fsPath;
  const currentWorkspacePath = currentWorkspace.uri.fsPath;
  
  if (!currentPath.startsWith(currentWorkspacePath)) {
    return;
  }

  const relativePath = path.relative(currentWorkspacePath, currentPath);

  for (const folder of workspaceFolders) {
    if (folder === currentWorkspace) {
      continue;
    }

    const counterpartPath = path.join(folder.uri.fsPath, relativePath);
    const counterpartUri = vscode.Uri.file(counterpartPath);

    try {
      await vscode.workspace.fs.stat(counterpartUri);
      
      if (isDiffMode) {
        await openInlineDiff(uri, counterpartUri);
      } else {
        await openSideBySide(uri, counterpartUri);
      }
      break;
    } catch {
    }
  }
}

async function openSideBySide(originalUri: vscode.Uri, counterpartUri: vscode.Uri): Promise<void> {
  const config = vscode.workspace.getConfiguration('reviewExt');
  const leftRatio = config.get<number>('leftPaneRatio', 0.4);

  const originalDoc = await vscode.workspace.openTextDocument(originalUri);
  const counterpartDoc = await vscode.workspace.openTextDocument(counterpartUri);

  const activeEditor = vscode.window.activeTextEditor;
  const currentColumn = activeEditor?.viewColumn || vscode.ViewColumn.One;

  await vscode.window.showTextDocument(originalDoc, {
    viewColumn: currentColumn,
    preserveFocus: false
  });

  await vscode.window.showTextDocument(counterpartDoc, {
    viewColumn: vscode.ViewColumn.Beside,
    preserveFocus: false
  });

  setTimeout(async () => {
    const tabGroups = vscode.window.tabGroups.all;
    if (tabGroups.length >= 2) {
      const leftGroup = tabGroups[0];
      const rightGroup = tabGroups[1];
      
      if (leftGroup && rightGroup && leftGroup.viewColumn && rightGroup.viewColumn) {
        const leftWidth = Math.round(100 * leftRatio);
        const rightWidth = 100 - leftWidth;
        
        await vscode.commands.executeCommand('workbench.action.evenEditorWidths');
        
        for (let i = 0; i < 10; i++) {
          await new Promise(resolve => setTimeout(resolve, 50));
          const currentGroups = vscode.window.tabGroups.all;
          if (currentGroups.length >= 2) {
            break;
          }
        }
      }
    }
  }, 200);
}

async function openInlineDiff(originalUri: vscode.Uri, counterpartUri: vscode.Uri): Promise<void> {
  const originalDoc = await vscode.workspace.openTextDocument(originalUri);
  const counterpartDoc = await vscode.workspace.openTextDocument(counterpartUri);

  await vscode.commands.executeCommand(
    'vscode.diff',
    originalUri.toString(),
    counterpartUri.toString(),
    `${path.basename(originalUri.fsPath)} ↔ ${path.basename(counterpartUri.fsPath)}`
  );
}

export function deactivate() {
  disposables.forEach(d => d.dispose());
}
