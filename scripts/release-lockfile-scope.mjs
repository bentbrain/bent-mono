// Decides whether a bun.lock change reaches an application's installed
// dependencies. A lockfile edit for one application leaves the packages of
// unrelated applications untouched, so those applications keep their release.
// Anything this module cannot attribute counts as affecting the application.

const RESOLVED_SECTIONS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
];
const PEER_SECTION = "peerDependencies";
const ALL_SECTIONS = [...RESOLVED_SECTIONS, PEER_SECTION];
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
// "npm:<name>@<range>", the alias form whose target installs under the alias.
const NPM_ALIAS = /^npm:((?:@[^/@\s]+\/)?[^/@\s]+)@[^:/]*$/;

const isRecord = (value) =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

// bun.lock is JSON that allows one trailing comma after the last member of an
// object or array. Remove those commas, leaving string contents untouched, and
// reject any other comma so malformed text fails safe.
export function parseBunLock(text) {
  if (typeof text !== "string") throw new Error("Lockfile text is required.");
  let output = "";
  let inString = false;
  // The last character outside whitespace, so a trailing comma can be checked
  // to follow a value.
  let previous = "";
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (inString) {
      output += char;
      if (char === "\\") {
        output += text[index + 1] ?? "";
        index++;
      } else if (char === '"') {
        inString = false;
        previous = char;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
      output += char;
      continue;
    }
    if (char === ",") {
      let next = index + 1;
      while (/\s/.test(text[next] ?? "")) next++;
      if (text[next] === "}" || text[next] === "]") {
        if (!previous || "{[,:".includes(previous))
          throw new Error("Malformed bun.lock.");
        previous = ",";
        continue;
      }
    }
    output += char;
    if (!/\s/.test(char)) previous = char;
  }
  const lock = JSON.parse(output);
  if (
    !isRecord(lock) ||
    !isRecord(lock.workspaces) ||
    !isRecord(lock.packages) ||
    !Object.values(lock.workspaces).every(isRecord) ||
    !Object.values(lock.packages).every(
      (entry) =>
        Array.isArray(entry) &&
        typeof entry[0] === "string" &&
        entry
          .slice(1)
          .every((part) => typeof part === "string" || isRecord(part)),
    )
  )
    throw new Error("Malformed bun.lock.");
  return lock;
}

function names(entry, sections) {
  const found = new Set();
  if (!isRecord(entry)) return found;
  for (const section of sections) {
    const deps = entry[section];
    if (!isRecord(deps)) continue;
    for (const name of Object.keys(deps)) found.add(name);
  }
  return found;
}

function metadata(entry) {
  return entry.find((part, index) => index > 0 && isRecord(part));
}

// "name@version", "@scope/name@version" or "name@workspace:dir".
function splitSpec(spec) {
  const at = spec.indexOf("@", 1);
  return at < 0
    ? null
    : { name: spec.slice(0, at), resolution: spec.slice(at + 1) };
}

const packageName = (spec) => splitSpec(spec)?.name ?? spec;

function workspaceLink(entry) {
  const resolution = splitSpec(entry[0])?.resolution;
  return resolution?.startsWith("workspace:")
    ? resolution.slice("workspace:".length)
    : null;
}

// The folder a package row installs to, which is also an alias's name.
const folderName = (key) => keySegments(key).at(-1) ?? key;

function dependencyValues(record) {
  const values = [];
  if (!isRecord(record)) return values;
  for (const section of ALL_SECTIONS) {
    const deps = record[section];
    if (isRecord(deps)) values.push(...Object.values(deps));
  }
  return values;
}

// True when the lockfile uses only layouts this module attributes exactly:
// registry packages at plain versions (aliases included), workspace links to
// known workspaces, and dependency ranges, npm aliases or workspace
// specifiers. Tarballs, git, file and link sources, unlinked or shadowed
// workspaces and unknown row shapes return false, so the caller releases.
function supportedLayout(lock) {
  const workspaceDirs = new Map();
  for (const [dir, workspace] of Object.entries(lock.workspaces)) {
    if (typeof workspace.name === "string")
      workspaceDirs.set(workspace.name, dir);
  }
  for (const [key, entry] of Object.entries(lock.packages)) {
    if (key.startsWith("./")) return false;
    const spec = splitSpec(entry[0]);
    if (!spec) return false;
    const linked = workspaceLink(entry);
    if (linked !== null) {
      if (entry.length !== 1 || !Object.hasOwn(lock.workspaces, linked))
        return false;
    } else if (
      entry.length !== 4 ||
      typeof entry[1] !== "string" ||
      !isRecord(entry[2]) ||
      typeof entry[3] !== "string" ||
      !SEMVER.test(spec.resolution)
    )
      return false;
    // A package row named like a workspace must be that workspace's link.
    if (workspaceDirs.has(key) && linked !== workspaceDirs.get(key))
      return false;
    for (const value of dependencyValues(metadata(entry))) {
      if (!supportedSpecifier(value)) return false;
    }
  }
  for (const workspace of Object.values(lock.workspaces)) {
    for (const value of dependencyValues(workspace)) {
      if (!supportedSpecifier(value)) return false;
    }
  }
  return true;
}

function supportedSpecifier(value) {
  if (typeof value !== "string") return false;
  if (value.startsWith("workspace:") || NPM_ALIAS.test(value)) return true;
  return !/[:/]/.test(value);
}

// Bun stores a non-hoisted copy under its dependent's key ("parent/name") and
// resolves a dependency from the nearest enclosing key outward.
export function keySegments(key) {
  const parts = key ? key.split("/") : [];
  const segments = [];
  for (let index = 0; index < parts.length; index++) {
    // A scoped package name ("@scope/name") is one segment.
    if (parts[index].startsWith("@") && index + 1 < parts.length) {
      segments.push(`${parts[index]}/${parts[index + 1]}`);
      index++;
    } else segments.push(parts[index]);
  }
  return segments;
}

export function resolveKey(packages, parentKey, name) {
  const segments = keySegments(parentKey);
  for (let length = segments.length; length > 0; length--) {
    const candidate = `${segments.slice(0, length).join("/")}/${name}`;
    if (Object.hasOwn(packages, candidate)) return candidate;
  }
  return Object.hasOwn(packages, name) ? name : null;
}

// Package keys and workspace directories an install of the application can
// read: everything reachable from the root workspace and the application's
// workspace directories, following workspace links. Peers can resolve to any
// copy of the package, so a peer reaches every copy.
export function reachable(lock, inputDirs) {
  const { packages, workspaces } = lock;
  // Every copy of a package, by package name and by installed folder name.
  const copies = new Map();
  const index = (name, key) => {
    if (!copies.has(name)) copies.set(name, new Set());
    copies.get(name).add(key);
  };
  for (const [key, entry] of Object.entries(packages)) {
    index(packageName(entry[0]), key);
    index(folderName(key), key);
  }
  const keys = new Set();
  const dirs = new Set();
  const queue = [];
  const reach = (key) => {
    if (key && !keys.has(key)) {
      keys.add(key);
      queue.push(key);
    }
  };
  const visit = (parentKey, entry) => {
    for (const name of names(entry, RESOLVED_SECTIONS))
      reach(resolveKey(packages, parentKey, name));
    const peers = isRecord(entry) ? entry[PEER_SECTION] : undefined;
    for (const [name, value] of Object.entries(isRecord(peers) ? peers : {})) {
      reach(resolveKey(packages, parentKey, name));
      for (const key of copies.get(name) ?? []) reach(key);
      const target = typeof value === "string" ? NPM_ALIAS.exec(value) : null;
      for (const key of (target && copies.get(target[1])) ?? []) reach(key);
    }
  };
  const enterWorkspace = (dir, parentKey) => {
    if (dirs.has(dir)) return;
    dirs.add(dir);
    const workspace = workspaces[dir];
    // The root's dependencies resolve from the top level, whatever its name.
    if (workspace)
      visit(dir === "" ? "" : (workspace.name ?? parentKey ?? ""), workspace);
  };
  for (const dir of ["", ...inputDirs]) enterWorkspace(dir);
  while (queue.length > 0) {
    const key = queue.shift();
    const entry = packages[key];
    if (!entry) continue;
    const link = workspaceLink(entry);
    if (link !== null) enterWorkspace(link, key);
    else visit(key, metadata(entry));
  }
  return { keys, dirs };
}

const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

// The command names a package or workspace links, or null when Bun links a
// whole directory and the names are unknown.
// A string bin links under the installed folder's name, which is the alias for
// an aliased package.
function commands(record, folder) {
  if (!isRecord(record)) return [];
  if (record.binDir !== undefined) return null;
  if (isRecord(record.bin)) return Object.keys(record.bin);
  if (typeof record.bin === "string")
    return [folder.slice(folder.lastIndexOf("/") + 1)];
  return [];
}

// Hoisted packages and workspaces that link a command whose name another
// hoisted package or workspace also links. When every command name is unknown,
// every provider counts as contested.
function contestedProviders(lock) {
  const providers = new Map();
  const byCommand = new Map();
  let unknown = false;
  const add = (provider, linked) => {
    if (linked === null) unknown = true;
    if (!linked?.length && linked !== null) return;
    providers.set(provider, linked ?? []);
    for (const command of linked ?? []) {
      if (!byCommand.has(command)) byCommand.set(command, new Set());
      byCommand.get(command).add(provider);
    }
  };
  for (const [key, entry] of Object.entries(lock.packages)) {
    if (keySegments(key).length === 1)
      add(`package:${key}`, commands(metadata(entry), folderName(key)));
  }
  for (const [dir, workspace] of Object.entries(lock.workspaces))
    add(`workspace:${dir}`, commands(workspace, workspace.name ?? dir));
  const contested = new Set();
  for (const [provider, linked] of providers) {
    if (unknown || linked.some((command) => byCommand.get(command).size > 1))
      contested.add(provider);
  }
  return contested;
}

function declaredVersions(workspace) {
  const declared = new Map();
  if (!isRecord(workspace)) return declared;
  for (const section of [...RESOLVED_SECTIONS, PEER_SECTION]) {
    const deps = workspace[section];
    if (!isRecord(deps)) continue;
    for (const [name, version] of Object.entries(deps))
      declared.set(`${section}:${name}`, version);
  }
  return declared;
}

// Hoisted packages and workspaces link their commands into the shared root
// node_modules/.bin, where the first provider of a command name wins. When two
// providers link the same name, a change to either of them, or to which
// workspace declares one, can change the command every application runs.
function rootCommandsChanged(before, after, changedKeys) {
  const contested = new Set([
    ...contestedProviders(before),
    ...contestedProviders(after),
  ]);
  if (contested.size === 0) return false;
  for (const key of changedKeys) {
    if (contested.has(`package:${key}`)) return true;
  }
  const dirs = new Set([
    ...Object.keys(before.workspaces),
    ...Object.keys(after.workspaces),
  ]);
  for (const dir of dirs) {
    const old = before.workspaces[dir];
    const next = after.workspaces[dir];
    if (same(old, next)) continue;
    if (contested.has(`workspace:${dir}`)) return true;
    const oldDeclared = declaredVersions(old);
    const nextDeclared = declaredVersions(next);
    for (const declaration of new Set([
      ...oldDeclared.keys(),
      ...nextDeclared.keys(),
    ])) {
      if (oldDeclared.get(declaration) === nextDeclared.get(declaration))
        continue;
      const name = declaration.slice(declaration.indexOf(":") + 1);
      if (contested.has(`package:${name}`)) return true;
    }
  }
  return false;
}

// True when the change can alter what the application installs or runs.
// Malformed or missing lockfiles throw, so callers fail safe and release.
export function lockfileChangeAffects(beforeText, afterText, inputDirs) {
  const before = parseBunLock(beforeText);
  const after = parseBunLock(afterText);

  // Overrides, patches, trusted install scripts and format changes reach every
  // install.
  const topLevel = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of topLevel) {
    if (key === "workspaces" || key === "packages") continue;
    if (!same(before[key], after[key])) return true;
  }

  if (!supportedLayout(before) || !supportedLayout(after)) return true;

  const changedKeys = new Set();
  for (const key of new Set([
    ...Object.keys(before.packages),
    ...Object.keys(after.packages),
  ])) {
    if (!same(before.packages[key], after.packages[key])) changedKeys.add(key);
  }
  if (rootCommandsChanged(before, after, changedKeys)) return true;

  for (const lock of [before, after]) {
    const { keys, dirs } = reachable(lock, inputDirs);
    for (const dir of dirs) {
      if (!same(before.workspaces[dir], after.workspaces[dir])) return true;
    }
    for (const key of keys) {
      if (changedKeys.has(key)) return true;
    }
  }
  return false;
}
