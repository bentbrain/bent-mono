import { Pebble } from "../../ui/Pebble";
import { View } from "react-native";
import { useLayoutEffect } from "react";
import { useNavigation } from "@react-navigation/native";
import type { StaticScreenProps } from "@react-navigation/native";
import { Button, HeaderIconButton } from "../../ui/Button";
import { Screen } from "../../ui/Layout";
import type { Exercise } from "@bent/fitness-contracts/domain";
import { GuideContent } from "../exercises/GuideContent";
import { guideExerciseId } from "@bent/fitness-contracts/custom";
import { useAccount } from "../../account/AccountProvider";
import { isListed, titleFor } from "../shared/exercise";

/**
 * Quick help for one exercise, over the current screen. Closing it leaves
 * the screen underneath as it was.
 */
export function ExerciseGuide({ route }: StaticScreenProps<{ id: string; prescription?: Exercise }>) {
  const { prescription } = route.params;
  const navigation = useNavigation();
  const { settings } = useAccount();
  // A custom exercise switched to the catalogue opens the catalogue guide.
  const id = guideExerciseId(settings, route.params.id);
  const title = titleFor(id, settings, prescription);
  useLayoutEffect(() => {
    navigation.setOptions({
      title,
      headerRight: () => (
        <View className="flex-row items-center gap-2">
          <Pebble expression="focus" size={24} />
          <HeaderIconButton
            icon="xmark"
            label="Close guide"
            onPress={() => navigation.goBack()}
            testID="exercise-guide-close"
          />
        </View>
      ),
    });
  }, [navigation, title]);
  return (
    <Screen testID="exercise-guide-sheet" className="gap-5">
      <GuideContent id={id} prescription={prescription} compact />
      {/* Catalogue and written exercises have a page in Exercises. */}
      {isListed(id, settings) ? (
        <Button
          label="Open in Exercises"
          tone="tinted"
          icon="dumbbell"
          fullWidth
          testID="exercise-guide-open"
          onPress={() =>
            navigation.navigate("Tabs", { screen: "ExercisesTab", params: { screen: "Exercise", params: { id } } })
          }
        />
      ) : null}
    </Screen>
  );
}
