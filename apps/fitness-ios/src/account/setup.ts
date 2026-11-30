import { useEffect, useState } from "react";
import { z } from "zod";
import { fitnessOrigin } from "./AccountProvider";

const availability = z.object({ publicSignup: z.boolean(), assistantSetup: z.boolean() });

/** Fetches the setup actions the website can currently complete. */
export function useSetupAvailability() {
  const [setup, setSetup] = useState({ publicSignup: false, assistantSetup: false });
  useEffect(() => {
    const controller = new AbortController();
    fetch(`${fitnessOrigin}/api/setup`, { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then((data: unknown) => {
        const parsed = availability.safeParse(data);
        if (parsed.success && !controller.signal.aborted) setSetup(parsed.data);
      })
      .catch(() => {
        // The app's offline setup and sign-in still work without this list.
      });
    return () => controller.abort();
  }, []);
  return setup;
}
