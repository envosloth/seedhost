// What the Windows and Linux packages leave out of resources/app. Kept in one place so both builds match.
export const PACKAGE_IGNORE = [
  /^\/\.git(?:\/|$)/,
  /^\/\.github(?:\/|$)/,
  /^\/\.test-data(?:\/|$)/,
  /^\/packaging(?:\/|$)/,
  /^\/release(?:\/|$)/,
  /^\/SeedHost-win32-x64(?:\/|$)/i,
  /^\/tests(?:\/|$)/,
  /^\/src(?:\/|$)/,
  /^\/tools(?:\/|$)/,
  /^\/dist\/(?:tests|tools)(?:\/|$)/,
  /^\/AGENTS\.md$/,
  // Developer material: the app never reads these at runtime (in-app help links to GitHub).
  /^\/docs(?:\/|$)/,
  /^\/tsconfig\.json$/,
  /^\/CONTRIBUTING\.md$/,
  /^\/CODE_OF_CONDUCT\.md$/,
  // Source maps of the compiled app.
  /^\/dist\/.*\.map$/,
];

/** Paths that must not appear in a package (relative to resources/app). */
export const PACKAGE_MUST_NOT_CONTAIN = [
  '.test-data', 'identity.json', 'state.json', 'node_modules/playwright', 'node_modules/electron',
  'docs', 'tsconfig.json', 'CONTRIBUTING.md', 'CODE_OF_CONDUCT.md', 'dist/apps/desktop/main.js.map',
];
