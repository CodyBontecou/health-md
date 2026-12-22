---
version: beta
name: Health.md Material 3
description: Health.md’s Material 3 design system for Android, Dark theme (the Light theme is documented at /design.md).
colors:
  primary: "#ffffff"
  secondary: "#b3abc6"
  tertiary: "#cdb6ff"
  neutral: "#1c1c21"
  # Health.md brand tonal palette, seeded from the faceted purple app icon.
  brand-primary: "#cdb6ff"
  brand-hover: "#e9ddff"
  brand-subtle: "#4f2fa8"
  brand-border: "#6a3fe0"
  brand-on-primary: "#2a1260"
  brand-on-subtle: "#f1e8ff"
  # Tonal neutral surfaces. background-* are surfaces; gray-* are containers, outlines and text.
  background-100: "#0e0e11"
  background-200: "#1c1c21"
  gray-100: "#1c1c21"
  gray-200: "#2b2930"
  gray-300: "#36343b"
  gray-400: "#3b383e"
  gray-500: "#49454f"
  gray-600: "#625f68"
  gray-700: "#948f99"
  gray-800: "#aea9b4"
  gray-900: "#cac4d0"
  gray-1000: "#e6e0e9"
  # Material roles without a gray step, and Archive coverage day states.
  secondary-container: "#3b3058"
  on-secondary-container: "#ffffff"
  # Tertiary container: offers and cautions that are not errors (Best value, large export).
  tertiary-container: "#5c2a1a"
  on-tertiary-container: "#ffdbcf"
  coverage-complete: "#3b3058"
  on-coverage-complete: "#ffffff"
  coverage-missing: "#ffa184"
  coverage-no-gaps: "#8bf0b4"
  gray-alpha-100: "#ffffff12"
  gray-alpha-200: "#ffffff17"
  gray-alpha-300: "#ffffff21"
  gray-alpha-400: "#ffffff24"
  gray-alpha-500: "#ffffff3d"
  gray-alpha-600: "#ffffff82"
  gray-alpha-700: "#ffffff8a"
  gray-alpha-800: "#ffffff78"
  gray-alpha-900: "#ffffff9c"
  gray-alpha-1000: "#ffffffeb"
  blue-100: "#06193a"
  blue-200: "#022248"
  blue-300: "#002f62"
  blue-400: "#003674"
  blue-500: "#00418b"
  blue-600: "#0090ff"
  blue-700: "#006efe"
  blue-800: "#005be7"
  blue-900: "#47a8ff"
  blue-1000: "#eaf6ff"
  red-100: "#330a11"
  red-200: "#440d13"
  red-300: "#5d0e17"
  red-400: "#6f101b"
  red-500: "#88151f"
  red-600: "#f32e40"
  red-700: "#f13242"
  red-800: "#e2162a"
  red-900: "#ff565f"
  red-1000: "#ffe9ed"
  amber-100: "#2a1700"
  amber-200: "#361900"
  amber-300: "#502800"
  amber-400: "#5b3000"
  amber-500: "#703e00"
  amber-600: "#ed9a00"
  amber-700: "#ffae00"
  amber-800: "#ff9300"
  amber-900: "#ff9300"
  amber-1000: "#fff3d5"
  green-100: "#002608"
  green-200: "#00320b"
  green-300: "#003a0e"
  green-400: "#004615"
  green-500: "#006717"
  green-600: "#00952d"
  green-700: "#00ac3a"
  green-800: "#009432"
  green-900: "#00ca50"
  green-1000: "#d8ffe4"
  teal-100: "#00231b"
  teal-200: "#002b22"
  teal-300: "#003d34"
  teal-400: "#004035"
  teal-500: "#006354"
  teal-600: "#009e86"
  teal-700: "#00aa95"
  teal-800: "#00927f"
  teal-900: "#00cfb7"
  teal-1000: "#cbfff5"
  purple-100: "#290c33"
  purple-200: "#341142"
  purple-300: "#47185e"
  purple-400: "#541a76"
  purple-500: "#642290"
  purple-600: "#9440d5"
  purple-700: "#9440d5"
  purple-800: "#7d2bba"
  purple-900: "#c472fb"
  purple-1000: "#fbecff"
  pink-100: "#310d1e"
  pink-200: "#420c25"
  pink-300: "#571032"
  pink-400: "#5d0c34"
  pink-500: "#76063f"
  pink-600: "#ba0056"
  pink-700: "#f12b82"
  pink-800: "#e7006d"
  pink-900: "#ff4d8d"
  pink-1000: "#ffe9f4"
  # Wide-gamut accent variants in oklch for P3 displays (sRGB hex above is the fallback)
  blue-100-p3: "oklch(22.17% 0.069 259.89)"
  blue-200-p3: "oklch(25.45% 0.0811 255.8)"
  blue-300-p3: "oklch(30.86% 0.1022 255.21)"
  blue-400-p3: "oklch(34.1% 0.121 254.74)"
  blue-500-p3: "oklch(38.5% 0.1403 254.4)"
  blue-600-p3: "oklch(64.94% 0.1982 251.8131841760864)"
  blue-700-p3: "oklch(57.61% 0.2321 258.23)"
  blue-800-p3: "oklch(51.51% 0.2307 257.85)"
  blue-900-p3: "oklch(71.7% 0.1648 250.79360374054167)"
  blue-1000-p3: "oklch(96.75% 0.0179 242.4234217368056)"
  red-100-p3: "oklch(22.1% 0.0657 15.11)"
  red-200-p3: "oklch(25.93% 0.0834 19.02)"
  red-300-p3: "oklch(31.47% 0.1105 20.96)"
  red-400-p3: "oklch(35.27% 0.1273 21.23)"
  red-500-p3: "oklch(40.68% 0.1479 23.16)"
  red-600-p3: "oklch(62.56% 0.2277 23.03)"
  red-700-p3: "oklch(62.56% 0.2234 23.03)"
  red-800-p3: "oklch(58.01% 0.227 25.12)"
  red-900-p3: "oklch(69.96% 0.2136 22.03)"
  red-1000-p3: "oklch(95.6% 0.0293 6.61)"
  amber-100-p3: "oklch(22.46% 0.0538 76.04)"
  amber-200-p3: "oklch(24.95% 0.0642 64.78)"
  amber-300-p3: "oklch(32.34% 0.0837 63.83)"
  amber-400-p3: "oklch(35.53% 0.0903 66.29707162673735)"
  amber-500-p3: "oklch(41.55% 0.1044 67.98)"
  amber-600-p3: "oklch(75.04% 0.1737 74.49)"
  amber-700-p3: "oklch(81.87% 0.1969 76.46)"
  amber-800-p3: "oklch(77.21% 0.1991 64.28)"
  amber-900-p3: "oklch(77.21% 0.1991 64.28)"
  amber-1000-p3: "oklch(96.7% 0.0418 84.59)"
  green-100-p3: "oklch(23.09% 0.0716 149.68)"
  green-200-p3: "oklch(27.12% 0.0895 150.09)"
  green-300-p3: "oklch(29.84% 0.096 149.25)"
  green-400-p3: "oklch(34.39% 0.1039 147.78)"
  green-500-p3: "oklch(44.19% 0.1484 147.2)"
  green-600-p3: "oklch(58.11% 0.1815 146.55)"
  green-700-p3: "oklch(64.58% 0.199 147.27)"
  green-800-p3: "oklch(57.81% 0.1776 147.5)"
  green-900-p3: "oklch(73.1% 0.2158 148.29)"
  green-1000-p3: "oklch(96.76% 0.056 154.18)"
  teal-100-p3: "oklch(22.1% 0.0544 178.74)"
  teal-200-p3: "oklch(25.06% 0.062 178.76)"
  teal-300-p3: "oklch(31.5% 0.0767 180.99)"
  teal-400-p3: "oklch(32.43% 0.0763 180.13)"
  teal-500-p3: "oklch(43.35% 0.1055 180.97)"
  teal-600-p3: "oklch(60.71% 0.1485 180.24)"
  teal-700-p3: "oklch(64.92% 0.1403 181.95)"
  teal-800-p3: "oklch(57.53% 0.1392 181.66)"
  teal-900-p3: "oklch(74.56% 0.1765 182.8)"
  teal-1000-p3: "oklch(96.46% 0.056 180.29)"
  purple-100-p3: "oklch(22.34% 0.0779 316.87)"
  purple-200-p3: "oklch(25.91% 0.0921 314.41)"
  purple-300-p3: "oklch(31.98% 0.1219 312.41)"
  purple-400-p3: "oklch(35.93% 0.1504 309.78)"
  purple-500-p3: "oklch(40.99% 0.1721 307.92)"
  purple-600-p3: "oklch(55.5% 0.2191 306.12)"
  purple-700-p3: "oklch(55.5% 0.2186 306.12)"
  purple-800-p3: "oklch(48.58% 0.2102 305.73)"
  purple-900-p3: "oklch(69.87% 0.2037 309.51)"
  purple-1000-p3: "oklch(96.1% 0.0304 316.46)"
  pink-100-p3: "oklch(22.67% 0.0628 354.73)"
  pink-200-p3: "oklch(26.2% 0.0859 356.68)"
  pink-300-p3: "oklch(31.15% 0.1067 355.93)"
  pink-400-p3: "oklch(32.13% 0.1174 356.71)"
  pink-500-p3: "oklch(37.01% 0.1453 358.39)"
  pink-600-p3: "oklch(50.33% 0.2089 4.33)"
  pink-700-p3: "oklch(63.52% 0.2346 1.01)"
  pink-800-p3: "oklch(59.51% 0.2429 4.21)"
  pink-900-p3: "oklch(69.36% 0.2223 3.91)"
  pink-1000-p3: "oklch(95.74% 0.0326 350.08)"
typography:
  heading-72:
    fontFamily: Inter
    fontSize: 72px
    fontWeight: 700
    lineHeight: 80px
    letterSpacing: -1.5px
  heading-64:
    fontFamily: Inter
    fontSize: 64px
    fontWeight: 700
    lineHeight: 72px
    letterSpacing: -1.5px
  heading-56:
    fontFamily: Inter
    fontSize: 56px
    fontWeight: 700
    lineHeight: 64px
    letterSpacing: -1.5px
  heading-48:
    fontFamily: Inter
    fontSize: 48px
    fontWeight: 700
    lineHeight: 56px
    letterSpacing: -1px
  heading-40:
    fontFamily: Inter
    fontSize: 40px
    fontWeight: 700
    lineHeight: 48px
    letterSpacing: -0.8px
  heading-32:
    fontFamily: Inter
    fontSize: 34px
    fontWeight: 700
    lineHeight: 41px
    letterSpacing: -0.6px
  heading-24:
    fontFamily: Inter
    fontSize: 24px
    fontWeight: 600
    lineHeight: 30px
  heading-20:
    fontFamily: Inter
    fontSize: 20px
    fontWeight: 600
    lineHeight: 25px
  heading-16:
    fontFamily: Inter
    fontSize: 17px
    fontWeight: 600
    lineHeight: 22px
  heading-14:
    fontFamily: Inter
    fontSize: 15px
    fontWeight: 600
    lineHeight: 20px
  button-16:
    fontFamily: Inter
    fontSize: 17px
    fontWeight: 600
    lineHeight: 22px
  button-14:
    fontFamily: Inter
    fontSize: 15px
    fontWeight: 600
    lineHeight: 20px
  button-12:
    fontFamily: Inter
    fontSize: 13px
    fontWeight: 600
    lineHeight: 18px
  label-20:
    fontFamily: Inter
    fontSize: 20px
    fontWeight: 400
    lineHeight: 25px
  label-18:
    fontFamily: Inter
    fontSize: 17px
    fontWeight: 400
    lineHeight: 22px
  label-16:
    fontFamily: Inter
    fontSize: 17px
    fontWeight: 400
    lineHeight: 22px
  label-14:
    fontFamily: Inter
    fontSize: 15px
    fontWeight: 400
    lineHeight: 20px
  label-13:
    fontFamily: Inter
    fontSize: 13px
    fontWeight: 400
    lineHeight: 18px
  label-12:
    fontFamily: Inter
    fontSize: 12px
    fontWeight: 500
    lineHeight: 16px
  copy-24:
    fontFamily: Inter
    fontSize: 24px
    fontWeight: 400
    lineHeight: 32px
  copy-20:
    fontFamily: Inter
    fontSize: 20px
    fontWeight: 400
    lineHeight: 28px
  copy-18:
    fontFamily: Inter
    fontSize: 17px
    fontWeight: 400
    lineHeight: 24px
  copy-16:
    fontFamily: Inter
    fontSize: 17px
    fontWeight: 400
    lineHeight: 22px
  copy-14:
    fontFamily: Inter
    fontSize: 15px
    fontWeight: 400
    lineHeight: 20px
  copy-13:
    fontFamily: Inter
    fontSize: 13px
    fontWeight: 400
    lineHeight: 18px
  label-20-mono:
    fontFamily: Geist Mono
    fontSize: 20px
    fontWeight: 400
    lineHeight: 32px
    fontFeature: tnum
  label-14-mono:
    fontFamily: Geist Mono
    fontSize: 14px
    fontWeight: 400
    lineHeight: 20px
    fontFeature: tnum
  label-13-mono:
    fontFamily: Geist Mono
    fontSize: 13px
    fontWeight: 400
    lineHeight: 20px
    fontFeature: tnum
  label-12-mono:
    fontFamily: Geist Mono
    fontSize: 12px
    fontWeight: 400
    lineHeight: 16px
    fontFeature: tnum
  copy-14-mono:
    fontFamily: Geist Mono
    fontSize: 14px
    fontWeight: 400
    lineHeight: 20px
    fontFeature: tnum
  copy-13-mono:
    fontFamily: Geist Mono
    fontSize: 13px
    fontWeight: 400
    lineHeight: 18px
    fontFeature: tnum
spacing:
  1: 4px
  2: 8px
  3: 12px
  4: 16px
  6: 24px
  8: 32px
  10: 40px
  16: 64px
  24: 96px
rounded:
  xs: 4px
  sm: 8px
  md: 16px
  lg: 26px
  full: 9999px
components:
  button-primary:
    backgroundColor: "{colors.brand-primary}"
    textColor: "{colors.brand-on-primary}"
    typography: "{typography.button-14}"
    rounded: "{rounded.full}"
    padding: "0 24px"
    height: 48px
  button-tonal:
    backgroundColor: "{colors.secondary-container}"
    textColor: "{colors.on-secondary-container}"
    typography: "{typography.button-14}"
    rounded: "{rounded.full}"
    padding: "0 16px"
    height: 40px
  button-outlined:
    textColor: "{colors.brand-primary}"
    borderColor: "{colors.gray-500}"
    typography: "{typography.button-14}"
    rounded: "{rounded.full}"
    padding: "0 16px"
    height: 40px
  button-text:
    textColor: "{colors.brand-primary}"
    typography: "{typography.button-14}"
    rounded: "{rounded.full}"
    padding: "0 12px"
    height: 40px
  export-now-button:
    backgroundColor: "#CDB6FF"
    iconColor: "#1A0F33"
    rounded: "{rounded.full}"
    size: 62px
  filter-chip:
    selectedBackgroundColor: "{colors.secondary-container}"
    selectedTextColor: "{colors.on-secondary-container}"
    borderColor: "{colors.gray-500}"
    typography: "{typography.button-14}"
    rounded: "{rounded.sm}"
    height: 32px
  card:
    backgroundColor: "{colors.background-200}"
    rounded: "{rounded.lg}"
    padding: 20px
  list-group:
    backgroundColor: "{colors.background-200}"
    outerRadius: 26px
    innerRadius: 0px
    gap: 1px
    rowMinHeight: 48px
    rowWithSubtitleMinHeight: 58px
  top-bar:
    titleTypography: "{typography.heading-16}"
    titleAlign: center
    backButtonSize: 46px
    backButtonBackground: "{colors.background-200}"
    rounded: "{rounded.full}"
  floating-tab-bar:
    backgroundColor: "#28282F"
    borderColor: "#2E2E36"
    selectedColor: "#CDB6FF"
    unselectedColor: "#DAD4E8"
    labelSize: 11px
    labelWeight: 600
    rounded: "{rounded.full}"
    height: 62px
    tabMinWidth: 64px
    gap: 10px
    sideMargin: 16px
    bottomGap: 10px
  input:
    textColor: "{colors.primary}"
    borderColor: "{colors.gray-700}"
    typography: "{typography.label-16}"
    rounded: "{rounded.xs}"
    padding: "0 16px"
    height: 56px
  dialog:
    backgroundColor: "{colors.gray-200}"
    rounded: "{rounded.lg}"
    horizontalInset: "{spacing.10}"
    verticalInset: "{spacing.10}"
---
# Health.md Material 3

## Overview

Health.md on Android matches the iOS app (the myself.md Cloud decision, 2026-12-22) while keeping Material 3 components. Its colors, corners and type come from the iOS glass tokens (`apps/apple/HealthMd/Shared/Glass/GlassTokens.swift`): pages sit on a neutral gray `background-100`, grouped content sits on solid dark glass `background-200` cards with 26px corners, a hairline edge and a soft shadow, and the brand purple marks primary actions, selection and focus. The layout mirrors the cross-platform Health.md experience: an **Archive** coverage calendar, **Automations** described as sentences, and **Settings** grouped lists, with **Export now** as a round button beside the tabs. Navigation follows the iOS app: compact windows show the iOS floating tab bar (a capsule of Archive, Automations and Settings beside the round Export now button, above the gesture bar), and pushed screens hide it, as on iOS. The glass palette is ported in `presentation/theme/Glass.kt` and the Material tokens below use its values.

This is the Dark theme. The Light theme uses the same token names with different values and lives at `/design.md`. Both themes follow the system appearance. Do not use Material dynamic color or launcher wallpaper colors.

## Signal paywall accessibility

The Signal carousel keeps its footer fixed at standard text sizes in tall windows. At the reading font scale or in a window shorter than the small breakpoint, the carousel and footer share a scrolling column. Each carousel page retains one viewport of reading space and its own scrolling content. Purchase, Restore, and legal links must remain reachable without reducing text size or hiding disclosures.

## Provider connection buttons

Google Drive authorization uses an outlined pill on `background-100`, `gray-1000` text and a `gray-700` outline, with the official full-color Drive product logo preserved without tinting. It retains the 48dp control minimum, existing button typography and spacing, and native pressed/disabled states. Keep the action label explicit (Connect or Reauthorize Google Drive). This neutral provider treatment distinguishes external authorization from Health.md’s purple primary actions in both themes.

## Colors

`background-100` is the page surface and `background-200` the card and list-group surface. The `gray-*` steps are neutral containers and text: `gray-100`–`gray-300` are container fills (navigation bar, chips, inputs), `gray-500` is the outline-variant used for dividers and chip borders, `gray-700` is the outline and the disabled-text token, `gray-900` is secondary text and `gray-1000` primary text. `gray-alpha-*` remain for translucent overlays and scrims. The `brand-*` tonal palette carries primary actions (`brand-primary` on `brand-on-primary`), primary containers such as the Export now button and hero cards (`brand-subtle` on `brand-on-subtle`), and selection. `secondary-container` fills selected chips, segmented buttons, navigation indicators and tonal buttons. `tertiary-container` with `on-tertiary-container` marks offers and cautions that are not errors, such as the paywall's Best value pill and the Export now large-export note. Semantic accents keep their meaning: `green` success, `red` errors, `amber` warnings, plus `blue`, `teal`, `purple` and `pink` for automation identity and charts.

Archive coverage uses dedicated day states: complete days fill with `coverage-complete` and `on-coverage-complete` text; partial days use `gray-300` with a 3px `brand-primary` bottom bar; missing days use a 1.5px dashed `coverage-missing` outline and number; today has a 2px `brand-primary` outline; dates with nothing due render at 38% opacity. The stats card names its gap count in `coverage-missing`, or "No gaps" in `coverage-no-gaps`, on `brand-subtle`. Color never carries meaning alone: every day exposes its status in its accessibility label and the legend names each state.

## Typography

UI copy uses Inter (bundled, SIL OFL), the open-licence face closest to iOS’s SF Pro (SF Pro cannot ship on Android), at the iOS text-style sizes: 34 large titles, 17 body and headlines, 15 subheadlines, 13 footnotes and captions. It follows the user’s font scale; scripts Inter lacks fall back to the system fonts. Geist Mono stays bundled for code, paths, identifiers, dates in tables and tabular numbers. Weights are 400 for copy, 600 for headlines, buttons and emphasized labels and 700 for large titles; Inter carries no extra letter-spacing, like SF Pro. Large numbers in stats use `heading-56` with tabular figures.

## Layout

Spacing follows a 4px scale: 4, 8, 12, 16, 24, 32, 40, 64, 96px. Screens use a 16px side gutter; cards use 20px padding (16px compact). Group settings rows as iOS does: one card per group with 26px outer corners, square inner corners and a 1px hairline of the page color between rows; rows are 48px tall (58px with a subtitle) with the value right-aligned before a chevron, under a small 13px semibold section label in secondary text. A choice with more options than fit in one row is a menu row (the title, the chosen value and an up/down chevron) that opens a menu, like Output’s Destination. Pushed screens share one top bar: a 46px round Back button and a centered 17px semibold title, with actions such as Save as glass pills at the end. Breakpoints are `sm` 401px, `md` 601px, `lg` 961px, `xl` 1200px and `2xl` 1400px: below `md` the app uses the floating tab bar with the round Export now button; from `md` up it uses a navigation rail with the Export now button at the top of the rail, the Archive shows the calendar beside the selected day, and single-column screens such as Automations and Settings center at a readable 840px width.

### Android text and display scaling

- Respect the system font and display scale; never shrink text to make controls fit.
- Text-bearing controls use the documented heights as minimums (at least 48 dp touch targets) and grow for wrapped labels.
- Onboarding bodies scroll independently of one persistent primary action. Back and optional Skip live in the header; incomplete permission/folder steps show their actual setup action rather than a disabled Continue button.
- Reading-first onboarding and paywalls apply at font scales of 1.3× or greater, or below the `sm` (401 dp) width/height breakpoint. Use 16 dp page gutters, start-aligned text without forced title line breaks, text-only informational cards with 12 dp padding, and no decorative hero illustrations. Keep all explanatory copy and its scaled type sizes. Normal layouts retain their centered hero presentation.
- Use `gray-900` for readable helper copy and enabled secondary actions; reserve the disabled token for disabled controls.
- Paired actions stack primary-first when available width divided by font scale is below 256 dp (128 dp per action). The floating tab bar measures its labels at the chosen font scale and switches to two text-only tabs per row when they no longer fit beside Export now. Labels retain their type tokens and full text in both arrangements.
- Schedule labels sit above their controls. Numeric fields use `label-20-mono`, size for all five supported localized digits, and grow vertically. Value/unit fields stack below the paired-action width threshold; date menus wrap their full labels. Time editors use separated 48 dp minus/plus targets with an 8 dp gap, and a single AM/PM action. Move the period action to its own row when width divided by font scale is below 336 dp; preserve locale ordering and 12/24-hour conventions.
- Settings entry cards use the reading-first presentation when their available width divided by font scale is below 336 dp: omit decorative leading icons and give descriptions the full card width. Configuration-lock rows have one whole-row switch target, with the explanation below rather than squeezed beside the switch. These cards use 16 dp padding.
- Metric selection keeps only compact Back/Search navigation fixed; title, search editor, bulk actions and individually scrollable rows share the list. Separate category expansion from its labeled tri-state checkbox. Each metric has one whole-row checkbox action; crowded names use full width with unit/indicator below.
- Format and frontmatter choices expose one labeled radio/switch action, with non-interactive indicator artwork. Reflow crowded choice groups, put descriptions below controls at full width, and use 16 dp card padding. Input labels wrap outside the editing field; identifiers may scroll horizontally while editing, with a full wrapping reading surface for long values. Separate contextual Add/Delete actions from key/value fields.
- Template editors allocate visible lines from the available height, up to 16 lines and approximately half the viewport; they never require eight visible lines in short or keyboard-open windows. Keep all input, empty-field examples, help and token references; Reset and preview remain scroll-reachable. Back may join an editor's scroll surface rather than consume scarce fixed height.
- Profile rows give names and summaries full width, with distinct Edit Schedule, Delete and labeled enable targets. Profile dialogs use fixed header/footer plus a scrolling body when space permits. Below 401 dp of height divided by font scale, or when the padded title consumes over one third of the available height, scroll the same dialog composition as a whole so title, fields and Save/Cancel remain reachable. Preserve field focus/state, native window density/direction, safe areas and IME clearance; never shrink the title or font scale to preserve fixed chrome.
- Date presets use growing labeled radio targets, stacking below the paired-action threshold; selection artwork must not take width from their labels. Put custom-date labels above full-width 20 sp monospaced values. Schedule history titles and the 48 dp Clear History button reflow at the detailed-control threshold, with readable secondary text and unchanged protection/confirmation behavior.
- Keep app content inside system-bar and display-cutout insets. Measure navigation chrome rather than reserving a fixed bottom inset, so growing tab labels never cover screen content.

## Elevation & Depth

Surfaces are tonal; avoid borders around cards. Only floating actions are elevated. Apply this `box-shadow` for the dark theme:

- Floating tab bar and Export now: soft 16dp elevation tinted with the text color (the tab capsule) and the accent (the Export now button), as on iOS

Bottom sheets and dialogs use tonal containers (`gray-200`) over the scrim rather than heavy shadows.

## Motion

Use Material standard easing. State changes take 150ms, popovers 200ms and sheets or overlays 300ms. Respect the system animation scale and never animate content the user is reading.

## Shapes

Corners scale with component size: `rounded.xs` (4px) for text fields, `rounded.sm` (8px) for chips and badges, `rounded.md` (16px) for calendar days, `rounded.lg` (26px, iOS `panelRadius`) for cards, sheets and dialogs, and `rounded.full` for buttons, switches, the floating tab bar and Export now.

## Components

Subscription surfaces use named dimensions in both themes: `GeistSizes.planArtwork` (56dp) keeps the plan identity artwork distinct from a control; `iconSmall` (18dp) fits an inline button glyph; `iconMedium` (20dp) aligns sheet list glyphs with body text; `progressStroke` (2dp) keeps a compact loading indicator legible. The indicator bounds reuse `GeistSpacing.space4` (16dp), and action gaps reuse `space2` (8dp). Grouped settings rows use `GeistSpacing.listGroupGap` (2dp), the existing narrow separation between adjoining row surfaces. Tonal buttons use Material's default flat elevation.

Primary actions are filled pill buttons (48dp tall when they are the screen’s main action). Secondary actions are tonal or outlined pills; low-emphasis actions are text buttons. Switches show a check in the thumb when on. Filter chips select an automation and show a check when selected. Segmented buttons choose one value from two to five options. Top app bars use `heading-24` titles on top-level screens and `heading-20` on sub-screens. Focus shows a two-layer ring (`box-shadow: 0 0 0 2px #141218, 0 0 0 4px #cdb6ff`). All touch targets are at least 48dp.

## Voice & Content

Write in plain sentences. Describe automations as sentences (“Every morning at 7:30, write yesterday’s metrics to Vault/Health”). Name things the way the user sees them: Archive, Automations, Settings, Export now. Never show health values in previews, notifications or widgets that could be seen on a locked screen.

## Do's and Don'ts

- Do use the named Compose tokens in `presentation/theme`; never introduce ad hoc colors, spacing, type sizes or radii.
- Do pair every status color with text or an icon.
- Do keep one filled primary action per screen; the Export now button is the global one.
- Don’t add borders to cards or tonal containers.
- Don’t use dynamic color, gradients or decorative glows.
- Don’t shrink text to make a layout fit; let rows grow and wrap.

## Wear OS surfaces

Wear OS is a scoped platform adaptation that keeps its own Geist-derived watch tokens. The watch app uses Wear Compose components, rotary scrolling, edge-safe round layouts, and a black primary surface to respect OLED and ambient constraints. Named watch tokens are `WearSpacing` (4/8/12/16/24dp), `WearType` (12/14/16/20sp), `WearShape` (6/12/full), and `WearColors` (the Geist dark surface/text plus Health.md purple, green, amber, and red semantics). The watch app keeps bundled Geist Sans; Tiles and complications may use host/platform typography because those remote renderers do not support bundled fonts. Tile and complication content is glanceable, local-cache-only, never described as real-time, and always pairs color with text. Health values are hidden after 24 hours; values 4–24 hours old include a localized age marker.

The dashboard mirrors the watchOS dashboard composition: one row per metric rendered as an icon chip on the dark surface (`gray-100`, `WearShape.md`), with the metric tint applied to the icon only, the localized label in muted text, and the value emphasized in text-color semibold tabular figures. Per-metric tint tokens reference the existing dark accent scales and never introduce new hex values: steps `green-900`, move energy `amber-900`, exercise `amber-700`, sleep `purple-900`, resting heart rate `red-900`, average heart rate `red-700`, HRV `teal-900`, and blood oxygen `teal-700`. Icons come from the Compose Material icon set because bundled Geist has no icon glyphs; icon tint always pairs with the text label so color never carries meaning alone. Stand hours have no Health Connect equivalent and stay absent from Wear surfaces.

## Android App Widgets

Home-screen widgets use Jetpack Glance and remain part of this design system even though they are rendered through Android `RemoteViews` rather than the app’s Compose tree.

- Use the light and dark values from the named widget color tokens through day/night `ColorProvider` values. Do not adopt launcher wallpaper colors or Material dynamic color.
- Use the existing 4px spacing scale, `rounded.md` outer surfaces, and the semantic accent scales for activity, heart, and sleep charts. Bitmap chart artwork must receive token colors rather than define its own palette.
- Glance cannot reliably load bundled app font resources in a remote host. Widget text may therefore use Android’s platform sans-serif and monospace families as a scoped platform exception; keep the documented widget type sizes, weights, hierarchy, and tabular-number intent.
- Treat compact, wide, medium, and tall-large widget layouts as responsive compositions, not fixed phone breakpoints. Content must tolerate launcher padding, OEM cell geometry, and user resizing without clipping.
- Small widget captions use the named `gray-900` token rather than the lower-contrast disabled token, preserving at least 4.5:1 contrast in light and dark themes.
- Picker previews use synthetic data. Health measurements never appear in preview assets.
- The Archive widget uses the coverage day-state tokens and shows coverage only, never health values.
- Health widgets are home-screen-only while Android lacks an equivalent to WidgetKit sensitive-content redaction. Do not expose measurement-bearing providers to keyguard hosts.
