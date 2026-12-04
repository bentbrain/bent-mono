import { Ket } from "../components/ket";
import { createFileRoute, Link } from "@tanstack/react-router";
import { cn } from "@bent/ui/utils";
import { Wordmark } from "../components/ui/public-page";
import { textLinkVariants } from "../components/ui/text-link";

export const Route = createFileRoute("/privacy")({
  head: () => ({
    meta: [
      { title: "Privacy · bent Fitness · bent.build" },
      {
        name: "description",
        content:
          "What the bent Fitness iPhone app reads and keeps, including Apple Health weigh-ins and runs, where it sends data and how to disconnect, sign out or delete it.",
      },
    ],
  }),
  component: Privacy,
});

/** Spacing and colour for the policy's headings, paragraphs and lists. */
const heading = "mt-[18px] mb-0";
const text = "m-0 max-w-[65ch] text-secondary-foreground";
const list = cn(text, "grid list-disc gap-2 pl-[1.25em]");

function Privacy() {
  return (
    <main className="mx-auto grid max-w-[720px] gap-3.5 px-gutter pt-8 pb-16">
      <Wordmark before={<Ket size={28} className="me-[7px]" />} />
      <h1 className="mt-2 mb-0 text-[length:clamp(2rem,8vw,3rem)]">
        bent Fitness privacy
      </h1>
      <p className={text}>
        bent Fitness is the iPhone app for your Fitness account at
        fitness.bent.build. You use it to plan and log training, food and
        bodyweight, and it can send your Apple Health weigh-ins and runs to the
        same account. This page covers what it reads, where that data goes, how
        it is kept and how to remove it.
      </p>

      <h2 className={heading}>Your Fitness account in the app</h2>
      <p className={text}>
        When you sign in, you approve the app to read and change your Fitness
        account: workouts, runs, meals, saved meals, weigh-ins, settings and
        equipment photos. Everything you enter in the app is saved to your
        account at fitness.bent.build. The app keeps its sign-in in the Keychain
        on that iPhone only.
      </p>
      <p className={text}>
        So the app opens without a connection, it keeps a copy of your account
        on the iPhone: your entries and settings, changes waiting to be saved,
        workout values you have typed but not saved yet, and equipment photos it
        has shown. The app asks iOS to leave this copy out of iCloud and
        computer backups. Signing out from the app's Settings deletes the
        sign-in, that copy and the photos from the iPhone. Changes and typed
        values that were still waiting are deleted too; the app warns you first
        and offers to export them. If your account doesn't open, Sign out on
        that screen ends the sign-in and leaves that copy on the iPhone; sign in
        and sign out from Settings to remove it. When Fitness has been updated
        and the app asks you to update it, install the current version first,
        then sign in and sign out from Settings to remove the copy.
      </p>

      <h2 className={heading}>The Apple Watch companion</h2>
      <p className={text}>
        The iPhone sends the current training plan or workout and your daily
        food totals and targets to your paired Apple Watch through Watch
        Connectivity. The watch can show the last plan or workout it received
        while your iPhone is out of reach. It shows food totals through the end
        of the day in your account's time zone. Set results and workout actions
        go back to the iPhone, which saves them to your Fitness account. Signing
        out clears the watch's copy when it receives the update from the iPhone.
      </p>

      <h2 className={heading}>What Apple Health sync reads</h2>
      <ul className={list}>
        <li>
          Weigh-ins: each body mass sample, with its time and weight in
          kilograms.
        </li>
        <li>
          Running workouts: each run's start and end time, duration and
          distance.
        </li>
      </ul>
      <p className={text}>
        The app asks Apple Health for read access to body mass, workouts and
        walking and running distance, which it uses to find a run's distance.
        You choose what to share on the Health permission screen and can change
        it at any time.
      </p>
      <p className={text}>
        During a strength workout, Fitness on Apple Watch records the workout in
        Apple Health with your permission. It reads heart rate and active energy
        to show them on the watch, and saves the strength workout with its
        active energy to Apple Health when the workout ends. These details stay
        in Apple Health and aren't sent to your Fitness account.
      </p>
      <p className={text}>
        During a structured run, Fitness on Apple Watch reads running distance
        to track steps and give pace feedback. With your permission, it saves
        the workout and completed steps to Apple Health. If you grant location
        access, the Watch saves the GPS route to Apple Health too. The route and
        step details stay in Apple Health. If you connect Apple Health sync in
        Settings, Fitness imports the run's dates, duration and distance to your
        account.
      </p>

      <h2 className={heading}>Where it goes</h2>
      <p className={text}>
        The iPhone uploads your entries and Health samples to fitness.bent.build
        over HTTPS. Exercise illustrations also load from fitness.bent.build,
        and an exercise's tutorial opens on YouTube when you choose it. The app
        contains no analytics, advertising or crash-reporting services. Its logs
        on the iPhone hold status codes and counts, not Health values or
        entries.
      </p>
      <p className={text}>
        If you connect an AI assistant on the Fitness website, the assistant can
        access the data covered by the permissions you approve. Plan access can
        include your goal, routines, equipment and any limitations you recorded.
        Review the permissions and the assistant provider's privacy policy
        before connecting.
      </p>
      <p className={text}>
        When you connect Apple Health in the app's Settings, the app uses your
        sign-in, which includes approval for iPhone sync, to get a device key
        from Fitness. That key can import weigh-ins and runs into your account
        and do nothing else:
      </p>
      <ul className={list}>
        <li>
          Fitness saves each new weigh-in and run as an entry. A weigh-in or run
          that matches one you already entered stays linked to your entry.
        </li>
        <li>
          Importing a run can change which of your entered runs an earlier
          Health run is paired with, the same way any Apple Health import does.
          When a closer match takes an entered run, Fitness saves the earlier
          Health run as its own entry.
        </li>
        <li>
          Each reply tells the app your account timezone and, for each sample it
          sent, whether Fitness added it, already had it or skipped it.
        </li>
        <li>
          The key cannot read your meals, training, notes or other entries, and
          cannot change your settings.
        </li>
      </ul>

      <h2 className={heading}>How it is kept</h2>
      <p className={text}>
        Fitness stores your entries in a private database for your account. For
        each Health sample it has synced, it keeps the sample's time, the entry
        it became or matched, and for runs the distance and duration, so a later
        sync never adds the same sample twice. Entries stay until you change or
        remove them in Fitness. When the app connects, Fitness records a digest
        of the one-time sign-in token so the token cannot be used again. Once a
        record is more than two days old and its device key can no longer
        import, Fitness deletes it the next time any iPhone connects.
      </p>
      <p className={text}>
        Fitness keeps equipment photos in private Cloudflare R2 storage that
        only Fitness can read, under names that don't identify you, and shows
        each photo only to your account. Removing a photo or deleting your
        account deletes it from that storage too.
      </p>
      <p className={text}>
        When you report a problem with an exercise illustration, Fitness keeps
        the exercise, the version of the illustration you were viewing, the
        reason you chose, your note and when you sent it, linked to your
        account. The app owner's list of reports leaves out the accounts that
        sent them, and the owner marks each report resolved once the
        illustration has been checked. Reports stay with your account and are
        part of its export.
      </p>
      <p className={text}>
        On the iPhone, the app keeps the Health sync device key in the Keychain
        on that device only. Its sync progress file holds Health query
        positions, the IDs of samples waiting to be sent and counts from recent
        syncs, and is excluded from backups.
      </p>

      <h2 className={heading}>Disconnect or delete</h2>
      <ul className={list}>
        <li>
          Disconnect under Settings → Apple Health stops syncing and clears the
          app's sync progress on the iPhone straight away, then asks Fitness to
          revoke the device key. If that request does not go through, for
          example while the iPhone is offline, the app asks again when it next
          opens, comes to the foreground or is unlocked, after any wait Fitness
          asked for. If Fitness replies that the key is not an iPhone sync key,
          the app stops asking and shows a notice to revoke it yourself in
          Fitness under Manage account → API keys.
        </li>
        <li>
          You can also revoke the key in Fitness under Manage account → API
          keys. Its name starts with "iPhone sync".
        </li>
        <li>
          To stop the app reading Health data, open the Health app, tap your
          profile picture, choose Apps under Privacy, then bent Fitness, and
          turn off each type.
        </li>
        <li>
          Weigh-ins and runs already imported stay in Fitness after you
          disconnect. Remove them in Fitness from Progress → Bodyweight and
          Progress → Sessions. Settings → Export account data and photos
          downloads everything your account holds.
        </li>
        <li>
          Sign out in the app's Settings to remove your account from the iPhone.
          Signing out does not disconnect Apple Health sync; disconnect it first
          if you want it to stop too.
        </li>
        <li>
          In Settings, choose{" "}
          <Link to="/delete-account" className={textLinkVariants()}>
            Delete account
          </Link>{" "}
          to permanently remove your sign-in and the data stored for your
          account. Fitness keeps a one-way digest of the old account ID to
          prevent queued sync from recreating the account. To remove offline
          copies, sign out of the iPhone app and clear Fitness site data in
          other browsers.
        </li>
      </ul>
    </main>
  );
}
