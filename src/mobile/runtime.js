// UI capability marker only. Authorization and download checks stay on the server.
// SiteClient appends a product token built from the APK's current versionName.
export const isAndroidClient = (ua) =>
  typeof ua === 'string' && /(?:^|\s)QingheHR-Android\/\d+(?:[._+-][A-Za-z0-9]+)*(?=\s|$)/.test(ua)
export const androidApp = isAndroidClient(globalThis.navigator?.userAgent)
export const browserOnly = (page) => page === 'desktop' || page === 'install'
