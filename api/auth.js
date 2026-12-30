const { handleAuth, sendJson } = require("../lib/auth");

module.exports = async function auth(request, response) {
  try {
    await handleAuth(request, response);
  } catch (error) {
    console.error("Authentication request failed.", error);
    sendJson(response, 400, { error: "The authentication request could not be completed." });
  }
};
