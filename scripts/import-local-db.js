const fs = require("node:fs/promises");
const path = require("node:path");
const store = require("../lib/mysql-store");

async function main() {
  const source = path.join(__dirname, "..", "data", "linkedin-profiles.json");
  const profiles = JSON.parse(await fs.readFile(source, "utf8"));
  if (!Array.isArray(profiles)) throw new Error("The local profile database is not an array.");
  const result = await store.mergeProfiles(profiles);
  console.log(`Merged ${result.merged} local profiles into MySQL.`);
}

async function run() {
  try {
    await main();
  } catch (error) {
    console.error("Local database import failed.", error);
    process.exitCode = 1;
  } finally {
    try {
      await store.closePool();
    } catch (error) {
      console.error("Could not close the MySQL connection pool.", error);
      process.exitCode = 1;
    }
  }
}

run();
