import * as vscode from 'vscode';

/**
 * Result notifications, the counterpart of IntelliJ's VCS balloons: a toast in the corner of the window that also
 * stays in the notification center. `actions` are buttons; a click runs the function.
 */
type Actions = Record<string, () => unknown>;

function show(fn: (message: string, ...items: string[]) => Thenable<string | undefined>, message: string, actions: Actions): void {
  void fn(message, ...Object.keys(actions)).then(pick => { if (pick) void actions[pick]?.(); });
}

export function notifyInfo(message: string, actions: Actions = {}): void {
  show(vscode.window.showInformationMessage, message, actions);
}

export function notifyWarning(message: string, actions: Actions = {}): void {
  show(vscode.window.showWarningMessage, message, actions);
}

export function notifyError(message: string, actions: Actions = {}): void {
  show(vscode.window.showErrorMessage, message, actions);
}

export function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}
