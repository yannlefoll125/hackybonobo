export const API_VERSION = "hackybonobo/v1alpha1";
export const DEFAULT_SETTINGS = Object.freeze({
  endpoint: "http://127.0.0.1:8787",
  token: "hackybonobo-poc-token"
});

const SCRIPT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const RUN_AT = new Set(["document-start", "document-end", "document-idle"]);
const INJECT_INTO = new Set(["auto", "content", "page"]);
const ACTIVATION_EVENT = "hackybonobo:script-active";

function assert(condition, message) {
  if (!condition) throw new Error(`Invalid backend response: ${message}`);
}

function stringArray(value, field) {
  assert(Array.isArray(value), `${field} must be an array`);
  assert(value.every((item) => typeof item === "string"), `${field} must contain strings`);
  return value;
}

export function validateCatalog(value) {
  assert(value && typeof value === "object" && !Array.isArray(value), "body must be an object");
  assert(value.apiVersion === API_VERSION, `apiVersion must be ${API_VERSION}`);
  assert(typeof value.revision === "string", "revision must be a string");
  assert(Array.isArray(value.scripts), "scripts must be an array");
  assert(Array.isArray(value.diagnostics), "diagnostics must be an array");

  const ids = new Set();
  for (const script of value.scripts) {
    assert(script && typeof script === "object", "each script must be an object");
    assert(typeof script.id === "string" && SCRIPT_ID.test(script.id), "script id is invalid");
    assert(!ids.has(script.id), `duplicate script id ${script.id}`);
    ids.add(script.id);
    assert(typeof script.enabled === "boolean", `${script.id}.enabled must be boolean`);
    assert(typeof script.compatible === "boolean", `${script.id}.compatible must be boolean`);
    assert(typeof script.code === "string", `${script.id}.code must be a string`);
    assert(script.metadata && typeof script.metadata === "object", `${script.id}.metadata is required`);
    const metadata = script.metadata;
    assert(typeof metadata.name === "string" && metadata.name.length > 0, `${script.id}.name is required`);
    stringArray(metadata.matches, `${script.id}.matches`);
    stringArray(metadata.includes, `${script.id}.includes`);
    stringArray(metadata.excludes, `${script.id}.excludes`);
    stringArray(metadata.excludeMatches, `${script.id}.excludeMatches`);
    stringArray(metadata.grants, `${script.id}.grants`);
    assert(RUN_AT.has(metadata.runAt), `${script.id}.runAt is unsupported`);
    assert(INJECT_INTO.has(metadata.injectInto), `${script.id}.injectInto is unsupported`);
    assert(typeof metadata.noFrames === "boolean", `${script.id}.noFrames must be boolean`);
  }
  return value;
}

export function normalizeSettings(settings) {
  const rawEndpoint = String(settings?.endpoint || DEFAULT_SETTINGS.endpoint).trim();
  let url;
  try {
    url = new URL(rawEndpoint);
  } catch {
    throw new Error("Backend URL is invalid");
  }
  if (url.protocol !== "http:") throw new Error("POC backend URL must use http://");
  if (!new Set(["127.0.0.1", "localhost"]).has(url.hostname)) {
    throw new Error("POC backend must be on 127.0.0.1 or localhost");
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error("Backend URL cannot contain credentials, a query, or a fragment");
  }
  const endpoint = url.href.replace(/\/$/, "");
  const token = String(settings?.token || "").trim();
  if (!token) throw new Error("API token is required");
  return { endpoint, token };
}

function globOrRegexSource(pattern) {
  if (pattern.startsWith("/") && pattern.lastIndexOf("/") > 0) {
    const slash = pattern.lastIndexOf("/");
    const source = pattern.slice(1, slash);
    const flags = pattern.slice(slash + 1);
    // Validation happens in the extension, not in the injected page.
    new RegExp(source, flags);
    return { source, flags };
  }
  const source = "^" + pattern
    .replace(/[|\\{}()[\]^$+?.]/g, "\\$&")
    .replace(/\*/g, ".*") + "$";
  return { source, flags: "" };
}

function matchPatternSource(pattern) {
  if (pattern === "<all_urls>") {
    return { source: "^(?:https?|file|ftp):\\/\\/", flags: "" };
  }
  const match = /^(\*|http|https|file|ftp):\/\/([^/]*)(\/.*)$/.exec(pattern);
  if (!match) throw new Error(`Invalid Chromium match pattern: ${pattern}`);
  const [, scheme, host, path] = match;
  const schemeSource = scheme === "*" ? "https?" : scheme;
  let hostSource;
  if (scheme === "file") {
    hostSource = "";
  } else if (host === "*") {
    hostSource = "[^/]+";
  } else if (host.startsWith("*.")) {
    const base = host.slice(2).replace(/[|\\{}()[\]^$+?.]/g, "\\$&");
    hostSource = `(?:[^/]+\\.)*${base}`;
  } else {
    hostSource = host.replace(/[|\\{}()[\]^$+?.]/g, "\\$&");
  }
  const pathSource = path
    .replace(/[|\\{}()[\]^$+?.]/g, "\\$&")
    .replace(/\*/g, ".*");
  return { source: `^${schemeSource}:\\/\\/${hostSource}${pathSource}$`, flags: "" };
}

function activatedCode(script) {
  const marker = `globalThis.document?.dispatchEvent(new CustomEvent(${JSON.stringify(ACTIVATION_EVENT)}, { detail: ${JSON.stringify(script.id)} }));`;
  return `${marker}\n${script.code}`;
}

function guardCode(script) {
  // @match and @include are a union in userscript metadata. Chromium can perform
  // the entire positive match when @include is absent; otherwise the wrapper
  // combines both types after a coarse <all_urls> registration.
  const includes = script.metadata.includes.map(globOrRegexSource);
  const positives = includes.length
    ? [...script.metadata.matches.map(matchPatternSource), ...includes]
    : [];
  const excludes = script.metadata.excludes.map(globOrRegexSource);
  if (positives.length === 0 && excludes.length === 0) return activatedCode(script);

  const includeJson = JSON.stringify(positives);
  const excludeJson = JSON.stringify(excludes);
  return `(() => {
  const hbUrl = globalThis.location.href;
  const hbTest = (rule) => new RegExp(rule.source, rule.flags).test(hbUrl);
  const hbIncludes = ${includeJson};
  const hbExcludes = ${excludeJson};
  if (hbIncludes.length && !hbIncludes.some(hbTest)) return;
  if (hbExcludes.some(hbTest)) return;
  (() => {
${activatedCode(script)}
  })();
})();`;
}

export function buildRegistration(script) {
  // When only @include is supplied, Chromium still needs a coarse @match.
  // The injected guard above performs the Tampermonkey-style wildcard/regex check.
  const matches = script.metadata.includes.length === 0 && script.metadata.matches.length
    ? script.metadata.matches
    : ["<all_urls>"];
  return {
    id: script.id,
    matches,
    excludeMatches: script.metadata.excludeMatches,
    allFrames: !script.metadata.noFrames,
    runAt: script.metadata.runAt.replace("-", "_"),
    world: script.metadata.injectInto === "page" ? "MAIN" : "USER_SCRIPT",
    js: [{ code: guardCode(script) + `\n//# sourceURL=hackybonobo://${script.id}.user.js` }]
  };
}

export function desiredRegistrations(catalog, enabledOverrides = {}) {
  return catalog.scripts
    .filter((script) => {
      const enabled = Object.prototype.hasOwnProperty.call(enabledOverrides, script.id)
        ? enabledOverrides[script.id]
        : script.enabled;
      return enabled && script.compatible;
    })
    .map(buildRegistration);
}
