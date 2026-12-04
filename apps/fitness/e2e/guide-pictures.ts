import type { BrowserContext } from "@playwright/test";
import { guidePicturesUrl } from "@bent/fitness-contracts/guides";

/** A synthetic white 2 × 3 PNG, the shape of a guide sheet. */
const picture = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAA2iEnWAAAADklEQVR4nGP4DwYMKBQAvFgR71PJ/rgAAAAASUVORK5CYII=",
  "base64",
);

/**
 * Answers guide picture requests with a synthetic image, so browser tests
 * don't depend on the asset bucket. The release check covers the bucket.
 */
export async function serveGuidePictures(context: BrowserContext) {
  await context.route(`${guidePicturesUrl}**`, (route) =>
    route.fulfill({ contentType: "image/png", body: picture }),
  );
}
