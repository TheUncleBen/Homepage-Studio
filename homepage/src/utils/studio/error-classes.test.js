import { describe, expect, it } from "vitest";

import { classifyError, STATUS_IN_MESSAGE } from "./error-classes.mjs";

describe("classifyError", () => {
  it("doesn't call an https request to a plain http port an untrusted certificate", () => {
    const message = "SSL routines:ssl3_get_record:wrong version number";
    expect(classifyError({ message: `write EPROTO 00A1:error:0A00010B:${message}:` })).toBe("bad-response");
    expect(classifyError({ code: "ERR_SSL_WRONG_VERSION_NUMBER", message })).toBe("bad-response");
    expect(classifyError({ code: "DEPTH_ZERO_SELF_SIGNED_CERT", message: "self-signed certificate" })).toBe(
      "tls-untrusted",
    );
  });

  it("reads a port as a port, not as an HTTP status", () => {
    expect(classifyError({ message: "connect EHOSTUNREACH 192.0.2.7:404" })).toBe("unreachable");
    expect(classifyError({ message: "read ECONNRESET 192.0.2.7:403" })).toBe("bad-response");
    expect(classifyError({ message: "connect ECONNREFUSED 10.0.0.5:500" })).toBe("refused");
    expect(classifyError({ message: "socket closed by nas.status:500" })).toBeNull();
    expect(classifyError({ message: "socket closed by my-status:500" })).toBeNull();
    expect(classifyError({ message: "http://status:500/ closed the socket" })).toBeNull();
    expect(classifyError({ message: "socket closed by nas.example.com:443" })).toBeNull();
    expect(classifyError({ message: "socket closed by [2001:db8::7]:443" })).toBeNull();
  });

  it("finds the status a message names, for cards too", () => {
    expect(STATUS_IN_MESSAGE.exec("statusCode:503")?.[1]).toBe("503");
    expect(STATUS_IN_MESSAGE.exec("connect ECONNREFUSED nas.status:500")).toBeNull();
  });

  it("still reads a status in a message", () => {
    expect(classifyError({ message: "HTTP 404" })).toBe("not-found");
    expect(classifyError({ message: '{"status":401}' })).toBe("auth");
    expect(classifyError({ message: "Request failed, status:404" })).toBe("not-found");
    expect(classifyError({ message: "statusCode:503" })).toBe("http-status");
    expect(classifyError({ message: "HTTP Error:404" })).toBe("not-found");
    expect(classifyError({ message: "192.0.2.7:443 answered 502" })).toBe("http-status");
  });
});
