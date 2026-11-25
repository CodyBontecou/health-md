import { useEffect, useSyncExternalStore } from 'react';
import { AppRegistry, NativeModules, Platform, PlatformColor } from 'react-native';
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
};
type Props = { readonly revision: string; readonly frame: string };
type Bridge = {
  rendered(revision: string, accepted: boolean): void;
  choose(revision: string, token: AutomationSentenceToken): void;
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
    const input: Input = JSON.parse(frame);
    const segments = projectAutomationSentence(input.template, input.values, input.emphasis);
    const normalized = segments?.map(segment => segment.kind === 'text'
      ? [segment.kind, segment.text] : [segment.kind, segment.token, segment.text]);
    if (normalized === undefined || JSON.stringify(normalized) !== JSON.stringify(input.expected)) return undefined;
    return { input, segments };
  } catch {
    return undefined;
  }
}

function Surface(initial: Props) {
  const { revision, frame } = useSyncExternalStore(subscribe, () => latest) ?? initial;
  const projected = project(frame);
  const accepted = !!projected?.segments;
  useEffect(() => { bridge?.rendered(revision, accepted); }, [revision, accepted]);
  if (!bridge || !projected?.segments) return null;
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
