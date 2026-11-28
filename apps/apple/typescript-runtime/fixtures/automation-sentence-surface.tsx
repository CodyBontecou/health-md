import { useEffect, useSyncExternalStore } from 'react';
import { AppRegistry, NativeModules, Platform, PlatformColor } from 'react-native';
import { AutomationScheduleControls } from '../../../../packages/healthmd-typescript/mobile/AutomationScheduleControls';
import { permitsAutomationScheduleChoice, projectAutomationScheduleControls, type AutomationScheduleControl } from '../../../../packages/healthmd-typescript/src/operations/internal/automation-schedule-controls';
import { matchesAutomationSentenceSchedule } from '../../../../packages/healthmd-typescript/src/operations/internal/automation-schedule-presentation-frame';
import { verifyAutomationOutputValues } from '../../../../packages/healthmd-typescript/src/operations/internal/automation-output-choices';
import { AutomationSentence } from '../../../../packages/healthmd-typescript/mobile/AutomationSentence';
import {
  projectAutomationSentence,
  type AutomationSentenceToken,
} from '../../../../packages/healthmd-typescript/src/operations/internal/automation-sentence';

type Input = {
  readonly template: string;
  readonly values: Partial<Record<AutomationSentenceToken, string>>;
  readonly emphasis: Partial<Record<AutomationSentenceToken, string>>;
  readonly expected: readonly (readonly string[])[];
  readonly actions: Record<AutomationSentenceToken, string>;
  readonly direction: 'ltr' | 'rtl';
  readonly summaryOutput?: unknown;
  readonly summarySchedule?: unknown;
  readonly composerOutput?: unknown;
  readonly composerSchedule?: unknown;
};
type Props = { readonly revision: string; readonly frame: string };
type Bridge = {
  rendered(revision: string, accepted: boolean): void;
  choose(revision: string, token: AutomationSentenceToken | AutomationScheduleControl): void;
};

let latest: Props | null = null;
const listeners = new Set<() => void>();
const runtime = globalThis as typeof globalThis & {
  RN$registerCallableModule(name: string, factory: () => { update(revision: string, frame: string): void }): void;
  __healthmdSentenceRendered?: Bridge['rendered'];
  __healthmdSentenceChoice?: Bridge['choose'];
};
if (Platform.OS === 'android') {
  runtime.RN$registerCallableModule('AutomationSentenceSurfaceCallable', () => ({
    update(revision, frame) {
      latest = { revision, frame };
      for (const listener of listeners) listener();
    },
  }));
}
const bridge: Bridge | undefined = Platform.OS === 'ios'
  ? runtime.__healthmdSentenceRendered && runtime.__healthmdSentenceChoice
    ? { rendered: runtime.__healthmdSentenceRendered, choose: runtime.__healthmdSentenceChoice }
    : undefined
  : NativeModules.HealthMdAutomationSentenceSurface;
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function project(frame: string) {
  try {
    if (typeof frame !== 'string' || frame.length > 16_384) return undefined;
    const parsed: unknown = JSON.parse(frame);
    if (Array.isArray(parsed)) {
      const controls = projectAutomationScheduleControls(parsed);
      return controls ? { kind: 'schedule' as const, controls } : undefined;
    }
    const input = parsed as Input;
    const editable = Object.keys(input.actions).length !== 0;
    if (editable ? input.summarySchedule !== undefined || input.summaryOutput !== undefined
      : input.composerSchedule !== undefined || input.composerOutput !== undefined) return undefined;
    const style = editable ? 'composer' : 'summary';
    const schedule = editable ? input.composerSchedule : input.summarySchedule;
    const output = editable ? input.composerOutput : input.summaryOutput;
    if (editable && (schedule === undefined) !== (output === undefined)) return undefined;
    if (schedule !== undefined && !matchesAutomationSentenceSchedule(schedule, style)) return undefined;
    let values = input.values;
    if (output !== undefined) {
      const verified = verifyAutomationOutputValues(output, values, style);
      if (!verified) return undefined;
      values = verified;
    }
    const segments = projectAutomationSentence(input.template, values, input.emphasis);
    const normalized = segments?.map(segment => segment.kind === 'text'
      ? [segment.kind, segment.text] : [segment.kind, segment.token, segment.text]);
    if (normalized === undefined || JSON.stringify(normalized) !== JSON.stringify(input.expected)) return undefined;
    return segments ? { kind: 'sentence' as const, input, segments } : undefined;
  } catch {
    return undefined;
  }
}

function Surface(initial: Props) {
  const { revision, frame } = useSyncExternalStore(subscribe, () => latest) ?? initial;
  const projected = project(frame);
  const accepted = projected !== undefined;
  useEffect(() => { bridge?.rendered(revision, accepted); }, [revision, accepted]);
  if (!bridge || !projected) return null;
  if (projected.kind === 'schedule') {
    return <AutomationScheduleControls controls={projected.controls} choose={control => {
      if (permitsAutomationScheduleChoice(projected.controls, control)) bridge.choose(revision, control);
    }} />;
  }
  const editing = Object.keys(projected.input.actions).length > 0 ? {
    actionLabels: projected.input.actions,
    onChoice: (token: AutomationSentenceToken) => bridge.choose(revision, token),
  } : undefined;
  return <AutomationSentence
    testID={editing ? 'automation-composer-react-sentence' : 'automation-detail-react-sentence'}
    segments={projected.segments}
    direction={projected.input.direction} style={{
      color: Platform.OS === 'ios' ? PlatformColor('labelColor') : PlatformColor('?android:attr/textColorPrimary'),
      fontSize: editing ? 24 : 18,
    }}
    editing={editing} />;
}

AppRegistry.registerComponent('HealthMdAutomationSentenceSurface', () => Surface);
