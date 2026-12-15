/** In-app issue reports open a prefilled GitHub issue form. No tokens or network calls live in the app. */
export const ISSUE_TYPES = ['bug', 'crash', 'setup', 'hosting', 'mods', 'address', 'idea', 'other'] as const;
export type IssueType = (typeof ISSUE_TYPES)[number];

export const ISSUE_TYPE_LABELS: Record<IssueType, string> = {
  bug: 'Bug',
  crash: "Crash or won't start",
  setup: 'Setup or install',
  hosting: 'Hosting & friends',
  mods: 'Mods & performance',
  address: 'Public address & Bedrock',
  idea: 'Idea or improvement',
  other: 'Something else',
};

export interface IssueReportInput {
  types: IssueType[];
  title: string;
  description: string;
  steps: string;
  expected: string;
  server: string;
  extra: string;
}

export interface IssueReportEnvironment {
  version: string;
  platform: string;
  arch: string;
}

const MAX_URL_LENGTH = 6000;

/** Readable OS label for the report's Operating system field. */
export function issueReportOs(platform: string, arch: string): string {
  if (platform === 'win32') return arch === 'x64' ? 'Windows x64' : `Windows ${arch}`;
  if (platform === 'linux') return arch === 'x64' ? 'Linux x64' : `Linux ${arch}`;
  return `${platform} ${arch}`;
}

/**
 * Build the public GitHub "new issue" URL. Query parameters fill the custom fields in
 * .github/ISSUE_TEMPLATE/app_report.yml by their ids; the person reviews it and presses Create issue.
 */
export function buildIssueReportUrl(input: IssueReportInput, env: IssueReportEnvironment): string {
  const url = new URL('https://github.com/seedhost/seedhost/issues/new');
  const params = url.searchParams;
  params.set('template', 'app_report.yml');
  params.set('title', `[Report]: ${input.title.replace(/\s+/g, ' ').trim()}`);
  params.set('types', input.types.map((type) => ISSUE_TYPE_LABELS[type]).join(', '));
  params.set('version', env.version);
  params.set('os', issueReportOs(env.platform, env.arch));
  params.set('description', input.description);
  for (const [id, value] of [
    ['steps', input.steps],
    ['expected', input.expected],
    ['server', input.server],
    ['extra', input.extra],
  ] as const) {
    if (value.trim()) params.set(id, value);
  }
  if (params.toString().length > MAX_URL_LENGTH) {
    throw new Error('This report is too long to open on GitHub. Shorten it and try again.');
  }
  return url.toString();
}
