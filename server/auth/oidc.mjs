import * as client from 'openid-client';
import { AuthError } from './store.mjs';

export const FRESH_SECONDS = 300;

export function createOidc(settings, { origin }) {
  if (!settings) return null;
  const redirectUri = new URL('/studio/auth/oidc/callback', origin).href;
  let configuration;
  async function config() {
    if (configuration) return configuration;
    try {
      const options = settings.allowHttp ? { execute: [client.allowInsecureRequests] } : undefined;
      configuration = await client.discovery(settings.issuer, settings.clientId, { redirect_uris: [redirectUri], response_types: ['code'] }, client.ClientSecretBasic(settings.clientSecret), options);
    } catch (error) {
      console.error('Single sign-on discovery failed:', error.code || error.name);
      throw new AuthError(`${settings.name} is not reachable right now. Try again shortly, or sign in another way.`, 'OIDC_UNAVAILABLE', 503);
    }
    return configuration;
  }
  function groupsFrom(claims) {
    const value = claims?.[settings.groupsClaim];
    if (!Array.isArray(value)) return [];
    return [...new Set(value.filter(item => typeof item === 'string' && item.length > 0 && item.length <= 200))].slice(0, 200);
  }
  return {
    name: settings.name,
    redirectUri,
    refreshMinutes: settings.refreshMinutes,
    async start({ fresh = false } = {}) {
      const verifier = client.randomPKCECodeVerifier();
      const state = client.randomState();
      const nonce = client.randomNonce();
      const url = client.buildAuthorizationUrl(await config(), {
        redirect_uri: redirectUri, scope: settings.scopes, state, nonce,
        code_challenge: await client.calculatePKCECodeChallenge(verifier), code_challenge_method: 'S256',
        ...(fresh ? { prompt: 'login', max_age: String(FRESH_SECONDS) } : {}),
      });
      return { url: url.href, verifier, state, nonce, fresh };
    },
    async finish(currentUrl, flow) {
      let tokens, claims, info = {};
      try {
        const configured = await config();
        tokens = await client.authorizationCodeGrant(configured, currentUrl, { pkceCodeVerifier: flow.verifier, expectedState: flow.state, expectedNonce: flow.nonce, idTokenExpected: true, ...(flow.fresh ? { maxAge: FRESH_SECONDS } : {}) });
        claims = tokens.claims();
        if (!Array.isArray(claims?.[settings.groupsClaim]) && tokens.access_token) {
          try { info = await client.fetchUserInfo(configured, tokens.access_token, claims.sub); } catch { info = {}; }
        }
      } catch (error) {
        if (error instanceof AuthError) throw error;
        console.error('Single sign-on callback failed:', error.code || error.name);
        throw new AuthError(`${settings.name} sign-in didn't complete. Try again.`, 'OIDC_FAILED', 401);
      }
      const merged = { ...info, ...claims };
      const hasEmail = typeof merged.email === 'string' && merged.email.length > 0 && merged.email.length <= 254;
      return {
        issuer: claims.iss, subject: claims.sub,
        username: typeof merged.preferred_username === 'string' ? merged.preferred_username : undefined,
        name: typeof merged.name === 'string' ? merged.name : undefined,
        email: hasEmail && merged.email_verified === true ? merged.email : undefined,
        emailUnverified: hasEmail && merged.email_verified !== true,
        groups: groupsFrom(Array.isArray(claims?.[settings.groupsClaim]) ? claims : info),
        sid: typeof claims.sid === 'string' ? claims.sid : undefined,
        authTime: typeof claims.auth_time === 'number' ? claims.auth_time * 1000 : 0,
        refreshToken: tokens.refresh_token, idToken: tokens.id_token,
      };
    },
    async refresh(refreshToken, subject) {
      const configured = await config();
      try {
        const tokens = await client.refreshTokenGrant(configured, refreshToken);
        let claims = tokens.claims?.() ?? {};
        if (claims.sub && claims.sub !== subject) return null;
        if (!Array.isArray(claims[settings.groupsClaim]) && tokens.access_token) {
          claims = { ...claims, ...(await client.fetchUserInfo(configured, tokens.access_token, subject)) };
        }
        return { groups: groupsFrom(claims), refreshToken: tokens.refresh_token ?? refreshToken };
      } catch (error) {
        if (error instanceof client.ResponseBodyError || error instanceof client.WWWAuthenticateChallengeError) return null;
        if (error?.code === 'OAUTH_JSON_ATTRIBUTE_COMPARISON_FAILED') return null;
        console.error('Single sign-on refresh failed:', error?.code || error?.name);
        throw new AuthError(`${settings.name} is not reachable right now.`, 'OIDC_UNAVAILABLE', 503);
      }
    },
    async logoutUrl(idToken, postLogout) {
      try {
        const configured = await config();
        if (!configured.serverMetadata().end_session_endpoint) return null;
        return client.buildEndSessionUrl(configured, { ...(idToken ? { id_token_hint: idToken } : {}), post_logout_redirect_uri: postLogout }).href;
      } catch { return null; }
    },
    async verifyLogoutToken(token) {
      const configured = await config();
      const metadata = configured.serverMetadata();
      const { createRemoteJWKSet, jwtVerify } = await import('jose');
      const jwks = createRemoteJWKSet(new URL(metadata.jwks_uri));
      const { payload } = await jwtVerify(token, jwks, { issuer: metadata.issuer, audience: settings.clientId, maxTokenAge: '5m' });
      const events = payload.events;
      if (!events || typeof events !== 'object' || !Object.hasOwn(events, 'http://schemas.openid.net/event/backchannel-logout') || payload.nonce !== undefined) throw new Error('Not a logout token');
      if (typeof payload.sub !== 'string' && typeof payload.sid !== 'string') throw new Error('Logout token has no subject');
      return { issuer: payload.iss, subject: payload.sub, sid: payload.sid };
    },
  };
}
