const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const mysql = require("mysql2/promise");

let pool;
let initialization;

function isConfigured() {
  return Boolean(process.env.DATABASE_URL || [
    "DB_HOST",
    "DB_PORT",
    "DB_USER",
    "DB_PASSWORD",
    "DB_NAME"
  ].some(name => process.env[name] !== undefined));
}

function validateVercelHost(host, variableName) {
  const hostname = String(host).toLowerCase().replace(/^\[|\]$/g, "");
  if (
    process.env.VERCEL &&
    (hostname === "localhost" || hostname.endsWith(".localhost") || hostname === "::1" || hostname.startsWith("127."))
  ) {
    throw new Error(`${variableName} must be a remotely reachable MySQL host on Vercel, not localhost.`);
  }
}

function getDatabaseConfig() {
  if (process.env.DATABASE_URL) {
    let url;
    try {
      url = new URL(process.env.DATABASE_URL);
    } catch (error) {
      throw new Error("DATABASE_URL is not a valid MySQL connection URL.");
    }
    if (url.protocol !== "mysql:") throw new Error("DATABASE_URL must use the mysql:// protocol.");
    const database = decodeURIComponent(url.pathname.replace(/^\//, ""));
    if (!url.hostname || !url.username || !database) {
      throw new Error("DATABASE_URL must include a host, username, and database name.");
    }
    validateVercelHost(url.hostname, "DATABASE_URL");
    return {
      host: url.hostname,
      port: Number(url.port || 3306),
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      database,
      ssl: process.env.MYSQL_SSL === "false" ? undefined : { rejectUnauthorized: true }
    };
  }

  const missing = ["DB_HOST", "DB_USER", "DB_NAME"].filter(name => !process.env[name]);
  if (missing.length) {
    throw new Error(`MySQL configuration is incomplete. Set ${missing.join(", ")}.`);
  }

  const port = Number(process.env.DB_PORT || 3306);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("DB_PORT must be an integer between 1 and 65535.");
  }

  validateVercelHost(process.env.DB_HOST, "DB_HOST");
  const isLocalHost = ["localhost", "127.0.0.1", "::1"].includes(process.env.DB_HOST.toLowerCase());
  const ssl = process.env.MYSQL_SSL === "false" || (!process.env.MYSQL_SSL && isLocalHost)
    ? undefined
    : { rejectUnauthorized: true };
  return {
    host: process.env.DB_HOST,
    port,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME,
    ssl
  };
}

function tokyoToday() {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());
  const year = parts.find(part => part.type === "year").value;
  const month = parts.find(part => part.type === "month").value;
  const day = parts.find(part => part.type === "day").value;
  return `${year}-${month}-${day}`;
}

function normalizedProfileUrl(value) {
  try {
    const url = new URL(String(value || "").trim());
    if (!/^https?:$/.test(url.protocol) || !/(^|\.)linkedin\.com$/i.test(url.hostname)) return "";
    return `linkedin.com${url.pathname.replace(/\/+$/, "").toLowerCase()}`;
  } catch (error) {
    return "";
  }
}

function profileUrlHash(normalizedUrl) {
  return crypto.createHash("sha256").update(normalizedUrl).digest("hex");
}

function getPool() {
  if (pool) return pool;
  pool = mysql.createPool({
    ...getDatabaseConfig(),
    waitForConnections: true,
    connectionLimit: Number(process.env.MYSQL_CONNECTION_LIMIT || 2),
    queueLimit: 20
  });
  return pool;
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let value = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted && char === '"' && text[i + 1] === '"') { value += '"'; i += 1; }
    else if (char === '"') quoted = !quoted;
    else if (char === "," && !quoted) { row.push(value); value = ""; }
    else if ((char === "\r" || char === "\n") && !quoted) {
      if (char === "\r" && text[i + 1] === "\n") i += 1;
      row.push(value);
      if (row.some(cell => cell.trim())) rows.push(row);
      row = [];
      value = "";
    } else value += char;
  }
  row.push(value);
  if (row.some(cell => cell.trim())) rows.push(row);
  return rows;
}

function loadInitialProfiles() {
  const csvPath = path.join(__dirname, "..", "SpiderMan - Company Targets.csv");
  const rows = parseCsv(fs.readFileSync(csvPath, "utf8").replace(/^\uFEFF/, ""));
  const headers = (rows.shift() || []).map(value => value.toLowerCase().replace(/[^a-z0-9]/g, ""));
  const profileIndex = headers.findIndex(value => ["profile", "profilelink", "linkedin", "linkedinurl"].includes(value));
  const resultIndex = headers.findIndex(value => ["result", "status"].includes(value));
  if (profileIndex < 0) throw new Error("Initial profile sheet has no profile link column.");

  const seen = new Set();
  return rows.flatMap(row => {
    const profileLink = String(row[profileIndex] || "").trim();
    const normalized = normalizedProfileUrl(profileLink);
    if (!normalized || seen.has(normalized)) return [];
    seen.add(normalized);
    return [{
      id: crypto.randomUUID(),
      date: tokyoToday(),
      country: "",
      profileLink,
      recruiterLink: "",
      result: resultIndex >= 0 ? String(row[resultIndex] || "").trim() : ""
    }];
  });
}

function dbRow(profile) {
  const profileLink = String(profile.profileLink || "").trim();
  const normalized = normalizedProfileUrl(profileLink);
  if (!normalized) return null;
  return [
    String(profile.id || crypto.randomUUID()),
    String(profile.date || "").slice(0, 40),
    String(profile.country || "").slice(0, 100),
    profileLink,
    String(profile.recruiterLink || "").slice(0, 500),
    String(profile.result || "").slice(0, 100),
    profileUrlHash(normalized)
  ];
}

async function insertRows(connection, rows) {
  if (!rows.length) return 0;
  const values = rows.map(row => `(${row.map(() => "?").join(",")})`).join(",");
  const parameters = rows.flat();
  const [result] = await connection.execute(
    `INSERT IGNORE INTO profiles (id, profile_date, country, profile_link, recruiter_link, result_text, url_hash) VALUES ${values}`,
    parameters
  );
  return result.affectedRows;
}

async function initializeDatabase() {
  const connectionPool = getPool();
  await connectionPool.query(`
    CREATE TABLE IF NOT EXISTS profiles (
      sort_order BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      id CHAR(36) NOT NULL,
      profile_date VARCHAR(40) NOT NULL DEFAULT '',
      country VARCHAR(100) NOT NULL DEFAULT '',
      profile_link TEXT NOT NULL,
      recruiter_link VARCHAR(500) NOT NULL DEFAULT '',
      result_text VARCHAR(100) NOT NULL DEFAULT '',
      url_hash CHAR(64) NOT NULL,
      PRIMARY KEY (sort_order),
      UNIQUE KEY profiles_id_unique (id),
      UNIQUE KEY profiles_url_hash_unique (url_hash)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
  await connectionPool.query(`
    CREATE TABLE IF NOT EXISTS profile_app_meta (
      id TINYINT UNSIGNED NOT NULL PRIMARY KEY,
      initial_seeded BOOLEAN NOT NULL DEFAULT FALSE
    ) ENGINE=InnoDB
  `);
  await connectionPool.execute("INSERT IGNORE INTO profile_app_meta (id, initial_seeded) VALUES (1, FALSE)");

  const connection = await connectionPool.getConnection();
  try {
    await connection.beginTransaction();
    const [metadata] = await connection.query("SELECT initial_seeded FROM profile_app_meta WHERE id = 1 FOR UPDATE");
    if (!metadata[0].initial_seeded) {
      const initialRows = loadInitialProfiles().map(dbRow).filter(Boolean).reverse();
      await insertRows(connection, initialRows);
      await connection.execute("UPDATE profile_app_meta SET initial_seeded = TRUE WHERE id = 1");
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

function ensureDatabase() {
  if (!initialization) {
    initialization = initializeDatabase().catch(error => {
      initialization = null;
      throw error;
    });
  }
  return initialization;
}

async function getProfiles() {
  await ensureDatabase();
  const [rows] = await getPool().query(`
    SELECT id, profile_date, country, profile_link, recruiter_link, result_text
    FROM profiles
    ORDER BY sort_order DESC
  `);
  return rows.map(row => ({
    id: row.id,
    date: row.profile_date,
    country: row.country,
    profileLink: row.profile_link,
    recruiterLink: row.recruiter_link,
    result: row.result_text
  }));
}

async function addProfiles(incoming) {
  await ensureDatabase();
  const connection = await getPool().getConnection();
  let duplicates = 0;
  let added = 0;
  try {
    await connection.beginTransaction();
    const [existing] = await connection.query("SELECT url_hash FROM profiles");
    const seen = new Set(existing.map(row => row.url_hash));
    const rows = [];
    for (const item of (Array.isArray(incoming) ? incoming : []).slice(0, 5000)) {
      const row = dbRow(item || {});
      if (!row || seen.has(row[6])) {
        duplicates += 1;
        continue;
      }
      seen.add(row[6]);
      rows.push(row);
    }
    added = await insertRows(connection, rows.reverse());
    duplicates += rows.length - added;
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
  return { profiles: await getProfiles(), added, duplicates };
}

async function mergeProfiles(incoming) {
  await ensureDatabase();
  const rows = [];
  const seen = new Set();
  for (const item of (Array.isArray(incoming) ? incoming : [])) {
    const row = dbRow(item || {});
    if (!row || seen.has(row[6])) continue;
    seen.add(row[6]);
    rows.push(row);
  }
  if (rows.length) {
    const connection = await getPool().getConnection();
    try {
      await connection.beginTransaction();
      const values = rows.slice().reverse().map(row => `(${row.map(() => "?").join(",")})`).join(",");
      const [result] = await connection.execute(`
        INSERT INTO profiles (id, profile_date, country, profile_link, recruiter_link, result_text, url_hash)
        VALUES ${values}
        ON DUPLICATE KEY UPDATE
          profile_date = VALUES(profile_date),
          country = VALUES(country),
          profile_link = VALUES(profile_link),
          recruiter_link = VALUES(recruiter_link),
          result_text = VALUES(result_text),
          url_hash = VALUES(url_hash)
      `, rows.slice().reverse().flat());
      await connection.commit();
      return { merged: rows.length, affected: result.affectedRows };
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }
  return { merged: 0, affected: 0 };
}

async function updateProfile(id, item) {
  await ensureDatabase();
  const profileLink = String(item.profileLink || "").trim();
  const normalized = normalizedProfileUrl(profileLink);
  if (!normalized) return { status: 400, error: "Enter a valid LinkedIn profile URL." };
  const hash = profileUrlHash(normalized);
  const connectionPool = getPool();
  const [existing] = await connectionPool.execute("SELECT id FROM profiles WHERE id = ?", [id]);
  if (!existing.length) return { status: 404, error: "This profile was removed by another user." };
  const [duplicates] = await connectionPool.execute("SELECT id FROM profiles WHERE url_hash = ? AND id <> ?", [hash, id]);
  if (duplicates.length) return { status: 409, error: "Another user already saved this LinkedIn profile URL." };
  try {
    await connectionPool.execute(`
      UPDATE profiles
      SET profile_date = ?, country = ?, profile_link = ?, recruiter_link = ?, result_text = ?, url_hash = ?
      WHERE id = ?
    `, [
      String(item.date || "").slice(0, 40),
      String(item.country || "").slice(0, 100),
      profileLink,
      String(item.recruiterLink || "").slice(0, 500),
      String(item.result || "").slice(0, 100),
      hash,
      id
    ]);
  } catch (error) {
    if (error.code === "ER_DUP_ENTRY") return { status: 409, error: "Another user already saved this LinkedIn profile URL." };
    throw error;
  }
  return { status: 200, profiles: await getProfiles() };
}

async function deleteProfile(profileLink) {
  await ensureDatabase();
  const normalized = normalizedProfileUrl(profileLink);
  if (!normalized) return { status: 400, error: "A valid profile link is required." };
  await getPool().execute("DELETE FROM profiles WHERE url_hash = ?", [profileUrlHash(normalized)]);
  return { status: 200, profiles: await getProfiles() };
}

async function closePool() {
  if (!pool) return;
  await pool.end();
  pool = null;
  initialization = null;
}

module.exports = {
  addProfiles,
  closePool,
  deleteProfile,
  ensureDatabase,
  getDatabaseConfig,
  getProfiles,
  isConfigured,
  mergeProfiles,
  updateProfile
};
