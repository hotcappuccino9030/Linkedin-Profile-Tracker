const test = require("node:test");
const assert = require("node:assert/strict");
const { getDatabaseConfig, isConfigured } = require("../lib/mysql-store");

const databaseVariables = [
  "DATABASE_URL",
  "DB_HOST",
  "DB_PORT",
  "DB_USER",
  "DB_PASSWORD",
  "DB_NAME",
  "MYSQL_SSL",
  "VERCEL"
];

async function withDatabaseEnvironment(values, callback) {
  const previous = Object.fromEntries(databaseVariables.map(name => [name, process.env[name]]));
  for (const name of databaseVariables) delete process.env[name];
  Object.assign(process.env, values);
  try {
    return await callback();
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test("separate local MySQL settings configure a non-TLS connection", async () => {
  await withDatabaseEnvironment({
    DB_HOST: "localhost",
    DB_PORT: "3306",
    DB_USER: "root",
    DB_PASSWORD: "test-password",
    DB_NAME: "linkedin"
  }, () => {
    assert.equal(isConfigured(), true);
    assert.deepEqual(getDatabaseConfig(), {
      host: "localhost",
      port: 3306,
      user: "root",
      password: "test-password",
      database: "linkedin",
      ssl: undefined
    });
  });
});

test("DATABASE_URL remains supported and takes precedence", async () => {
  await withDatabaseEnvironment({
    DATABASE_URL: "mysql://url-user:url-password@db.example:3307/url_database",
    DB_HOST: "localhost",
    DB_USER: "local-user",
    DB_NAME: "local_database"
  }, () => {
    assert.deepEqual(getDatabaseConfig(), {
      host: "db.example",
      port: 3307,
      user: "url-user",
      password: "url-password",
      database: "url_database",
      ssl: { rejectUnauthorized: true }
    });
  });
});

test("invalid separate MySQL port is rejected", async () => {
  await withDatabaseEnvironment({
    DB_HOST: "localhost",
    DB_PORT: "invalid",
    DB_USER: "root",
    DB_PASSWORD: "test-password",
    DB_NAME: "linkedin"
  }, () => {
    assert.throws(() => getDatabaseConfig(), /DB_PORT must be an integer/);
  });
});

test("localhost database hosts are rejected on Vercel", async () => {
  await withDatabaseEnvironment({
    VERCEL: "1",
    DB_HOST: "localhost",
    DB_USER: "root",
    DB_NAME: "linkedin"
  }, () => {
    assert.throws(() => getDatabaseConfig(), /DB_HOST must be a remotely reachable MySQL host on Vercel/);
  });

  await withDatabaseEnvironment({
    VERCEL: "1",
    DATABASE_URL: "mysql://root:password@127.0.0.1/linkedin"
  }, () => {
    assert.throws(() => getDatabaseConfig(), /DATABASE_URL must be a remotely reachable MySQL host on Vercel/);
  });
});
