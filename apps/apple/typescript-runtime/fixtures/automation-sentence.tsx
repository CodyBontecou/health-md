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
import { projectAutomationTiming } from '../../../../packages/healthmd-typescript/src/operations/internal/automation-timing-presentation';
import type { AutomationTimingSchedule } from '../../../../packages/healthmd-typescript/src/operations/internal/automation-timing-presentation';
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

function rangeCopy(range: NonNullable<ReturnType<typeof projectAutomationRange>>) {
  return range.kind === 'rolling' ? `the last ${range.dayCount} days` : range.kind;
}

function rangeSegments(range: ReturnType<typeof projectAutomationRange>) {
  if (!range) return undefined;
  const template = range.kind === 'rolling' ? 'Write metrics for {range}.' : 'Write {range}’s metrics.';
  return projectAutomationSentence(template, { range: rangeCopy(range) });
}

function timingCopy(style: 'summary' | 'composer', schedule: AutomationTimingSchedule | null) {
  const timing = projectAutomationTiming(style, schedule);
  switch (timing?.kind) {
    case 'manual':
      return { text: Platform.OS === 'ios' ? 'On demand' : 'Manually' };
    case 'weekly': {
      if (timing.weekday !== 7) return undefined;
      const weekday = 'Sunday';
      const clock = '5:15 PM';
      const emphasis = timing.emphasis === 'weekday' ? weekday : timing.emphasis === 'clock' ? clock : undefined;
      return { text: `Every ${weekday} at ${clock}`, emphasis };
    }
    case 'refresh':
      if (timing.unit !== 'hour' || timing.count !== 3) return undefined;
      return { text: timing.paused ? 'Paused · Every 3 hours' : 'Every 3 hours',
        emphasis: timing.emphasis === 'paused' ? 'Paused' : undefined };
    default:
      return undefined;
  }
}

function AutomationSentenceFixture() {
  const [selected, setSelected] = useState('');
  const [savedCsv, setSavedCsv] = useState(false);
  const [savedRange, setSavedRange] = useState(false);
  const [savedTiming, setSavedTiming] = useState(false);
  const apple = Platform.OS === 'ios';
  const lookback = { lookbackDays: 7, todayRefreshEnabled: true };
  const pausedSchedule: AutomationRangeSchedule = apple
    ? { ...lookback, platform: 'apple', includeToday: false }
    : { ...lookback, platform: 'android', isEnabled: false };
  const composerSchedule = pausedSchedule.platform === 'apple'
    ? { ...pausedSchedule, includeToday: true } : pausedSchedule;
  const summaryRange = projectAutomationRange('summary', pausedSchedule);
  const composerRange = projectAutomationRange('composer', savedRange ? composerSchedule : null);
  const summaryRangeSegments = rangeSegments(summaryRange);
  const composerRangeSegments = rangeSegments(composerRange);
  const pausedTiming = { hour: 12, weekday: 3, isEnabled: false, refreshMinutes: 180 };
  const summaryTiming = timingCopy('summary', apple
    ? { ...pausedTiming, platform: 'apple', cadence: { kind: 'daily' } }
    : { ...pausedTiming, platform: 'android', cadence: { unit: 'day', count: 1 } });
  const weeklyTiming = { hour: 17, weekday: 7, isEnabled: true, refreshMinutes: null };
  const weeklySchedule: AutomationTimingSchedule = apple
    ? { ...weeklyTiming, platform: 'apple', cadence: { kind: 'weekly' } }
    : { ...weeklyTiming, platform: 'android', cadence: { unit: 'week', count: 1 } };
  const composerTiming = timingCopy('composer', savedTiming ? weeklySchedule : null);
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
  const timingSummarySegments = summaryTiming && summaryRange && projectAutomationSentence(
    '{when}, write {range}.', { when: summaryTiming.text, range: rangeCopy(summaryRange) }, { when: summaryTiming.emphasis },
  );
  const timingComposerSegments = composerTiming && composerRange && composer?.formats && projectAutomationSentence(
    '{when}, write {range} as {formats}.',
    { when: composerTiming.text, range: rangeCopy(composerRange), formats: composer.formats },
    { when: composerTiming.emphasis },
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
      {summaryRangeSegments && <AutomationSentence segments={summaryRangeSegments} direction="ltr"
        testID="range-summary" style={styles.sentence} />}
      {composerRangeSegments && <AutomationSentence segments={composerRangeSegments} direction="ltr"
        testID="range-composer" style={styles.sentence} editing={{
          actionLabels,
          onChoice: token => {
            setSelected(`range/${token}`);
            if (token === 'range') setSavedRange(true);
          },
        }} />}
      {timingSummarySegments && <AutomationSentence segments={timingSummarySegments} direction="ltr"
        testID="timing-summary" style={styles.sentence} />}
      {timingComposerSegments && <AutomationSentence segments={timingComposerSegments} direction="ltr"
        testID="timing-composer" style={styles.sentence} editing={{
          actionLabels,
          onChoice: token => {
            setSelected(`timing/${token}`);
            if (token === 'when') setSavedTiming(true);
            if (token === 'range') setSavedRange(true);
            if (token === 'formats') setSavedCsv(true);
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
