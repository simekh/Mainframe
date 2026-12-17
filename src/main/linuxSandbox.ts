/**
 * Whether the installed AppImage starts without Chromium's sandbox. Ubuntu 24.04 and later block the
 * unprivileged user namespaces the sandbox needs, and an AppImage can't ship the AppArmor profile the .deb
 * installs, so Electron would abort with "No usable sandbox". `restriction` is the content of
 * /proc/sys/kernel/apparmor_restrict_unprivileged_userns, or null when it can't be read.
 */
export function sandboxOff(o: {
  platform: NodeJS.Platform;
  packaged: boolean;
  appImage: string | undefined;
  restriction: string | null;
}): boolean {
  return o.platform === 'linux' && o.packaged && !!o.appImage && o.restriction?.trim() === '1';
}
