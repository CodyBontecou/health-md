import type { ReactNode } from 'react';
import { StyleSheet, Text } from 'react-native';
import type { StyleProp, TextStyle } from 'react-native';
import type {
  AutomationSentenceSegment,
  AutomationSentenceToken,
} from '../src/operations/internal/automation-sentence';

type Props = {
  readonly segments: readonly AutomationSentenceSegment[];
  readonly direction: 'ltr' | 'rtl';
  readonly style?: StyleProp<TextStyle>;
  readonly testID?: string;
  readonly editing?: {
    readonly actionLabels: Readonly<Record<AutomationSentenceToken, string>>;
    readonly onChoice: (token: AutomationSentenceToken) => void;
  };
};

export function AutomationSentence({ segments, direction, style, testID, editing }: Props) {
  const actions = new Map<string, AutomationSentenceToken>();
  const occurrences = new Map<AutomationSentenceToken, number>();
  const content: ReactNode[] = segments.map(segment => {
    if (segment.kind === 'text') return segment.text;
    const { token, text } = segment;
    const occurrence = (occurrences.get(token) ?? 0) + 1;
    occurrences.set(token, occurrence);
    const press = editing && text ? () => editing.onChoice(token) : undefined;
    if (press) actions.set(`edit-${token}`, token);
    return (
      <Text key={`${token}-${occurrence}`} style={press ? styles.editable : styles.choice} onPress={press}>
        {text}
      </Text>
    );
  });
  return (
    <Text
      testID={testID}
      accessible
      accessibilityLabel={segments.map(segment => segment.text).join('')}
      accessibilityActions={editing ? Array.from(actions, ([name, token]) => ({
        name,
        label: editing.actionLabels[token],
      })) : undefined}
      onAccessibilityAction={editing ? event => {
        const token = actions.get(event.nativeEvent.actionName);
        if (token) editing.onChoice(token);
      } : undefined}
      style={[style, direction === 'rtl' ? styles.rtl : styles.ltr]}
    >
      {content}
    </Text>
  );
}

const styles = StyleSheet.create({
  choice: { fontWeight: '600' },
  editable: { fontWeight: '600', textDecorationLine: 'underline' },
  ltr: { direction: 'ltr', textAlign: 'left', writingDirection: 'ltr' },
  rtl: { direction: 'rtl', textAlign: 'right', writingDirection: 'rtl' },
});
