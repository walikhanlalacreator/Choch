/**
 * Normalises a configured public backend URL.
 *
 * It trims whitespace and trailing slashes and accepts only an absolute
 * http(s) URL. A malformed value is ignored rather than trusted, so a typo
 * can never silently point the app at a non-URL.
 */
function normalizeBase(value: string | undefined): string {
  if (!value) return '';
  const trimmed = value.trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s]+$/i.test(trimmed)) return '';
  return trimmed;
}

/**
 * Resolves the address of the server that hosts the app.
 *
 * Precedence:
 *  1. `EXPO_PUBLIC_API_BASE` — the public production backend URL. Expo inlines
 *     this at build time, so it is the way a standalone APK reaches the
 *     backend. It is public by design (a URL, never a secret).
 *  2. On web the app and the API share an origin, so a relative path is
 *     enough.
 *  3. On native in development the bundle is served by the dev server, whose
 *     address is in the Expo config.
 *
 * Nothing is hardcoded to a host. Without a configured backend a release
 * build resolves to the empty string and the data layer falls back to the
 * provider hosts and the deterministic engine — it never pretends a remote
 * service answered.
 *
 * The Expo config is read through a guarded lazy require so that the data
 * layer stays usable in the plain Node test runner, where React Native is
 * not available.
 */
export function resolveServerBaseUrl(): string {
  const configured = normalizeBase(process.env.EXPO_PUBLIC_API_BASE);
  if (configured) return configured;

  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin;
  }

  let hostUri: string | undefined;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Constants = require('expo-constants').default as {
      expoConfig?: { hostUri?: string };
      expoGoConfig?: { debuggerHost?: string };
    };
    hostUri = Constants.expoConfig?.hostUri ?? Constants.expoGoConfig?.debuggerHost;
  } catch {
    return '';
  }

  if (!hostUri) return '';
  // hostUri looks like "192.168.1.10:4000" or "exp://192.168.1.10:4000".
  const withoutScheme = hostUri.replace(/^[a-zA-Z]+:\/\//, '');
  const [host, port] = withoutScheme.split(':');
  if (!host) return '';
  return port ? `http://${host}:${port}` : `http://${host}`;
}
