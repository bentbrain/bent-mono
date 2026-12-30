import type { StaticImageData } from "next/image";
import collageDesktop from "@/assets/screenshots/collage-desktop.webp";
import collageMobile from "@/assets/screenshots/collage-mobile.webp";
import driveDesktop from "@/assets/screenshots/drive-desktop.webp";
import driveMobile from "@/assets/screenshots/drive-mobile.webp";
import fitnessDesktop from "@/assets/screenshots/fitness-desktop.webp";
import fitnessDesktopDark from "@/assets/screenshots/fitness-desktop-dark.webp";
import fitnessMobile from "@/assets/screenshots/fitness-mobile.webp";
import fitnessMobileDark from "@/assets/screenshots/fitness-mobile-dark.webp";
import homeDesktop from "@/assets/screenshots/home-desktop.webp";
import homeMobile from "@/assets/screenshots/home-mobile.webp";
import jpDesktop from "@/assets/screenshots/jp-desktop.webp";
import jpDesktopDark from "@/assets/screenshots/jp-desktop-dark.webp";
import jpMobile from "@/assets/screenshots/jp-mobile.webp";
import jpMobileDark from "@/assets/screenshots/jp-mobile-dark.webp";
import rockbustersDesktop from "@/assets/screenshots/rockbusters-desktop.webp";
import rockbustersDesktopDark from "@/assets/screenshots/rockbusters-desktop-dark.webp";
import rockbustersMobile from "@/assets/screenshots/rockbusters-mobile.webp";
import rockbustersMobileDark from "@/assets/screenshots/rockbusters-mobile-dark.webp";
import shopDesktop from "@/assets/screenshots/shop-desktop.webp";
import shopDesktopDark from "@/assets/screenshots/shop-desktop-dark.webp";
import shopMobile from "@/assets/screenshots/shop-mobile.webp";
import shopMobileDark from "@/assets/screenshots/shop-mobile-dark.webp";
import stayDesktop from "@/assets/screenshots/stay-desktop.webp";
import stayDesktopDark from "@/assets/screenshots/stay-desktop-dark.webp";
import stayMobile from "@/assets/screenshots/stay-mobile.webp";
import stayMobileDark from "@/assets/screenshots/stay-mobile-dark.webp";
import toolbarDesktop from "@/assets/screenshots/toolbar-desktop.webp";
import toolbarDesktopDark from "@/assets/screenshots/toolbar-desktop-dark.webp";
import toolbarMobile from "@/assets/screenshots/toolbar-mobile.webp";
import toolbarMobileDark from "@/assets/screenshots/toolbar-mobile-dark.webp";
import trackmapDesktop from "@/assets/screenshots/trackmap-desktop.webp";
import trackmapDesktopDark from "@/assets/screenshots/trackmap-desktop-dark.webp";
import trackmapMobile from "@/assets/screenshots/trackmap-mobile.webp";
import trackmapMobileDark from "@/assets/screenshots/trackmap-mobile-dark.webp";

export type AppId =
  | "fitness"
  | "trackmap"
  | "shop"
  | "rockbusters"
  | "home"
  | "jp"
  | "stay"
  | "drive"
  | "toolbar"
  | "collage";

export type Screenshot = Readonly<{
  image: StaticImageData;
  /** The same view in the app's dark theme, shown when bent.build is dark. */
  dark?: StaticImageData;
  /** Describes both images, which show the same view. */
  alt: string;
}>;

export type PhoneScreenshot = Screenshot &
  Readonly<{
    /** Tailwind background utility for the phone status bar. Defaults to white. */
    statusBar?: string;
    /** Dark variant of the utility. Defaults to dark:bg-black. */
    darkStatusBar?: string;
  }>;

const sourceRoot = "https://github.com/bentbrain/bent-mono/tree/main";

export type ShowcaseApp = Readonly<{
  id: AppId;
  name: string;
  tagline: string;
  domain: string;
  access: string;
  description: string;
  highlights: readonly string[];
  /** Public source code location, when the app's source is published. */
  source?: string;
  desktop: Screenshot;
  mobile: PhoneScreenshot;
}>;

export const apps: readonly ShowcaseApp[] = [
  {
    id: "fitness",
    name: "byo.fitness",
    tagline:
      "Plan runs, log workouts and track meals with the AI assistant you already use.",
    domain: "fitness.bent.build",
    access: "Open to everyone. The iPhone app is in public beta on TestFlight.",
    source: "https://github.com/bentbrain/bent-fitness",
    description:
      "byo.fitness plans and records strength sessions and runs, and tracks food and bodyweight, on the web and iPhone. Bring your own AI assistant. Connect ChatGPT, Claude or another MCP client, approve what it can read and change, and it logs your meals, weigh-ins and runs and proposes training plans for you to accept. On Apple Watch, you can record strength workouts and planned runs. On the website, press ⌘K on a Mac or Ctrl+K on Windows and Linux to search, start a workout or log food. The iPhone app uses the same account and syncs weigh-ins and runs with Apple Health.",
    highlights: [
      "Bring your own assistant, such as ChatGPT, Claude or another MCP client",
      "Strength sets and step-by-step runs with voice cues on Apple Watch",
      "Run results with kilometre splits, heart rate and pace",
      "Rest timer on the Lock Screen and iPhone widgets",
    ],
    desktop: {
      image: fitnessDesktop,
      dark: fitnessDesktopDark,
      alt: "byo.fitness week on desktop with Monday's Strength B, Tuesday's easy run and Wednesday's Strength A done, and today's Strength B open with its six exercises and Start workout.",
    },
    mobile: {
      image: fitnessMobile,
      dark: fitnessMobileDark,
      alt: "byo.fitness week on a phone with strength, run and calorie rings, a day strip with Monday to Wednesday done and Friday selected, and today's Strength B with Start workout.",
      statusBar: "bg-[#f4f9fa]",
      darkStatusBar: "dark:bg-[#10151a]",
    },
  },
  {
    id: "toolbar",
    name: "Feedback toolbar",
    tagline: "Pin comments to a website and send changes to a coding agent.",
    domain: "toolbar.bent.build",
    access: "Sign in with GitHub",
    source: `${sourceRoot}/apps/toolbar`,
    description:
      "Add a script tag to a website. Project members can then pin comment threads to page elements, reply and react, and send work requests to a coding agent on their own computer. The agent posts its results back to the thread.",
    highlights: [
      "Works with any web framework",
      "Runs in an iframe, separate from the site's styles",
      "Project members can use it on registered website origins",
      "Open source under the MIT license",
    ],
    desktop: {
      image: toolbarDesktop,
      dark: toolbarDesktopDark,
      alt: "Feedback toolbar on desktop over an example website, with a pin on highlighted heading text and a comment thread showing Resolve, Reply and Send to agent.",
    },
    mobile: {
      image: toolbarMobile,
      dark: toolbarMobileDark,
      alt: "Feedback toolbar on a phone over an example website, with a pin on highlighted heading text and a comment thread showing Resolve, Reply and Send to agent.",
      statusBar: "bg-[#f8f7f3]",
      darkStatusBar: "dark:bg-[#1a1b17]",
    },
  },
  {
    id: "shop",
    name: "Shop",
    tagline: "Design a t-shirt or tote from your photo. Orders have closed.",
    domain: "shop.bent.build",
    access: "Open to everyone. No longer taking orders.",
    description:
      "Pick the featured design or upload a photo on your phone. Adjust the background and effects, preview the result on a t-shirt and tote, then share the design by its link. The shop stopped taking orders on 11 December 2026.",
    highlights: [
      "Scan a QR code on desktop to edit on your phone",
      "Live t-shirt and tote previews",
      "Share a design by its link",
      "Designs stay saved on your device",
    ],
    desktop: {
      image: shopDesktop,
      dark: shopDesktopDark,
      alt: "Shop product page on desktop with a black t-shirt printed with a photo of a person in a white shirt that repeats the same photo, colour options, Make your own and a note that the shop no longer takes orders.",
    },
    mobile: {
      image: shopMobile,
      dark: shopMobileDark,
      alt: "Shop product page on a phone with a black t-shirt printed with a photo of a person in a white shirt that repeats the same photo, colour options, Make your own and a note that the shop no longer takes orders.",
    },
  },
  {
    id: "rockbusters",
    name: "Rockbusters",
    tagline: "Guess the band from one of Karl Pilkington’s cryptic clues.",
    domain: "rockbusters.lol",
    access: "Open to everyone",
    source: "https://github.com/bentbrain/rockbusters",
    description:
      "Each day brings one cryptic clue from Karl Pilkington's Rockbusters quiz on XFM, with the band's initials filled in. Play the clip to hear the clue and watch a cartoon Karl mouth his lines. Name the artist or band in five guesses, then share your result without giving away the answer.",
    highlights: [
      "A new clue every day",
      "Five guesses, with forgiving answer matching",
      "Original audio of the clue, then the answer",
      "Shareable results without spoilers",
    ],
    desktop: {
      image: rockbustersDesktop,
      dark: rockbustersDesktopDark,
      alt: "Rockbusters on desktop with the day's clue in large type, letter boxes for a two-word answer starting with K and L, a Hear it button, five hearts and a cartoon of Karl's head.",
    },
    mobile: {
      image: rockbustersMobile,
      dark: rockbustersMobileDark,
      alt: "Rockbusters on a phone with the day's clue in large type, letter boxes for a two-word answer starting with K and L, a Hear it button, five hearts and a cartoon of Karl's head.",
      statusBar: "bg-[#ffb3b6]",
      darkStatusBar: "dark:bg-[#121112]",
    },
  },
  {
    id: "jp",
    name: "Japan blog",
    tagline: "Travel blog from a trip to Japan.",
    domain: "jp.bent.build",
    access: "Open to everyone",
    source: `${sourceRoot}/apps/jp`,
    description:
      "Posts with photos and videos, a gallery you can filter by category and a map of geotagged photos and videos in and around Japan. Subscribe by email to get new posts.",
    highlights: [
      "Map of geotagged photos and videos in and around Japan",
      "Gallery filtered by category",
      "Email updates for new posts",
    ],
    desktop: {
      image: jpDesktop,
      dark: jpDesktopDark,
      alt: "Japan blog on desktop with the email signup, a map of Japan with photo pins and three recent posts.",
    },
    mobile: {
      image: jpMobile,
      dark: jpMobileDark,
      alt: "Japan blog on a phone with the email signup, the photo map and the latest post.",
    },
  },
  {
    id: "home",
    name: "Home",
    tagline: "3D model of an apartment with adjustable lighting.",
    domain: "home.bent.build",
    access: "Open to everyone",
    source: `${sourceRoot}/apps/home`,
    description:
      "An isometric 3D apartment with furniture, two cats and sunlight that follows the time of day. Turn the view in 90-degree steps and dim the lounge and bedroom lights. The lights are a simulation in your browser.",
    highlights: [
      "Four camera angles",
      "Lounge and bedroom brightness sliders",
      "Daylight based on the current time",
    ],
    desktop: {
      image: homeDesktop,
      alt: "Home on desktop with the isometric apartment, rotation arrows and lounge and bedroom light sliders.",
    },
    mobile: {
      image: homeMobile,
      alt: "Home on a phone with the isometric apartment, rotation arrows and lounge and bedroom light sliders.",
    },
  },
  {
    id: "trackmap",
    name: "Trackmap",
    tagline: "Turns a GPS activity file into a rotating 3D route.",
    domain: "trackmap.bent.build",
    access: "Open to everyone",
    source: `${sourceRoot}/apps/trackmap`,
    description:
      "Open a GPX, TCX, FIT or GeoJSON file and Trackmap draws the route and its elevation in 3D. Export it as a video, image or GIF. Files stay in your browser.",
    highlights: [
      "Camera, colour, title, units and route trimming controls",
      "MP4 in 9:16 or 1:1 over a plain colour, photo or video",
      "PNG and looping GIF, with an optional transparent background",
      "Sample route included",
    ],
    desktop: {
      image: trackmapDesktop,
      dark: trackmapDesktopDark,
      alt: "Trackmap editor on desktop with the sample route preview, file upload and appearance controls.",
    },
    mobile: {
      image: trackmapMobile,
      dark: trackmapMobileDark,
      alt: "Trackmap on a phone with the sample route card showing distance, elevation gain and elapsed time.",
    },
  },
  {
    id: "stay",
    name: "Stay",
    tagline: "Apartment guide for invited guests.",
    domain: "stay.bent.build",
    access: "Invited guests only",
    source: `${sourceRoot}/apps/stay`,
    description:
      "Guests sign in to search the house guide and ask questions, which an AI assistant answers from the guide and appliance manuals. The guide also has the Wi-Fi details and controls for the lights, TV and robot vacuum that work on the apartment Wi-Fi.",
    highlights: [
      "Searchable house guide",
      "AI answers from the guide and appliance manuals",
      "Wi-Fi password and QR code",
      "Host editing and guest invitations",
    ],
    desktop: {
      image: stayDesktop,
      dark: stayDesktopDark,
      alt: "Stay guest guide on desktop with sample content, a search box, the Ask AI button and the home controls card.",
    },
    mobile: {
      image: stayMobile,
      dark: stayMobileDark,
      alt: "Stay guest guide on a phone with sample content, a search box, the Ask AI button and the home controls card.",
    },
  },
  {
    id: "drive",
    name: "Drive",
    tagline: "Read-only Tesla status in ChatGPT.",
    domain: "drive.bent.build",
    access: "Invited GitHub accounts, plus a Tesla account",
    source: `${sourceRoot}/products/drive`,
    description:
      "An MCP server that lets ChatGPT read a Tesla's battery, range, charging, locks, climate and Sentry state. Sign in with an invited GitHub account, then approve read-only access with Tesla. The website has setup instructions.",
    highlights: [
      "Lists vehicles and reads their status",
      "Requests Tesla's read-only vehicle scope",
      "Your Tesla password stays with Tesla",
      "Tokens are encrypted and kept separate for each user",
    ],
    desktop: {
      image: driveDesktop,
      alt: "Drive website on desktop with an overview and the three connection steps.",
    },
    mobile: {
      image: driveMobile,
      alt: "Drive website on a phone with the overview.",
      statusBar:
        "bg-[linear-gradient(90deg,#1e0c0d,#280c0f_20%,#320d10_50%,#270b0e_80%,#200b0d)]",
    },
  },
  {
    id: "collage",
    name: "Maya's Collages",
    tagline: "Collage editor and public feed.",
    domain: "maya-collage.bent.build",
    access: "Public feed. Sign in to make collages.",
    source: `${sourceRoot}/apps/collage`,
    description:
      "Browse the public feed, or sign in to make square collages in your browser from stickers and colour, gradient or image backgrounds. Keep collages private, publish them to the feed or download them.",
    highlights: [
      "Sticker categories, layers and undo",
      "Feed shows the newest collages first, with maker and date",
      "Profile pages for each maker",
    ],
    desktop: {
      image: collageDesktop,
      alt: "Maya's Collages feed on desktop with a sample collage, its maker and date, and a Sign in button.",
    },
    mobile: {
      image: collageMobile,
      alt: "Maya's Collages feed on a phone with sample collages.",
      statusBar: "bg-[#f5f5f5]",
    },
  },
];
