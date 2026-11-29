import type { PebbleExpression } from "@bent/fitness-contracts/pebble";
import neutral from "@bent/fitness-contracts/pebble-assets/pebble-default.png";
import nudge from "@bent/fitness-contracts/pebble-assets/pebble-nudge.png";
import focus from "@bent/fitness-contracts/pebble-assets/pebble-focus.png";
import rest from "@bent/fitness-contracts/pebble-assets/pebble-rest.png";
import wink from "@bent/fitness-contracts/pebble-assets/pebble-wink.png";
import celebrate from "@bent/fitness-contracts/pebble-assets/pebble-celebrate.png";

import neutralMotion from "@bent/fitness-contracts/pebble-assets/pebble-default.webp";
import nudgeMotion from "@bent/fitness-contracts/pebble-assets/pebble-nudge.webp";
import focusMotion from "@bent/fitness-contracts/pebble-assets/pebble-focus.webp";
import restMotion from "@bent/fitness-contracts/pebble-assets/pebble-rest.webp";
import celebrateMotion from "@bent/fitness-contracts/pebble-assets/pebble-celebrate.webp";

const animated: Partial<Record<PebbleExpression, string>> = {
  default: neutralMotion,
  nudge: nudgeMotion,
  focus: focusMotion,
  rest: restMotion,
  celebrate: celebrateMotion,
};

const assets = { default: neutral, nudge, focus, rest, wink, celebrate };

/** Decorative artwork. The surrounding labels carry the state and action. */
export function Pebble({
  expression = "default",
  size = 28,
  motion = false,
}: {
  expression?: PebbleExpression;
  size?: number;
  motion?: boolean;
}) {
  const image = (
    <img
      className="pebble"
      data-pebble={expression}
      src={assets[expression]}
      width={size}
      height={size}
      alt=""
    />
  );
  const animation = motion ? animated[expression] : undefined;
  return animation ? (
    <picture className="pebble-picture">
      <source
        media="(prefers-reduced-motion: no-preference)"
        type="image/webp"
        srcSet={animation}
      />
      {image}
    </picture>
  ) : (
    image
  );
}
