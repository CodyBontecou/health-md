import { useState } from 'react';
import { AppRegistry, Platform, PlatformColor, ScrollView, StyleSheet, Text } from 'react-native';
import { AutomationSentence } from '../../../../packages/healthmd-typescript/mobile/AutomationSentence';
import {
  projectAutomationSentence,
} from '../../../../packages/healthmd-typescript/src/operations/internal/automation-sentence';
import type {
  AutomationSentenceToken,
} from '../../../../packages/healthmd-typescript/src/operations/internal/automation-sentence';
import { projectAutomationOutputChoices } from '../../../../packages/healthmd-typescript/src/operations/internal/automation-output-choices';
import { projectAutomationRange } from '../../../../packages/healthmd-typescript/src/operations/internal/automation-range-presentation';
import type { AutomationRangeSchedule } from '../../../../packages/healthmd-typescript/src/operations/internal/automation-range-presentation';
import fixture from '../../../../packages/healthmd-typescript/tests/fixtures/automation-sentence-native-v1.json';

const cases = [0, 4, 5, 8, 11] as const;
const actionLabels = {
  when: 'Edit timing',
  range: 'Edit date range',
  metrics: 'Edit metrics',
  where: 'Edit destination',
  formats: 'Edit formats',
  note: 'Edit note',
};

function rangeSegments(style: 'summary' | 'composer', schedule: AutomationRangeSchedule | null) {
  const range = projectAutomationRange(style, schedule);
  if (!range) return undefined;
  if (range.kind === 'rolling') {
    return projectAutomationSentence('Write metrics for {range}.', { range: `the last ${range.dayCount} days` });
  }
  return projectAutomationSentence('Write {range}’s metrics.', { range: range.kind });
}

function AutomationSentenceFixture() {
  const [selected, setSelected] = useState('');
  const [savedCsv, setSavedCsv] = useState(false);
  const [savedRange, setSavedRange] = useState(false);
  const lookback = { lookbackDays: 7, todayRefreshEnabled: true };
  const pausedSchedule: AutomationRangeSchedule = Platform.OS === 'ios'
    ? { ...lookback, platform: 'apple', includeToday: false }
    : { ...lookback, platform: 'android', isEnabled: false };
  const composerSchedule = pausedSchedule.platform === 'apple'
    ? { ...pausedSchedule, includeToday: true } : pausedSchedule;
  const summaryRange = rangeSegments('summary', pausedSchedule);
  const composerRange = rangeSegments('composer', savedRange ? composerSchedule : null);
  const labels = {
    formats: { markdown: 'Markdown', csv: 'CSV' },
    noteUpdate: 'update my daily note',
    noteLeave: 'leave daily notes alone',
  };
  const summary = projectAutomationOutputChoices({
    mode: 'formatted', style: 'summary', formats: ['markdown'], selectedMetrics: 8,
    availableMetrics: 8, dailyNoteEnabled: false, labels: { ...labels, metrics: '8 metrics' },
  });
  const composer = projectAutomationOutputChoices({
    mode: 'formatted', style: 'composer', formats: savedCsv ? ['csv', 'markdown'] : ['markdown'],
    selectedMetrics: 7, availableMetrics: 8, dailyNoteEnabled: true, labels: { ...labels, metrics: '7 metrics' },
  });
  const summarySegments = summary && projectAutomationSentence(
    'Write to {where}[ · {metrics}][ as {formats}][ and {note}].', { where: 'Fixture folder', ...summary },
  );
  const composerSegments = composer && projectAutomationSentence(
    'Write {metrics} as {formats} and {note}.', composer,
  );
  return (
    <ScrollView contentContainerStyle={styles.fixture} contentInsetAdjustmentBehavior="automatic">
      {cases.map(index => {
        const { template, values, emphasis } = fixture.cases[index]!;
        const segments = projectAutomationSentence(template, values, emphasis);
        if (!segments) return null;
        const editing = index === 0 || index === 8 ? {
          actionLabels,
          onChoice: (token: AutomationSentenceToken) => setSelected(`${index}/${token}`),
        } : undefined;
        return (
          <AutomationSentence
            key={index}
            segments={segments}
            direction={index === 5 ? 'rtl' : 'ltr'}
            editing={editing}
            testID={`sentence-${index}`}
            style={styles.sentence}
          />
        );
      })}
      {summarySegments && <AutomationSentence segments={summarySegments} direction="ltr"
        testID="output-summary" style={styles.sentence} />}
      {composerSegments && <AutomationSentence segments={composerSegments} direction="ltr"
        testID="output-composer" style={styles.sentence} editing={{
          actionLabels,
          onChoice: token => {
            setSelected(`output/${token}`);
            // Simulate the format page saving a new settings snapshot for the fixture.
            if (token === 'formats') setSavedCsv(true);
          },
        }} />}
      {summaryRange && <AutomationSentence segments={summaryRange} direction="ltr"
        testID="range-summary" style={styles.sentence} />}
      {composerRange && <AutomationSentence segments={composerRange} direction="ltr"
        testID="range-composer" style={styles.sentence} editing={{
          actionLabels,
          onChoice: token => {
            setSelected(`range/${token}`);
            if (token === 'range') setSavedRange(true);
          },
        }} />}
      <Text testID="sentence-selection">{selected}</Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  fixture: { alignItems: 'flex-start', padding: 16, gap: 16 },
  sentence: {
    width: 216,
    color: Platform.OS === 'ios' ? PlatformColor('labelColor') : PlatformColor('?android:attr/textColorPrimary'),
  },
});

AppRegistry.registerComponent('HealthMdAutomationSentenceFixture', () => AutomationSentenceFixture);
