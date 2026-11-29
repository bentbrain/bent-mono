import { useLayoutEffect } from "react";
import { useNavigation } from "@react-navigation/native";
import type { StaticScreenProps } from "@react-navigation/native";
import { guideExerciseId } from "@bent/fitness-contracts/custom";
import { useAccount } from "../../account/AccountProvider";
import { Screen } from "../../ui/Layout";
import { nameFor } from "../shared/exercise";
import { GuideContent } from "./GuideContent";

/** One exercise's full guide, opened from the Exercises list or a guide sheet. */
export function ExerciseScreen({ route }: StaticScreenProps<{ id: string }>) {
  const navigation = useNavigation();
  const { settings } = useAccount();
  // A custom exercise switched to the catalogue opens the catalogue guide,
  // even on a screen opened before the switch synced.
  const id = guideExerciseId(settings, route.params.id);
  const title = nameFor(id, settings);
  useLayoutEffect(() => {
    navigation.setOptions({ title });
  }, [navigation, title]);
  return (
    <Screen testID="exercise-screen">
      <GuideContent id={id} />
    </Screen>
  );
}
