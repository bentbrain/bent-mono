import type { BrowserContext } from "@playwright/test";
import { guidePicturesUrl } from "@bent/fitness-contracts/guides";

/**
 * A synthetic white 2 × 3 AVIF, encoded with the settings the guide
 * pictures use (quality 70, 4:4:4), so pages decode a real AVIF file.
 */
const picture = Buffer.from(
  "AAAAHGZ0eXBhdmlmAAAAAG1pZjFhdmlmbWlhZgAAANZtZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAACJpbG9jAAAAAERAAAEAAQAAAAAA+gABAAAAAAAAACIAAAAjaWluZgAAAAAAAQAAABVpbmZlAgAAAAABAABhdjAxAAAAAA5waXRtAAAAAAABAAAAVmlwcnAAAAA4aXBjbwAAAAxhdjFDgSACAAAAABRpc3BlAAAAAAAAAAIAAAADAAAAEHBpeGkAAAAAAwgICAAAABZpcG1hAAAAAAAAAAEAAQOBAgMAAAAqbWRhdBIACgg4AHNoCGg0gDIUFcJjJKAA8oAAAAEASFdP6z4gMzo=",
  "base64",
);

/**
 * Answers guide picture requests with a synthetic image, so browser tests
 * don't depend on the asset bucket. The release check covers the bucket.
 */
export async function serveGuidePictures(context: BrowserContext) {
  await context.route(`${guidePicturesUrl}**`, (route) =>
    route.fulfill({ contentType: "image/avif", body: picture }),
  );
}
