import type { SharedSetupDocument, SharedSetupProfile } from "./shared-setup-project.js";

export type SharedSetupTarget = "apple" | "android";
type State = "applied" | "requires_action" | "unsupported";
type Kind = "registry" | "portable" | "metrics" | "custom_template" | "custom_content"
  | "destination" | "schedule" | "apple_extension" | "android_extension";

export interface SharedSetupFinding {
  readonly kind: Kind;
  readonly status: State;
}

interface MetricBinding {
  readonly semanticId: string;
  readonly selectionId: string;
}

export interface SharedSetupProfilePreview {
  readonly source: SharedSetupProfile;
  readonly findings: readonly SharedSetupFinding[];
  readonly enabledMetrics: readonly MetricBinding[];
  readonly individualMetrics: readonly MetricBinding[];
  readonly unavailableSemanticIds: readonly string[];
  readonly customTemplateCanApplyExactly: boolean;
  readonly destinationKindIsSupported: boolean;
  readonly scheduleCanApplyExactly: boolean;
}

export interface SharedSetupImportPreview {
  readonly target: SharedSetupTarget;
  readonly document: SharedSetupDocument;
  readonly activeBundleId: string;
  readonly defaultSelectedBundleIds: readonly string[];
  readonly findings: readonly SharedSetupFinding[];
  readonly profiles: readonly SharedSetupProfilePreview[];
}

const portableTokens = [
  "date", "metrics", "sleep_metrics", "activity_metrics", "heart_metrics", "vitals_metrics",
  "body_metrics", "nutrition_metrics", "mobility_metrics", "mindfulness_metrics", "workout_list",
];
const portableSections = [
  "sleep", "activity", "heart", "vitals", "body", "nutrition", "mobility", "mindfulness", "workouts",
];
const appleTokens = new Set(portableTokens);
const appleSections = new Set(portableSections);
const androidTokens = new Set([...portableTokens, "reproductive_health_metrics", "planned_workout_list", "medical_resources_metrics"]);
const androidSections = new Set([...portableSections, "reproductive_health", "planned_workouts", "medical_resources"]);
const tokenPattern = /\{\{([#/]?)([A-Za-z0-9_]+)\}\}/g;
const maximumLocalLookbackDays = 30;
const reviewedPreviews = new WeakSet<SharedSetupImportPreview>();

export function isReviewedSharedSetupPreview(preview: SharedSetupImportPreview): boolean {
  return reviewedPreviews.has(preview);
}

function templateCanApply(markdown: SharedSetupProfile["presentation"]["markdown"], target: SharedSetupTarget): boolean {
  if (markdown.style !== "custom") return true;
  const isAppleDialect = target === "apple" && markdown.origin_dialect === "apple";
  const tokens = target === "apple" ? appleTokens : androidTokens;
  const sections = target === "apple" ? appleSections : androidSections;
  const remaining = markdown.custom_text.replace(tokenPattern, "");
  if (remaining.includes("{{") || remaining.includes("}}")) return false;
  let openSection: string | undefined;
  for (const match of markdown.custom_text.matchAll(tokenPattern)) {
    const marker = match[1]!;
    const name = match[2]!;
    if (!isAppleDialect && !(marker === "" ? tokens : sections).has(name)) return false;
    if (marker === "#") {
      if (openSection !== undefined) return false;
      openSection = name;
    } else if (marker === "/") {
      if (openSection !== name) return false;
      openSection = undefined;
    }
  }
  return openSection === undefined;
}

function finding(kind: Kind, status: State): SharedSetupFinding {
  return Object.freeze({ kind, status });
}

/** Plans only reviewed settings. Local bindings come from the receiver's registry. */
export function makeSharedSetupPreview(
  document: SharedSetupDocument, target: SharedSetupTarget, exactRegistry: boolean,
  lookupSelection: (semanticId: string, target: SharedSetupTarget) => string | null,
): SharedSetupImportPreview {
  const profiles = document.profiles.map((source): SharedSetupProfilePreview => {
    const enabledMetrics: MetricBinding[] = [];
    const individualMetrics: MetricBinding[] = [];
    const unavailable = new Set<string>();
    const collect = (ids: readonly string[], into: MetricBinding[]) => {
      for (const semanticId of ids) {
        const selectionId = lookupSelection(semanticId, target);
        if (selectionId === null) unavailable.add(semanticId);
        else into.push(Object.freeze({ semanticId, selectionId }));
      }
    };
    collect(source.metrics.enabled_ids, enabledMetrics);
    collect(Object.keys(source.individual_entries.metrics).sort(), individualMetrics);

    const template = source.presentation.markdown;
    const customTemplateCanApplyExactly = templateCanApply(template, target);
    const destinationKind = source.destination.kind;
    const destinationKindIsSupported = destinationKind !== "cloud" &&
      (target === "apple" || destinationKind !== "connected_mac");
    // Android only materializes disabled entries for these two destination kinds.
    const scheduleDestinationSupported = target === "apple" || destinationKind === "device_folder" || destinationKind === "api_endpoint";
    const scheduleCanApplyExactly = source.schedule === null ||
      (scheduleDestinationSupported && source.schedule.lookback_days <= maximumLocalLookbackDays);

    const findings: SharedSetupFinding[] = [
      finding("portable", "applied"), finding("metrics", unavailable.size ? "requires_action" : "applied"),
    ];
    if (!customTemplateCanApplyExactly) findings.push(finding("custom_template", "requires_action"));
    if (template.style === "custom" || Object.keys(source.presentation.frontmatter.custom_values).length !== 0) {
      findings.push(finding("custom_content", "requires_action"));
    }
    findings.push(finding("destination", destinationKindIsSupported ? "requires_action" : "unsupported"));
    if (source.schedule !== null) findings.push(finding("schedule", "requires_action"));
    if (source.platform_extensions.apple !== null) {
      findings.push(finding("apple_extension", target === "apple" ? "applied" : "unsupported"));
    }
    if (source.platform_extensions.android !== null) {
      findings.push(finding("android_extension", target === "android" ? "applied" : "unsupported"));
    }
    return Object.freeze({
      source, findings: Object.freeze(findings),
      enabledMetrics: Object.freeze(enabledMetrics), individualMetrics: Object.freeze(individualMetrics),
      unavailableSemanticIds: Object.freeze([...unavailable].sort()),
      customTemplateCanApplyExactly, destinationKindIsSupported, scheduleCanApplyExactly,
    });
  });
  const preview: SharedSetupImportPreview = Object.freeze({
    target, document, activeBundleId: document.active_profile,
    defaultSelectedBundleIds: Object.freeze(profiles.map(({ source }) => source.bundle_id)),
    findings: Object.freeze(exactRegistry ? [] : [finding("registry", "requires_action")]),
    profiles: Object.freeze(profiles),
  });
  reviewedPreviews.add(preview);
  return preview;
}
