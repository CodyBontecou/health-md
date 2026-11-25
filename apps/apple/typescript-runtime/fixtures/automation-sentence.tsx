import { useState } from 'react';
import { AppRegistry, Platform, PlatformColor, ScrollView, StyleSheet, Text } from 'react-native';
import { AutomationSentence } from '../../../../packages/healthmd-typescript/mobile/AutomationSentence';
import {
  projectAutomationSentence,
} from '../../../../packages/healthmd-typescript/src/operations/internal/automation-sentence';
import type {
  AutomationSentenceToken,
} from '../../../../packages/healthmd-typescript/src/operations/internal/automation-sentence';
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

function AutomationSentenceFixture() {
  const [selected, setSelected] = useState('');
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
