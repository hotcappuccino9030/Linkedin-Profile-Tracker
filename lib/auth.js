const crypto = require("node:crypto");

const COOKIE_NAME = "profile_session";
const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

function authenticationEnabled() {
  return Boolean(process.env.VERCEL || process.env.APP_PASSWORD);
}

function configurationError() {
  if (!authenticationEnabled()) return "";
  if (!process.env.APP_PASSWORD) return "APP_PASSWORD is not configured.";
  if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32) {
    return "SESSION_SECRET must contain at least 32 characters.";
  }
  return "";
}

function sendJson(response, status, payload) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  response.end(JSON.stringify(payload));
}

function safeEqual(left, right) {
  const leftBuffer = Buffer.from(String(left));
  const rightBuffer = Buffer.from(String(right));
  return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function sign(token) {
  return crypto.createHmac("sha256", process.env.SESSION_SECRET).update(token).digest("base64url");
}

function cookieValue(request) {
  const cookieHeader = request.headers.cookie || "";
  const cookie = cookieHeader.split(";").map(value => value.trim()).find(value => value.startsWith(`${COOKIE_NAME}=`));
  if (!cookie) return "";
  try {
    return decodeURIComponent(cookie.slice(COOKIE_NAME.length + 1));
  } catch (error) {
    return "";
  }
}

function isAuthenticated(request) {
  if (!authenticationEnabled()) return true;
  if (configurationError()) return false;
  const [token, signature] = cookieValue(request).split(".");
  if (!token || !signature || !safeEqual(signature, sign(token))) return false;

  try {
    const expiresAt = Number(Buffer.from(token, "base64url").toString("utf8").split(":", 1)[0]);
    return Number.isFinite(expiresAt) && expiresAt > Date.now();
  } catch (error) {
    return false;
  }
}

function sessionCookie(response, clear = false) {
  const secure = process.env.VERCEL || process.env.NODE_ENV === "production" ? "; Secure" : "";
  if (clear) {
    response.setHeader("Set-Cookie", `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure}`);
    return;
  }

  const expiresAt = Date.now() + SESSION_TTL_SECONDS * 1000;
  const token = Buffer.from(`${expiresAt}:${crypto.randomBytes(24).toString("hex")}`).toString("base64url");
  response.setHeader("Set-Cookie", `${COOKIE_NAME}=${token}.${sign(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_TTL_SECONDS}${secure}`);
}

async function requestBody(request) {
  if (request.body !== undefined) {
    if (typeof request.body === "string") return request.body ? JSON.parse(request.body) : {};
    return request.body || {};
  }
  let body = "";
  for await (const chunk of request) {
    body += chunk;
    if (body.length > 1024 * 1024) throw new Error("Request body is too large.");
  }
  return body ? JSON.parse(body) : {};
}

async function handleAuth(request, response) {
  const configError = configurationError();
  if (configError) {
    sendJson(response, 503, { error: "Authentication is not configured. Set APP_PASSWORD and a 32-character SESSION_SECRET." });
    return;
  }

  if (request.method === "GET") {
    sendJson(response, 200, {
      authenticated: isAuthenticated(request),
      authRequired: authenticationEnabled()
    });
    return;
  }
  if (request.method === "POST") {
    if (!process.env.APP_PASSWORD) {
      sendJson(response, 400, { error: "Shared-password sign-in is not enabled." });
      return;
    }
    const payload = await requestBody(request);
    if (!safeEqual(payload.password || "", process.env.APP_PASSWORD || "")) {
      sendJson(response, 401, { error: "Incorrect shared password." });
      return;
    }
    sessionCookie(response);
    sendJson(response, 200, { authenticated: true });
    return;
  }
  if (request.method === "DELETE") {
    sessionCookie(response, true);
    sendJson(response, 200, { authenticated: false });
    return;
  }
  sendJson(response, 405, { error: "Method not allowed." });
}

module.exports = { handleAuth, isAuthenticated, sendJson };
