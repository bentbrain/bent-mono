// Decides whether a bun.lock change reaches an application's installed
// dependencies. A lockfile edit for one application leaves the packages of
// unrelated applications untouched, so those applications keep their release.

const DEPENDENCY_SECTIONS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
];

// bun.lock is JSON with trailing commas. Remove commas that close an object or
// array, leaving string contents untouched.
export function parseBunLock(text) {
  if (typeof text !== "string") throw new Error("Lockfile text is required.");
  let output = "";
  let inString = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (inString) {
      output += char;
      if (char === "\\") {
        output += text[index + 1] ?? "";
        index++;
      } else if (char === '"') inString = false;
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
      if (text[next] === "}" || text[next] === "]") continue;
    }
    output += char;
  }
  const lock = JSON.parse(output);
  if (
    !lock ||
    typeof lock !== "object" ||
    !lock.workspaces ||
    typeof lock.workspaces !== "object" ||
    !lock.packages ||
    typeof lock.packages !== "object"
  )
    throw new Error("Malformed bun.lock.");
  return lock;
}

function dependencyNames(entry) {
  const names = new Set();
  if (!entry || typeof entry !== "object") return names;
  for (const section of DEPENDENCY_SECTIONS) {
    const deps = entry[section];
    if (!deps || typeof deps !== "object") continue;
    for (const name of Object.keys(deps)) names.add(name);
  }
  return names;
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

// Package keys an install of the application can read: everything reachable
// from the root workspace and the application's workspace directories.
export function reachablePackages(lock, inputDirs) {
  const packages = lock.packages;
  const workspaces = lock.workspaces;
  const reached = new Set();
  const queue = [];
  const enqueue = (parentKey, names) => {
    for (const name of names) {
      const key = resolveKey(packages, parentKey, name);
      if (key && !reached.has(key)) {
        reached.add(key);
        queue.push(key);
      }
    }
  };
  for (const dir of ["", ...inputDirs]) {
    const workspace = workspaces[dir];
    if (!workspace) continue;
    enqueue(workspace.name ?? "", dependencyNames(workspace));
  }
  while (queue.length > 0) {
    const key = queue.shift();
    const entry = packages[key];
    if (!Array.isArray(entry)) continue;
    const metadata = entry.find(
      (part, index) => index > 0 && part && typeof part === "object",
    );
    enqueue(key, dependencyNames(metadata));
  }
  return reached;
}

const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

// True when the change can alter what the application installs. Malformed or
// missing lockfiles throw, so callers fail safe and release.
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

  for (const dir of ["", ...inputDirs]) {
    if (!same(before.workspaces[dir], after.workspaces[dir])) return true;
  }

  const changed = new Set();
  const keys = new Set([
    ...Object.keys(before.packages),
    ...Object.keys(after.packages),
  ]);
  for (const key of keys) {
    if (!same(before.packages[key], after.packages[key])) changed.add(key);
  }
  if (changed.size === 0) return false;

  for (const lock of [before, after]) {
    for (const key of reachablePackages(lock, inputDirs)) {
      if (changed.has(key)) return true;
    }
  }
  return false;
}
