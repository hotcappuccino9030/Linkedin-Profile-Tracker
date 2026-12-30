const LINKEDIN_PROFILES_KEY = "daylight.linkedinProfiles";
const COUNTRY_OPTIONS = [
  "Argentina", "Australia", "Austria", "Bangladesh", "Belgium", "Bolivia", "Brazil", "Bulgaria",
  "Cambodia", "Cameroon", "Canada", "Chile", "China", "Colombia", "Costa Rica", "Egypt", "France",
  "Germany", "India", "Indonesia", "Japan", "Mexico", "Netherlands", "New Zealand", "Singapore",
  "South Africa", "South Korea", "Spain", "United Kingdom", "United States", "Vietnam"
];

const elements = {
  loginPage: document.querySelector("#login-page"),
  loginForm: document.querySelector("#login-form"),
  loginPassword: document.querySelector("#shared-password"),
  loginStatus: document.querySelector("#login-status"),
  logoutButton: document.querySelector("#logout-button"),
  page: document.querySelector("#profiles-page"),
  body: document.querySelector("#profile-table-body"),
  empty: document.querySelector("#profile-empty"),
  export: document.querySelector("#export-profiles-button"),
  count: document.querySelector("#profile-count"),
  file: document.querySelector("#import-profiles-file"),
  saveStatus: document.querySelector("#profile-save-status"),
  sheet: document.querySelector(".profile-sheet"),
  tableWrap: document.querySelector(".profile-table-wrap"),
  newProfileForm: document.querySelector("#new-profile-form"),
  newProfileLink: document.querySelector('#new-profile-form [name="profileLink"]'),
  newProfileDetails: document.querySelector("#new-profile-details"),
  newProfileStatus: document.querySelector("#new-profile-status"),
};

let profiles = [];
let profileStatusFilter = "all";
let checkedProfileUrl = "";
let highlightedProfileId = "";
let countryAutocompleteCounter = 0;
let refreshTimer = null;
let apiQueue = Promise.resolve();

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

function normalizedLinkedinUrl(value) {
  try {
    const url = new URL(String(value || "").trim());
    if (!/^https?:$/.test(url.protocol) || !/(^|\.)linkedin\.com$/i.test(url.hostname)) return "";
    return `linkedin.com${url.pathname.replace(/\/+$/, "").toLowerCase()}`;
  } catch (error) {
    return "";
  }
}

function profileSearchTerm(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/[?#].*$/, "")
    .replace(/\/+$/, "");
}

function profilesMatchingUrl(value) {
  const term = profileSearchTerm(value);
  if (!term) return [];
  return profiles.filter(profile => normalizedLinkedinUrl(profile.profileLink).includes(term));
}

async function readApiResponse(response, endpoint) {
  const body = await response.text();
  try {
    return body ? JSON.parse(body) : {};
  } catch (error) {
    if (response.status === 404) {
      throw new Error(`${endpoint} endpoint not found. Run locally with "npm start" or redeploy the latest version on Vercel.`);
    }
    throw new Error(`${endpoint} returned an invalid response (HTTP ${response.status}).`);
  }
}

async function requestProfiles(method = "GET", payload = null) {
  const operation = apiQueue.then(async () => {
    const response = await fetch("/api/profiles", {
      method,
      headers: payload ? { "Content-Type": "application/json" } : undefined,
      body: payload ? JSON.stringify(payload) : undefined,
      cache: "no-store"
    });
    const data = await readApiResponse(response, "Profile API");
    if (!response.ok) {
      if (response.status === 401) showLogin("Your session expired. Sign in again.");
      throw new Error(data.error || "Profile request failed.");
    }
    return data;
  });
  apiQueue = operation.catch(() => {});
  return operation;
}

async function refreshProfiles(showStatus = false) {
  try {
    const data = await requestProfiles("GET");
    profiles = data.profiles || [];
    localStorage.setItem(LINKEDIN_PROFILES_KEY, JSON.stringify(profiles));
    if (showStatus) setSaveStatus("Saved", true);
    renderProfiles();
  } catch (error) {
    setSaveStatus(error.message, false);
  }
}

function setSaveStatus(message, saved) {
  elements.saveStatus.textContent = message;
  elements.saveStatus.classList.toggle("saved", Boolean(saved));
}

function profileMatches(profile) {
  return profileStatusFilter === "all" || String(profile.result || "") === profileStatusFilter;
}

function applyResultColor(control, value) {
  const status = String(value || "").trim().toLowerCase();
  control.className = status ? `profile-result result-${status}` : "profile-result";
}

function setupCountryAutocomplete(input) {
  const wrapper = document.createElement("div");
  wrapper.className = input.classList.contains("profile-inline")
    ? "country-autocomplete country-autocomplete-inline"
    : "country-autocomplete";
  input.parentNode.insertBefore(wrapper, input);
  wrapper.append(input);
  input.classList.add("country-autocomplete-input");

  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "country-autocomplete-toggle";
  toggle.setAttribute("aria-label", "Show country options");

  const options = document.createElement("div");
  options.className = "country-autocomplete-options";
  options.id = `country-options-${countryAutocompleteCounter += 1}`;
  options.setAttribute("role", "listbox");
  options.hidden = true;
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-expanded", "false");
  input.setAttribute("aria-controls", options.id);
  wrapper.append(toggle, options);

  const hideOptions = () => {
    options.hidden = true;
    input.setAttribute("aria-expanded", "false");
  };
  const showOptions = () => {
    const query = input.value.trim().toLowerCase();
    const matches = COUNTRY_OPTIONS.filter(country => country.toLowerCase().includes(query));
    options.replaceChildren();
    if (!matches.length) {
      const empty = document.createElement("span");
      empty.className = "country-autocomplete-empty";
      empty.textContent = "No matching countries";
      options.append(empty);
    } else {
      matches.forEach(country => {
        const option = document.createElement("button");
        option.type = "button";
        option.className = "country-autocomplete-option";
        option.setAttribute("role", "option");
        option.textContent = country;
        option.addEventListener("click", () => {
          input.value = country;
          hideOptions();
          input.focus();
          input.dispatchEvent(new Event("change", { bubbles: true }));
        });
        option.addEventListener("keydown", event => {
          if (event.key === "Escape") {
            event.preventDefault();
            hideOptions();
            input.focus();
          } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const choices = Array.from(options.querySelectorAll(".country-autocomplete-option"));
            const index = choices.indexOf(option);
            const nextIndex = event.key === "ArrowDown"
              ? Math.min(index + 1, choices.length - 1)
              : Math.max(index - 1, 0);
            choices[nextIndex].focus();
          }
        });
        options.append(option);
      });
    }
    options.hidden = false;
    input.setAttribute("aria-expanded", "true");
  };

  input.addEventListener("focus", showOptions);
  input.addEventListener("input", showOptions);
  input.addEventListener("keydown", event => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (options.hidden) showOptions();
      const firstOption = options.querySelector(".country-autocomplete-option");
      if (firstOption) firstOption.focus();
    } else if (event.key === "Escape") {
      hideOptions();
    }
  });
  toggle.addEventListener("pointerdown", event => event.preventDefault());
  toggle.addEventListener("click", () => {
    const shouldShow = options.hidden;
    input.focus();
    if (shouldShow) showOptions();
    else hideOptions();
  });
  wrapper.addEventListener("focusout", () => {
    window.setTimeout(() => {
      if (!wrapper.contains(document.activeElement)) hideOptions();
    }, 0);
  });
}

function renderProfiles() {
  const visible = profiles.filter(profileMatches);

  elements.body.replaceChildren();
  visible.forEach((profile, index) => {
    const row = document.createElement("tr");
    row.dataset.profileId = profile.id;
    if (profile.id === highlightedProfileId) row.classList.add("profile-match-highlight");
    row.innerHTML = `
      <td class="profile-row-number">${index + 1}</td>
      <td><input class="profile-inline" data-field="date" type="date" value="${escapeHtml(profile.date)}"></td>
      <td><input class="profile-inline" data-field="country" value="${escapeHtml(profile.country)}"></td>
      <td><button type="button" class="profile-url-copy" title="Click to copy URL">${escapeHtml(profile.profileLink)}</button></td>
      <td>${profile.recruiterLink ? `<a href="${escapeAttribute(profile.recruiterLink)}" target="_blank" rel="noopener noreferrer">${escapeHtml(profile.recruiterLink)}</a>` : ""}</td>
      <td><select class="profile-result" data-field="result">${resultOptions(profile.result)}</select></td>
      <td class="profile-actions"><button type="button" class="remove-profile" data-id="${escapeAttribute(profile.id)}">Delete</button></td>`;

    row.querySelector('[data-field="date"]').addEventListener("change", event => saveInline(profile, "date", event.target));
    const countryControl = row.querySelector('[data-field="country"]');
    setupCountryAutocomplete(countryControl);
    countryControl.addEventListener("change", event => saveInline(profile, "country", event.target));
    const resultControl = row.querySelector('[data-field="result"]');
    applyResultColor(resultControl, profile.result);
    resultControl.addEventListener("change", event => {
      applyResultColor(event.target, event.target.value);
      saveInline(profile, "result", event.target);
    });
    row.querySelector(".profile-url-copy").addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(profile.profileLink);
        setSaveStatus("Profile URL copied", true);
      } catch (error) {
        setSaveStatus(`Could not copy profile URL: ${error.message}`, false);
      }
    });
    row.querySelector(".remove-profile").addEventListener("click", () => deleteProfile(profile));
    elements.body.append(row);
  });

  elements.empty.hidden = visible.length !== 0;
  elements.count.textContent = `${visible.length} profile${visible.length === 1 ? "" : "s"}`;
}

function resultOptions(selected) {
  const options = ["", "Pending", "Failed", "Missed", "Canceled", "Completed", "Passed", "Other"];
  return options.map(value => `<option${value === selected ? " selected" : ""} value="${escapeAttribute(value)}">${value || "Select result"}</option>`).join("");
}

function showProfileInSheet(profile) {
  highlightedProfileId = profile.id;
  profileStatusFilter = "all";
  document.querySelectorAll("[data-profile-filter]").forEach(button => {
    button.classList.toggle("active", button.dataset.profileFilter === "all");
  });
  renderProfiles();

  const row = Array.from(elements.body.querySelectorAll("tr"))
    .find(item => item.dataset.profileId === profile.id);
  if (!row) return;
  row.scrollIntoView({ behavior: "smooth", block: "center" });
}

function checkProfileUrl() {
  const value = elements.newProfileLink.value;
  const target = normalizedLinkedinUrl(elements.newProfileLink.value);
  const matches = profilesMatchingUrl(value);
  elements.newProfileDetails.hidden = true;
  checkedProfileUrl = "";
  elements.newProfileStatus.classList.remove("error");
  elements.newProfileStatus.hidden = false;

  if (matches.length) {
    elements.newProfileStatus.textContent = matches.length === 1
      ? "Profile found in the sheet. Scrolling to it."
      : `${matches.length} profiles match. Scrolling to the first match.`;
    showProfileInSheet(matches[0]);
    return;
  }

  if (!target) {
    elements.newProfileStatus.textContent = "No match found. Enter a complete, valid LinkedIn URL to add it.";
    elements.newProfileStatus.classList.add("error");
    return;
  }

  checkedProfileUrl = target;
  elements.newProfileStatus.textContent = "No matching profile found. Add the details below.";
  elements.newProfileDetails.hidden = false;
}

function resetSheetScroll() {
  elements.sheet.scrollIntoView({ behavior: "smooth", block: "start" });
  elements.tableWrap.scrollTo({ top: 0, behavior: "smooth" });
}

function resetSheetScrollIfNoMatch() {
  if (!profilesMatchingUrl(elements.newProfileLink.value).length) resetSheetScroll();
}

function escapeHtml(value) {
  return String(value || "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
}

function escapeAttribute(value) {
  return escapeHtml(value);
}

async function saveInline(profile, field, control) {
  const updated = { ...profile, [field]: control.value };
  if (field === "profileLink" && !normalizedLinkedinUrl(updated.profileLink)) {
    setSaveStatus("Enter a valid LinkedIn profile URL", false);
    return;
  }
  try {
    setSaveStatus("Saving...", false);
    const data = await requestProfiles("POST", { action: "update", id: profile.id, profile: updated });
    profiles = data.profiles;
    localStorage.setItem(LINKEDIN_PROFILES_KEY, JSON.stringify(profiles));
    setSaveStatus("Saved", true);
    renderProfiles();
  } catch (error) {
    setSaveStatus(error.message, false);
  }
}

async function addProfile(event) {
  event.preventDefault();
  const profile = Object.fromEntries(new FormData(elements.newProfileForm).entries());
  const target = normalizedLinkedinUrl(profile.profileLink);
  if (!target || target !== checkedProfileUrl || profiles.some(item => normalizedLinkedinUrl(item.profileLink) === target)) {
    checkProfileUrl();
    return;
  }

  try {
    const data = await requestProfiles("POST", { profile });
    profiles = data.profiles;
    localStorage.setItem(LINKEDIN_PROFILES_KEY, JSON.stringify(profiles));
    if (data.added === 0) {
      checkProfileUrl();
    } else {
      elements.newProfileForm.reset();
      elements.newProfileForm.elements.date.value = tokyoToday();
      elements.newProfileDetails.hidden = true;
      checkedProfileUrl = "";
      elements.newProfileStatus.textContent = "Profile saved to the database and sheet.";
      elements.newProfileStatus.classList.remove("error");
      const addedProfile = profiles.find(item => normalizedLinkedinUrl(item.profileLink) === target);
      if (addedProfile) showProfileInSheet(addedProfile);
    }
    elements.newProfileStatus.hidden = false;
  } catch (error) {
    elements.newProfileStatus.textContent = error.message;
    elements.newProfileStatus.classList.add("error");
    elements.newProfileStatus.hidden = false;
  }
}

async function deleteProfile(profile) {
  if (!window.confirm("Delete this profile?")) return;
  try {
    setSaveStatus("Deleting...", false);
    const data = await requestProfiles("DELETE", { profileLink: profile.profileLink });
    profiles = data.profiles;
    localStorage.setItem(LINKEDIN_PROFILES_KEY, JSON.stringify(profiles));
    setSaveStatus("Deleted", true);
    renderProfiles();
  } catch (error) {
    setSaveStatus(error.message, false);
  }
}

function parseProfileCsv(text) {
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
  if (!rows.length) return [];

  const headers = rows.shift().map(value => value.toLowerCase().replace(/[^a-z0-9]/g, ""));
  const index = names => headers.findIndex(value => names.includes(value));
  const dateIndex = index(["date"]);
  const countryIndex = index(["country"]);
  const profileIndex = index(["profile", "profilelink", "linkedin", "linkedinurl"]);
  const recruiterIndex = index(["recruiter", "recruiterlinkedinlink", "recruiterlink"]);
  const resultIndex = index(["result", "status"]);

  return rows.map(row => ({
    date: dateIndex >= 0 ? (row[dateIndex] || "").trim() : "",
    country: countryIndex >= 0 ? (row[countryIndex] || "").trim() : "",
    profileLink: profileIndex >= 0 ? (row[profileIndex] || "").trim() : "",
    recruiterLink: recruiterIndex >= 0 ? (row[recruiterIndex] || "").trim() : "",
    result: resultIndex >= 0 ? (row[resultIndex] || "").trim() : ""
  })).filter(profile => normalizedLinkedinUrl(profile.profileLink));
}

async function importProfileSheet(event) {
  const file = event.target.files[0];
  if (!file) return;
  try {
    const incoming = parseProfileCsv(await file.text());
    if (!incoming.length) throw new Error("No valid LinkedIn profile rows were found.");
    const data = await requestProfiles("POST", { profiles: incoming });
    profiles = data.profiles;
    localStorage.setItem(LINKEDIN_PROFILES_KEY, JSON.stringify(profiles));
    setSaveStatus(`Imported ${data.added} profile${data.added === 1 ? "" : "s"} (${data.duplicates} duplicate${data.duplicates === 1 ? "" : "s"})`, true);
    renderProfiles();
  } catch (error) {
    setSaveStatus(error.message, false);
  } finally {
    event.target.value = "";
  }
}

function exportProfiles() {
  const quote = value => `"${String(value || "").replace(/"/g, '""')}"`;
  const rows = [["Date", "Country", "Profile Link", "Recruiter LinkedIn Link", "Result"], ...profiles.map(profile =>
    [profile.date, profile.country, profile.profileLink, profile.recruiterLink, profile.result])];
  const blob = new Blob(["\uFEFF" + rows.map(row => row.map(quote).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "linkedin-profiles.csv";
  link.click();
  URL.revokeObjectURL(url);
}

function showLogin(message = "") {
  if (refreshTimer) {
    window.clearInterval(refreshTimer);
    refreshTimer = null;
  }
  elements.page.hidden = true;
  elements.loginPage.hidden = false;
  elements.loginStatus.textContent = message;
  elements.loginStatus.hidden = !message;
}

function showWorkspace() {
  elements.loginPage.hidden = true;
  elements.page.hidden = false;
  if (refreshTimer) return;
  refreshProfiles();
  refreshTimer = window.setInterval(() => refreshProfiles(), 5000);
}

async function checkSession() {
  try {
    const response = await fetch("/api/auth", { cache: "no-store" });
    const data = await readApiResponse(response, "Sign-in API");
    if (!response.ok) throw new Error(data.error || "Could not check the sign-in status.");
    elements.logoutButton.hidden = !data.authRequired;
    if (data.authenticated) showWorkspace();
    else showLogin();
  } catch (error) {
    showLogin(error.message);
  }
}

async function signIn(event) {
  event.preventDefault();
  elements.loginStatus.hidden = true;
  const button = elements.loginForm.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const response = await fetch("/api/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: elements.loginPassword.value }),
      cache: "no-store"
    });
    const data = await readApiResponse(response, "Sign-in API");
    if (!response.ok) throw new Error(data.error || "Sign-in failed.");
    elements.loginForm.reset();
    showWorkspace();
  } catch (error) {
    showLogin(error.message);
  } finally {
    button.disabled = false;
  }
}

async function signOut() {
  try {
    const response = await fetch("/api/auth", { method: "DELETE", cache: "no-store" });
    if (!response.ok) throw new Error("Could not sign out.");
    showLogin();
  } catch (error) {
    setSaveStatus(error.message, false);
  }
}

function init() {
  elements.loginForm.addEventListener("submit", signIn);
  elements.logoutButton.addEventListener("click", signOut);
  elements.newProfileForm.elements.date.value = tokyoToday();
  setupCountryAutocomplete(elements.newProfileForm.elements.country);
  elements.newProfileLink.addEventListener("input", () => {
    checkedProfileUrl = "";
    highlightedProfileId = "";
    elements.body.querySelectorAll(".profile-match-highlight").forEach(row => row.classList.remove("profile-match-highlight"));
    elements.newProfileDetails.hidden = true;
    elements.newProfileStatus.hidden = true;
    elements.newProfileStatus.classList.remove("error");
  });
  elements.newProfileLink.addEventListener("change", checkProfileUrl);
  elements.newProfileLink.addEventListener("keydown", event => {
    if (event.key === "Enter") {
      event.preventDefault();
      checkProfileUrl();
    }
  });
  elements.newProfileLink.addEventListener("blur", () => window.setTimeout(resetSheetScrollIfNoMatch, 150));
  elements.newProfileForm.addEventListener("submit", addProfile);
  elements.export.addEventListener("click", exportProfiles);
  elements.file.addEventListener("change", importProfileSheet);
  document.querySelectorAll("[data-profile-filter]").forEach(button => {
    button.addEventListener("click", () => {
      document.querySelectorAll("[data-profile-filter]").forEach(item => item.classList.remove("active"));
      button.classList.add("active");
      profileStatusFilter = button.dataset.profileFilter;
      renderProfiles();
    });
  });

  checkSession();
}

init();
