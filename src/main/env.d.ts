// Types for electron-vite's `?asset` imports, which give a file's path at run time.
/// <reference types="electron-vite/node" />

// Vite's `?raw` imports, which give a file's text.
declare module '*?raw' {
  const text: string;
  export default text;
}
