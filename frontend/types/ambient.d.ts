/**
 * Ambient declarations for build-time assets and third-party boundaries that
 * live outside the TypeScript program proper.
 *
 * See types/README.md for the rule that decides where a type belongs.
 */

// HTML templates are pulled in as raw strings by raw-loader.
declare module "*.html" {
  const content: string;
  export default content;
}

// CSS is imported for its side effect; the default export is the raw text.
declare module "*.css" {
  const content: string;
  export default content;
}

// The vendored d3fc barrel is plain JavaScript copied from upstream. Its
// public surface is described structurally in vendor/d3fc/types.d.ts, which
// tsconfig.json maps the module specifier to via "paths" (TypeScript would
// otherwise infer types from the JavaScript source because allowJs is on).