import { Directory, File, Paths } from "expo-file-system";
import { isAvailableAsync, shareAsync } from "expo-sharing";

/** The folder in the app's caches that holds export files while they're shared. */
const exportsFolder = () => new Directory(Paths.cache, "Exports");

/** Export files that earlier builds wrote straight into the app's caches. */
const earlierExports = ["fitness-export.json", "fitness-pending.json", "fitness-typed-values.json"];

/**
 * Writes JSON text to a temporary file and opens the share sheet, so it can
 * be saved to Files or sent. The file is deleted once the sheet closes. When
 * iOS ends the app while the sheet is open, `clearExports` deletes it at the
 * next launch or sign-out.
 */
export async function shareJson(name: string, text: string, dialogTitle: string) {
  if (!(await isAvailableAsync())) throw new Error("Sharing is not available on this iPhone.");
  const file = new File(exportsFolder(), name);
  if (file.exists) file.delete();
  file.create({ intermediates: true });
  try {
    await file.write(text);
    await shareAsync(file.uri, { mimeType: "application/json", UTI: "public.json", dialogTitle });
  } finally {
    if (file.exists) file.delete();
  }
}

/**
 * Deletes every export file left on this iPhone, including full account
 * exports with photos. The app calls this at launch, before any share sheet
 * can open, and when signing out. Throws when a file is still there.
 */
export function clearExports() {
  const folder = exportsFolder();
  if (folder.exists) folder.delete();
  for (const name of earlierExports) {
    const file = new File(Paths.cache, name);
    if (file.exists) file.delete();
  }
}
