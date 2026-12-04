import { Image } from "expo-image";
import { forgetAccount } from "../data/storage";
import { widget } from "../data/widget";
import { deletePickerCopies } from "../screens/settings/pickerFiles";
import { clearExports } from "../screens/settings/share";
import type { Session } from "./session";
import type { DeviceCleanup } from "./sign-out";

/** The sign-out cleanup for this iPhone's storage, temporary files, image caches and widget. */
export function deviceCleanup(session: Pick<Session, "generation">): DeviceCleanup {
  return {
    forget: forgetAccount,
    clearPickerCopies: deletePickerCopies,
    clearExports,
    clearImages: async () => {
      await Promise.all([Image.clearMemoryCache(), Image.clearDiskCache()]);
    },
    clearWidget: () => widget.signOut(session.generation()),
  };
}
