// The web package ships no @types/node. `button-radius.test.ts` reads two stylesheets with this one
// call, because Vitest returns an empty string for a stylesheet imported with `?raw`.
declare module 'node:fs' {
  export function readFileSync(path: URL, encoding: 'utf8'): string;
}
