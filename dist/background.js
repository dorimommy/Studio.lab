"use strict";
(() => {
  // src/background/config.ts
  var StudioLabAccountConfig = Object.freeze({
    url: "https://jkozjzitetlhbtacvuby.supabase.co",
    publishableKey: "sb_publishable_e0lNT9SyUq_R38lyMToMWQ_gbFh7koL"
  });

  // src/background/vault.ts
  function createVault(indexedDB2) {
    let pending = null;
    function open() {
      if (!indexedDB2) return Promise.reject(new Error("Private account storage is unavailable."));
      if (!pending) {
        pending = new Promise((resolve, reject) => {
          const request = indexedDB2.open("studio-lab-account", 1);
          request.onupgradeneeded = () => request.result.createObjectStore("private");
          request.onsuccess = () => {
            const db = request.result;
            db.onversionchange = () => {
              db.close();
              pending = null;
            };
            db.onclose = () => {
              pending = null;
            };
            resolve(db);
          };
          request.onerror = () => {
            pending = null;
            reject(new Error("Private account storage is unavailable."));
          };
          request.onblocked = () => {
            pending = null;
            reject(new Error("Close other account pages and retry."));
          };
        });
      }
      return pending;
    }
    async function transact(mode, operation, retried = false) {
      const db = await open();
      let transaction;
      try {
        transaction = db.transaction("private", mode);
      } catch (error) {
        if (!retried && error?.name === "InvalidStateError") {
          pending = null;
          return transact(mode, operation, true);
        }
        throw new Error("Could not save the private account session.");
      }
      return new Promise((resolve, reject) => {
        const request = operation(transaction.objectStore("private"));
        let value;
        request.onsuccess = () => {
          value = request.result;
        };
        transaction.oncomplete = () => resolve(value);
        transaction.onabort = transaction.onerror = () => reject(new Error("Could not save the private account session."));
      });
    }
    return Object.freeze({
      get: () => transact("readonly", (store) => store.get("account")),
      set: (value) => transact("readwrite", (store) => store.put(value, "account")),
      delete: () => transact("readwrite", (store) => store.delete("account"))
    });
  }

  // src/background/schema.ts
  var DEFAULTS = Object.freeze({
    responseRecoveryEnabled: true,
    optimizerEnabled: false,
    optimizerMode: "smart",
    keepLast: 15,
    autoKeep: true,
    scrollBottomEnabled: true,
    wordCounterEnabled: true,
    textFormatterEnabled: true,
    modernWebChatEnabled: false,
    cleanerEnabled: false,
    draftSaverEnabled: true,
    telemetryBlockerEnabled: true,
    cleanerTips: true,
    cleanerBanners: true,
    cleanerHallucinations: true,
    cleanerFeedback: true,
    cleanerSuggestions: true
  });
  var KEYS = Object.freeze(Object.keys(DEFAULTS));
  function plain(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value) && Object.prototype.toString.call(value) === "[object Object]";
  }
  function sanitizeSettings(value, options = {}) {
    const strict = options.strict === true;
    let record;
    if (!plain(value)) {
      if (strict) throw new Error("Settings must be an object.");
      record = {};
    } else {
      record = value;
    }
    if (strict && (Object.keys(record).some((key) => !KEYS.includes(key)) || JSON.stringify(record).length > 8192)) {
      throw new Error("Unsupported settings fields.");
    }
    const result = { ...DEFAULTS };
    for (const key of KEYS) {
      if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
      const item = record[key];
      const valid = key === "keepLast" ? Number.isInteger(item) && item >= 2 && item <= 500 : key === "optimizerMode" ? item === "smart" || item === "hard" : typeof item === "boolean";
      if (!valid) {
        if (strict) throw new Error("Invalid setting: " + key);
        if (key === "keepLast" && typeof item === "number" && Number.isFinite(item)) {
          result[key] = Math.max(2, Math.min(500, Math.round(item)));
        }
        continue;
      }
      result[key] = item;
    }
    return result;
  }
  function validateConfig(value) {
    if (!plain(value) || typeof value.url !== "string" || typeof value.publishableKey !== "string") {
      throw new Error("Enter a Supabase project URL and publishable key.");
    }
    let url;
    try {
      url = new URL(value.url.trim());
    } catch (_) {
      throw new Error("Invalid Supabase project URL.");
    }
    if (url.protocol !== "https:" || !/^[a-z0-9]+(?:-[a-z0-9]+)*\.supabase\.co$/.test(url.hostname) || url.username || url.password || url.port || url.pathname !== "/" || url.search || url.hash) {
      throw new Error("Use an HTTPS project URL such as https://your-project.supabase.co.");
    }
    const publishableKey = value.publishableKey.trim();
    if (!/^sb_publishable_[A-Za-z0-9_-]{10,200}$/.test(publishableKey)) {
      throw new Error("Use a publishable key beginning with sb_publishable_. Never enter a secret or service_role key.");
    }
    return { url: url.origin, publishableKey };
  }
  function equalSettings(a, b) {
    if (!a || !b) return a === b;
    return KEYS.every((key) => a[key] === b[key]);
  }
  function mergeSettings(base, local, remote) {
    const settings = {};
    const conflicts = [];
    for (const key of KEYS) {
      const left = local[key], right = remote[key], before = base[key];
      if (left === right || right === before) settings[key] = left;
      else if (left === before) settings[key] = right;
      else {
        settings[key] = left;
        conflicts.push(key);
      }
    }
    return { settings, conflicts };
  }

  // src/background/catalog-schema.ts
  var LIMITS = Object.freeze({
    title: 80,
    description: 500,
    tags: 5,
    tag: 24,
    author: 60,
    prompt: 16e3,
    owned: 100,
    installed: 100,
    page: 20,
    query: 100
  });
  var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  var COLORS = Object.freeze(["background", "surface", "text", "muted", "accent", "accentText", "border"]);
  var META = Object.freeze([
    "id",
    "kind",
    "title",
    "description",
    "tags",
    "author_name",
    "visibility",
    "revision",
    "created_at",
    "updated_at"
  ]);
  var LEGACY_DEFAULT_THEMES = Object.freeze({
    dark: Object.freeze({
      version: 1,
      mode: "dark",
      colors: Object.freeze({
        background: "#191919",
        surface: "#252525",
        text: "#d4d4d4",
        muted: "#8c8c8c",
        accent: "#87a9ff",
        accentText: "#062e6f",
        border: "#888d94"
      })
    }),
    light: Object.freeze({
      version: 1,
      mode: "light",
      colors: Object.freeze({
        background: "#ffffff",
        surface: "#fcfcfc",
        text: "#1b1b1e",
        muted: "#565b61",
        accent: "#185abc",
        accentText: "#ffffff",
        border: "#747775"
      })
    })
  });
  var THEME_TOKENS = Object.freeze([
    "--sl-mwc-surface",
    "--sl-mwc-raised",
    "--sl-mwc-hover",
    "--sl-mwc-border",
    "--sl-mwc-text",
    "--sl-mwc-muted",
    "--sl-mwc-accent",
    "--color-v3-primary",
    "--color-v3-surface",
    "--color-v3-surface-container-high",
    "--color-v3-surface-container-highest",
    "--color-v3-text",
    "--color-v3-text-subtle",
    "--color-v3-text-var"
  ]);
  var THEME_OPACITY_TOKENS = Object.freeze([
    "--sl-mwc-surface",
    "--sl-mwc-raised",
    "--sl-mwc-hover",
    "--color-v3-surface",
    "--color-v3-surface-container-high",
    "--color-v3-surface-container-highest"
  ]);
  var THEME_CANVAS = Object.freeze({ dark: "#191919", light: "#ffffff" });
  function themeDefaults(mode) {
    const dark = mode === "dark";
    return Object.freeze({
      version: 2,
      mode,
      tokens: Object.freeze({
        "--sl-mwc-surface": dark ? "#191919" : "#ffffff",
        "--sl-mwc-raised": dark ? "#1e1f20" : "#f4f5f7",
        "--sl-mwc-hover": dark ? "#323232" : "#e9ebef",
        "--sl-mwc-border": "transparent",
        "--sl-mwc-text": dark ? "#e3e3e3" : "#1b1b1e",
        "--sl-mwc-muted": dark ? "#b0b0b0" : "#565b61",
        "--sl-mwc-accent": dark ? "#8ab4f8" : "#185abc",
        "--color-v3-primary": dark ? "#8ab4f8" : "#185abc",
        "--color-v3-surface": THEME_CANVAS[mode],
        "--color-v3-surface-container-high": dark ? "#252525" : "#fcfcfc",
        "--color-v3-surface-container-highest": dark ? "#2a2a2a" : "#f4f5f5",
        "--color-v3-text": dark ? "#d4d4d4" : "#1b1b1e",
        "--color-v3-text-subtle": dark ? "#8c8c8c" : "#565b61",
        "--color-v3-text-var": dark ? "#8c8c8c" : "#565b61"
      }),
      opacity: Object.freeze(Object.fromEntries(THEME_OPACITY_TOKENS.map((name) => [name, 1])))
    });
  }
  var DEFAULT_THEMES = Object.freeze({
    dark: themeDefaults("dark"),
    light: themeDefaults("light")
  });
  function plain2(value) {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
    const proto = Object.getPrototypeOf(value);
    return proto === null || proto === Object.prototype;
  }
  function exact(value, keys, required = keys) {
    if (!plain2(value) || Object.keys(value).some((key) => !keys.includes(key)) || required.some((key) => !Object.prototype.hasOwnProperty.call(value, key))) {
      throw new Error("Unsupported document fields.");
    }
  }
  function text(value, maximum, label, optional = false) {
    if (typeof value !== "string" || value.length > maximum || /[\u0000-\u001f\u007f]/.test(value)) {
      throw new Error(label + " must be plain text, up to " + maximum + " characters.");
    }
    const result = value.trim();
    if (!optional && !result) throw new Error(label + " is required.");
    return result;
  }
  function luminance(color) {
    const values = [1, 3, 5].map((offset) => parseInt(color.slice(offset, offset + 2), 16) / 255).map((value) => value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4));
    return values[0] * 0.2126 + values[1] * 0.7152 + values[2] * 0.0722;
  }
  function contrast(left, right) {
    const a = luminance(left), b = luminance(right);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  }
  function composite(color, opacity, under) {
    return "#" + [1, 3, 5].map((offset) => Math.round(
      parseInt(color.slice(offset, offset + 2), 16) * opacity + parseInt(under.slice(offset, offset + 2), 16) * (1 - opacity)
    ).toString(16).padStart(2, "0")).join("");
  }
  function compositedSurfaces(theme) {
    const t = theme.tokens, a = theme.opacity;
    const page = composite(t["--color-v3-surface"], a["--color-v3-surface"], THEME_CANVAS[theme.mode]);
    const surface = composite(t["--sl-mwc-surface"], a["--sl-mwc-surface"], page);
    const high = composite(t["--color-v3-surface-container-high"], a["--color-v3-surface-container-high"], surface);
    return {
      "--color-v3-surface": page,
      "--sl-mwc-surface": surface,
      "--sl-mwc-raised": composite(t["--sl-mwc-raised"], a["--sl-mwc-raised"], surface),
      "--sl-mwc-hover": composite(t["--sl-mwc-hover"], a["--sl-mwc-hover"], surface),
      "--color-v3-surface-container-high": high,
      "--color-v3-surface-container-highest": composite(t["--color-v3-surface-container-highest"], a["--color-v3-surface-container-highest"], high)
    };
  }
  function validateThemeV2(value) {
    exact(value, ["version", "mode", "tokens", "opacity"]);
    if (value.version !== 2 || !["dark", "light"].includes(value.mode)) throw new Error("Unsupported theme version or mode.");
    exact(value.tokens, THEME_TOKENS);
    exact(value.opacity, THEME_OPACITY_TOKENS);
    const tokens = {};
    const opacity = {};
    for (const name of THEME_TOKENS) {
      const color = value.tokens[name];
      if (name === "--sl-mwc-border") {
        if (color !== "transparent") throw new Error("Theme outlines must remain transparent.");
      } else if (typeof color !== "string" || !/^#[0-9a-f]{6}$/i.test(color)) {
        throw new Error("Theme colors must use six-digit HEX values.");
      }
      tokens[name] = color.toLowerCase();
    }
    for (const name of THEME_OPACITY_TOKENS) {
      const amount = value.opacity[name];
      if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0 || amount > 1) {
        throw new Error("Background opacity must be between 0 and 100%.");
      }
      opacity[name] = amount;
    }
    const clean = { version: 2, mode: value.mode, tokens, opacity };
    const surfaces = Object.values(compositedSurfaces(clean));
    for (const name of ["--sl-mwc-text", "--sl-mwc-accent", "--color-v3-text", "--color-v3-primary"]) {
      if (surfaces.some((surface) => contrast(tokens[name], surface) < 4.5)) {
        throw new Error("Text and links need 4.5:1 contrast against the visible backgrounds, including transparency.");
      }
    }
    for (const name of ["--sl-mwc-muted", "--color-v3-text-subtle", "--color-v3-text-var"]) {
      if (surfaces.some((surface) => contrast(tokens[name], surface) < 3)) {
        throw new Error("Secondary text needs 3:1 contrast against the visible backgrounds, including transparency.");
      }
    }
    return clean;
  }
  function validateTheme(value) {
    if (plain2(value) && value.version === 2) return validateThemeV2(value);
    exact(value, ["version", "mode", "colors"]);
    if (value.version !== 1 || !["dark", "light"].includes(value.mode)) throw new Error("Unsupported theme version or mode.");
    exact(value.colors, COLORS);
    const colors = {};
    for (const name of COLORS) {
      if (typeof value.colors[name] !== "string" || !/^#[0-9a-f]{6}$/i.test(value.colors[name])) {
        throw new Error("Theme colors must use six-digit HEX values.");
      }
      colors[name] = value.colors[name].toLowerCase();
    }
    for (const surface of ["background", "surface"]) {
      for (const foreground of ["text", "muted", "accent"]) {
        if (contrast(colors[foreground], colors[surface]) < 4.5) {
          throw new Error("Text, secondary text and accent need at least 4.5:1 contrast against both backgrounds.");
        }
      }
      if (contrast(colors.border, colors[surface]) < 3) {
        throw new Error("Control borders need at least 3:1 contrast against both backgrounds.");
      }
    }
    if (contrast(colors.accentText, colors.accent) < 4.5) throw new Error("Accent text needs at least 4.5:1 contrast.");
    return { version: 1, mode: value.mode, colors };
  }
  function validatePrompt(value) {
    exact(value, ["version", "text"]);
    if (value.version !== 1 || typeof value.text !== "string" || !value.text.trim() || value.text.length > LIMITS.prompt || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value.text)) {
      throw new Error("System instructions must contain plain text, up to 16,000 characters.");
    }
    return { version: 1, text: value.text };
  }
  function validateDraft(value) {
    exact(
      value,
      ["id", "kind", "title", "description", "tags", "author_name", "visibility", "payload"],
      ["kind", "title", "description", "tags", "author_name", "visibility", "payload"]
    );
    if (value.id !== void 0 && value.id !== null && !UUID.test(value.id)) throw new Error("Invalid document id.");
    if (!["theme", "prompt"].includes(value.kind) || !["private", "public"].includes(value.visibility)) {
      throw new Error("Choose a valid document type and visibility.");
    }
    if (!Array.isArray(value.tags) || value.tags.length > LIMITS.tags) throw new Error("Use no more than five tags.");
    const tags = value.tags.map((tag) => text(tag, LIMITS.tag, "Tag").toLowerCase());
    if (new Set(tags).size !== tags.length) throw new Error("Tags must be unique.");
    const author_name = text(value.author_name, LIMITS.author, "Public author name", value.visibility !== "public");
    if (author_name.includes("@")) throw new Error("Use a public alias instead of an email address.");
    return {
      ...value.id ? { id: value.id.toLowerCase() } : {},
      kind: value.kind,
      title: text(value.title, LIMITS.title, "Title"),
      description: text(value.description, LIMITS.description, "Description", true),
      tags,
      author_name,
      visibility: value.visibility,
      payload: value.kind === "theme" ? validateTheme(value.payload) : validatePrompt(value.payload)
    };
  }
  function sanitizeAsset(value, options = {}) {
    const metadata = options.metadata === true;
    exact(value, metadata ? META : [...META, "payload"]);
    if (!UUID.test(value.id || "") || !Number.isSafeInteger(value.revision) || value.revision < 1 || !["created_at", "updated_at"].every((key) => typeof value[key] === "string" && Number.isFinite(Date.parse(value[key])))) {
      throw new Error("Invalid document record.");
    }
    const draft = validateDraft({
      id: value.id,
      kind: value.kind,
      title: value.title,
      description: value.description,
      tags: value.tags,
      author_name: value.author_name,
      visibility: value.visibility,
      payload: metadata ? value.kind === "theme" ? DEFAULT_THEMES.dark : { version: 1, text: "Metadata" } : value.payload
    });
    if (metadata) delete draft.payload;
    return {
      ...draft,
      id: draft.id,
      revision: value.revision,
      created_at: value.created_at,
      updated_at: value.updated_at
    };
  }
  function validateQuery(value = {}) {
    if (!plain2(value)) throw new Error("Invalid search request.");
    const query = text(value.query === void 0 ? "" : value.query, LIMITS.query, "Search", true);
    const kind = value.kind === void 0 ? "all" : value.kind;
    if (!["all", "theme", "prompt"].includes(kind)) throw new Error("Choose themes, prompts or all documents.");
    const offset = value.offset === void 0 ? 0 : value.offset;
    const limit = value.limit === void 0 ? LIMITS.page : value.limit;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1e4 || !Number.isInteger(limit) || limit < 1 || limit > LIMITS.page) {
      throw new Error("Invalid result page.");
    }
    return { query, kind, offset, limit };
  }

  // src/background/social-schema.ts
  var PROFILE_KEYS = [
    "id",
    "nickname",
    "handle",
    "revision",
    "created_at",
    "updated_at",
    "followers",
    "followingCount",
    "publications",
    "following",
    "self"
  ];
  function plain3(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
  }
  function exact2(value, keys) {
    if (!plain3(value) || Object.keys(value).length !== keys.length || keys.some((key) => !Object.hasOwn(value, key))) {
      throw new Error("Unsupported profile fields.");
    }
  }
  function id(value) {
    if (typeof value !== "string" || !UUID.test(value)) throw new Error("Choose a valid profile or item.");
    return value.toLowerCase();
  }
  function nickname(value) {
    if (typeof value !== "string" || value.length > 60 || /[\u0000-\u001f\u007f@]/.test(value) || !value.trim()) {
      throw new Error("Choose a nickname of 1\u201360 characters; email addresses are not public nicknames.");
    }
    return value.trim();
  }
  function handle(value) {
    if (typeof value !== "string" || !/^[a-z][a-z0-9_]{2,23}$/.test(value)) {
      throw new Error("Your tag must use 3\u201324 lowercase letters, numbers or underscores, starting with a letter.");
    }
    return value;
  }
  function revision(value) {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value >= Number.MAX_SAFE_INTEGER) {
      throw new Error("Reload the profile before saving.");
    }
    return value;
  }
  function sanitizeBadges(value) {
    exact2(value, ["verified", "staff", "moderator"]);
    for (const flag of Object.values(value)) if (typeof flag !== "boolean") throw new Error("Invalid profile badge.");
    return { verified: value.verified, staff: value.staff, moderator: value.moderator };
  }
  function sanitizeProfile(value) {
    exact2(value, Object.hasOwn(value || {}, "badges") ? [...PROFILE_KEYS, "badges"] : PROFILE_KEYS);
    const profileId = id(value.id);
    const profileNickname = nickname(value.nickname);
    const profileHandle = handle(value.handle);
    const profileRevision = revision(value.revision);
    if (profileRevision < 1 || profileNickname !== value.nickname) throw new Error("Invalid profile record.");
    for (const key of ["created_at", "updated_at"]) {
      if (typeof value[key] !== "string" || !Number.isFinite(Date.parse(value[key]))) throw new Error("Invalid profile date.");
    }
    for (const key of ["followers", "followingCount", "publications"]) {
      if (!Number.isSafeInteger(value[key]) || value[key] < 0) throw new Error("Invalid profile count.");
    }
    for (const key of ["following", "self"]) {
      if (typeof value[key] !== "boolean") throw new Error("Invalid profile relationship.");
    }
    if (value.self && value.following) throw new Error("A profile cannot follow itself.");
    return {
      id: profileId,
      nickname: profileNickname,
      handle: profileHandle,
      revision: profileRevision,
      created_at: value.created_at,
      updated_at: value.updated_at,
      followers: value.followers,
      followingCount: value.followingCount,
      publications: value.publications,
      following: value.following,
      self: value.self,
      badges: value.badges === void 0 ? { verified: false, staff: false, moderator: false } : sanitizeBadges(value.badges)
    };
  }
  function memberText(value, minimum, maximum, label) {
    if (typeof value !== "string" || value.trim() !== value || value.length < minimum || value.length > maximum || /[\u0000-\u001f\u007f]/.test(value)) {
      throw new Error(label + " must contain " + minimum + "\u2013" + maximum + " characters on one line.");
    }
    return value;
  }
  function memberDate(value, nullable = false) {
    if (nullable && value === null) return null;
    if (typeof value !== "string" || value.length > 100 || !Number.isFinite(Date.parse(value))) throw new Error("Invalid membership date.");
    return value;
  }
  function sanitizeApplication(value) {
    if (value === null) return null;
    exact2(value, ["status", "message", "submitted_at", "reviewed_at", "response"]);
    if (!["pending", "approved", "rejected"].includes(value.status)) throw new Error("Invalid application status.");
    const result = {
      status: value.status,
      message: memberText(value.message, 20, 2e3, "Application"),
      submitted_at: memberDate(value.submitted_at),
      reviewed_at: memberDate(value.reviewed_at, true),
      response: memberText(value.response, 0, 500, "Response")
    };
    if (result.status === "pending" !== (result.reviewed_at === null)) throw new Error("Invalid application review.");
    return result;
  }
  function sanitizeMembership(value) {
    exact2(value, ["capabilities", "verification", "application"]);
    exact2(value.capabilities, ["owner", "moderate"]);
    exact2(value.verification, ["active", "expires_at", "price_usd_month", "billing_ready"]);
    const { owner, moderate } = value.capabilities;
    const { active, expires_at, price_usd_month, billing_ready } = value.verification;
    if ([owner, moderate, active, billing_ready].some((flag) => typeof flag !== "boolean") || owner && !moderate || price_usd_month !== 1) {
      throw new Error("Invalid membership permissions.");
    }
    const expiry = memberDate(expires_at, true);
    if (active && expiry === null) throw new Error("Invalid paid membership.");
    return {
      capabilities: { owner, moderate },
      verification: { active, expires_at: expiry, price_usd_month: 1, billing_ready },
      application: sanitizeApplication(value.application)
    };
  }
  function sanitizeModeration(value) {
    exact2(value, ["id", "removed", "reason", "removed_at", "restored_at", "can_restore"]);
    if (typeof value.removed !== "boolean" || typeof value.can_restore !== "boolean" || value.can_restore && !value.removed) {
      throw new Error("Invalid moderation permissions.");
    }
    const result = {
      id: id(value.id),
      removed: value.removed,
      reason: memberText(value.reason, value.removed ? 10 : 0, 500, "Reason"),
      removed_at: memberDate(value.removed_at, true),
      restored_at: memberDate(value.restored_at, true),
      can_restore: value.can_restore
    };
    if (result.removed && result.removed_at === null) throw new Error("Invalid moderation removal.");
    return result;
  }
  function sanitizeItem(value) {
    exact2(value, ["id", "likes", "liked", "saved", "author"]);
    if (!Number.isSafeInteger(value.likes) || value.likes < 0 || typeof value.liked !== "boolean" || typeof value.saved !== "boolean") {
      throw new Error("Invalid item reactions.");
    }
    return {
      id: id(value.id),
      likes: value.likes,
      liked: value.liked,
      saved: value.saved,
      author: value.author === null ? null : sanitizeProfile(value.author)
    };
  }
  function ids(value) {
    if (!Array.isArray(value) || value.length < 1 || value.length > LIMITS.page) throw new Error("Choose up to 20 items.");
    const values = value.map(id);
    if (new Set(values).size !== values.length) throw new Error("Each item may appear only once.");
    return values;
  }
  var applicationMessage = (value) => memberText(value, 20, 2e3, "Application");
  var reviewResponse = (value) => memberText(value, 0, 500, "Response");
  var moderationReason = (value) => memberText(value, 10, 500, "Reason");

  // src/background/service.ts
  var UUID2 = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  var ALARM = "sl-account-sync";
  var COMMANDS = /* @__PURE__ */ new Set([
    "status",
    "login",
    "logout",
    "logoutAll",
    "sync",
    "resolve",
    "pause",
    "resume",
    "deleteCloud",
    "deleteAccount",
    "export"
  ]);
  var CATALOG_COMMANDS = /* @__PURE__ */ new Set([
    "catalogList",
    "catalogSearch",
    "catalogGet",
    "catalogSave",
    "catalogDelete",
    "catalogInstall",
    "catalogUse",
    "catalogLocal",
    "catalogRemove",
    "catalogResetTheme"
  ]);
  var SOCIAL_COMMANDS = /* @__PURE__ */ new Set([
    "profileGet",
    "profileUpdate",
    "profileFollow",
    "catalogSocialGet",
    "catalogLike",
    "catalogBookmark",
    "catalogSavedList",
    "profileAssets"
  ]);
  var MEMBERSHIP_COMMANDS = /* @__PURE__ */ new Set([
    "membershipGet",
    "profileLookup",
    "moderatorApply",
    "moderatorApplications",
    "moderatorReview",
    "roleSet",
    "catalogModerate",
    "catalogModeration",
    "removedCatalog"
  ]);
  var AccountError = class extends Error {
    code;
    constructor(code, message) {
      super(message);
      this.code = code;
    }
  };
  function failure(code, message) {
    return new AccountError(code, message);
  }
  function parseCallback(raw, expected, state) {
    let url;
    try {
      url = new URL(raw);
    } catch (_) {
      throw failure("invalid_callback", "The sign-in response was invalid. Please retry.");
    }
    const target = new URL(expected);
    if (url.origin !== target.origin || url.pathname !== target.pathname || url.hash || url.searchParams.getAll("sl_state").length !== 1 || url.searchParams.get("sl_state") !== state) {
      throw failure("invalid_callback", "The sign-in response did not match this request. Please retry.");
    }
    if (url.searchParams.has("error")) throw failure("login_cancelled", "Sign-in was cancelled or denied.");
    const codes = url.searchParams.getAll("code");
    if (codes.length !== 1 || !/^[A-Za-z0-9._~-]{8,2048}$/.test(codes[0])) {
      throw failure("invalid_callback", "No valid sign-in code was returned. Please retry.");
    }
    return codes[0];
  }
  function createService(options) {
    const chrome2 = options.chrome, fetch2 = options.fetch, crypto2 = options.crypto, vault = options.vault;
    const fixedConfig = options.config ? validateConfig(options.config) : null;
    const now = options.now || Date.now;
    const schedule = options.setTimeout || setTimeout, cancel = options.clearTimeout || clearTimeout;
    let data, loading, chain = Promise.resolve();
    let debounce = null;
    let transientError = null;
    let stateOverride = null;
    function serialize(work) {
      const result = chain.then(work);
      chain = result.catch(() => {
      });
      return result;
    }
    async function load() {
      if (!loading) {
        loading = (async () => {
          const stored = await vault.get();
          data = stored?.version === 1 ? stored : {
            version: 1,
            config: fixedConfig ? { ...fixedConfig } : null,
            session: null,
            binding: null,
            profiles: {},
            localOwner: null
          };
          data.profiles ||= {};
          let changed = false;
          if ((data.config?.url || null) !== (fixedConfig?.url || null)) {
            data.session = null;
            data.binding = null;
            data.profiles = {};
            data.localOwner = null;
            changed = true;
          }
          if (data.config?.url !== fixedConfig?.url || data.config?.publishableKey !== fixedConfig?.publishableKey) changed = true;
          data.config = fixedConfig ? { ...fixedConfig } : null;
          if (data.session && (!UUID2.test(data.session.user?.id || "") || typeof data.session.access_token !== "string" || typeof data.session.refresh_token !== "string" || !Number.isFinite(data.session.expires_at))) {
            data.session = null;
            data.binding = null;
            changed = true;
          }
          if (changed) await persist();
        })().catch((error) => {
          loading = null;
          throw error;
        });
      }
      await loading;
    }
    async function persist() {
      await vault.set(data);
    }
    async function readLocal() {
      const stored = await chrome2.storage.local.get(["slState"]);
      return sanitizeSettings(stored.slState);
    }
    async function applyLocal(settings) {
      const clean = sanitizeSettings(settings, { strict: true });
      const stored = await chrome2.storage.local.get(["slState"]);
      const current = stored.slState && typeof stored.slState === "object" && !Array.isArray(stored.slState) ? stored.slState : {};
      await chrome2.storage.local.set({ slState: { ...current, ...clean } });
    }
    function userView(user) {
      if (!user || !UUID2.test(user.id || "")) throw failure("invalid_session", "The account session was invalid. Sign in again.");
      return {
        id: user.id,
        email: typeof user.email === "string" ? user.email.slice(0, 254) : "",
        name: typeof user.user_metadata?.full_name === "string" ? user.user_metadata.full_name.slice(0, 120) : typeof user.user_metadata?.name === "string" ? user.user_metadata.name.slice(0, 120) : ""
      };
    }
    function sessionView(result, user) {
      if (typeof result?.access_token !== "string" || !result.access_token || result.access_token.length > 16384 || typeof result.refresh_token !== "string" || !result.refresh_token || result.refresh_token.length > 4096 || !Number.isFinite(result.expires_in) || result.expires_in < 1 || result.expires_in > 86400) {
        throw failure("invalid_session", "The account session was invalid. Sign in again.");
      }
      return {
        access_token: result.access_token,
        refresh_token: result.refresh_token,
        expires_at: Math.floor(now() / 1e3) + result.expires_in,
        user: userView(user),
        needsVerification: false
      };
    }
    async function permissionGranted() {
      return !!(data.config && await chrome2.permissions.contains({ origins: [data.config.url + "/*"] }));
    }
    async function request(path, settings = {}) {
      if (!data.config) throw failure("not_configured", "Connect a Supabase project first.");
      if (!await permissionGranted()) throw failure("permission_required", "Allow access to the connected Supabase project and retry.");
      const controller = new AbortController();
      const timeout = schedule(() => controller.abort(), 12e3);
      let response;
      try {
        try {
          response = await fetch2(data.config.url + path, {
            method: settings.method || "GET",
            headers: {
              apikey: data.config.publishableKey,
              ...settings.token ? { Authorization: "Bearer " + settings.token } : {},
              ...settings.body !== void 0 ? { "Content-Type": "application/json" } : {}
            },
            ...settings.body !== void 0 ? { body: JSON.stringify(settings.body) } : {},
            credentials: "omit",
            referrerPolicy: "no-referrer",
            cache: "no-store",
            redirect: "error",
            signal: controller.signal
          });
        } catch (_) {
          throw failure("offline", "Could not reach the account service. Local settings are saved; retry when connected.");
        }
        let payload = null;
        try {
          if (response.status !== 204) {
            if (Number(response.headers?.get("content-length")) > 131072) throw new Error("large");
            if (response.body?.getReader) {
              const reader = response.body.getReader();
              const chunks = [];
              let bytes = 0;
              try {
                while (true) {
                  const part = await reader.read();
                  if (part.done) break;
                  bytes += part.value.byteLength;
                  if (bytes > 131072) {
                    controller.abort();
                    throw new Error("large");
                  }
                  chunks.push(part.value);
                }
                const joined = new Uint8Array(bytes);
                let offset = 0;
                for (const chunk of chunks) {
                  joined.set(chunk, offset);
                  offset += chunk.byteLength;
                }
                payload = JSON.parse(new TextDecoder().decode(joined));
              } finally {
                reader.releaseLock();
              }
            } else payload = await response.json();
            if (JSON.stringify(payload).length > 131072) throw new Error("large");
          }
        } catch (_) {
          if (response.ok) throw failure("invalid_response", "The account service returned an invalid response.");
        }
        if (!response.ok) {
          if (payload?.code === "reauth_required") throw failure("reauth_required", "Sign in with Google again before deleting your account.");
          if (payload?.code === "mfa_required") throw failure("mfa_required", "This account has Supabase two-factor authentication enabled. Complete that verification before deleting the account.");
          if (response.status === 429) throw failure("rate_limited", "Too many requests. Wait a minute and retry.");
          if (response.status === 401 || response.status === 403) throw failure("unauthorized", "The account session was rejected. Sign in again.");
          if (response.status === 404 && path.startsWith("/rest/v1/rpc/")) throw failure("backend_missing", "Apply the Studio.lab Supabase migration before enabling sync.");
          if (response.status >= 500) throw failure("offline", "The account service is unavailable. Local settings are saved.");
          throw failure("request_failed", "The account service rejected this request. Check the project setup and retry.");
        }
        if (payload?.rate_limited === true) throw failure("rate_limited", "Too many sync requests. Wait a minute and retry.");
        return payload;
      } finally {
        cancel(timeout);
      }
    }
    async function refreshSession() {
      if (!data.session) throw failure("sign_in_required", "Sign in to synchronize settings.");
      let result;
      try {
        result = await request("/auth/v1/token?grant_type=refresh_token", {
          method: "POST",
          body: { refresh_token: data.session.refresh_token }
        });
      } catch (error) {
        if (["unauthorized", "request_failed"].includes(error.code)) {
          data.session = null;
          data.binding = null;
          stateOverride = "signed_out";
          await persist();
          throw failure("sign_in_required", "Your session has expired or was revoked. Sign in again.");
        }
        throw error;
      }
      const previousUser = data.session.user;
      const previousId = previousUser.id;
      data.session = sessionView(result, {
        id: previousId,
        email: previousUser.email,
        user_metadata: { full_name: previousUser.name }
      });
      data.session.needsVerification = true;
      await persist();
      const verified = await request("/auth/v1/user", { token: result.access_token });
      const next = sessionView(result, verified);
      if (next.user.id !== previousId) {
        data.session = null;
        data.binding = null;
        await persist();
        throw failure("invalid_session", "The account changed unexpectedly. Sign in again.");
      }
      data.session = next;
      await persist();
      return next.access_token;
    }
    async function accessToken() {
      if (!data.session) throw failure("sign_in_required", "Sign in to synchronize settings.");
      if (data.session.expires_at * 1e3 <= now() + 6e4) return refreshSession();
      if (data.session.needsVerification) {
        const verified = userView(await request("/auth/v1/user", { token: data.session.access_token }));
        if (verified.id !== data.session.user.id) {
          data.session = null;
          data.binding = null;
          await persist();
          throw failure("invalid_session", "The account changed unexpectedly. Sign in again.");
        }
        data.session.user = verified;
        data.session.needsVerification = false;
        await persist();
      }
      return data.session.access_token;
    }
    async function authenticated(path, settings = {}) {
      let token = await accessToken();
      try {
        return await request(path, { ...settings, token });
      } catch (error) {
        if (error.code !== "unauthorized") throw error;
        token = await refreshSession();
        return request(path, { ...settings, token });
      }
    }
    function recordView(value) {
      if (value === null) return null;
      if (!value || value.schema_version !== 1 || !Number.isSafeInteger(value.revision) || value.revision < 1 || typeof value.deleted !== "boolean" || value.deleted && value.settings !== null || typeof value.updated_at !== "string" || !Number.isFinite(Date.parse(value.updated_at))) {
        throw failure("incompatible_settings", "Cloud settings use an unsupported format. Update the extension or check the backend migration.");
      }
      return {
        revision: value.revision,
        schema_version: 1,
        updated_at: value.updated_at,
        deleted: value.deleted,
        settings: value.deleted ? null : sanitizeSettings(value.settings, { strict: true })
      };
    }
    async function cloudRecord() {
      return recordView(await authenticated("/rest/v1/rpc/studio_lab_get_settings", { method: "POST", body: {} }));
    }
    function bindingFor(id2) {
      return data.binding?.userId === id2 ? data.binding : null;
    }
    function remember(settings) {
      const id2 = data.session?.user.id;
      if (!id2) return;
      data.profiles[id2] = { local: settings, savedAt: now() };
      const keys = Object.keys(data.profiles).sort((a, b) => data.profiles[b].savedAt - data.profiles[a].savedAt);
      for (const key of keys.slice(10)) delete data.profiles[key];
    }
    async function localCandidate() {
      if (data.binding?.pendingChoice && data.localOwner && data.localOwner !== data.session?.user.id) {
        return sanitizeSettings(data.profiles[data.session.user.id]?.local);
      }
      return readLocal();
    }
    async function publicStatus() {
      await load();
      const binding = data.session ? bindingFor(data.session.user.id) : null;
      return {
        configured: !!data.config,
        config: data.config ? { ...data.config } : null,
        redirectUrl: chrome2.identity?.getRedirectURL ? chrome2.identity.getRedirectURL("studio-lab") : "",
        redirectAllowlist: chrome2.identity?.getRedirectURL ? chrome2.identity.getRedirectURL("studio-lab") + "?sl_state=*" : "",
        signedIn: !!data.session,
        user: data.session ? { ...data.session.user } : null,
        sync: {
          enabled: !!binding?.enabled,
          state: stateOverride || (!data.config ? "unconfigured" : !data.session ? "signed_out" : binding?.pendingChoice ? "choosing" : binding?.conflicts?.length ? binding.remote?.deleted ? "cloud_deleted" : "conflict" : !binding?.enabled ? "paused" : binding?.lastSyncedAt ? "synced" : "idle"),
          lastSyncedAt: binding?.lastSyncedAt || null,
          revision: binding?.baseRevision || 0,
          pendingChoice: !!binding?.pendingChoice,
          conflict: binding?.conflicts || [],
          error: transientError
        },
        localSettings: await localCandidate(),
        cloudSettings: binding?.remote?.settings ? { ...binding.remote.settings } : null
      };
    }
    async function updateBase(record, settings, apply = false) {
      const binding = bindingFor(data.session.user.id);
      if (apply) await applyLocal(settings);
      binding.baseRevision = record?.revision || 0;
      binding.baseSettings = settings;
      binding.remote = record;
      binding.conflicts = [];
      binding.pendingChoice = false;
      binding.lastSyncedAt = new Date(now()).toISOString();
      data.localOwner = data.session.user.id;
      remember(settings);
      transientError = null;
      stateOverride = null;
      await persist();
    }
    async function saveCloud(settings, expectedRevision) {
      const validated = sanitizeSettings(settings, { strict: true });
      const response = await authenticated("/rest/v1/rpc/studio_lab_save_settings", {
        method: "POST",
        body: { p_settings: validated, p_expected_revision: expectedRevision }
      });
      if (response?.ok === true) {
        const record = recordView(response.record);
        if (!record || record.deleted || record.revision !== expectedRevision + 1 || !equalSettings(record.settings, validated)) {
          throw failure("invalid_response", "The settings update could not be confirmed. Retry sync.");
        }
        return { ok: true, record };
      }
      if (response?.conflict === true) return { ok: false, record: recordView(response.record) };
      throw failure("invalid_response", "The settings update could not be confirmed. Retry sync.");
    }
    async function reconcileLocal(record, target, snapshot) {
      const latest = await readLocal();
      const rebased = mergeSettings(snapshot, latest, target);
      if (rebased.conflicts.length) {
        await updateBase(record, target);
        markConflict(record, rebased.conflicts);
        remember(latest);
        await persist();
        return;
      }
      if (!equalSettings(latest, rebased.settings)) await applyLocal(rebased.settings);
      await updateBase(record, target);
      remember(await readLocal());
      await persist();
    }
    function markConflict(record, fields) {
      if (!data.binding) return;
      data.binding.remote = record;
      data.binding.conflicts = fields.length ? fields : ["cloudVersion"];
      stateOverride = record?.deleted ? "cloud_deleted" : "conflict";
    }
    async function synchronize() {
      if (!data.session) return;
      const binding = bindingFor(data.session.user.id);
      if (!binding || !binding.enabled || binding.pendingChoice || binding.conflicts?.length) return;
      stateOverride = "syncing";
      const local = await readLocal();
      const remote = await cloudRecord();
      if (remote?.deleted) {
        markConflict(remote, ["cloudDeleted"]);
        await persist();
        return;
      }
      if (!remote && binding.baseRevision > 0) {
        throw failure("incompatible_settings", "Cloud history disappeared. Check the backend before uploading settings.");
      }
      const base = binding.baseSettings || sanitizeSettings({});
      let target = local;
      if (remote && remote.revision !== binding.baseRevision) {
        const merged = mergeSettings(base, local, remote.settings);
        if (merged.conflicts.length) {
          markConflict(remote, merged.conflicts);
          await persist();
          return;
        }
        target = merged.settings;
      }
      if (remote && equalSettings(target, remote.settings)) {
        await reconcileLocal(remote, target, local);
        return;
      }
      const saved = await saveCloud(target, remote?.revision || 0);
      if (!saved.ok) {
        markConflict(saved.record, ["cloudVersion"]);
        await persist();
        return;
      }
      await reconcileLocal(saved.record, target, local);
    }
    async function resolve(choice) {
      if (!["local", "cloud"].includes(choice)) throw failure("invalid_command", "Choose local or cloud settings.");
      if (!data.session) throw failure("sign_in_required", "Sign in to synchronize settings.");
      const binding = bindingFor(data.session.user.id);
      if (!binding) throw failure("invalid_session", "Sign in again to initialize sync.");
      const remote = await cloudRecord();
      if ((remote?.revision || 0) !== (binding.remote?.revision || 0)) {
        markConflict(remote, ["cloudVersion"]);
        await persist();
        return;
      }
      if (choice === "cloud") {
        if (!remote || remote.deleted) throw failure("no_cloud_settings", "There are no saved cloud settings. Choose local settings to create a cloud copy.");
        binding.enabled = true;
        await updateBase(remote, remote.settings, true);
      } else {
        const local = await localCandidate();
        const saved = await saveCloud(local, remote?.revision || 0);
        if (!saved.ok) {
          markConflict(saved.record, ["cloudVersion"]);
          await persist();
          return;
        }
        binding.enabled = true;
        await updateBase(saved.record, local, data.localOwner !== data.session.user.id);
      }
    }
    function randomString(length = 32) {
      const bytes = new Uint8Array(length);
      crypto2.getRandomValues(bytes);
      return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    }
    async function challenge(verifier) {
      const digest = new Uint8Array(await crypto2.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
      let raw = "";
      for (const byte of digest) raw += String.fromCharCode(byte);
      return btoa(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    }
    async function login() {
      if (!data.config) throw failure("not_configured", "Connect a Supabase project first.");
      if (!await permissionGranted()) throw failure("permission_required", "Allow access to the connected project before signing in.");
      const verifier = randomString(), state = randomString();
      const callback = chrome2.identity.getRedirectURL("studio-lab");
      const redirect = new URL(callback);
      redirect.searchParams.set("sl_state", state);
      const authorize = new URL(data.config.url + "/auth/v1/authorize");
      authorize.searchParams.set("provider", "google");
      authorize.searchParams.set("redirect_to", redirect.href);
      authorize.searchParams.set("code_challenge", await challenge(verifier));
      authorize.searchParams.set("code_challenge_method", "s256");
      authorize.searchParams.set("scopes", "openid email profile");
      authorize.searchParams.set("prompt", "select_account");
      let callbackUrl;
      try {
        callbackUrl = await chrome2.identity.launchWebAuthFlow({ url: authorize.href, interactive: true });
      } catch (_) {
        throw failure("login_cancelled", "Sign-in was cancelled or could not finish. Try again.");
      }
      const code = parseCallback(callbackUrl, callback, state);
      const result = await request("/auth/v1/token?grant_type=pkce", {
        method: "POST",
        body: { auth_code: code, code_verifier: verifier }
      });
      const verified = await request("/auth/v1/user", { token: result?.access_token });
      const session = sessionView(result, verified);
      if (data.session && data.localOwner === data.session.user.id) remember(await readLocal());
      data.session = session;
      data.binding = {
        userId: session.user.id,
        enabled: false,
        pendingChoice: true,
        baseRevision: 0,
        baseSettings: null,
        remote: null,
        conflicts: [],
        lastSyncedAt: null
      };
      transientError = null;
      stateOverride = null;
      await persist();
      try {
        await ensurePublicProfile();
      } catch (error) {
        transientError = safeError(error).error;
      }
      try {
        data.binding.remote = await cloudRecord();
        await persist();
      } catch (error) {
        transientError = safeError(error).error;
      }
    }
    async function logout(scope) {
      if (data.session && data.localOwner === data.session.user.id) remember(await readLocal());
      let revokeError = null;
      if (data.session) {
        try {
          await authenticated("/auth/v1/logout?scope=" + scope, { method: "POST" });
        } catch (error) {
          revokeError = error;
        }
      }
      data.session = null;
      data.binding = null;
      await persist();
      stateOverride = revokeError ? "signed_out_pending_revocation" : null;
      transientError = revokeError ? "Signed out on this device. Server revocation could not be confirmed; use another signed-in device to revoke all sessions." : null;
    }
    async function deleteCloud() {
      if (!data.session) throw failure("sign_in_required", "Sign in before deleting cloud settings.");
      const binding = bindingFor(data.session.user.id);
      if (!binding) throw failure("invalid_session", "Sign in again to manage cloud settings.");
      const remote = await cloudRecord();
      const response = await authenticated("/rest/v1/rpc/studio_lab_delete_settings", {
        method: "POST",
        body: { p_expected_revision: remote?.revision || 0 }
      });
      if (response?.conflict) {
        markConflict(recordView(response.record), ["cloudVersion"]);
        await persist();
        return;
      }
      if (response?.ok !== true) throw failure("invalid_response", "Cloud deletion could not be confirmed. Retry.");
      const record = recordView(response.record);
      const expected = remote?.deleted ? remote.revision : (remote?.revision || 0) + 1;
      if (!record?.deleted || record.revision !== expected) {
        throw failure("invalid_response", "Cloud deletion could not be confirmed. Retry.");
      }
      binding.enabled = false;
      binding.pendingChoice = false;
      binding.conflicts = [];
      binding.baseRevision = record.revision;
      binding.remote = record;
      binding.baseSettings = await readLocal();
      binding.lastSyncedAt = new Date(now()).toISOString();
      stateOverride = "cloud_deleted";
      transientError = null;
      await persist();
    }
    async function deleteAccount() {
      const id2 = data.session?.user.id;
      if (!id2) throw failure("sign_in_required", "Sign in before deleting your account.");
      const result = await authenticated("/functions/v1/delete-account", { method: "POST", body: { confirmation: "DELETE" } });
      if (result?.ok !== true) throw failure("invalid_response", "Account deletion could not be confirmed. Your local session is retained.");
      delete data.profiles[id2];
      data.session = null;
      data.binding = null;
      if (data.localOwner === id2) data.localOwner = null;
      transientError = null;
      stateOverride = null;
      await persist();
    }
    function safeError(error) {
      return error instanceof AccountError ? { ok: false, code: error.code, error: error.message } : { ok: false, code: "storage_error", error: "The account operation could not finish. Reload the account page and retry." };
    }
    function catalogError(error) {
      if (error instanceof AccountError) return safeError(error);
      return { ok: false, code: "invalid_catalog", error: "The document is invalid or storage is unavailable. Check its fields and retry." };
    }
    function catalogDraft(value) {
      try {
        return validateDraft(value);
      } catch (error) {
        throw failure("invalid_catalog", error.message);
      }
    }
    function catalogAsset(value, metadata = false) {
      try {
        return sanitizeAsset(value, { metadata });
      } catch (_) {
        throw failure("invalid_response", "The library returned an invalid document.");
      }
    }
    function catalogId(value) {
      if (typeof value !== "string" || !UUID2.test(value)) throw failure("invalid_catalog", "Choose a valid document.");
      return value.toLowerCase();
    }
    function catalogRevision(value) {
      if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw failure("invalid_catalog", "Invalid document revision.");
      return value;
    }
    async function catalogRpc(name, body, requireAuth = false) {
      const path = "/rest/v1/rpc/studio_lab_catalog_" + name;
      const result = requireAuth ? await authenticated(path, { method: "POST", body }) : await request(path, { method: "POST", body });
      if (result?.validation_error) throw failure("invalid_catalog", "The library rejected this document. Check its fields and contrast.");
      if (result?.google_required) throw failure("google_sign_in_required", "Sign in with Google to create or edit library documents.");
      if (result?.quota_exceeded) throw failure("catalog_full", "Your cloud library can contain up to 100 documents. Delete one before adding another.");
      return result;
    }
    function catalogPage(result, options2, publicOnly = false) {
      if (!result || !Array.isArray(result.items) || result.items.length > options2.limit || result.next_offset !== null && result.next_offset !== options2.offset + options2.limit) {
        throw failure("invalid_response", "The library returned an invalid result page.");
      }
      const items = result.items.map((item) => catalogAsset(item, true));
      if (publicOnly && items.some((item) => item.visibility !== "public")) {
        throw failure("invalid_response", "The market returned a private document.");
      }
      return { ok: true, items, nextOffset: result.next_offset };
    }
    async function catalogGet(id2) {
      const result = await catalogRpc("get", { p_id: catalogId(id2) }, !!data.session);
      if (result === null) throw failure("not_found", "This document is private or has been removed.");
      const asset = catalogAsset(result);
      if (!data.session && asset.visibility !== "public") throw failure("invalid_response", "The market returned a private document.");
      return asset;
    }
    async function localCatalog() {
      const stored = await chrome2.storage.local.get(["slInstalledAssets", "slActiveTheme", "slState"]);
      const items = [];
      if (Array.isArray(stored.slInstalledAssets)) {
        for (const item of stored.slInstalledAssets.slice(0, LIMITS.installed)) {
          try {
            const asset = sanitizeAsset(item);
            if (!items.some((existing) => existing.id === asset.id)) items.push(asset);
          } catch (_) {
          }
        }
      }
      let activeTheme = null;
      try {
        if (stored.slActiveTheme) {
          const candidate = sanitizeAsset(stored.slActiveTheme);
          if (candidate.kind === "theme") activeTheme = candidate;
        }
      } catch (_) {
      }
      return { ok: true, items, activeTheme, modernEnabled: stored.slState?.modernWebChatEnabled === true };
    }
    function installable(value) {
      if (value && Object.prototype.hasOwnProperty.call(value, "revision")) return catalogAsset(value);
      const draft = catalogDraft(value);
      const date = new Date(now()).toISOString();
      return { ...draft, id: draft.id || crypto2.randomUUID(), revision: 1, created_at: date, updated_at: date };
    }
    async function installAsset(asset) {
      const current = await localCatalog();
      const existing = current.items.findIndex((item) => item.id === asset.id);
      if (existing < 0 && current.items.length >= LIMITS.installed) {
        throw failure("catalog_full", "Your installed library is full. Remove a document before adding another.");
      }
      if (existing >= 0) current.items[existing] = asset;
      else current.items.unshift(asset);
      await chrome2.storage.local.set({ slInstalledAssets: current.items });
      return asset;
    }
    function socialValue(validate, value) {
      try {
        return validate(value);
      } catch (error) {
        throw failure("invalid_catalog", error.message);
      }
    }
    function socialProfile(value) {
      try {
        return sanitizeProfile(value);
      } catch (_) {
        throw failure("invalid_response", "The Market returned an invalid profile.");
      }
    }
    function socialItem(value) {
      try {
        return sanitizeItem(value);
      } catch (_) {
        throw failure("invalid_response", "The Market returned invalid item reactions.");
      }
    }
    async function ensurePublicProfile() {
      const result = await socialRpc("profile_ensure", {}, true);
      if (result?.ok !== true) throw failure("invalid_response", "Your public profile could not be initialized. Retry from Account.");
      const profile = socialProfile(result.profile);
      if (!profile.self) throw failure("invalid_response", "The profile service returned another account.");
      return profile;
    }
    function socialOwner(message, required = false) {
      if (required && !data.session) throw failure("sign_in_required", "Sign in with Google to use your Market account.");
      if (required && message.expectedUserId === void 0) throw failure("account_changed", "Reopen Market before using this account.");
      if (message.expectedUserId !== void 0) {
        const owner = socialValue(id, message.expectedUserId);
        if (owner !== data.session?.user.id) throw failure("account_changed", "The Studio.lab account changed. Reopen Market from the intended account.");
      }
    }
    async function socialRpc(name, body, auth = false, personalized = false) {
      const path = "/rest/v1/rpc/studio_lab_" + name;
      const result = auth || personalized && data.session ? await authenticated(path, { method: "POST", body }) : await request(path, { method: "POST", body });
      if (result?.validation_error) throw failure("invalid_catalog", "Check the profile tag or Market action and try again.");
      if (result?.handle_taken) throw failure("handle_taken", "This tag is already taken. Choose another tag.");
      if (result?.not_found) throw failure("not_found", "This profile or item is no longer public.");
      if (result?.quota_exceeded) throw failure("social_full", "You can save or like up to 1,000 items and follow up to 1,000 profiles. Remove one before adding another.");
      const memberErrors = {
        forbidden: "This account does not have permission for that action.",
        already_moderator: "You already have moderation permission.",
        profile_required: "Refresh your public profile before applying.",
        pending: "Your moderator application is already awaiting review.",
        application_cooldown: "Wait seven days before submitting another application.",
        application_conflict: "This application has already been reviewed. Refresh the list.",
        application_required: "Approve this member\u2019s application before granting the moderator role.",
        moderation_blocked: "This item was removed from Market. Only the owner can restore publication."
      };
      for (const [code, error] of Object.entries(memberErrors)) if (result?.[code] === true) throw failure(code, error);
      return result;
    }
    function memberResult(validate, value) {
      try {
        return validate(value);
      } catch (_) {
        throw failure("invalid_response", "The membership service returned an invalid response.");
      }
    }
    async function handleMembership(message) {
      socialOwner(message, true);
      if (message.anonymous !== void 0) throw failure("invalid_catalog", "Sign in with your current account for this action.");
      if (message.command === "membershipGet" || message.command === "profileLookup") {
        const membership = memberResult(sanitizeMembership, await socialRpc("membership_status", {}, true));
        if (message.command === "membershipGet") {
          membership.verification.billing_ready = false;
          return { ok: true, ...membership };
        }
        if (!membership.capabilities.owner) throw failure("forbidden", "Only the owner can look up members for role management.");
        const handle3 = socialValue(handle, message.handle);
        const result = await socialRpc("profile_get", { p_id: null, p_handle: handle3, p_own: false }, true);
        const profile = result === null ? null : socialProfile(result);
        if (profile && profile.handle !== handle3) throw failure("invalid_response", "The lookup returned another profile.");
        return { ok: true, profile };
      }
      if (message.command === "moderatorApply") {
        const text2 = socialValue(applicationMessage, message.message);
        const result = await socialRpc("moderator_apply", { p_message: text2 }, true);
        if (result?.ok !== true) throw failure("invalid_response", "The application could not be confirmed.");
        const application = memberResult(sanitizeApplication, result.application);
        if (!application || application.status !== "pending" || application.message !== text2) throw failure("invalid_response", "The application could not be confirmed.");
        return { ok: true, application };
      }
      if (message.command === "moderatorApplications") {
        const status = message.status === void 0 ? "pending" : message.status;
        const offset = message.offset === void 0 ? 0 : message.offset;
        const limit = message.limit === void 0 ? 20 : message.limit;
        if (!["pending", "approved", "rejected", "all"].includes(status) || !Number.isInteger(offset) || offset < 0 || offset > 1e4 || !Number.isInteger(limit) || limit < 1 || limit > 20) throw failure("invalid_catalog", "Choose a valid application page.");
        const result = await socialRpc("moderator_applications", { p_status: status, p_offset: offset, p_limit: limit }, true);
        if (!result || !Array.isArray(result.items) || result.items.length > limit || result.next_offset !== null && result.next_offset !== offset + limit) throw failure("invalid_response", "The application list is invalid.");
        const items = result.items.map((entry) => ({
          profile: socialProfile(entry?.profile),
          application: memberResult(sanitizeApplication, entry?.application)
        }));
        if (new Set(items.map((entry) => entry.profile.id)).size !== items.length || items.some((entry) => !entry.application || status !== "all" && entry.application.status !== status)) {
          throw failure("invalid_response", "The application list is invalid.");
        }
        return { ok: true, items, nextOffset: result.next_offset };
      }
      if (message.command === "moderatorReview" || message.command === "roleSet") {
        const profileId = socialValue(id, message.profileId);
        let result;
        if (message.command === "moderatorReview") {
          if (typeof message.approved !== "boolean") throw failure("invalid_catalog", "Choose whether to approve this application.");
          const response = socialValue(reviewResponse, message.response === void 0 ? "" : message.response);
          result = await socialRpc("moderator_review", { p_profile_id: profileId, p_approved: message.approved, p_response: response }, true);
        } else {
          if (!["staff", "moderator"].includes(message.role) || typeof message.enabled !== "boolean") throw failure("invalid_catalog", "Choose a staff or moderator role.");
          result = await socialRpc("role_set", {
            p_profile_id: profileId,
            p_role: message.role,
            p_enabled: message.enabled,
            p_reason: socialValue(moderationReason, message.reason)
          }, true);
        }
        if (result?.ok !== true) throw failure("invalid_response", "The role change could not be confirmed.");
        const profile = socialProfile(result.profile);
        if (profile.id !== profileId) throw failure("invalid_response", "The role change returned another profile.");
        if (message.command === "roleSet" && profile.badges[message.role === "staff" ? "staff" : "moderator"] !== message.enabled) {
          throw failure("invalid_response", "The role change could not be confirmed.");
        }
        if (message.command === "moderatorReview") {
          const application = memberResult(sanitizeApplication, result.application);
          if (!application || application.status !== (message.approved ? "approved" : "rejected") || message.approved && !profile.badges.moderator) {
            throw failure("invalid_response", "The application review could not be confirmed.");
          }
          return { ok: true, profile, application };
        }
        return { ok: true, profile };
      }
      if (message.command === "catalogModerate") {
        const id2 = socialValue(id, message.id);
        if (typeof message.removed !== "boolean") throw failure("invalid_catalog", "Choose whether to remove this publication.");
        const reason = socialValue(moderationReason, message.reason);
        const result = await socialRpc("catalog_moderate", { p_id: id2, p_removed: message.removed, p_reason: reason }, true);
        if (result?.ok !== true) throw failure("invalid_response", "The moderation action could not be confirmed.");
        const moderation = memberResult(sanitizeModeration, result.moderation);
        if (moderation.id !== id2 || moderation.removed !== message.removed) {
          throw failure("invalid_response", "The moderation action could not be confirmed.");
        }
        return { ok: true, moderation };
      }
      if (message.command === "removedCatalog") {
        const offset = message.offset === void 0 ? 0 : message.offset;
        const limit = message.limit === void 0 ? 20 : message.limit;
        if (!Number.isInteger(offset) || offset < 0 || offset > 1e4 || !Number.isInteger(limit) || limit < 1 || limit > 20) {
          throw failure("invalid_catalog", "Choose a valid moderation page.");
        }
        const result = await socialRpc("removed_catalog", { p_offset: offset, p_limit: limit }, true);
        if (!result || !Array.isArray(result.items) || result.items.length > limit || result.next_offset !== null && result.next_offset !== offset + limit) throw failure("invalid_response", "The moderation queue is invalid.");
        const items = result.items.map((entry) => ({
          asset: catalogAsset(entry?.asset, true),
          moderation: memberResult(sanitizeModeration, entry?.moderation),
          author: entry?.author === null ? null : socialProfile(entry?.author)
        }));
        if (new Set(items.map((entry) => entry.asset.id)).size !== items.length || items.some((entry) => entry.asset.visibility !== "public" || entry.asset.id !== entry.moderation.id || !entry.moderation.removed || !entry.moderation.can_restore)) {
          throw failure("invalid_response", "The moderation queue is invalid.");
        }
        return { ok: true, items, nextOffset: result.next_offset };
      }
      if (message.command === "catalogModeration") {
        const ids2 = socialValue(ids, message.ids);
        const result = await socialRpc("catalog_moderation", { p_ids: ids2 }, true);
        if (!result || !Array.isArray(result.items) || result.items.length > ids2.length) throw failure("invalid_response", "The moderation list is invalid.");
        const items = result.items.map((entry) => memberResult(sanitizeModeration, entry));
        if (new Set(items.map((entry) => entry.id)).size !== items.length || items.some((entry) => !ids2.includes(entry.id))) {
          throw failure("invalid_response", "The moderation list is invalid.");
        }
        return { ok: true, items };
      }
      throw failure("invalid_command", "Unknown membership command.");
    }
    async function handleSocial(message) {
      const mutation = ["profileUpdate", "profileFollow", "catalogLike", "catalogBookmark"].includes(message.command);
      if (message.anonymous !== void 0 && typeof message.anonymous !== "boolean" || message.anonymous === true && message.expectedUserId !== void 0) {
        throw failure("invalid_catalog", "Choose an anonymous view or your current account.");
      }
      socialOwner(message, mutation);
      if (message.command === "profileGet") {
        if (message.profileId !== void 0 && message.handle !== void 0) throw failure("invalid_catalog", "Choose one profile.");
        const own = message.profileId === void 0 && message.handle === void 0;
        const anonymous = !own && (message.anonymous === true || message.expectedUserId === void 0);
        if (own) {
          if (message.anonymous === true) throw failure("sign_in_required", "Sign in with Google to view your Market profile.");
          socialOwner(message, true);
        }
        const result = await socialRpc("profile_get", {
          p_id: message.profileId === void 0 ? null : socialValue(id, message.profileId),
          p_handle: message.handle === void 0 ? null : socialValue(handle, message.handle),
          p_own: own
        }, own, !own && !anonymous);
        const profile = result === null ? own ? await ensurePublicProfile() : null : socialProfile(result);
        if (profile && (own && !profile.self || message.profileId !== void 0 && profile.id !== message.profileId.toLowerCase() || message.handle !== void 0 && profile.handle !== message.handle || anonymous && (profile.following || profile.self))) {
          throw failure("invalid_response", "The Market returned the wrong profile.");
        }
        return { ok: true, profile };
      }
      if (message.command === "profileUpdate") {
        const nickname2 = socialValue(nickname, message.nickname);
        const handle3 = socialValue(handle, message.handle);
        const expected = socialValue(revision, message.expectedRevision);
        const result = await socialRpc("profile_save", { p_nickname: nickname2, p_handle: handle3, p_expected_revision: expected }, true);
        if (result?.conflict === true) {
          return {
            ok: false,
            code: "profile_conflict",
            error: "Your profile changed on another device. Reload it before saving.",
            profile: result.profile === null ? null : socialProfile(result.profile)
          };
        }
        if (result?.ok !== true) throw failure("invalid_response", "The profile save could not be confirmed.");
        const profile = socialProfile(result.profile);
        if (!profile.self || profile.nickname !== nickname2 || profile.handle !== handle3 || profile.revision !== expected + 1) {
          throw failure("invalid_response", "The profile save could not be confirmed.");
        }
        return { ok: true, profile };
      }
      if (message.command === "profileFollow") {
        const id2 = socialValue(id, message.profileId);
        if (typeof message.following !== "boolean") throw failure("invalid_catalog", "Choose whether to follow this profile.");
        const result = await socialRpc("profile_follow", { p_id: id2, p_following: message.following }, true);
        if (result?.ok !== true) throw failure("invalid_response", "The follow action could not be confirmed.");
        const profile = socialProfile(result.profile);
        if (profile.id !== id2 || profile.self || profile.following !== message.following) {
          throw failure("invalid_response", "The follow action could not be confirmed.");
        }
        return { ok: true, profile };
      }
      if (message.command === "catalogSocialGet") {
        const ids2 = socialValue(ids, message.ids);
        const anonymous = message.anonymous === true || message.expectedUserId === void 0;
        const result = await socialRpc("catalog_social", { p_ids: ids2 }, false, !anonymous);
        if (!result || !Array.isArray(result.items) || result.items.length > ids2.length) throw failure("invalid_response", "The Market returned invalid item reactions.");
        const items = result.items.map(socialItem);
        if (new Set(items.map((item) => item.id)).size !== items.length || items.some((item) => !ids2.includes(item.id)) || anonymous && items.some((item) => item.liked || item.saved || item.author?.following || item.author?.self)) {
          throw failure("invalid_response", "The Market returned reactions for the wrong item.");
        }
        return { ok: true, items };
      }
      if (message.command === "catalogLike" || message.command === "catalogBookmark") {
        const id2 = socialValue(id, message.id);
        const like = message.command === "catalogLike";
        const value = like ? message.liked : message.saved;
        if (typeof value !== "boolean") throw failure("invalid_catalog", "Choose whether to like or save this item.");
        const result = await socialRpc(like ? "catalog_like" : "catalog_bookmark", { p_id: id2, p_value: value }, true);
        if (result?.ok !== true || result.item === null && value) throw failure("invalid_response", "The Market action could not be confirmed.");
        const item = result.item === null ? null : socialItem(result.item);
        if (item && (item.id !== id2 || item[like ? "liked" : "saved"] !== value)) {
          throw failure("invalid_response", "The Market action could not be confirmed.");
        }
        return { ok: true, item };
      }
      if (message.command === "catalogSavedList" || message.command === "profileAssets") {
        const options2 = socialValue(validateQuery, message);
        const saved = message.command === "catalogSavedList";
        const result = await socialRpc(saved ? "catalog_saved" : "profile_assets", {
          p_query: options2.query,
          p_kind: options2.kind,
          p_offset: options2.offset,
          p_limit: options2.limit,
          ...!saved ? { p_id: socialValue(id, message.profileId) } : {}
        }, saved);
        return catalogPage(result, options2, true);
      }
      throw failure("invalid_command", "Unknown Market profile command.");
    }
    async function handleCatalog(message, sender) {
      if (["catalogList", "catalogSave", "catalogDelete", "catalogUse", "catalogInstall"].includes(message.command) && message.expectedUserId !== void 0) {
        if (typeof message.expectedUserId !== "string" || !UUID2.test(message.expectedUserId)) {
          throw failure("invalid_catalog", "Invalid library account. Reload the library and retry.");
        }
        if (message.expectedUserId !== data.session?.user.id) {
          throw failure("account_changed", "The Studio.lab account changed. Reopen the library from the intended account before continuing.");
        }
      }
      if (message.command === "catalogLocal") return localCatalog();
      if (message.command === "catalogList" || message.command === "catalogSearch") {
        let options2;
        try {
          options2 = validateQuery(message);
        } catch (error) {
          throw failure("invalid_catalog", error.message);
        }
        const own = message.command === "catalogList";
        const result = await catalogRpc(own ? "list" : "search", {
          p_query: options2.query,
          p_kind: options2.kind,
          p_offset: options2.offset,
          p_limit: options2.limit
        }, own);
        return catalogPage(result, options2, !own);
      }
      if (message.command === "catalogGet") return { ok: true, asset: await catalogGet(message.id) };
      if (message.command === "catalogSave") {
        const draft = catalogDraft(message.asset);
        const id2 = draft.id || null;
        delete draft.id;
        const expected = catalogRevision(message.expectedRevision);
        if (!id2 && expected !== 0 || id2 && expected < 1) throw failure("invalid_catalog", "Reload the document before saving changes.");
        const result = await catalogRpc("save", { p_id: id2, p_asset: draft, p_expected_revision: expected }, true);
        if (result?.conflict === true) {
          return {
            ok: false,
            code: "catalog_conflict",
            error: "This document changed on another device. Reload it before saving.",
            asset: result.asset ? catalogAsset(result.asset) : null
          };
        }
        if (result?.ok !== true || !result.asset || result.asset.revision !== expected + 1) {
          throw failure("invalid_response", "The document save could not be confirmed.");
        }
        const saved = catalogAsset(result.asset);
        if (id2 && saved.id !== id2 || ["kind", "title", "description", "author_name", "visibility"].some((key) => saved[key] !== draft[key]) || JSON.stringify(saved.tags) !== JSON.stringify(draft.tags) || JSON.stringify(saved.payload) !== JSON.stringify(draft.payload)) {
          throw failure("invalid_response", "The document save could not be confirmed.");
        }
        return { ok: true, asset: saved };
      }
      if (message.command === "catalogDelete") {
        const result = await catalogRpc("delete", { p_id: catalogId(message.id), p_expected_revision: catalogRevision(message.expectedRevision) }, true);
        if (result?.conflict === true) {
          return { ok: false, code: "catalog_conflict", error: "This document changed or was removed. Reload your library before deleting." };
        }
        if (result?.ok !== true) throw failure("invalid_response", "Deletion could not be confirmed.");
        return { ok: true, deleted: true };
      }
      if (message.command === "catalogRemove") {
        const id2 = catalogId(message.id), current = await localCatalog();
        await chrome2.storage.local.set({
          slInstalledAssets: current.items.filter((item) => item.id !== id2),
          ...current.activeTheme?.id === id2 ? { slActiveTheme: null } : {}
        });
        return { ok: true, removed: true };
      }
      if (message.command === "catalogResetTheme") {
        const stored = await chrome2.storage.local.get(["slState"]);
        const current = stored.slState && typeof stored.slState === "object" && !Array.isArray(stored.slState) ? stored.slState : {};
        await chrome2.storage.local.set({ slActiveTheme: null, slState: { ...current, activeThemeId: "original" } });
        return { ok: true, applied: true };
      }
      if (message.command === "catalogInstall" || message.command === "catalogUse") {
        if (message.enableModern !== void 0 && typeof message.enableModern !== "boolean") throw failure("invalid_catalog", "Confirm whether to enable Modern Web Chat.");
        if (message.id !== void 0 && message.asset !== void 0) throw failure("invalid_catalog", "Choose one document source.");
        const asset = message.id !== void 0 ? await catalogGet(message.id) : installable(message.asset);
        const use = message.command === "catalogUse";
        const local = await localCatalog();
        if (message.enableModern === true && (!use || asset.kind !== "theme")) throw failure("invalid_catalog", "Only a theme can enable Modern Web Chat.");
        if (use && asset.kind === "theme" && !local.modernEnabled && message.enableModern !== true) {
          throw failure("modern_chat_required", "Enable Modern Web Chat to use this theme.");
        }
        if (!local.items.some((item) => item.id === asset.id) && local.items.length >= LIMITS.installed) {
          throw failure("catalog_full", "Your installed library is full. Remove a document before adding another.");
        }
        if (use && asset.kind === "prompt") {
          if (!Number.isInteger(sender.tab?.id)) throw failure("open_studio_required", "Open this library from Google AI Studio to use system instructions.");
          let result;
          try {
            result = await chrome2.tabs.sendMessage(sender.tab.id, {
              action: "slApplyPrompt",
              text: asset.payload.text,
              requestId: crypto2.randomUUID()
            }, { frameId: 0 });
          } catch (_) {
            throw failure("prompt_apply_failed", "Open a chat in Google AI Studio, then try using the prompt again.");
          }
          if (result?.ok !== true) {
            throw failure("prompt_apply_failed", typeof result?.error === "string" ? result.error.slice(0, 240) : "The current chat did not accept these instructions.");
          }
        }
        if (use && asset.kind === "theme") {
          const items = local.items.filter((item) => item.id !== asset.id);
          items.unshift(asset);
          const stored = await chrome2.storage.local.get(["slState"]);
          const current = stored.slState && typeof stored.slState === "object" && !Array.isArray(stored.slState) ? stored.slState : {};
          if (current.modernWebChatEnabled !== true && message.enableModern !== true) {
            throw failure("modern_chat_required", "Modern Web Chat was disabled. Enable it before using this theme.");
          }
          await chrome2.storage.local.set({
            slInstalledAssets: items,
            slActiveTheme: asset,
            slState: { ...current, modernWebChatEnabled: true, activeThemeId: "original" }
          });
        } else {
          await installAsset(asset);
        }
        return { ok: true, asset, installed: true, applied: use, ...use && asset.kind === "theme" ? { modernEnabled: true } : {} };
      }
      throw failure("invalid_command", "Unknown library command.");
    }
    function isTrusted(sender) {
      const accountUrl = chrome2.runtime.getURL("account/account.html");
      const catalogUrl = chrome2.runtime.getURL("account/catalog.html");
      const trustedUrl = sender?.url === accountUrl || sender?.url === catalogUrl || sender?.url === catalogUrl + "#library" || sender?.url === catalogUrl + "#market" || sender?.url === catalogUrl + "#profile";
      if (sender?.id !== chrome2.runtime.id || !trustedUrl || sender.origin !== "chrome-extension://" + chrome2.runtime.id) return false;
      if (sender.documentLifecycle && sender.documentLifecycle !== "active") return false;
      if (!sender.tab) return sender.frameId === void 0 || sender.frameId === 0;
      if (sender.frameId === void 0 || sender.frameId === 0) {
        return !sender.tab.url || sender.tab.url === sender.url;
      }
      if (!Number.isInteger(sender.frameId) || sender.frameId < 1) return false;
      try {
        return new URL(sender.tab.url).origin === "https://aistudio.google.com";
      } catch (_) {
        return false;
      }
    }
    async function handle2(message, sender) {
      if (!message || message.action !== "slAccount") return void 0;
      if (!isTrusted(sender)) return { ok: false, code: "forbidden", error: "Use the extension account page for this operation." };
      if (!COMMANDS.has(message.command) && !CATALOG_COMMANDS.has(message.command) && !SOCIAL_COMMANDS.has(message.command) && !MEMBERSHIP_COMMANDS.has(message.command)) {
        return { ok: false, code: "invalid_command", error: "Unknown account command." };
      }
      if (sender.url === chrome2.runtime.getURL("account/account.html") && (CATALOG_COMMANDS.has(message.command) || SOCIAL_COMMANDS.has(message.command) && (!["profileGet", "profileUpdate"].includes(message.command) || message.command === "profileGet" && (message.profileId !== void 0 || message.handle !== void 0 || message.anonymous !== void 0)))) {
        return { ok: false, code: "forbidden", error: "Open Market for this operation." };
      }
      return serialize(async () => {
        if (MEMBERSHIP_COMMANDS.has(message.command)) {
          try {
            await load();
            return await handleMembership(message);
          } catch (error) {
            return catalogError(error);
          }
        }
        if (SOCIAL_COMMANDS.has(message.command)) {
          try {
            await load();
            return await handleSocial(message);
          } catch (error) {
            return catalogError(error);
          }
        }
        if (CATALOG_COMMANDS.has(message.command)) {
          try {
            await load();
            return await handleCatalog(message, sender);
          } catch (error) {
            return catalogError(error);
          }
        }
        try {
          await load();
          if (message.command === "status") return { ok: true, status: await publicStatus() };
          if (message.command === "login") await login();
          else if (message.command === "logout") await logout("local");
          else if (message.command === "logoutAll") await logout("global");
          else if (message.command === "sync") {
            if (!data.session) throw failure("sign_in_required", "Sign in to synchronize settings.");
            await synchronize();
          } else if (message.command === "resolve") await resolve(message.choice);
          else if (message.command === "pause") {
            if (!data.binding || !data.session) throw failure("sign_in_required", "Sign in first.");
            data.binding.enabled = false;
            stateOverride = null;
            transientError = null;
            await persist();
          } else if (message.command === "resume") {
            if (!data.binding || !data.session) throw failure("sign_in_required", "Sign in first.");
            data.binding.enabled = true;
            stateOverride = null;
            await persist();
            await synchronize();
          } else if (message.command === "deleteCloud") {
            if (message.confirm !== true) throw failure("confirmation_required", "Confirm cloud data deletion.");
            await deleteCloud();
          } else if (message.command === "deleteAccount") {
            if (message.confirm !== "DELETE") throw failure("confirmation_required", "Type DELETE to confirm account deletion.");
            await deleteAccount();
          } else if (message.command === "export") return { ok: true, settings: await readLocal() };
          return { ok: true, status: await publicStatus() };
        } catch (error) {
          const response = safeError(error);
          transientError = response.error;
          if (!["login_cancelled", "confirmation_required", "invalid_command", "sign_out_first", "no_cloud_settings", "reauth_required"].includes(response.code)) {
            stateOverride = response.code === "offline" ? "offline" : data?.session ? "error" : "signed_out";
          }
          return response;
        }
      });
    }
    async function backgroundSync() {
      return serialize(async () => {
        try {
          await load();
          await synchronize();
        } catch (error) {
          const response = safeError(error);
          transientError = response.error;
          stateOverride = response.code === "offline" ? "offline" : data?.session ? "error" : "signed_out";
        }
      });
    }
    function onLocalChange(changes, area) {
      if (area !== "local" || !changes.slState) return;
      if (debounce) cancel(debounce);
      debounce = schedule(() => {
        debounce = null;
        void backgroundSync();
      }, 1500);
    }
    function onAlarm(alarm) {
      return alarm?.name === ALARM ? backgroundSync() : Promise.resolve();
    }
    async function start() {
      try {
        await load();
        await chrome2.alarms.create(ALARM, { periodInMinutes: 1 });
        await backgroundSync();
      } catch (_) {
        transientError = "Private account storage is unavailable. Local extension features still work.";
      }
    }
    return Object.freeze({ handle: handle2, start, onLocalChange, onAlarm });
  }

  // src/background/index.ts
  var accountService = null;
  if (typeof indexedDB !== "undefined" && typeof chrome !== "undefined") {
    accountService = createService({
      chrome,
      fetch: (...args) => fetch(...args),
      crypto,
      config: StudioLabAccountConfig,
      vault: createVault(indexedDB)
    });
    chrome.alarms?.onAlarm.addListener((alarm) => {
      void accountService?.onAlarm(alarm);
    });
    void accountService.start();
  }
  if (typeof chrome !== "undefined" && chrome.action?.onClicked) {
    chrome.action.onClicked.addListener((tab) => {
      if (!Number.isInteger(tab?.id) || tab.id < 0) return;
      if (tab.url) {
        let url;
        try {
          url = new URL(tab.url);
        } catch (_) {
          return;
        }
        if (url.protocol !== "https:" || url.hostname !== "aistudio.google.com") return;
      }
      chrome.tabs.sendMessage(tab.id, { action: "openStudioLab" }).catch(() => {
        console.warn("[Studio.lab] Reload AI Studio to connect the extension.");
      });
    });
  }
  var queue = Promise.resolve();
  var lastError = null;
  function syncTelemetryRules() {
    queue = queue.then(async () => {
      const data = await chrome.storage.local.get(["slState"]);
      const enabled = data.slState?.telemetryBlockerEnabled !== false;
      await chrome.declarativeNetRequest.updateEnabledRulesets({
        enableRulesetIds: enabled ? ["telemetry_blocker"] : [],
        disableRulesetIds: enabled ? [] : ["telemetry_blocker"]
      });
      lastError = null;
    }).catch(() => {
      lastError = "Could not synchronize network rules.";
    });
    return queue;
  }
  if (typeof chrome !== "undefined" && chrome.storage?.local && chrome.declarativeNetRequest) {
    void syncTelemetryRules();
  }
  if (typeof chrome !== "undefined" && chrome.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "local" && changes.slState) void syncTelemetryRules();
      if (area === "local" && changes.sl_export_backup) void syncBackupAlarm();
      accountService?.onLocalChange(changes, area);
    });
  }
  var BACKUP_ALARM = "sl_export_backup";
  var backupAlarmQueue = Promise.resolve();
  function syncBackupAlarm() {
    backupAlarmQueue = backupAlarmQueue.then(async () => {
      const data = await chrome.storage.local.get(["sl_export_backup"]);
      const schedule = data.sl_export_backup?.schedule;
      const period = schedule === "daily" ? 24 * 60 : schedule === "weekly" ? 7 * 24 * 60 : null;
      const existing = typeof chrome.alarms.get === "function" ? await chrome.alarms.get(BACKUP_ALARM) : null;
      if (!period) {
        if (existing || typeof chrome.alarms.get !== "function") await chrome.alarms.clear(BACKUP_ALARM);
        return;
      }
      if (existing?.periodInMinutes === period) return;
      await chrome.alarms.clear(BACKUP_ALARM);
      chrome.alarms.create(BACKUP_ALARM, { delayInMinutes: 60, periodInMinutes: period });
    }).catch(() => {
    });
    return backupAlarmQueue;
  }
  if (typeof chrome !== "undefined" && chrome.alarms) {
    chrome.runtime.onInstalled?.addListener(() => {
      void syncBackupAlarm();
    });
    chrome.runtime.onStartup?.addListener(() => {
      void syncBackupAlarm();
    });
    void syncBackupAlarm();
    chrome.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name !== BACKUP_ALARM) return;
      chrome.tabs.query({}).then(async (tabs) => {
        for (const tab of tabs) {
          if (!Number.isInteger(tab?.id) || tab.id < 0) continue;
          try {
            const res = await chrome.tabs.sendMessage(tab.id, { action: "slRunBackup" });
            if (res?.started) return;
          } catch (_) {
          }
        }
      }).catch(() => {
      });
    });
  }
  var RELEASES_URL = "https://api.github.com/repos/dorimommy/Studio.lab/releases?per_page=20";
  var RELEASE_CACHE_KEY = "slReleaseCheck";
  var RELEASE_CACHE_MS = 24 * 60 * 60 * 1e3;
  var updateCheckPromise = null;
  var updateCheckForced = false;
  var PRERELEASE_RANK = {
    alpha: 1,
    beta: 2,
    preview: 3,
    rc: 4
  };
  var STABLE_RANK = 5;
  var NEXT_CHANNEL_RE = /^next(?:[\s-]+v?|v)(?=\d)/i;
  var NEXT_TAG_RE = /^next-v(\d+)\.(\d+)(?:\.(\d+))?(?:-(alpha|beta|preview|rc)[.-](\d+)(?:[.-]hotfix[.-](\d+))?)?$/i;
  var NEXT_VERSION_RE = /^next(?:[\s-]+v?|v)(\d+)\.(\d+)(?:\.(\d+))?(?:-(alpha|beta|preview|rc)[.-](\d+)(?:[.-]hotfix[.-](\d+))?)?$/i;
  var LEGACY_VERSION_RE = /^v?(\d+)\.(\d+)(?:\.(\d+))?(?:-(alpha|beta|preview|rc)[.-](\d+)(?:[.-]hotfix[.-](\d+))?)?(?:-release)?$/i;
  function detectReleaseChannel(value) {
    return NEXT_CHANNEL_RE.test((value || "").trim()) ? "next" : "legacy";
  }
  function matchToVersionParts(match) {
    if (!match) return null;
    const stage = match[4] ? PRERELEASE_RANK[match[4].toLowerCase()] ?? 0 : STABLE_RANK;
    return [
      Number(match[1]),
      Number(match[2]),
      Number(match[3] || 0),
      stage,
      Number(match[5] || 0),
      Number(match[6] || 0)
    ];
  }
  function versionParts(value, channel) {
    const trimmed = (value || "").trim();
    if (!trimmed) return null;
    const effectiveChannel = channel ?? detectReleaseChannel(trimmed);
    if (effectiveChannel === "next") {
      return matchToVersionParts(NEXT_VERSION_RE.exec(trimmed));
    }
    return matchToVersionParts(LEGACY_VERSION_RE.exec(trimmed));
  }
  function compareVersions(a, b, channel) {
    const leftChannel = channel ?? detectReleaseChannel(a);
    const rightChannel = channel ?? detectReleaseChannel(b);
    if (leftChannel !== rightChannel) return null;
    const left = versionParts(a, leftChannel);
    const right = versionParts(b, rightChannel);
    if (!left || !right) return null;
    for (let i = 0; i < left.length; i++) {
      if (left[i] !== right[i]) return left[i] > right[i] ? 1 : -1;
    }
    return 0;
  }
  function validRelease(item, channel = "legacy") {
    if (!item || item.draft || typeof item.tag_name !== "string") return null;
    const tag = item.tag_name.trim();
    const parsed = channel === "next" ? matchToVersionParts(NEXT_TAG_RE.exec(tag)) : matchToVersionParts(LEGACY_VERSION_RE.exec(tag));
    if (!parsed) return null;
    try {
      const url = new URL(item.html_url);
      if (url.origin !== "https://github.com" || !/^\/dorimommy\/Studio\.lab\/releases\/tag\/[^/]+$/.test(url.pathname)) return null;
      return { tag, url: url.href };
    } catch (_) {
      return null;
    }
  }
  async function checkForUpdates(force = false) {
    if (updateCheckPromise && (!force || updateCheckForced)) return updateCheckPromise;
    updateCheckForced = force;
    const run = (async () => {
      const manifest = chrome.runtime.getManifest();
      const currentVersion = manifest.version_name || manifest.version;
      const channel = detectReleaseChannel(currentVersion);
      const stored = await chrome.storage.local.get([RELEASE_CACHE_KEY]);
      let cache = stored[RELEASE_CACHE_KEY];
      let stale = false;
      const cacheMatchesChannel = cache && cache.channel === channel;
      const cacheIsFresh = cacheMatchesChannel && Number.isFinite(cache.checkedAt) && cache.checkedAt <= Date.now() && Date.now() - cache.checkedAt < RELEASE_CACHE_MS;
      if (force || !cacheIsFresh) {
        let controller = null;
        let timeout = null;
        const signal = typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(8e3) : (controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 8e3), controller.signal);
        try {
          const response = await fetch(RELEASES_URL, {
            headers: { Accept: "application/vnd.github+json" },
            credentials: "omit",
            referrerPolicy: "no-referrer",
            signal
          });
          if (!response.ok) throw new Error("GitHub release check failed");
          const releases = await response.json();
          if (!Array.isArray(releases)) throw new Error("Unexpected GitHub response");
          const latest2 = releases.map((item) => validRelease(item, channel)).filter((r) => Boolean(r)).reduce((best, release) => !best || (compareVersions(release.tag, best.tag, channel) ?? 0) > 0 ? release : best, null);
          cache = { checkedAt: Date.now(), channel, latest: latest2 };
          await chrome.storage.local.set({ [RELEASE_CACHE_KEY]: cache });
        } catch (_) {
          if (!cache || cache.channel && cache.channel !== channel) {
            return { ok: false, channel, currentVersion };
          }
          stale = true;
        } finally {
          if (timeout !== null) clearTimeout(timeout);
        }
      }
      const latest = cache?.latest ? validRelease({ tag_name: cache.latest.tag, html_url: cache.latest.url }, channel) : null;
      return {
        ok: true,
        stale,
        channel,
        currentVersion,
        latestVersion: latest?.tag || null,
        releaseUrl: latest?.url || null,
        updateAvailable: !!(latest && (compareVersions(latest.tag, currentVersion, channel) ?? 0) > 0),
        checkedAt: cache?.checkedAt || null
      };
    })();
    updateCheckPromise = run;
    try {
      return await run;
    } finally {
      if (updateCheckPromise === run) {
        updateCheckPromise = null;
        updateCheckForced = false;
      }
    }
  }
  if (typeof chrome !== "undefined" && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((message, sender, reply) => {
      if (message?.action === "slAccount") {
        if (!accountService) {
          reply({ ok: false, code: "unavailable", error: "Reload the extension to enable accounts." });
          return;
        }
        accountService.handle(message, sender).then(reply).catch(() => {
          reply({ ok: false, code: "unavailable", error: "The account service is unavailable. Reload the extension and retry." });
        });
        return true;
      }
      if (message?.action === "checkForUpdates") {
        checkForUpdates(message.force === true).then(reply).catch(() => reply({ ok: false }));
        return true;
      }
      if (message?.action === "slSyncBackupAlarm") {
        syncBackupAlarm().then(() => reply({ ok: true })).catch(() => reply({ ok: false }));
        return true;
      }
      if (message?.action !== "getTelemetryStatus") return;
      queue.then(async () => {
        try {
          const active = await chrome.declarativeNetRequest.getEnabledRulesets();
          reply({ enabled: active.includes("telemetry_blocker"), ok: !lastError, error: lastError });
        } catch (_) {
          reply({ enabled: null, ok: false, error: "Network rule status unavailable." });
        }
      });
      return true;
    });
  }
})();
