/** Facts about the browser that decide whether a passkey can be the owner signer. */
export interface EnvironmentReport {
  guess: string;
  origin: string;
  userAgent: string;
  brands: string | null;
  platform: string;
  standalone: boolean;
  secureContext: boolean;
  /** What a wallet's in-app browser injects. Varial mobile sets platform "mobile". */
  windowStellar: unknown;
  webauthn: {
    available: boolean;
    platformAuthenticator: boolean | string;
    conditionalMediation: boolean | string;
    clientCapabilities: unknown;
  };
  ed25519WebCrypto: boolean | string;
  indexedDb: boolean | string;
  touchPoints: number;
  viewport: string;
}

function describe(err: unknown): string {
  return err instanceof Error ? `${err.name}: ${err.message}` : String(err);
}

async function attempt<T>(probe: () => Promise<T>): Promise<T | string> {
  try {
    return await probe();
  } catch (err) {
    return `error: ${describe(err)}`;
  }
}

function guessEnvironment(ua: string, stellar: unknown): string {
  const injected = stellar as { platform?: string; provider?: string } | undefined;
  if (injected?.platform === "mobile") return "Varial in-app browser";
  if (/lobstr/i.test(ua)) return "LOBSTR in-app browser";

  const ios = /iPhone|iPad|iPod/.test(ua);
  const android = /Android/.test(ua);
  if (ios) {
    if (/CriOS/.test(ua)) return "Chrome on iOS";
    if (/FxiOS/.test(ua)) return "Firefox on iOS";
    // A WKWebView's default user agent has no "Safari/" and no "Version/" token.
    if (!/Safari\//.test(ua) || !/Version\//.test(ua)) return "iOS in-app browser (WebView)";
    return "Safari on iOS";
  }
  if (android) {
    if (/; wv\)/.test(ua)) return "Android in-app browser (WebView)";
    if (/SamsungBrowser/.test(ua)) return "Samsung Internet on Android";
    if (/Firefox\//.test(ua)) return "Firefox on Android";
    if (/Chrome\//.test(ua)) return "Chrome on Android";
    return "Android browser";
  }
  if (/Chrome\//.test(ua)) return "Desktop Chrome-family browser";
  if (/Safari\//.test(ua)) return "Desktop Safari";
  if (/Firefox\//.test(ua)) return "Desktop Firefox";
  return "Unknown browser";
}

export async function collectEnvironment(): Promise<EnvironmentReport> {
  const ua = navigator.userAgent;
  const stellar = (window as unknown as { stellar?: unknown }).stellar;
  const pkc = window.PublicKeyCredential as
    | (typeof PublicKeyCredential & { getClientCapabilities?: () => Promise<unknown> })
    | undefined;
  const uaData = (navigator as unknown as { userAgentData?: { brands?: { brand: string; version: string }[] } })
    .userAgentData;

  return {
    guess: guessEnvironment(ua, stellar),
    origin: window.location.origin,
    userAgent: ua,
    brands: uaData?.brands?.map((b) => `${b.brand} ${b.version}`).join(", ") ?? null,
    platform: navigator.platform,
    standalone: window.matchMedia("(display-mode: standalone)").matches,
    secureContext: window.isSecureContext,
    windowStellar: stellar ?? null,
    webauthn: {
      available: Boolean(pkc),
      platformAuthenticator: pkc
        ? await attempt(() => pkc.isUserVerifyingPlatformAuthenticatorAvailable())
        : false,
      conditionalMediation: pkc?.isConditionalMediationAvailable
        ? await attempt(() => pkc.isConditionalMediationAvailable())
        : false,
      clientCapabilities: pkc?.getClientCapabilities
        ? await attempt(() => pkc.getClientCapabilities!())
        : "not supported",
    },
    // The agent session key and the fallback owner key both need Ed25519 in WebCrypto.
    ed25519WebCrypto: await attempt(async () => {
      await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"]);
      return true;
    }),
    indexedDb: await attempt(
      () =>
        new Promise<boolean>((resolve, reject) => {
          const request = indexedDB.open("agent-wallet-probe");
          request.onsuccess = () => {
            request.result.close();
            resolve(true);
          };
          request.onerror = () => reject(request.error);
        }),
    ),
    touchPoints: navigator.maxTouchPoints,
    viewport: `${window.innerWidth}x${window.innerHeight}@${window.devicePixelRatio}`,
  };
}

export { describe as describeError };
