/** Seed Hosting app versions, as reported to the account directory ("0.8.2-alpha", "0.9.0-test.1", "1.2.3-alpha"). */
const VERSION = /^(\d{1,4})\.(\d{1,4})\.(\d{1,4})(?:-[0-9A-Za-z.]{1,20})?$/;

/** The first version every PC in a hosting group needs: it reports its version, joins across networks, and opens its
 *  tunnels to a group address kept online by another PC ("keep this group online", 0.9.0). */
export const GROUP_MIN_VERSION = '0.9.0';
/** The same minimum as people say it ("0.9.0"). */
export const GROUP_MIN_LABEL = '0.9.0';

export function validAppVersion(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 32 && VERSION.test(value);
}

/** Compares the release numbers only: a pre-release such as 0.9.0-test.1 counts as 0.9.0. */
export function compareAppVersions(a: string, b: string): number {
  const pa = VERSION.exec(a), pb = VERSION.exec(b);
  if (!pa || !pb) throw new Error('Invalid app version');
  for (let i = 1; i <= 3; i++) { const d = Number(pa[i]) - Number(pb[i]); if (d) return Math.sign(d); }
  return 0;
}

/** True when a known version is older than the group minimum. Null (an app that never reports) is older too. */
export function tooOldForGroups(version: string | null): boolean {
  return version === null || !validAppVersion(version) || compareAppVersions(version, GROUP_MIN_VERSION) < 0;
}
