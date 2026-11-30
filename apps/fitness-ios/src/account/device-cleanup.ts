import { Image } from "expo-image";
import { forgetAccount } from "../data/storage";
import { widget } from "../data/widget";
import { clearPickerCopies } from "../screens/settings/pickerFiles";
import type { Session } from "./session";
import type { DeviceCleanup } from "./sign-out";

/** The sign-out cleanup for this iPhone's storage, image caches and widget. */
export function deviceCleanup(session: Pick<Session, "generation">): DeviceCleanup {
  return {
    forget: forgetAccount,
    clearPickerCopies,
    clearImages: async () => {
      await Promise.all([Image.clearMemoryCache(), Image.clearDiskCache()]);
    },
    clearWidget: () => widget.signOut(session.generation()),
  };
}
