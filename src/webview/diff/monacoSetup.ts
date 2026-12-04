import * as monaco from 'monaco-editor/esm/vs/editor/edcore.main.js';
import 'monaco-editor/esm/vs/basic-languages/monaco.contribution.js';
import type { EditorOptions } from '../../protocol.ts';
import { cssToHex, cssVar } from './colors.ts';

export { monaco };

export const THEME = 'jl-diff';

let workerConfigured = false;

/** Monaco's editor worker cannot be started from a vscode-resource URL directly; load it through a blob. */
export function configureWorker(workerUri: string): void {
  if (workerConfigured || !workerUri) return;
  workerConfigured = true;
  let blobUrl: Promise<string> | undefined;
  (self as any).MonacoEnvironment = {
    getWorker: async () => {
      blobUrl ??= fetch(workerUri).then(r => r.text()).then(src => URL.createObjectURL(new Blob([src], { type: 'application/javascript' })));
      return new Worker(await blobUrl);
    },
  };
}

// JSON has no Monarch grammar in monaco's basic-languages (its tokenizer lives in the language service).
monaco.languages.register({ id: 'json', extensions: ['.json', '.jsonc', '.code-workspace', '.tfstate', '.babelrc', '.eslintrc'], aliases: ['JSON'] });
monaco.languages.setMonarchTokensProvider('json', {
  tokenPostfix: '.json',
  tokenizer: {
    root: [
      [/"(?:[^"\\]|\\.)*"(?=\s*:)/, 'string.key'],
      [/"(?:[^"\\]|\\.)*"/, 'string.value'],
      [/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/, 'number'],
      [/\b(?:true|false|null)\b/, 'keyword'],
      [/\/\/.*$/, 'comment'],
      [/\/\*/, 'comment', '@comment'],
      [/[{}\[\],:]/, 'delimiter'],
    ],
    comment: [
      [/\*\//, 'comment', '@pop'],
      [/./, 'comment'],
    ],
  },
} as monaco.languages.IMonarchLanguage);

const EXTRA_EXTENSIONS: Record<string, string> = {
  '.tf': 'hcl', '.tfvars': 'hcl', '.hcl': 'hcl', '.tofu': 'hcl',
  '.groovy': 'java', '.gradle': 'java', '.jenkinsfile': 'java',
  '.mjs': 'javascript', '.cjs': 'javascript', '.jsx': 'javascript',
  '.tsx': 'typescript', '.mts': 'typescript', '.cts': 'typescript',
  '.yml': 'yaml', '.yaml': 'yaml',
  '.bash': 'shell', '.zsh': 'shell', '.env': 'shell',
  '.toml': 'ini', '.properties': 'ini', '.conf': 'ini', '.cfg': 'ini',
  '.tpl': 'yaml',
};
const EXTRA_FILENAMES: Record<string, string> = {
  'jenkinsfile': 'java',
  'dockerfile': 'dockerfile',
  'makefile': 'shell',
  '.gitignore': 'shell',
  '.dockerignore': 'shell',
};

export function languageFor(path: string): string {
  const name = path.substring(path.lastIndexOf('/') + 1).toLowerCase();
  if (EXTRA_FILENAMES[name]) return EXTRA_FILENAMES[name];
  if (name.startsWith('dockerfile')) return 'dockerfile';
  if (name.startsWith('jenkinsfile')) return 'java';
  const dot = name.lastIndexOf('.');
  const ext = dot >= 0 ? name.substring(dot) : '';
  if (EXTRA_EXTENSIONS[ext]) return EXTRA_EXTENSIONS[ext];
  for (const lang of monaco.languages.getLanguages()) {
    if (lang.filenames?.some(f => f.toLowerCase() === name)) return lang.id;
    if (ext && lang.extensions?.some(e => e.toLowerCase() === ext)) return lang.id;
  }
  return 'plaintext';
}

export function isDarkTheme(): boolean {
  const c = document.body.classList;
  return c.contains('vscode-dark') || (c.contains('vscode-high-contrast') && !c.contains('vscode-high-contrast-light'));
}

export function editorBackground(): string {
  return cssToHex(cssVar('--vscode-editor-background') || (isDarkTheme() ? '#1e1f22' : '#ffffff'), isDarkTheme() ? '#1e1f22' : '#ffffff');
}

/** Monaco theme that follows the VS Code theme's editor colors (syntax colors come from vs / vs-dark). */
export function defineTheme(): void {
  const dark = isDarkTheme();
  const bg = editorBackground();
  const pick = (name: string, fallback: string) => {
    const v = cssVar(name);
    return v ? cssToHex(v, bg) : fallback;
  };
  monaco.editor.defineTheme(THEME, {
    base: dark ? 'vs-dark' : 'vs',
    inherit: true,
    rules: [],
    colors: {
      'editor.background': bg,
      'editor.foreground': pick('--vscode-editor-foreground', dark ? '#bcbec4' : '#000000'),
      'editorCursor.foreground': pick('--vscode-editorCursor-foreground', dark ? '#ced0d6' : '#000000'),
      'editor.selectionBackground': pick('--vscode-editor-selectionBackground', dark ? '#214283' : '#a6d2ff'),
      'editor.inactiveSelectionBackground': pick('--vscode-editor-inactiveSelectionBackground', dark ? '#2f3b54' : '#d4e4fa'),
      'editorWhitespace.foreground': pick('--vscode-editorWhitespace-foreground', dark ? '#4b5059' : '#aeb3c2'),
      'scrollbarSlider.background': pick('--vscode-scrollbarSlider-background', dark ? '#4e5157' : '#c9ccd6'),
    },
  });
  monaco.editor.setTheme(THEME);
}

export function baseEditorOptions(o: EditorOptions): monaco.editor.IStandaloneEditorConstructionOptions {
  return {
    theme: THEME,
    automaticLayout: true,
    fontFamily: o.fontFamily,
    fontSize: o.fontSize,
    lineHeight: o.lineHeight,
    fontLigatures: o.fontLigatures,
    lineNumbers: 'off',
    glyphMargin: false,
    folding: false,
    lineDecorationsWidth: 6,
    lineNumbersMinChars: 0,
    minimap: { enabled: false },
    scrollBeyondLastLine: false,
    renderLineHighlight: 'none',
    overviewRulerBorder: false,
    hideCursorInOverviewRuler: true,
    wordWrap: 'off',
    renderWhitespace: 'none',
    stickyScroll: { enabled: false },
    guides: { indentation: false },
    occurrencesHighlight: 'off',
    selectionHighlight: false,
    links: false,
    quickSuggestions: false,
    suggestOnTriggerCharacters: false,
    parameterHints: { enabled: false },
    hover: { enabled: false },
    lightbulb: { enabled: monaco.editor.ShowLightbulbIconMode.Off },
    codeLens: false,
    matchBrackets: 'never',
    renderValidationDecorations: 'off',
    unicodeHighlight: { ambiguousCharacters: false, invisibleCharacters: false, nonBasicASCII: false },
    smoothScrolling: false,
    fixedOverflowWidgets: true,
    padding: { top: 0, bottom: 0 },
    scrollbar: { useShadows: false, verticalScrollbarSize: 12, horizontalScrollbarSize: 10, alwaysConsumeMouseWheel: false },
  };
}
