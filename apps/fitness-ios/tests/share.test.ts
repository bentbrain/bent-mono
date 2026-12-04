import { describe, expect, mock, test } from "bun:test";

/** An in-memory stand-in for the app's caches folder, as expo-file-system shows it. */
const files = new Map<string, string>();
const folders = new Set(["file:///caches"]);
const path = (parts: (string | { uri: string })[]) =>
  parts.map((part) => (typeof part === "string" ? part : part.uri)).join("/");
const parent = (uri: string) => uri.slice(0, uri.lastIndexOf("/"));

/** Holds file writes until it resolves. */
let writeGate: Promise<void> = Promise.resolve();
/** Folders whose deletion fails, as when iOS refuses it. */
const stuck = new Set<string>();

class Directory {
  readonly uri: string;
  constructor(...parts: (string | { uri: string })[]) {
    this.uri = path(parts);
  }
  get exists() {
    return folders.has(this.uri);
  }
  delete() {
    if (!this.exists || stuck.has(this.uri)) throw new Error("The folder could not be deleted.");
    for (const key of [...files.keys()]) if (key.startsWith(`${this.uri}/`)) files.delete(key);
    for (const key of [...folders]) if (key === this.uri || key.startsWith(`${this.uri}/`)) folders.delete(key);
  }
}

class File {
  readonly uri: string;
  constructor(...parts: (string | { uri: string })[]) {
    this.uri = path(parts);
  }
  get exists() {
    return files.has(this.uri);
  }
  create(options: { intermediates?: boolean } = {}) {
    const folder = parent(this.uri);
    if (!folders.has(folder)) {
      if (!options.intermediates) throw new Error("No such folder.");
      for (let ancestor = folder; !folders.has(ancestor); ancestor = parent(ancestor)) folders.add(ancestor);
    }
    files.set(this.uri, "");
  }
  async write(text: string) {
    await writeGate;
    if (!folders.has(parent(this.uri))) throw new Error("No such folder.");
    files.set(this.uri, text);
  }
  delete() {
    if (!files.delete(this.uri)) throw new Error("No such file.");
  }
}

let sheetOpened!: () => void;
let available: () => Promise<boolean> = async () => true;
void mock.module("expo-file-system", () => ({ Directory, File, Paths: { cache: new Directory("file:///caches") } }));
void mock.module("expo-sharing", () => ({
  isAvailableAsync: () => available(),
  // The share sheet stays open: iOS ends the app before it closes.
  shareAsync: () => {
    sheetOpened();
    return new Promise(() => undefined);
  },
}));
const { clearExports, shareJson } = await import("../src/screens/settings/share");
const { clearPickerCopies, deletePickerCopies } = await import("../src/screens/settings/pickerFiles");

/** A synthetic full export with a photo, as Fitness returns it. */
const exportText = JSON.stringify({
  format: "fitness-export-v1",
  records: [{ id: "synthetic-weight", data: { kind: "weight", date: "2026-11-20", kg: 80 } }],
  photos: [{ id: "synthetic-photo", base64: "c3ludGhldGlj" }],
});

describe("export files", () => {
  test("one a share sheet left open is deleted at the next launch, photos included", async () => {
    const opened = new Promise<void>((resolve) => (sheetOpened = resolve));
    void shareJson("fitness-export.json", exportText, "Export account data and photos");
    await opened;
    expect([...files.values()]).toEqual([exportText]);

    // An earlier build wrote its exports straight into the caches folder.
    files.set("file:///caches/fitness-pending.json", "{}");
    files.set("file:///caches/unrelated.bin", "kept");
    clearExports();
    expect([...files.keys()]).toEqual(["file:///caches/unrelated.bin"]);
    // With nothing left, clearing again does nothing.
    clearExports();
  });

  test("one still starting when they're cleared, as at sign-out, writes nothing and opens no sheet", async () => {
    let release!: () => void;
    available = () => new Promise<boolean>((resolve) => (release = () => resolve(true)));
    let opened = false;
    sheetOpened = () => void (opened = true);
    const sharing = shareJson("fitness-export.json", exportText, "Export account data and photos");
    clearExports();
    release();
    await expect(sharing).rejects.toThrow("The export stopped because this iPhone's account data was removed.");
    expect(opened).toBe(false);
    expect([...files.keys()].filter((key) => key.endsWith(".json"))).toEqual([]);
    available = async () => true;
  });

  test("a stopped export deletes only its own file, not a newer export's", async () => {
    let release!: () => void;
    available = () => new Promise<boolean>((resolve) => (release = () => resolve(true)));
    const stopped = shareJson("fitness-pending.json", "{}", "Export pending changes");
    clearExports();
    const first = release;
    available = async () => true;
    const opened = new Promise<void>((resolve) => (sheetOpened = resolve));
    void shareJson("fitness-pending.json", '{"newer":true}', "Export pending changes");
    await opened;
    first();
    await expect(stopped).rejects.toThrow("The export stopped");
    expect([...files].filter(([key]) => key.endsWith(".json")).map(([, text]) => text)).toEqual(['{"newer":true}']);
    clearExports();
    expect([...files.keys()].filter((key) => key.endsWith(".json"))).toEqual([]);
  });

  test("an export stopped after creating its file deletes only its own folder", async () => {
    let releaseWrite!: () => void;
    writeGate = new Promise<void>((resolve) => (releaseWrite = resolve));
    const created = new Promise<void>((resolve) => setTimeout(resolve, 0));
    const stopped = shareJson("fitness-export.json", exportText, "Export account data and photos");
    await created;
    // The older export's file exists, waiting on its write.
    expect([...files.keys()].filter((key) => key.endsWith(".json"))).toHaveLength(1);
    clearExports();
    writeGate = Promise.resolve();
    const opened = new Promise<void>((resolve) => (sheetOpened = resolve));
    void shareJson("fitness-export.json", '{"newer":true}', "Export account data and photos");
    await opened;
    releaseWrite();
    await expect(stopped).rejects.toThrow();
    expect([...files].filter(([key]) => key.endsWith(".json")).map(([, text]) => text)).toEqual(['{"newer":true}']);
    clearExports();
  });

  test("photo picker copies that can't be deleted fail sign-out's step, and only it", () => {
    folders.add("file:///caches/ImagePicker");
    stuck.add("file:///caches/ImagePicker");
    expect(() => deletePickerCopies()).toThrow("The folder could not be deleted.");
    expect(() => clearPickerCopies()).not.toThrow();
    stuck.clear();
    deletePickerCopies();
    expect(folders.has("file:///caches/ImagePicker")).toBe(false);
  });

  test("are cleared at launch and when signing out", async () => {
    const app = await Bun.file(new URL("../src/App.tsx", import.meta.url)).text();
    const launch = app.slice(app.indexOf("function Root()"), app.indexOf("void openSavedAccount();"));
    expect(launch).toContain("clearExports();");
    const cleanup = await Bun.file(new URL("../src/account/device-cleanup.ts", import.meta.url)).text();
    expect(cleanup).toContain("    clearExports,\n");
  });
});
