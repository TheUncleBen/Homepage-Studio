import { Cookie, CookieJar } from "tough-cookie";

const cookieJar = new CookieJar();

export function setCookieHeader(url, params, { overwrite = false } = {}) {
  const existingCookie = cookieJar
    .getCookiesSync(url.toString())
    .filter((cookie) => cookie.expires > Date.now())
    .map((cookie) => cookie.cookieString())
    .join("; ");
  if (existingCookie) {
    params.headers = params.headers ?? {};
    const requestedHeader = params.cookieHeader ?? "Cookie";
    const cookieHeader =
      Object.keys(params.headers).find((name) => name.toLowerCase() === requestedHeader.toLowerCase()) ??
      requestedHeader;
    if (overwrite || !params.headers[cookieHeader]) {
      params.headers[cookieHeader] = existingCookie;
      return true;
    }
  }
  return false;
}

export function addCookieToJar(url, headers) {
  let cookieHeader = headers["set-cookie"];
  if (headers instanceof Headers) {
    cookieHeader = headers.getSetCookie();
  }

  if (!cookieHeader || cookieHeader.length === 0) return;

  for (const value of Array.isArray(cookieHeader) ? cookieHeader : [cookieHeader]) {
    const cookie = Cookie.parse(value);
    if (!cookie) continue;
    if (cookie.TTL() > 0) {
      cookie.expires = new Date(Math.min(Date.now() + cookie.TTL(), 8.64e15));
      cookie.setMaxAge(60 * 60);
    }
    cookieJar.setCookieSync(cookie, url.toString(), { ignoreError: true });
  }
}
