const test = require("node:test");
const assert = require("node:assert/strict");
const { handleAuth, isAuthenticated } = require("../lib/auth");

function responseStub() {
  return {
    headers: {},
    writeHead(status, headers) {
      this.status = status;
      Object.assign(this.headers, headers);
    },
    setHeader(name, value) {
      this.headers[name] = value;
    },
    end(body) {
      this.body = JSON.parse(body);
    }
  };
}

async function withAuthEnvironment(callback) {
  const previous = {
    APP_PASSWORD: process.env.APP_PASSWORD,
    SESSION_SECRET: process.env.SESSION_SECRET,
    VERCEL: process.env.VERCEL
  };
  process.env.APP_PASSWORD = "friend-shared-test-password";
  process.env.SESSION_SECRET = "test-session-secret-with-at-least-32-characters";
  delete process.env.VERCEL;
  try {
    return await callback();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("valid shared password creates an authenticated HTTP-only session", async () => {
  await withAuthEnvironment(async () => {
    const response = responseStub();
    await handleAuth({
      method: "POST",
      headers: {},
      body: { password: "friend-shared-test-password" }
    }, response);

    assert.equal(response.status, 200);
    assert.match(response.headers["Set-Cookie"], /HttpOnly/);
    const cookie = response.headers["Set-Cookie"].split(";")[0];
    assert.equal(isAuthenticated({ headers: { cookie } }), true);
    assert.equal(isAuthenticated({ headers: { cookie: `${cookie}tampered` } }), false);
  });
});

test("incorrect shared password is rejected without a session cookie", async () => {
  await withAuthEnvironment(async () => {
    const response = responseStub();
    await handleAuth({
      method: "POST",
      headers: {},
      body: { password: "wrong-password" }
    }, response);

    assert.equal(response.status, 401);
    assert.equal(response.headers["Set-Cookie"], undefined);
  });
});
