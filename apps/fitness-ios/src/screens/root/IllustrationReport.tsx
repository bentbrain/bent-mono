import { Pebble } from "../../ui/Pebble";
import { useLayoutEffect, useState } from "react";
import { View } from "react-native";
import { useNavigation } from "@react-navigation/native";
import type { StaticScreenProps } from "@react-navigation/native";
import {
  illustrationReportReasons,
  reportConfirmation,
  reportCopy,
  reportProblem,
} from "@bent/fitness-contracts/reports";
import type { IllustrationReportReason, IllustrationReportReply } from "@bent/fitness-contracts/reports";
import { session, useAccount } from "../../account/AccountProvider";
import { Button, HeaderIconButton } from "../../ui/Button";
import { TextField } from "../../ui/Form";
import { haptic } from "../../ui/haptics";
import { Card, Notice, Screen } from "../../ui/Layout";
import { ListRow, ListSection } from "../../ui/List";
import { Symbol } from "../../ui/Symbol";
import { AppText } from "../../ui/Text";
import { nameFor } from "../shared/exercise";
import { reportFailure, sendReport } from "./report";

/**
 * Reports that an exercise illustration looks wrong: a reason, an optional
 * note and, once sent, a confirmation. `revision` is the sheet the guide
 * showed.
 */
export function IllustrationReport({ route }: StaticScreenProps<{ id: string; revision: string }>) {
  const { id, revision } = route.params;
  const navigation = useNavigation();
  const { api } = useAccount();
  const [reason, setReason] = useState<IllustrationReportReason | null>(null);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<IllustrationReportReply["status"] | null>(null);
  useLayoutEffect(() => {
    navigation.setOptions({
      headerRight: () => (
        <View className="flex-row items-center gap-2">
          <Pebble size={24} />
          <HeaderIconButton
            icon="xmark"
            label="Close report"
            onPress={() => navigation.goBack()}
            testID="illustration-report-close"
          />
        </View>
      ),
    });
  }, [navigation]);

  async function send() {
    if (sending) return;
    const problem = reportProblem(reason, note);
    if (problem || !reason) {
      haptic("error");
      setError(problem);
      return;
    }
    setError(null);
    setSending(true);
    try {
      // The report belongs to the sign-in that sent it, even while it waits
      // behind an earlier report of this sheet.
      const generation = session.generation();
      const reply = await sendReport({ exercise: id, revision }, () =>
        api.reportIllustration({ exercise: id, revision, reason, note: note.trim() }, generation),
      );
      haptic("success");
      setSent(reply.status);
    } catch (e) {
      haptic("error");
      setError(reportFailure(e));
    } finally {
      setSending(false);
    }
  }

  if (sent) {
    const confirmation = reportConfirmation[sent];
    return (
      <Screen testID="illustration-report-sent">
        <Card className="items-start gap-2">
          <Symbol name="checkmark.circle.fill" size={28} tintColorClassName="accent-done" />
          <AppText textRole="headline" weight="semibold" accessibilityRole="header">
            {confirmation.title}
          </AppText>
          <AppText tone="secondary">{confirmation.body}</AppText>
        </Card>
        <Button
          label={reportCopy.done}
          onPress={() => navigation.goBack()}
          fullWidth
          testID="illustration-report-done"
        />
      </Screen>
    );
  }

  return (
    <Screen testID="illustration-report">
      <AppText tone="secondary" className="px-1">
        <AppText weight="semibold">{nameFor(id)}</AppText> · {reportCopy.intro}
      </AppText>
      <ListSection title={reportCopy.reasonLabel} testID="illustration-report-reasons">
        {illustrationReportReasons.map((option) => (
          <ListRow
            key={option.value}
            label={option.label}
            selected={reason === option.value}
            // The report sends the values shown when Send was tapped.
            disabled={sending}
            onPress={() => {
              setReason(option.value);
              setError(null);
            }}
            testID={`illustration-report-reason-${option.value}`}
          />
        ))}
      </ListSection>
      <TextField
        label={reason === "other" ? reportCopy.noteRequiredLabel : reportCopy.noteLabel}
        hint={reportCopy.noteHint}
        value={note}
        editable={!sending}
        onChangeText={(text) => {
          setNote(text);
          setError(null);
        }}
        multiline
        className="min-h-24"
        textAlignVertical="top"
        testID="illustration-report-note"
      />
      {error ? (
        <Notice tone="danger" testID="illustration-report-error">
          {error}
        </Notice>
      ) : null}
      <View className="gap-3">
        <Button
          label={reportCopy.send}
          onPress={() => void send()}
          busy={sending}
          fullWidth
          testID="illustration-report-send"
        />
        <Button
          label={reportCopy.cancel}
          tone="secondary"
          onPress={() => navigation.goBack()}
          fullWidth
          testID="illustration-report-cancel"
        />
      </View>
    </Screen>
  );
}
