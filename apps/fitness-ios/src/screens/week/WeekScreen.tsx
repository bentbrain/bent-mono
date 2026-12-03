import { useState } from "react";
import { View } from "react-native";
import { completedActivity, mondayOf, multipleSessionsContract } from "@bent/fitness-contracts/domain";
import { dayKet } from "@bent/fitness-contracts/ket";
import { useConfiguredAccount } from "../../account/AccountProvider";
import { Card, Stack } from "../../ui/Layout";
import { TabScreen } from "../../ui/TabScreen";
import { AppText } from "../../ui/Text";
import { DateBar } from "../shared/DateBar";
import { DayPanel } from "./DayPanel";
import { dayCards, dayInfo, recordedText, unmatchedRecordedText, unmatchedResults } from "@bent/fitness-contracts/week";
import { SessionActions } from "./SessionActions";
import { RecordedPanel, ResumePanel } from "./parts";
import { ReorganiseWeek } from "./ReorganiseWeek";
import { WeekBoard } from "./WeekBoard";
import { WeekTotals } from "./WeekTotals";
import { useStartWorkout } from "./useStartWorkout";

/** The week planner: the chosen day's session, the week board and its totals. */
export function WeekScreen() {
  const { sync, date, settings, today } = useConfiguredAccount();
  const monday = mondayOf(date);
  const workout = useStartWorkout();
  const info = dayInfo(settings, completedActivity(sync.records), date, today);
  const visible = dayCards(info, date, workout.active?.data);
  const unmatched = unmatchedRecordedText(info, date, today);
  const [refreshing, setRefreshing] = useState(false);
  return (
    <TabScreen
      title="Your week"
      expression={dayKet(workout.active ? "inProgress" : info.state)}
      subtitle={
        settings.goal ? (
          <AppText tone="muted" testID="week-goal">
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
      <Stack>
        <DateBar />
        <Card>
          <WeekBoard monday={monday} />
          <View className="h-px bg-separator" />
          <ReorganiseWeek key={monday} monday={monday} />
        </Card>
      </Stack>
      <Stack>
        {date >= today && sync.storedContract >= multipleSessionsContract ? (
          <SessionActions key={date} day={date} />
        ) : null}
        {workout.active ? <ResumePanel record={workout.active} /> : null}
        {visible.map((card, index) => (
          <DayPanel
            key={card.plan.id ?? "day"}
            day={date}
            info={card}
            recorded={index === 0 ? recordedText(info, date, today) : null}
            showExercises={info.sessions.length <= 1}
            workout={workout}
          />
        ))}
        {unmatched ? (
          <RecordedPanel
            day={date}
            text={unmatched}
            resultIds={unmatchedResults(info).map(({ recordId }) => recordId)}
          />
        ) : null}
      </Stack>
      <WeekTotals monday={monday} />
    </TabScreen>
  );
}
