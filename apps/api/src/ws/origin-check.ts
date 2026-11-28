export interface WsUpgradeHeaders {
  readonly origin: string | undefined;
  readonly hasSessionCookie: boolean;
}

export interface WsOriginPolicy {
  readonly appOrigin: string;
  /** WS_ALLOW_MISSING_ORIGIN: lets non-browser guest tools connect without Origin. Never with a session cookie. */
  readonly allowMissingOrigin: boolean;
}

/**
 * Cross-site WebSocket hijacking defence: browsers always send Origin on upgrade, so a missing one
 * is a non-browser client. A cookie-bearing request without our exact Origin is always refused.
 */
export function isWsOriginAllowed(headers: WsUpgradeHeaders, policy: WsOriginPolicy): boolean {
  if (headers.origin !== undefined) return headers.origin === policy.appOrigin;
  return policy.allowMissingOrigin && !headers.hasSessionCookie;
}
