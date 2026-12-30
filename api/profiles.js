const { isAuthenticated, sendJson } = require("../lib/auth");
const store = require("../lib/mysql-store");

async function requestBody(request) {
  if (request.body !== undefined) {
    if (typeof request.body === "string") return request.body ? JSON.parse(request.body) : {};
    return request.body || {};
  }
  let body = "";
  for await (const chunk of request) {
    body += chunk;
    if (body.length > 2 * 1024 * 1024) throw new Error("Request body is too large.");
  }
  return body ? JSON.parse(body) : {};
}

module.exports = async function profiles(request, response) {
  if (!isAuthenticated(request)) {
    sendJson(response, 401, { error: "Sign in to access the profile sheet." });
    return;
  }

  try {
    if (request.method === "GET") {
      sendJson(response, 200, { profiles: await store.getProfiles() });
      return;
    }
    if (request.method === "POST") {
      const payload = await requestBody(request);
      if (payload.action === "update") {
        const result = await store.updateProfile(payload.id, payload.profile || {});
        sendJson(response, result.status, result.status === 200 ? { profiles: result.profiles } : { error: result.error });
        return;
      }
      const incoming = Array.isArray(payload.profiles) ? payload.profiles : [payload.profile].filter(Boolean);
      sendJson(response, 200, await store.addProfiles(incoming));
      return;
    }
    if (request.method === "DELETE") {
      const payload = await requestBody(request);
      const result = await store.deleteProfile(payload.profileLink);
      sendJson(response, result.status, result.status === 200 ? { profiles: result.profiles } : { error: result.error });
      return;
    }
    sendJson(response, 405, { error: "Method not allowed." });
  } catch (error) {
    console.error("Profile database request failed.", error);
    const status = error instanceof SyntaxError ? 400 : 500;
    sendJson(response, status, { error: status === 400 ? "Invalid JSON request." : "The profile database request failed." });
  }
};
