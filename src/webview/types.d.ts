declare module '*.svg' {
  const content: string;
  export default content;
}
declare module '*.css';
declare module 'monaco-editor/esm/vs/editor/edcore.main.js' {
  export * from 'monaco-editor';
}
declare module 'monaco-editor/esm/vs/basic-languages/monaco.contribution.js';
