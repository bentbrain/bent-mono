import { useState } from "react";
import { View } from "react-native";
import { completedActivity, mondayOf } from "@bent/fitness-contracts/domain";
import { dayKet } from "@bent/fitness-contracts/ket";
import { useConfiguredAccount } from "../../account/AccountProvider";
import { Card } from "../../ui/Layout";
import { TabScreen } from "../../ui/TabScreen";
import { AppText } from "../../ui/Text";
import { DateBar } from "../shared/DateBar";
import { DayPanel } from "./DayPanel";
import { dayInfo } from "./logic";
import { ReorganiseWeek } from "./ReorganiseWeek";
import { WeekBoard } from "./WeekBoard";
import { WeekTotals } from "./WeekTotals";
import { useStartWorkout } from "./useStartWorkout";
import { useEndFinishedActivities } from "./workout/useWorkoutActivity";

/** The week planner: the chosen day's session, the week board and its totals. */
export function WeekScreen() {
  const { sync, date, settings, today } = useConfiguredAccount();
  const monday = mondayOf(date);
  const workout = useStartWorkout();
  const info = dayInfo(settings, completedActivity(sync.records), date, today);
  const [refreshing, setRefreshing] = useState(false);
  // A workout finished or discarded elsewhere ends its Live Activity.
  useEndFinishedActivities(sync.records, sync.loaded);
  return (
    <TabScreen
      title="Your week"
      expression={dayKet(workout.active ? "inProgress" : info.state)}
      subtitle={
        settings.goal ? (
          <AppText textRole="footnote" tone="muted" className="px-1" testID="week-goal">
            {settings.goal}
          </AppText>
        ) : null
      }
      testID="screen-week"
      refreshing={refreshing}
      onRefresh={() => {
        setRefreshing(true);
        void sync.refresh().finally(() => setRefreshing(false));
      }}
    >
      <DateBar />
      <Card>
        <WeekBoard monday={monday} />
        <View className="h-px bg-separator" />
        <ReorganiseWeek key={monday} monday={monday} />
      </Card>
      <DayPanel day={date} info={info} workout={workout} />
      <WeekTotals monday={monday} />
    </TabScreen>
  );
}
