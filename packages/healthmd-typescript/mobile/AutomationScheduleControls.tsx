import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import type {
  AutomationScheduleControl, AutomationScheduleControls as Controls,
} from '../src/operations/internal/automation-schedule-controls';

type Props = {
  readonly controls: Controls;
  readonly choose: (control: AutomationScheduleControl) => void;
};

export function AutomationScheduleControls({ controls, choose }: Props) {
  const { fontScale, width } = useWindowDimensions();
  const palette = controls.palette;
  const stack = fontScale >= 1.3 || width < 340;
  return (
    <View testID="automation-schedule-react-controls" style={[styles.surface, { direction: controls.direction }]}>
      <Text style={[styles.title, { color: palette.text }]}>{controls.repeatTitle}</Text>
      <View accessibilityRole="radiogroup" style={stack ? styles.stack : styles.segments}>
        {controls.options.map(({ id, label }) => {
          const selected = controls.selection === id;
          return (
            <Pressable
              key={id}
              testID={`automation-schedule-${id}`}
              accessibilityRole="radio"
              accessibilityLabel={label}
              accessibilityState={{ selected, checked: selected }}
              onPress={() => choose(id)}
              style={[styles.button, !stack && styles.segment, { borderColor: palette.border },
                selected && { backgroundColor: palette.selection }]}
            >
              <Text style={[styles.label, { color: selected ? palette.selectedText : palette.text }, selected && styles.selectedLabel]}>{label}</Text>
            </Pressable>
          );
        })}
      </View>
      {controls.interval && <Stepper value={controls.interval} palette={palette} decrease="int-" increase="int+" choose={choose} />}
      <Stepper help={controls.lookbackHelp} value={controls.lookback} palette={palette} decrease="back-" increase="back+" choose={choose} />
    </View>
  );
}

function Stepper({ value, palette, help, decrease, increase, choose }: {
  readonly value: Controls['lookback'];
  readonly palette: Controls['palette'];
  readonly help?: string;
  readonly decrease: AutomationScheduleControl;
  readonly increase: AutomationScheduleControl;
  readonly choose: Props['choose'];
}) {
  return (
    <View style={styles.stepper}>
      <Text style={[styles.title, { color: palette.text }]}>{value.title}</Text>
      {help && <Text style={[styles.label, styles.help, { color: palette.text }]}>{help}</Text>}
      <View style={styles.segments}>
        <StepButton id={decrease} {...value.decrease} glyph="−" palette={palette} choose={choose} />
        <Text testID={`automation-schedule-${increase}-value`} style={[styles.value, { color: palette.text }]} accessibilityLiveRegion="polite">{value.value}</Text>
        <StepButton id={increase} {...value.increase} glyph="+" palette={palette} choose={choose} />
      </View>
    </View>
  );
}

function StepButton({ id, label, enabled, glyph, palette, choose }: {
  readonly id: AutomationScheduleControl;
  readonly label: string;
  readonly enabled: boolean;
  readonly glyph: string;
  readonly palette: Controls['palette'];
  readonly choose: Props['choose'];
}) {
  return (
    <Pressable
      testID={`automation-schedule-${id}`}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !enabled }}
      onPress={() => choose(id)}
      disabled={!enabled}
      style={[styles.button, { borderColor: palette.border }, !enabled && styles.disabled]}
    >
      <Text style={[styles.glyph, { color: palette.text }]}>{glyph}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  surface: { paddingHorizontal: 12, paddingVertical: 8, gap: 4 },
  title: { fontSize: 16, fontWeight: '600' },
  segments: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  stack: { gap: 4 },
  stepper: { paddingTop: 4, gap: 4 },
  button: {
    alignItems: 'center', justifyContent: 'center', minHeight: 48, minWidth: 48,
    paddingHorizontal: 8, borderRadius: 12, borderCurve: 'continuous', borderWidth: StyleSheet.hairlineWidth,
  },
  segment: { flex: 1 },
  selectedLabel: { fontWeight: '600' },
  label: { fontSize: 15, textAlign: 'center' },
  help: { textAlign: 'auto' },
  disabled: { opacity: 0.45 },
  value: { flex: 1, textAlign: 'center', fontSize: 15, fontVariant: ['tabular-nums'] },
  glyph: { fontSize: 20 },
});
