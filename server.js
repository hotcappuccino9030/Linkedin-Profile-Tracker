const fs = require("node:fs/promises");
const path = require("node:path");
const http = require("node:http");
const { randomUUID } = require("node:crypto");
const { handleAuth, isAuthenticated } = require("./lib/auth");
const mysqlStore = require("./lib/mysql-store");
const databaseProfileApi = require("./api/profiles");

const HOST = process.env.HOST || "0.0.0.0";
const PORT = Number(process.env.PORT || 8000);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const PROFILE_DB_FILE = process.env.PROFILE_DB_FILE || path.join(DATA_DIR, "linkedin-profiles.json");
const PROFILE_SHEET_FILE = path.join(path.dirname(PROFILE_DB_FILE), "linkedin-profiles.csv");
let profileWriteQueue = Promise.resolve();
let profileApiQueue = Promise.resolve();

const staticFiles = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/index.html", ["index.html", "text/html; charset=utf-8"]],
  ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
  ["/styles.css", ["styles.css", "text/css; charset=utf-8"]]
]);

function normalizedProfileUrl(value) {
  try {
    const url = new URL(String(value || "").trim());
    if (!/^https?:$/.test(url.protocol) || !/(^|\.)linkedin\.com$/i.test(url.hostname)) return "";
    return `linkedin.com${url.pathname.replace(/\/+$/, "").toLowerCase()}`;
  } catch (error) {
    return "";
  }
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

function parseSimpleCsv(text) {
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

async function writeProfiles(profiles) {
  const operation = profileWriteQueue.then(async () => {
    await fs.mkdir(path.dirname(PROFILE_DB_FILE), { recursive: true });
    const temporaryDb = `${PROFILE_DB_FILE}.tmp`;
    await fs.writeFile(temporaryDb, JSON.stringify(profiles, null, 2), "utf8");
    await fs.rename(temporaryDb, PROFILE_DB_FILE);

    const quote = value => `"${String(value || "").replace(/"/g, '""')}"`;
    const rows = [
      ["Date", "Country", "Profile Link", "Recruiter LinkedIn Link", "Result"],
      ...profiles.map(profile => [profile.date, profile.country, profile.profileLink, profile.recruiterLink, profile.result])
    ];
    const csv = `\uFEFF${rows.map(row => row.map(quote).join(",")).join("\r\n")}`;
    const temporarySheet = `${PROFILE_SHEET_FILE}.tmp`;
    await fs.writeFile(temporarySheet, csv, "utf8");
    await fs.rename(temporarySheet, PROFILE_SHEET_FILE);
  });
  profileWriteQueue = operation.catch(() => {});
  await operation;
}

async function readProfiles() {
  await profileWriteQueue;
  try {
    const saved = JSON.parse(await fs.readFile(PROFILE_DB_FILE, "utf8"));
    if (!Array.isArray(saved)) return [];
    const today = tokyoToday();
    let updated = false;
    for (const profile of saved) {
      if (profile && !String(profile.date || "").trim()) {
        profile.date = today;
        updated = true;
      }
    }
    if (updated) await writeProfiles(saved);
    return saved;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    const initial = [];
    try {
      const sheet = await fs.readFile(path.join(__dirname, "SpiderMan - Company Targets.csv"), "utf8");
      const rows = parseSimpleCsv(sheet.replace(/^\uFEFF/, ""));
      const headers = (rows.shift() || []).map(value => value.toLowerCase().replace(/[^a-z0-9]/g, ""));
      const profileIndex = headers.findIndex(value => ["profile", "profilelink", "linkedin", "linkedinurl"].includes(value));
      const resultIndex = headers.findIndex(value => ["result", "status"].includes(value));
      const seen = new Set();
      if (profileIndex >= 0) {
        for (const row of rows) {
          const profileLink = (row[profileIndex] || "").trim();
          const normalized = normalizedProfileUrl(profileLink);
          if (!normalized || seen.has(normalized)) continue;
          seen.add(normalized);
          initial.push({
            id: randomUUID(),
            date: tokyoToday(),
            country: "",
            profileLink,
            recruiterLink: "",
            result: resultIndex >= 0 ? (row[resultIndex] || "").trim() : ""
          });
        }
      }
    } catch (seedError) {
      console.warn("Initial profile sheet was not available for seeding.", seedError);
    }
    await writeProfiles(initial);
    return initial;
  }
}

function sendJson(response, status, payload) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  response.end(JSON.stringify(payload));
}

async function readJsonBody(request) {
  let body = "";
  for await (const chunk of request) {
    body += chunk;
    if (body.length > 2 * 1024 * 1024) throw new Error("Request body is too large.");
  }
  return body ? JSON.parse(body) : {};
}

async function handleProfileApi(request, response) {
  if (mysqlStore.isConfigured()) {
    await databaseProfileApi(request, response);
    return;
  }
  try {
    let profiles = await readProfiles();
    if (request.method === "GET") {
      sendJson(response, 200, { profiles });
      return;
    }
    if (request.method === "POST") {
      const payload = await readJsonBody(request);
      if (payload.action === "update") {
        const index = profiles.findIndex(profile => profile.id === payload.id);
        if (index < 0) {
          sendJson(response, 404, { error: "This profile was removed by another user." });
          return;
        }
        const item = payload.profile || {};
        const profileLink = String(item.profileLink || "").trim();
        const normalized = normalizedProfileUrl(profileLink);
        if (!normalized) {
          sendJson(response, 400, { error: "Enter a valid LinkedIn profile URL." });
          return;
        }
        if (profiles.some((profile, profileIndex) => profileIndex !== index && normalizedProfileUrl(profile.profileLink) === normalized)) {
          sendJson(response, 409, { error: "Another user already saved this LinkedIn profile URL." });
          return;
        }
        profiles[index] = {
          ...profiles[index],
          date: String(item.date || "").slice(0, 40),
          country: String(item.country || "").slice(0, 100),
          profileLink,
          recruiterLink: String(item.recruiterLink || "").slice(0, 500),
          result: String(item.result || "").slice(0, 100)
        };
        await writeProfiles(profiles);
        sendJson(response, 200, { profiles });
        return;
      }

      const incoming = Array.isArray(payload.profiles) ? payload.profiles : [payload.profile].filter(Boolean);
      const seen = new Set(profiles.map(profile => normalizedProfileUrl(profile.profileLink)).filter(Boolean));
      const addedProfiles = [];
      let added = 0;
      let duplicates = 0;
      for (const item of incoming.slice(0, 5000)) {
        const profileLink = String(item.profileLink || "").trim();
        const normalized = normalizedProfileUrl(profileLink);
        if (!normalized || seen.has(normalized)) { duplicates += 1; continue; }
        seen.add(normalized);
        addedProfiles.push({
          id: randomUUID(),
          date: String(item.date || "").slice(0, 40),
          country: String(item.country || "").slice(0, 100),
          profileLink,
          recruiterLink: String(item.recruiterLink || "").slice(0, 500),
          result: String(item.result || "").slice(0, 100)
        });
        added += 1;
      }
      profiles = [...addedProfiles, ...profiles];
      await writeProfiles(profiles);
      sendJson(response, 200, { profiles, added, duplicates });
      return;
    }
    if (request.method === "DELETE") {
      const payload = await readJsonBody(request);
      const target = normalizedProfileUrl(payload.profileLink);
      if (!target) { sendJson(response, 400, { error: "A valid profile link is required." }); return; }
      profiles = profiles.filter(profile => normalizedProfileUrl(profile.profileLink) !== target);
      await writeProfiles(profiles);
      sendJson(response, 200, { profiles });
      return;
    }
    sendJson(response, 405, { error: "Method not allowed." });
  } catch (error) {
    sendJson(response, 400, { error: error instanceof Error ? error.message : "Profile request failed." });
  }
}

async function handleRequest(request, response) {
  const url = new URL(request.url, `http://${HOST}:${PORT}`);
  if (url.pathname === "/api/auth") {
    await handleAuth(request, response);
    return;
  }
  if (url.pathname === "/api/profiles") {
    if (!isAuthenticated(request)) {
      sendJson(response, 401, { error: "Sign in to access the profile sheet." });
      return;
    }
    if (request.method === "GET") {
      await handleProfileApi(request, response);
      return;
    }
    const operation = profileApiQueue.then(() => handleProfileApi(request, response));
    profileApiQueue = operation.catch(() => {});
    await operation;
    return;
  }
  if (url.pathname === "/api/initial-profile-sheet") {
    if (!isAuthenticated(request)) {
      sendJson(response, 401, { error: "Sign in to access the initial profile sheet." });
      return;
    }
    if (request.method !== "GET") { sendJson(response, 405, { error: "Only GET requests are supported." }); return; }
    try {
      const csv = await fs.readFile(path.join(__dirname, "SpiderMan - Company Targets.csv"), "utf8");
      sendJson(response, 200, { csv });
    } catch (error) {
      sendJson(response, 404, { error: "The initial profile sheet could not be found." });
    }
    return;
  }

  const asset = staticFiles.get(url.pathname);
  if (!asset || (request.method !== "GET" && request.method !== "HEAD")) {
    response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Not found");
    return;
  }
  try {
    const filePath = path.join(__dirname, "public", asset[0]);
    const contents = await fs.readFile(filePath);
    response.writeHead(200, {
      "Content-Type": asset[1],
      "Cache-Control": "no-cache",
      "X-Content-Type-Options": "nosniff"
    });
    response.end(request.method === "HEAD" ? undefined : contents);
  } catch (error) {
    response.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Unable to serve this page.");
  }
}

const server = http.createServer((request, response) => {
  handleRequest(request, response).catch(error => {
    console.error("Request failed.", error);
    if (!response.headersSent) sendJson(response, 500, { error: "The request could not be completed." });
  });
});

server.listen(PORT, HOST, () => {
  console.log(`LinkedIn Profile Tracker is running at http://${HOST}:${PORT}`);
});
