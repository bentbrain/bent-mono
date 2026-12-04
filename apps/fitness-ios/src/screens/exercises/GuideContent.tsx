import { useState } from "react";
import { Alert, Linking, Pressable, View } from "react-native";
import { openBrowserAsync } from "expo-web-browser";
import { StackActions, useNavigation } from "@react-navigation/native";
import { useCSSVariable } from "uniwind";
import { routineAddition, storedExercises } from "@bent/fitness-contracts";
import { catalogue } from "@bent/fitness-contracts/catalogue";
import { catalogueLinkFor, customExerciseFor, linkToCatalogue } from "@bent/fitness-contracts/custom";
import { settingsId } from "@bent/fitness-contracts/domain";
import type { CustomExercise, Exercise } from "@bent/fitness-contracts/domain";
import { guideIllustrated } from "@bent/fitness-contracts/guides";
import type { Guide } from "@bent/fitness-contracts/guides";
import { reportCopy } from "@bent/fitness-contracts/reports";
import { useAccount } from "../../account/AccountProvider";
import { Button } from "../../ui/Button";
import { haptic } from "../../ui/haptics";
import { LoadingImage } from "../../ui/Image";
import { SkeletonsCovered } from "../../ui/Skeleton";
import { Card } from "../../ui/Layout";
import { ListRow, ListSection } from "../../ui/List";
import { Symbol } from "../../ui/Symbol";
import { AppText } from "../../ui/Text";
import { cn } from "../../ui/utils";
import {
  guideFor,
  guideImage,
  guideThumb,
  nameFor,
  prescriptionText,
  recordingNotes,
  writtenLabel,
} from "../shared/exercise";
import { IllustrationViewer } from "./IllustrationViewer";
import { demonstrationUrl, lastResult, measuredExercise, planEntries, tutorialUrl } from "./library";

/**
 * One exercise's guide: illustration when it has one, tutorial, how to
 * record it with the user's prescriptions and last result, setup, steps and
 * what to watch for.
 * The Exercise screen shows it in full; the guide sheet shows it compact,
 * with the illustration's middle frames in place of the full picture.
 */
export function GuideContent({
  id,
  prescription,
  compact = false,
}: {
  id: string;
  prescription?: Exercise;
  compact?: boolean;
}) {
  const { settings } = useAccount();
  const guide = guideFor(id);
  const custom = guide ? undefined : customExerciseFor(settings, id);
  if (custom) return <WrittenGuide custom={custom} prescription={prescription} compact={compact} />;
  if (!guide)
    return (
      <Card testID="exercise-guide-fallback" className="gap-2">
        {prescription ? (
          <>
            <AppText weight="semibold">{prescriptionText(prescription)}</AppText>
            <AppText>{recordingNotes(prescription)}</AppText>
          </>
        ) : null}
        <AppText>
          Use a familiar movement and a light practice set. Ask a qualified trainer for setup and form guidance.
        </AppText>
      </Card>
    );
  return (
    <View className={compact ? "gap-5" : "gap-6"} testID={`exercise-guide-${id}`}>
      {guideIllustrated(guide.id) ? <Illustration guide={guide} compact={compact} /> : null}
      <YouTubeLink
        url={tutorialUrl(guide.video)}
        title="Watch tutorial"
        detail={guide.credit}
        footer="Tutorial opens on YouTube. Start light and stop if a movement hurts."
        failure="Couldn't open the tutorial"
        testID="exercise-tutorial"
      />
      <Recording id={id} prescription={prescription} />
      <GuideSteps setup={guide.setup} steps={guide.steps} avoid={guide.avoid} />
    </View>
  );
}

/**
 * An exercise an assistant wrote for the account: a label, an offer to
 * switch to a catalogue guide once one covers it, a demonstration search,
 * how to record it, and its written steps.
 */
function WrittenGuide({
  custom,
  prescription,
  compact,
}: {
  custom: CustomExercise;
  prescription?: Exercise;
  compact: boolean;
}) {
  return (
    <View className={compact ? "gap-5" : "gap-6"} testID={`exercise-guide-${custom.id}`}>
      <View className="flex-row items-center gap-2 px-1" testID="exercise-written">
        <Symbol name="info.circle" size={15} weight="semibold" tintColorClassName="accent-primary" />
        <AppText textRole="footnote" weight="semibold" tone="primary">
          {writtenLabel}
        </AppText>
      </View>
      {compact ? null : <CatalogueLinkOffer id={custom.id} />}
      <YouTubeLink
        url={demonstrationUrl(custom.name)}
        title="Find a demonstration"
        detail="YouTube search"
        footer="Search results open on YouTube. Start light and stop if a movement hurts."
        failure="Couldn't open the search"
        testID="exercise-demonstration"
      />
      <Recording id={custom.id} prescription={prescription} />
      <GuideSteps setup={custom.setup} steps={custom.steps} avoid={custom.avoid} />
    </View>
  );
}

/** Offers to switch a written exercise to the catalogue entry that now covers it. */
function CatalogueLinkOffer({ id }: { id: string }) {
  const { settings, sync } = useAccount();
  const navigation = useNavigation();
  // Switch only to entries Fitness can store, so the save isn't refused.
  const entries = storedExercises(catalogue, sync.storedContract);
  const link = catalogueLinkFor(settings, id, entries);
  if (!link) return null;
  const pictured = guideIllustrated(link.entry.id);
  const relink = () => {
    const latest = sync.latest(settingsId);
    if (latest.data?.kind !== "settings") return;
    const current = catalogueLinkFor(latest.data, id, entries);
    if (!current) return;
    if (sync.put(linkToCatalogue(latest.data, id, current.entry), settingsId, latest.revision)) {
      haptic("success");
      navigation.dispatch(StackActions.replace("Exercise", { id: current.entry.id }));
    } else {
      haptic("error");
      Alert.alert("Couldn't switch guides", sync.error || "Resolve the sync message and try again.");
    }
  };
  return (
    <Card className="gap-3" testID="exercise-catalogue-link">
      <AppText weight="semibold">
        {pictured ? "A guide with pictures is available" : "A catalogue guide is available"}
      </AppText>
      <AppText tone="secondary">
        {link.entry.name} has {pictured ? "an illustrated" : "a written"} guide and a tutorial video. Use it in your
        routines and planned sessions in place of this one. Workouts you recorded keep their results.
      </AppText>
      <Button
        label={pictured ? "Use the illustrated guide" : "Use the catalogue guide"}
        onPress={relink}
        testID="exercise-catalogue-link-accept"
      />
    </Card>
  );
}

/** Set up, Move and Watch for, from a guide or a written exercise. */
function GuideSteps({ setup, steps, avoid }: { setup: string; steps: string[]; avoid: string }) {
  return (
    <>
      <ListSection title="Set up">
        <View className="px-4 py-3">
          <AppText>{setup}</AppText>
        </View>
      </ListSection>
      <ListSection title="Move">
        {steps.map((step, index) => (
          <View
            key={step}
            className="flex-row gap-3 px-4 py-3"
            accessible
            accessibilityLabel={`Step ${index + 1}: ${step}`}
          >
            <View className="size-7 items-center justify-center rounded-full bg-primary-soft">
              <AppText textRole="footnote" weight="bold" tone="primary" numeric>
                {index + 1}
              </AppText>
            </View>
            <AppText className="flex-1 pt-0.5">{step}</AppText>
          </View>
        ))}
      </ListSection>
      <ListSection title="Watch for">
        <View className="flex-row gap-3 px-4 py-3">
          <Symbol name="exclamationmark.triangle.fill" size={18} tintColorClassName="accent-missed" />
          <AppText className="flex-1">{avoid}</AppText>
        </View>
      </ListSection>
    </>
  );
}

/**
 * The illustration, tappable to view it full screen, and the action that
 * reports a problem with it.
 */
function Illustration({ guide, compact }: { guide: Guide; compact: boolean }) {
  const [open, setOpen] = useState(false);
  const navigation = useNavigation();
  const full = guideImage(guide.id);
  const thumb = guideThumb(guide.id);
  if (!full || !thumb) return null;
  return (
    <View className="gap-2">
      <Pressable
        testID="exercise-illustration"
        accessibilityRole="imagebutton"
        accessibilityLabel={guide.illustrationAlt}
        accessibilityHint="Opens the illustration full screen"
        onPress={() => {
          haptic("light");
          setOpen(true);
        }}
        className="overflow-hidden rounded-card bg-card-alt border-continuous active:opacity-80"
      >
        {/* The full-screen viewer covers this image without leaving the screen. */}
        <SkeletonsCovered value={open}>
          <LoadingImage
            source={{ uri: compact ? thumb : full }}
            // Thumbnails are 512 × 206 and illustrations 1024 × 1536.
            className={cn("w-full", compact ? "aspect-[512/206]" : "aspect-[2/3]")}
            contentFit="cover"
            cachePolicy="memory-disk"
            transition={150}
          />
        </SkeletonsCovered>
        <View
          className="absolute right-2.5 bottom-2.5 flex-row items-center gap-1.5 rounded-full bg-card px-3 py-1.5"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <Symbol
            name="arrow.up.left.and.arrow.down.right"
            size={12}
            weight="semibold"
            tintColorClassName="accent-primary"
          />
          <AppText textRole="caption" weight="semibold" tone="primary">
            {compact ? "Full illustration" : "Full screen"}
          </AppText>
        </View>
      </Pressable>
      <AppText textRole="footnote" tone="muted" className="px-1">
        AI-generated reference. Compare both views with the written cues and video demonstration.
      </AppText>
      <Pressable
        testID="exercise-illustration-report"
        accessibilityRole="button"
        accessibilityHint="Opens a short form for the app owner"
        onPress={() => {
          haptic("light");
          navigation.navigate("IllustrationReport", { id: guide.id, revision: guide.revision });
        }}
        className="min-h-11 flex-row items-center gap-1.5 self-start px-1 active:opacity-60"
      >
        <Symbol name="flag" size={13} weight="semibold" tintColorClassName="accent-primary" />
        <AppText textRole="footnote" weight="semibold" tone="primary">
          {reportCopy.action}
        </AppText>
      </Pressable>
      <IllustrationViewer
        uri={full}
        alt={guide.illustrationAlt}
        title={nameFor(guide.id)}
        visible={open}
        onClose={() => setOpen(false)}
      />
    </View>
  );
}

/** Opens a YouTube page in an in-app browser, or in YouTube or Safari when that is unavailable. */
function YouTubeLink({
  url,
  title,
  detail,
  footer,
  failure,
  testID,
}: {
  url: string;
  title: string;
  detail: string;
  footer: string;
  /** The alert title when nothing can open the page. */
  failure: string;
  testID: string;
}) {
  const tint = useCSSVariable("--color-primary");
  const [opening, setOpening] = useState(false);
  const open = async () => {
    haptic("light");
    setOpening(true);
    try {
      await openBrowserAsync(url, {
        controlsColor: typeof tint === "string" ? tint : undefined,
        dismissButtonStyle: "done",
      });
    } catch {
      try {
        await Linking.openURL(url);
      } catch {
        haptic("error");
        Alert.alert(failure, "Check your connection, then try again.");
      }
    } finally {
      setOpening(false);
    }
  };
  return (
    <ListSection footer={footer}>
      <Pressable
        testID={testID}
        accessibilityRole="link"
        accessibilityLabel={`${title}, ${detail}`}
        accessibilityHint="Opens on YouTube"
        accessibilityState={{ busy: opening }}
        disabled={opening}
        onPress={() => void open()}
        className="active:bg-card-alt"
      >
        <View className={cn("min-h-16 flex-row items-center gap-3 px-4 py-3", opening && "opacity-60")}>
          <View className="size-8 items-center justify-center rounded-[9px] bg-primary">
            <Symbol name="play.fill" size={15} weight="semibold" tintColorClassName="accent-primary-foreground" />
          </View>
          <View className="min-w-0 flex-1 gap-0.5">
            <AppText weight="semibold" tone="primary">
              {title}
            </AppText>
            <AppText textRole="footnote" tone="muted">
              {detail}
            </AppText>
          </View>
          <Symbol name="arrow.up.right" size={13} weight="semibold" tintColorClassName="accent-chevron" />
        </View>
      </Pressable>
    </ListSection>
  );
}

/** How to record the exercise, each routine's prescription and the last result. */
function Recording({ id, prescription }: { id: string; prescription?: Exercise }) {
  const { settings, sync } = useAccount();
  const navigation = useNavigation();
  const routines = settings?.routines ?? [];
  // A guide opened from a plan or workout shows that prescription's results.
  const measured = prescription ?? measuredExercise(settings, id);
  if (!measured) return null;
  const plan = planEntries(routines, id);
  const addition = routineAddition(measured.id, sync.storedContract);
  const previous = lastResult(
    sync.records,
    prescription?.id ?? id,
    settings?.units ?? "kg",
    settings?.exerciseLinks,
    measured,
  );
  return (
    <ListSection title="How to record it" testID="exercise-recording">
      <ListRow icon="square.and.pencil" label={recordingNotes(measured)} />
      {plan.length ? (
        plan.map(({ routine, exercise }, index) => (
          <ListRow
            key={`${routine}-${index}`}
            icon="calendar"
            label={routine}
            description={prescriptionText(exercise)}
          />
        ))
      ) : (
        <ListRow
          icon="calendar.badge.plus"
          label="Not in your routines"
          description={addition.text}
          testID="exercise-open-plan"
          {...(addition.addable
            ? {
                navigates: true,
                accessibilityHint: "Opens Repeating week",
                onPress: () =>
                  navigation.navigate("Tabs", { screen: "SettingsTab", params: { screen: "PlanSettings" } }),
              }
            : {})}
        />
      )}
      <ListRow
        icon="clock.arrow.circlepath"
        label="Last time"
        description={previous ?? "Not recorded yet"}
        testID="exercise-last-result"
      />
    </ListSection>
  );
}
