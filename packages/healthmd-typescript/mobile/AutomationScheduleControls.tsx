import { useState } from 'react';
import { Pressable, StyleSheet, Switch, Text, View, useWindowDimensions } from 'react-native';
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
      <ScheduleToggle id="enabled" value={controls.enabled} palette={palette} onChange={checked => choose(checked ? 'on' : 'off')} />
      <Text accessibilityRole="header" style={[styles.header, { color: palette.text }]}>{controls.whenTitle}</Text>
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
      {controls.weekday && <ChoicePicker id="weekday" value={controls.weekday} palette={palette} choose={choose} />}
      {controls.interval && <Stepper value={controls.interval} palette={palette} decrease="int-" increase="int+" choose={choose} />}
      {controls.unit && <ChoicePicker id="unit" value={controls.unit} palette={palette} choose={choose} />}
      {controls.start && <Disclosure id="start" value={controls.start} palette={palette} onPress={() => choose('start')} />}
      <Disclosure id="time" value={controls.time} palette={palette} onPress={() => choose('time')} />
      <Stepper help={controls.lookbackHelp} value={controls.lookback} palette={palette} decrease="back-" increase="back+" choose={choose} />
      {controls.includeToday && <ScheduleToggle id="include-today" value={controls.includeToday} palette={palette}
        onChange={checked => choose(checked ? 'inc-on' : 'inc-off')} />}
      <Text accessibilityRole="header" style={[styles.header, { color: palette.text }]}>{controls.todayTitle}</Text>
      <ScheduleToggle id="refresh" value={controls.refresh} palette={palette} onChange={checked => choose(checked ? 'ref-on' : 'ref-off')} />
      {controls.refreshInterval && <ChoicePicker id="refresh-interval" value={controls.refreshInterval} palette={palette} choose={choose} />}
    </View>
  );
}

function ScheduleToggle({ id, value, palette, onChange }: {
  readonly id: 'enabled' | 'refresh' | 'include-today';
  readonly value: Controls['enabled'];
  readonly palette: Controls['palette'];
  readonly onChange: (checked: boolean) => void;
}) {
  return (
    <Pressable
      testID={`automation-schedule-${id}`}
      accessibilityRole="switch"
      accessibilityLabel={value.title}
      accessibilityHint={value.help}
      accessibilityState={{ checked: value.checked }}
      onPress={() => onChange(!value.checked)}
      style={[styles.toggle, { borderColor: palette.border }]}
    >
      <View style={styles.toggleCopy}>
        <Text style={[styles.title, { color: palette.text }]}>{value.title}</Text>
        <Text style={[styles.help, { color: palette.text }]}>{value.help}</Text>
      </View>
      <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Switch accessible={false} style={styles.switch} value={value.checked} />
      </View>
    </Pressable>
  );
}

function ChoicePicker({ id, value, palette, choose }: {
  readonly id: 'weekday' | 'unit' | 'refresh-interval';
  readonly value: NonNullable<Controls['weekday']>;
  readonly palette: Controls['palette'];
  readonly choose: Props['choose'];
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <View style={styles.stack}>
      <Disclosure id={id} value={value} palette={palette} expanded={expanded} onPress={() => setExpanded(!expanded)} />
      {expanded && (
        <View accessibilityRole="radiogroup" style={styles.stack}>
          {value.options.map(({ id, label }) => {
            const selected = id === value.selected;
            return (
              <Pressable
                key={id}
                testID={`automation-schedule-${id}`}
                accessibilityRole="radio"
                accessibilityLabel={label}
                accessibilityState={{ selected, checked: selected }}
                style={[styles.button, { borderColor: palette.border }, selected && { backgroundColor: palette.selection }]}
                onPress={() => { setExpanded(false); choose(id); }}
              >
                <Text style={[styles.label, { color: selected ? palette.selectedText : palette.text }]}>{label}</Text>
              </Pressable>
            );
          })}
        </View>
      )}
    </View>
  );
}

function Disclosure({ id, value, palette, expanded, onPress }: {
  readonly id: 'weekday' | 'unit' | 'refresh-interval' | 'start' | 'time';
  readonly value: Pick<Controls['time'], 'title' | 'value'>;
  readonly palette: Controls['palette'];
  readonly expanded?: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      testID={`automation-schedule-${id}`}
      accessibilityRole="button"
      accessibilityLabel={value.title}
      accessibilityValue={{ text: value.value }}
      accessibilityState={expanded === undefined ? undefined : { expanded }}
      onPress={onPress}
      style={[styles.button, styles.disclosure, { borderColor: palette.border }]}
    >
      <Text style={[styles.title, styles.disclosureText, { color: palette.text }]}>{value.title}</Text>
      <Text style={[styles.label, styles.disclosureText, { color: palette.text }]}>{value.value}</Text>
    </Pressable>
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

function StepButton({ id, label, target, glyph, palette, choose }: {
  readonly id: AutomationScheduleControl;
  readonly label: string;
  readonly target: number | undefined;
  readonly glyph: string;
  readonly palette: Controls['palette'];
  readonly choose: Props['choose'];
}) {
  const enabled = target !== undefined;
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
  header: { fontSize: 16, fontWeight: '700', marginTop: 8 },
  toggle: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, minHeight: 48,
    padding: 8, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth,
  },
  toggleCopy: { flex: 1, gap: 4 },
  switch: { width: 56, height: 48, flexShrink: 0 },
  segments: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  stack: { gap: 4 },
  stepper: { paddingTop: 4, gap: 4 },
  button: {
    alignItems: 'center', justifyContent: 'center', minHeight: 48, minWidth: 48,
    paddingHorizontal: 8, borderRadius: 12, borderCurve: 'continuous', borderWidth: StyleSheet.hairlineWidth,
  },
  disclosure: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
  disclosureText: { flexShrink: 1, textAlign: 'auto' },
  segment: { flex: 1 },
  selectedLabel: { fontWeight: '600' },
  label: { fontSize: 15, textAlign: 'center' },
  help: { textAlign: 'auto' },
  disabled: { opacity: 0.45 },
  value: { flex: 1, textAlign: 'center', fontSize: 15, fontVariant: ['tabular-nums'] },
  glyph: { fontSize: 20 },
});
