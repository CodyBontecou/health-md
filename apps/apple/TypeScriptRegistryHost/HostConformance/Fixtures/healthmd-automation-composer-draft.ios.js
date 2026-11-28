globalThis.HealthMdAutomationComposerDraftHost = (() => {
"use strict";
const modules = Object.create(null);
modules["operations/internal/automation-refresh-occurrence.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {

default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isAutomationRefreshTimestamp = isAutomationRefreshTimestamp;
exports.evaluateAutomationRefresh = evaluateAutomationRefresh;
const refreshIntervals = [30, 60, 180, 360, 720];
function isAutomationRefreshTimestamp(value) {
    return typeof value === 'number' && Math.abs(value) <= 8_640_000_000_000_000;
}
/** Compare Today Refresh slots without dispatching work or updating a native frontier. */
function evaluateAutomationRefresh(schedule, nowMillis, calendar) {
    const { enabled, refreshEnabled, preferredMinuteOfDay, intervalMinutes, enabledAtMillis, lastSuccessMillis } = schedule;
    if (typeof enabled !== 'boolean' || typeof refreshEnabled !== 'boolean' || !isAutomationRefreshTimestamp(nowMillis) ||
        (enabledAtMillis !== null && !isAutomationRefreshTimestamp(enabledAtMillis)) ||
        (lastSuccessMillis !== null && !isAutomationRefreshTimestamp(lastSuccessMillis)) ||
        !Number.isInteger(preferredMinuteOfDay) || preferredMinuteOfDay < 0 || preferredMinuteOfDay >= 1440 ||
        !refreshIntervals.some(interval => interval === intervalMinutes))
        return undefined;
    if (!enabled || !refreshEnabled)
        return { nextMillis: null, dueMillis: null };
    let nextMillis = null;
    let dueMillis = null;
    const frontier = Math.max(enabledAtMillis ?? -Infinity, lastSuccessMillis ?? -Infinity);
    // Gap resolution can return the same instant for multiple wall-clock slots
    // or produce them out of order. Choose the extrema by instant.
    for (let minute = preferredMinuteOfDay; minute < 1440; minute += intervalMinutes) {
        const slot = calendar.resolve('today', minute);
        if (slot === null)
            continue;
        if (!isAutomationRefreshTimestamp(slot))
            return undefined;
        if (slot > nowMillis)
            nextMillis = Math.min(nextMillis ?? slot, slot);
        else if (slot > frontier)
            dueMillis = Math.max(dueMillis ?? slot, slot);
    }
    if (nextMillis === null) {
        nextMillis = calendar.resolve('tomorrow', preferredMinuteOfDay);
        if (nextMillis !== null && (!isAutomationRefreshTimestamp(nextMillis) || nextMillis <= nowMillis))
            return undefined;
    }
    return { nextMillis, dueMillis };
}

return Object.freeze(exports);
})();
modules["operations/internal/automation-apple-pending.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {
case "./automation-refresh-occurrence.js": return modules["operations/internal/automation-refresh-occurrence.js"];
default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.compareAppleAutomationPending = compareAppleAutomationPending;
const automation_refresh_occurrence_js_1 = require("./automation-refresh-occurrence.js");
function isDays(value) {
    return Array.isArray(value) && value.length <= 32 && value.every(automation_refresh_occurrence_js_1.isAutomationRefreshTimestamp);
}
function isOwnerDay(value) {
    return Array.isArray(value) && value.length === 2 && value.every(automation_refresh_occurrence_js_1.isAutomationRefreshTimestamp);
}
function isInteger(value) {
    return typeof value === 'number' && Number.isSafeInteger(value);
}
function isCount(value) {
    return isInteger(value) && value >= 0;
}
function normalize(days) {
    return [...new Set(days)].sort((left, right) => left - right);
}
function isFireTime(value) {
    return typeof value === 'number' && Number.isFinite(value);
}
function isReferenceDatePair(value) {
    return Array.isArray(value) && value.length === 2 && isFireTime(value[0]) && isFireTime(value[1]);
}
function comparePendingAdmission(request) {
    const [, , mode, checks, timing] = request;
    if ((mode !== 'record-progress' && mode !== 'start-profile' && mode !== 'authorize-mac') ||
        !Array.isArray(checks) || checks.length < 1 || checks.length > 3 ||
        !checks.every(check => typeof check === 'boolean') ||
        (timing !== null && !isReferenceDatePair(timing)))
        return undefined;
    const refused = checks.indexOf(false);
    if (refused !== -1 && refused !== checks.length - 1)
        return undefined;
    if (mode === 'record-progress') {
        if (refused !== -1)
            return timing === null ? '[false]' : undefined;
        if (checks.length === 2 && timing === null)
            return '[true]';
        if (checks.length === 3 && timing !== null)
            return JSON.stringify([timing[0] === timing[1]]);
        return undefined;
    }
    if (mode === 'start-profile') {
        if (refused !== -1)
            return timing === null ? '[false]' : undefined;
        if (checks.length !== 3)
            return undefined;
        return JSON.stringify([timing === null || timing[0] <= timing[1]]);
    }
    // Connected Mac checks the import gate only after the job is due.
    if (refused === 0 || refused === 1)
        return timing === null ? '[false]' : undefined;
    if (timing !== null && timing[0] > timing[1])
        return checks.length === 2 ? '[false]' : undefined;
    return checks.length === 3 ? JSON.stringify([checks[2]]) : undefined;
}
function compareScheduledRetention(request) {
    const [, , owner, period, boundary, refresh] = request;
    if (owner === 'unscheduled' || owner === 'invalidProfile') {
        if (period !== null || boundary !== null || refresh !== null)
            return undefined;
        return JSON.stringify([owner === 'unscheduled']);
    }
    if (owner !== 'currentProfile' && owner !== 'legacy')
        return undefined;
    if (period !== null) {
        if (!Array.isArray(period) || period.length !== 2 || !isFireTime(period[0]) ||
            (period[1] !== null && !isFireTime(period[1])))
            return undefined;
        if (period[0] !== period[1])
            return boundary === null && refresh === null ? '[false]' : undefined;
    }
    if (boundary !== null) {
        if (!isReferenceDatePair(boundary))
            return undefined;
        if (boundary[0] <= boundary[1])
            return refresh === null ? '[false]' : undefined;
    }
    if (refresh === null)
        return '[true]';
    if (refresh === 'unavailable')
        return '[false]';
    if (!isReferenceDatePair(refresh))
        return undefined;
    return JSON.stringify([refresh[0] >= refresh[1]]);
}
function isOccurrenceKind(value) {
    return value === 'completed-day' || value === 'today-refresh';
}
function isPendingOccurrence(row) {
    return Array.isArray(row) && row.length === 5 && typeof row[0] === 'boolean' &&
        (row[1] === null || isFireTime(row[1])) && isOccurrenceKind(row[2]) &&
        typeof row[3] === 'boolean' && isInteger(row[4]);
}
/** Compare journal dates and retry decisions using Foundation-resolved civil days. */
function compareAppleAutomationPending(request) {
    if (request[1] === 'admit-scheduled' && request.length === 5) {
        return comparePendingAdmission(request);
    }
    if (request[1] === 'retain-scheduled' && request.length === 6) {
        return compareScheduledRetention(request);
    }
    if (request[1] === 'fallback-state' && request.length === 5) {
        const [, , scheduled, attempted, timing] = request;
        if (typeof scheduled !== 'boolean' || typeof attempted !== 'boolean')
            return undefined;
        if (timing === null)
            return JSON.stringify([scheduled && attempted ? 'recovery' : 'ignored']);
        if (!scheduled || attempted || !Array.isArray(timing) || timing.length !== 3 ||
            !timing.every(isFireTime))
            return undefined;
        const [fire, delay, now] = timing;
        const deadline = fire + delay;
        if (!Number.isFinite(deadline))
            return undefined;
        return JSON.stringify([deadline > now ? 'armed' : 'recovery']);
    }
    if (request[1] === 'existing-occurrence' && request.length === 6) {
        const [, , fire, kind, generation, rows] = request;
        if (!isFireTime(fire) || !isOccurrenceKind(kind) || !isInteger(generation) ||
            !Array.isArray(rows) || rows.length > 32 || !rows.every(isPendingOccurrence))
            return undefined;
        const index = rows.findIndex(([scheduled, savedFire, savedKind, sameProfile, savedGeneration]) => scheduled && savedFire === fire && savedKind === kind && sameProfile && savedGeneration === generation);
        return JSON.stringify([index === -1 ? null : index]);
    }
    if (request[1] === 'retained-disposition' && request.length === 6) {
        const [, , deviceLocked, completed, succeeded, total] = request;
        if (typeof deviceLocked !== 'boolean' || !isInteger(completed) || !isInteger(succeeded) ||
            !isInteger(total))
            return undefined;
        if (deviceLocked)
            return JSON.stringify(['preservedDeviceLocked', true]);
        if (completed > 0 || succeeded > 0)
            return JSON.stringify(['preservedPartialSuccess', true]);
        return JSON.stringify([total > 0 ? 'preservedFailure' : 'preservedWithoutAttempt', false]);
    }
    if (request[1] === 'normalize' && request.length === 4) {
        const [, , residual, original] = request;
        if (!isDays(residual) || !isDays(original))
            return undefined;
        return JSON.stringify([normalize(residual), normalize(original)]);
    }
    if (request[1] !== 'settle' || request.length !== 9)
        return undefined;
    const [, , requested, original, completed, terminal, cancelled, completedCount, total] = request;
    if (!Array.isArray(requested) || requested.length > 32 || !requested.every(isOwnerDay) || !isDays(original) ||
        (completed !== null && !isDays(completed)) || typeof terminal !== 'boolean' ||
        typeof cancelled !== 'boolean' || !Number.isSafeInteger(completedCount) || !isCount(total))
        return undefined;
    if (!terminal && completed !== null) {
        const complete = new Set(completed);
        const unresolved = requested.map(([, day]) => day).filter(day => !complete.has(day));
        return JSON.stringify([unresolved.length === 0 ? 'clear' : 'retain', unresolved, original]);
    }
    if (!terminal && !cancelled && total > 0 && completedCount === total) {
        return JSON.stringify(['clear', [], original]);
    }
    // Older aggregate-only receipts cannot identify completed owner days.
    return JSON.stringify(['retain', requested.map(([saved]) => saved), original]);
}

return Object.freeze(exports);
})();
modules["operations/internal/automation-apple-window.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {
case "./automation-refresh-occurrence.js": return modules["operations/internal/automation-refresh-occurrence.js"];
default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.compareAppleAutomationWindow = compareAppleAutomationWindow;
const automation_refresh_occurrence_js_1 = require("./automation-refresh-occurrence.js");
function isOptionalDay(value) {
    return value === null || (0, automation_refresh_occurrence_js_1.isAutomationRefreshTimestamp)(value);
}
function isDaySequence(value) {
    return Array.isArray(value) && value.length <= 32 && value.every((day, index) => (0, automation_refresh_occurrence_js_1.isAutomationRefreshTimestamp)(day) && (index === 0 || day > value[index - 1]));
}
function selectDays(start, end, days) {
    if (start === null || end === null || start > end)
        return '[]';
    if (days[0] !== start)
        return undefined;
    return JSON.stringify(days.filter(day => day <= end));
}
/** Select fresh and catch-up windows over Foundation's bounded civil-day sequences. */
function compareAppleAutomationWindow(request) {
    if (request[1] === 'today-refresh' && request.length === 3 && (0, automation_refresh_occurrence_js_1.isAutomationRefreshTimestamp)(request[2])) {
        return JSON.stringify([request[2]]);
    }
    if (request[1] === 'completed-day' && request.length === 7) {
        const [, , oldest, yesterday, fireDay, includeToday, days] = request;
        if (!isOptionalDay(oldest) || !isOptionalDay(yesterday) || !isOptionalDay(fireDay) ||
            typeof includeToday !== 'boolean' || !isDaySequence(days))
            return undefined;
        return selectDays(oldest, includeToday ? fireDay : yesterday, days);
    }
    if (request[1] === 'catch-up' && request.length === 8) {
        const [, , oldest, newest, covered, after, oldestDays, afterDays] = request;
        if (!(0, automation_refresh_occurrence_js_1.isAutomationRefreshTimestamp)(oldest) || !(0, automation_refresh_occurrence_js_1.isAutomationRefreshTimestamp)(newest) ||
            !(0, automation_refresh_occurrence_js_1.isAutomationRefreshTimestamp)(covered) || oldest > newest || !isOptionalDay(after) ||
            !isDaySequence(oldestDays) || !isDaySequence(afterDays))
            return undefined;
        if (covered >= newest) {
            return after === null && oldestDays.length === 0 && afterDays.length === 0 ? '[]' : undefined;
        }
        if (after === null || after <= covered)
            return undefined;
        return after > oldest ? selectDays(after, newest, afterDays) : selectDays(oldest, newest, oldestDays);
    }
    return undefined;
}

return Object.freeze(exports);
})();
modules["operations/internal/automation-cadence.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {

default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.anchoredCadenceIndex = anchoredCadenceIndex;
/** A schedule begins at its anchor even when the current period is earlier. */
function anchoredCadenceIndex(elapsedPeriods, stride) {
    return Math.max(0, Math.floor(elapsedPeriods / stride));
}

return Object.freeze(exports);
})();
modules["operations/internal/automation-apple-cadence.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {
case "./automation-cadence.js": return modules["operations/internal/automation-cadence.js"];
case "./automation-refresh-occurrence.js": return modules["operations/internal/automation-refresh-occurrence.js"];
default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.compareAppleAutomationCadence = compareAppleAutomationCadence;
const automation_cadence_js_1 = require("./automation-cadence.js");
const automation_refresh_occurrence_js_1 = require("./automation-refresh-occurrence.js");
function isCandidate(value) {
    return Array.isArray(value) && value.length === 3 && Number.isSafeInteger(value[0]) &&
        (value[1] === null || (0, automation_refresh_occurrence_js_1.isAutomationRefreshTimestamp)(value[1])) && typeof value[2] === 'boolean';
}
function isWeekday(value) {
    return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 7;
}
function offsetsFor(basis) {
    if (basis.length === 1 && basis[0] === 'daily')
        return { offsets: [-1, 0, 0, 1], beforeAnchor: false };
    const [, first, second, before] = basis;
    if (basis.length === 3 && basis[0] === 'weekly' && isWeekday(first) && isWeekday(second)) {
        const backward = -((first - second + 7) % 7);
        const forward = (second - first + 7) % 7;
        return { offsets: [backward - 7, backward, forward, forward + 7], beforeAnchor: false };
    }
    if (basis.length !== 4 || basis[0] !== 'custom' || typeof first !== 'number' || !Number.isSafeInteger(first) ||
        typeof second !== 'number' || !Number.isSafeInteger(second) || second < 1 || second > 2555 ||
        typeof before !== 'boolean' || (!before && first < 0))
        return undefined;
    const offset = before ? 0 : (0, automation_cadence_js_1.anchoredCadenceIndex)(first, second) * second;
    const offsets = [offset - second, offset, offset, offset + second];
    return offsets.every(Number.isSafeInteger) ? { offsets, beforeAnchor: before } : undefined;
}
function choose(now, primary, alternate, future) {
    if (primary[1] === null)
        return null;
    const selected = (primary[1] > now) === future ? primary : alternate;
    return selected[2] ? selected[1] : null;
}
/** Select Apple cadence boundaries from bounded Foundation calendar resolutions. */
function compareAppleAutomationCadence(request) {
    if (request.length !== 4)
        return undefined;
    const [, now, basis, rows] = request;
    if (!(0, automation_refresh_occurrence_js_1.isAutomationRefreshTimestamp)(now) || !Array.isArray(basis) || !Array.isArray(rows) || rows.length !== 4)
        return undefined;
    const cursor = offsetsFor(basis);
    if (!cursor)
        return undefined;
    const [backward, latest, next, forward] = rows;
    if (!isCandidate(backward) || !isCandidate(latest) || !isCandidate(next) || !isCandidate(forward) ||
        ![backward, latest, next, forward].every((row, index) => row[0] === cursor.offsets[index]))
        return undefined;
    return JSON.stringify([
        cursor.beforeAnchor ? null : choose(now, latest, backward, false),
        choose(now, next, forward, true),
    ]);
}

return Object.freeze(exports);
})();
modules["operations/internal/automation-android-cadence.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {
case "./automation-cadence.js": return modules["operations/internal/automation-cadence.js"];
case "./automation-refresh-occurrence.js": return modules["operations/internal/automation-refresh-occurrence.js"];
default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.compareAndroidAutomationCadence = compareAndroidAutomationCadence;
const automation_cadence_js_1 = require("./automation-cadence.js");
const automation_refresh_occurrence_js_1 = require("./automation-refresh-occurrence.js");
const dayMillis = 86_400_000;
const maxEpochDay = 100_000_000;
function isEpochDay(value) {
    return typeof value === 'number' && Number.isInteger(value) && Math.abs(value) <= maxEpochDay;
}
function isMillis(value) {
    return (0, automation_refresh_occurrence_js_1.isAutomationRefreshTimestamp)(value) && Number.isInteger(value);
}
function isOccurrence(value) {
    return Array.isArray(value) && value.length === 2 && isEpochDay(value[0]) && isMillis(value[1]);
}
function monthIndex(date) {
    return date.getUTCFullYear() * 12 + date.getUTCMonth();
}
function monthDayFromAnchor(anchor, offset) {
    const day = anchor.getUTCDate();
    const target = new Date(anchor.getTime());
    target.setUTCMonth(anchor.getUTCMonth() + offset + 1, 0);
    const lastDay = target.getUTCDate();
    target.setUTCDate(Math.min(day, lastDay));
    return target.getTime() / dayMillis;
}
/** Compute anchored civil days in UTC. The native port resolves each day at the configured wall time. */
function candidateDays(savedAnchor, today, unit, stride, weekday) {
    const savedDate = new Date(savedAnchor * dayMillis);
    const isoWeekday = savedDate.getUTCDay() || 7;
    const anchor = unit === 'week' ? savedAnchor + (weekday - isoWeekday + 7) % 7 : savedAnchor;
    const periodDays = unit === 'week' ? 7 : 1;
    const elapsed = unit === 'month'
        ? monthIndex(new Date(today * dayMillis)) - monthIndex(savedDate)
        : Math.floor((today - anchor) / periodDays);
    const index = (0, automation_cadence_js_1.anchoredCadenceIndex)(elapsed, stride);
    const dayAt = (candidate) => unit === 'month'
        ? monthDayFromAnchor(savedDate, candidate * stride)
        : anchor + candidate * stride * periodDays;
    return [index === 0 ? null : dayAt(index - 1), dayAt(index), dayAt(index + 1)];
}
/** Validate native wall-clock resolutions against independently computed civil candidates. */
function compareAndroidAutomationCadence(request) {
    if (request.length !== 8)
        return undefined;
    const [, now, today, savedAnchor, unit, stride, weekday, rows] = request;
    if (!isMillis(now) || !isEpochDay(today) || !isEpochDay(savedAnchor) ||
        (unit !== 'day' && unit !== 'week' && unit !== 'month') ||
        typeof stride !== 'number' || !Number.isInteger(stride) || stride < 1 || stride > 2147483647 ||
        typeof weekday !== 'number' || !Number.isInteger(weekday) || weekday < 1 || weekday > 7 ||
        !Array.isArray(rows) || rows.length !== 3)
        return undefined;
    const [previousDay, currentDay, nextDay] = candidateDays(savedAnchor, today, unit, stride, weekday);
    const [previous, current, next] = rows;
    if (!isOccurrence(current) || current[0] !== currentDay || !isOccurrence(next) || next[0] !== nextDay)
        return undefined;
    if (previous === null ? previousDay !== null : !isOccurrence(previous) || previous[0] !== previousDay)
        return undefined;
    return JSON.stringify(current[1] > now ? [previous?.[1] ?? null, current[1]] : [current[1], next[1]]);
}

return Object.freeze(exports);
})();
modules["operations/internal/automation-android-due.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {
case "./automation-refresh-occurrence.js": return modules["operations/internal/automation-refresh-occurrence.js"];
default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.planAndroidAutomationDue = planAndroidAutomationDue;
exports.compareAndroidAutomationDue = compareAndroidAutomationDue;
const automation_refresh_occurrence_js_1 = require("./automation-refresh-occurrence.js");
const minEpochDay = -365243219162;
const maxEpochDay = 365241780471;
const maxLookback = 30;
function isDay(value) {
    return typeof value === 'number' && Number.isInteger(value) && value >= minEpochDay && value <= maxEpochDay;
}
function isMillis(value) {
    return (0, automation_refresh_occurrence_js_1.isAutomationRefreshTimestamp)(value) && Number.isInteger(value);
}
function isOptionalMillis(value) {
    return value === null || isMillis(value);
}
function isBoundary(value) {
    return value === null || (Array.isArray(value) && value.length === 2 && isMillis(value[0]) && isDay(value[1]));
}
function isPending(value) {
    return Array.isArray(value) && value.length === 4 &&
        typeof value[0] === 'string' && value[0].length <= 128 && isMillis(value[1]) &&
        Array.isArray(value[2]) && value[2].length <= 31 && value[2].every(isDay) && isOptionalMillis(value[3]);
}
/** Select Android work from a native civil-calendar boundary and frozen pending groups. */
function planAndroidAutomationDue(enabled, today, lookback, boundary, lastSuccess, refresh, pending) {
    if (!enabled)
        return null;
    const groups = pending.map(([id, fire, days, slot], index) => ({
        id, fire, days: [...new Set(days)].sort((left, right) => left - right), slot, index,
    }));
    groups.sort((left, right) => (left.fire < right.fire ? -1 : left.fire > right.fire ? 1 : 0) ||
        (left.days[0] ?? maxEpochDay + 1) - (right.days[0] ?? maxEpochDay + 1) ||
        (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
    for (const { fire, days, slot, index } of groups) {
        const eligible = slot === null ? days.filter(day => day < today) : days;
        if (eligible.length > 0)
            return [fire, eligible, index, slot];
    }
    if (boundary !== null && (lastSuccess === null || lastSuccess < boundary[0])) {
        const days = Array.from({ length: lookback }, (_, offset) => boundary[1] - lookback + offset);
        if (refresh !== null)
            days.push(today);
        return [boundary[0], days, null, refresh];
    }
    return refresh === null ? null : [refresh, [today], null, refresh];
}
/** Closed comparison for staged synthetic snapshots. Calendar resolution and dispatch stay native. */
function compareAndroidAutomationDue(request) {
    if (request.length !== 8)
        return undefined;
    const [, enabled, today, lookback, boundary, lastSuccess, refresh, pending] = request;
    if (typeof enabled !== 'boolean' || !isDay(today) ||
        typeof lookback !== 'number' || !Number.isInteger(lookback) || lookback < 1 || lookback > maxLookback ||
        !isBoundary(boundary) || (boundary !== null && (boundary[1] > today || boundary[1] - lookback < minEpochDay)) ||
        !isOptionalMillis(lastSuccess) || !isOptionalMillis(refresh) ||
        !Array.isArray(pending) || pending.length > 32 || !pending.every(isPending)) {
        return undefined;
    }
    return JSON.stringify(planAndroidAutomationDue(enabled, today, lookback, boundary, lastSuccess, refresh, pending));
}

return Object.freeze(exports);
})();
modules["operations/internal/automation-android-residual.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {

default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.compareAndroidAutomationResidualGroups = compareAndroidAutomationResidualGroups;
exports.compareAndroidAutomationResidual = compareAndroidAutomationResidual;
const maximumDates = 64;
const maximumCount = 2147483647;
function isDay(value) {
    return typeof value === 'number' && Number.isInteger(value) && value >= -365243219162 && value <= 365241780471;
}
function isDateList(value) {
    return Array.isArray(value) && value.length <= maximumDates && value.every(isDay);
}
function isOperationLabel(value) {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 3 * maximumDates;
}
function isRetryMap(value) {
    return Array.isArray(value) && value.length <= maximumDates &&
        value.every(entry => Array.isArray(entry) && entry.length === 2 && isDay(entry[0]) && isOperationLabel(entry[1])) &&
        new Set(value.map(([day]) => day)).size === value.length;
}
/** Group unresolved dates by the saved operation's frame-local identity. */
function compareAndroidAutomationResidualGroups(request) {
    if (request.length !== 9)
        return undefined;
    const [, raw, refresh, remaining, fresh, api, folder, drive, fallback] = request;
    if (typeof raw !== 'boolean' || (refresh !== null && !isDay(refresh)) ||
        !isDateList(remaining) || new Set(remaining).size !== remaining.length || !isDateList(fresh) ||
        !isRetryMap(api) || !isRetryMap(folder) || !isRetryMap(drive) ||
        (fallback !== null && !isOperationLabel(fallback)))
        return undefined;
    const operationByDay = new Map([...api, ...folder, ...drive]);
    const freshDays = new Set(fresh);
    const groups = new Map();
    for (const day of [...remaining].sort((left, right) => left - right)) {
        if (raw && day === refresh)
            continue;
        const operation = freshDays.has(day) ? null : operationByDay.get(day) ?? fallback;
        const days = groups.get(operation);
        if (days)
            days.push(day);
        else
            groups.set(operation, [day]);
    }
    return JSON.stringify([...groups].map(([operation, days]) => [
        operation, days, refresh !== null && days.includes(refresh),
    ]));
}
function isCount(value) {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= maximumCount;
}
/** Compare the synthetic date projection of Android's acknowledgement and retry policy. */
function compareAndroidAutomationResidual(request) {
    if (request.length !== 12)
        return undefined;
    const [, raw, api, success, total, attempted, remaining, apiRetry, folderRetry, driveRetry, freshRetry, failures] = request;
    if (typeof raw !== 'boolean' || typeof api !== 'boolean' || !isCount(success) || !isCount(total) ||
        !isDateList(attempted) || !isDateList(remaining) || !isDateList(apiRetry) || !isDateList(folderRetry) ||
        !isDateList(driveRetry) || !isDateList(freshRetry) || !isDateList(failures))
        return undefined;
    const attemptedDays = new Set(attempted);
    if (raw)
        return JSON.stringify([...attemptedDays]);
    const failedDays = new Set(failures);
    // A Drive journal may survive successful publication until history is recorded.
    const unresolvedDriveDays = driveRetry.filter(day => success === 0 || failedDays.has(day));
    const explicit = [...new Set([...remaining, ...apiRetry, ...folderRetry, ...unresolvedDriveDays, ...freshRetry])]
        .filter(day => attemptedDays.has(day));
    if (explicit.length > 0 || success >= total)
        return JSON.stringify(explicit);
    if (success === 0 || api)
        return JSON.stringify([...attemptedDays]);
    const processedCount = success + failedDays.size;
    if (processedCount > maximumCount)
        return undefined;
    const processed = attempted.slice(0, processedCount);
    const successful = new Set(processed.filter(day => !failedDays.has(day)));
    return JSON.stringify([...attemptedDays].filter(day => !successful.has(day)));
}

return Object.freeze(exports);
})();
modules["operations/internal/automation-android-retry-checkpoint.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {

default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.compareAndroidRetryCheckpoint = compareAndroidRetryCheckpoint;
const maximumGroups = 32;
function isSafeInteger(value) {
    return typeof value === 'number' && Number.isSafeInteger(value);
}
function isOptionalInteger(value) {
    return value === null || isSafeInteger(value);
}
function isRank(value) {
    return isSafeInteger(value) && value >= 0 && value <= 2 * maximumGroups;
}
function isGroupList(value) {
    return Array.isArray(value) && value.length <= maximumGroups &&
        value.every(row => Array.isArray(row) && row.length === 3 &&
            isRank(row[0]) && isSafeInteger(row[1]) && isOptionalInteger(row[2]));
}
/** Select the exact retained and replacement rows for a native retry checkpoint. */
function compareAndroidRetryCheckpoint(request) {
    if (request.length !== 6)
        return undefined;
    const [, previousFrontier, completed, attempted, pending, replacements] = request;
    if (!isOptionalInteger(previousFrontier) || !isOptionalInteger(completed) ||
        (attempted !== null && !isRank(attempted)) || !isGroupList(pending) || !isGroupList(replacements)) {
        return undefined;
    }
    const selected = new Map();
    [...pending, ...replacements].forEach(([rank, fire, day], index) => {
        if (day !== null && (index >= pending.length || rank !== attempted) && !selected.has(rank)) {
            selected.set(rank, { index, fire, day });
        }
    });
    const ordered = [...selected].sort(([leftRank, left], [rightRank, right]) => left.fire - right.fire || left.day - right.day || leftRank - rightRank);
    const frontier = previousFrontier === null ? completed :
        completed === null ? previousFrontier : Math.max(previousFrontier, completed);
    return JSON.stringify([frontier, ordered.map(([, group]) => group.index)]);
}

return Object.freeze(exports);
})();
modules["operations/internal/automation-android-retry-disposition.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {

default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.compareAndroidRetryDisposition = compareAndroidRetryDisposition;
function isAttemptCount(value) {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 2147483647;
}
/** Compare the native WorkManager outcome after a scheduled export has failed. */
function compareAndroidRetryDisposition(request) {
    if (request.length !== 8)
        return undefined;
    const [, persisted, generationMatches, driveReauthorization, hasCompletedDay, raw, attempt, limit] = request;
    if (typeof persisted !== 'boolean' || typeof generationMatches !== 'boolean' ||
        typeof driveReauthorization !== 'boolean' || typeof hasCompletedDay !== 'boolean' ||
        typeof raw !== 'boolean' || !isAttemptCount(attempt) || !isAttemptCount(limit) || limit === 0)
        return undefined;
    if (!persisted)
        return JSON.stringify([generationMatches ? 'retry' : 'success']);
    if (driveReauthorization)
        return JSON.stringify(['failure']);
    if (!hasCompletedDay && raw)
        return JSON.stringify(['success']);
    return JSON.stringify([attempt < limit ? 'retry' : 'failure']);
}

return Object.freeze(exports);
})();
modules["operations/internal/automation-android-raw-ranges.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {

default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.compareAndroidScheduledRawRanges = compareAndroidScheduledRawRanges;
const maximumOwnerDates = 64;
function isEpochDay(value) {
    return typeof value === 'number' && Number.isInteger(value) && value >= -365243219162 && value <= 365241780471;
}
/** Compare the provider's contiguous range plan and the number of ranges reached. */
function compareAndroidScheduledRawRanges(request) {
    if (request.length !== 3)
        return undefined;
    const [, ownerDays, cancellationOutcomes] = request;
    if (!Array.isArray(ownerDays) || ownerDays.length > maximumOwnerDates || !ownerDays.every(isEpochDay) ||
        !Array.isArray(cancellationOutcomes) || cancellationOutcomes.length > maximumOwnerDates ||
        !cancellationOutcomes.every(value => typeof value === 'boolean'))
        return undefined;
    const ranges = [];
    for (const day of [...new Set(ownerDays)].sort((left, right) => left - right)) {
        const previous = ranges[ranges.length - 1];
        if (previous && day === previous[1] + 1)
            previous[1] = day;
        else
            ranges.push([day, day]);
    }
    if (cancellationOutcomes.length > ranges.length)
        return undefined;
    const cancelled = cancellationOutcomes.indexOf(true);
    return JSON.stringify([ranges, cancelled < 0 ? ranges.length : cancelled + 1]);
}

return Object.freeze(exports);
})();
modules["operations/internal/automation-android-raw-aggregate.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {

default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.compareAndroidRawAggregate = compareAndroidRawAggregate;
const maximumResults = 64;
const maximumFailures = 128;
function isInt(value) {
    return typeof value === 'number' && Number.isInteger(value) && value >= -2147483648 && value <= 2147483647;
}
function isFailure(value) {
    if (!Array.isArray(value) || value.length !== 2)
        return false;
    const [day, reason] = value;
    return Number.isInteger(day) && day >= -365243219162 && day <= 365241780471 && isInt(reason) && reason >= 0;
}
function isOutcome(value) {
    if (!Array.isArray(value) || value.length !== 6)
        return false;
    const [successes, total, artifacts, cancelled, status, failures] = value;
    return isInt(successes) && isInt(total) && isInt(artifacts) && typeof cancelled === 'boolean' &&
        (status === null || isInt(status)) && Array.isArray(failures) &&
        failures.length <= maximumFailures && failures.every(isFailure);
}
/** Combine raw outcomes without losing the selected provider total or ordered failure details. */
function compareAndroidRawAggregate(request) {
    if (request.length !== 3)
        return undefined;
    const [, selectedProviderCount, outcomes] = request;
    if ((selectedProviderCount !== null && !isInt(selectedProviderCount)) || !Array.isArray(outcomes) ||
        outcomes.length > maximumResults || !outcomes.every(isOutcome))
        return undefined;
    let successCount = 0;
    let totalCount = 0;
    let artifactCount = 0;
    let wasCancelled = false;
    let lastStatus = null;
    const orderedFailures = [];
    for (const [successes, total, artifacts, cancelled, status, failures] of outcomes) {
        // Kotlin's Int sums wrap at 32 bits.
        successCount = (successCount + successes) | 0;
        totalCount = (totalCount + total) | 0;
        artifactCount = (artifactCount + artifacts) | 0;
        wasCancelled ||= cancelled;
        lastStatus = status ?? lastStatus;
        if (orderedFailures.length + failures.length > maximumFailures)
            return undefined;
        orderedFailures.push(...failures);
    }
    return JSON.stringify([
        successCount, selectedProviderCount ?? totalCount, artifactCount, wasCancelled, lastStatus, orderedFailures,
    ]);
}

return Object.freeze(exports);
})();
modules["operations/internal/automation-android-raw-providers.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {

default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.compareAndroidRawProviderSelection = compareAndroidRawProviderSelection;
const maximumConnectedProviders = 64;
function isProviderRank(value) {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= maximumConnectedProviders + 1;
}
/** Select raw provider preferences by their native identity and ordering ranks. */
function compareAndroidRawProviderSelection(request) {
    if (request.length !== 4)
        return undefined;
    const [, requested, allConnected, connected] = request;
    if (!isProviderRank(requested) || !isProviderRank(allConnected) ||
        !Array.isArray(connected) || connected.length > maximumConnectedProviders || !connected.every(isProviderRank)) {
        return undefined;
    }
    if (requested !== allConnected)
        return JSON.stringify([requested]);
    return JSON.stringify([...new Set(connected)].filter(rank => rank !== allConnected).sort((left, right) => left - right));
}

return Object.freeze(exports);
})();
modules["operations/internal/automation-android-raw-preview.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {

default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.planAndroidRawPreviewRequest = planAndroidRawPreviewRequest;
exports.compareAndroidRawPreview = compareAndroidRawPreview;
const providerFailures = new Map([
    ['RAW_PROVIDER_UNREGISTERED', 'RAW_UNSUPPORTED_PROVIDER'],
    ['RAW_ACCESS_DENIED', 'ACCESS_DENIED'],
    ['RAW_PREVIEW_FAILED', 'HEALTH_CONNECT_ERROR'],
]);
const artifactOutcomes = new Set(['complete', 'RAW_PARTIAL', 'RAW_FAILED_MANIFEST', 'RAW_NO_FINAL_STATUS']);
const latestEpochDay = 365241780471;
function isEpochDay(value) {
    return typeof value === 'number' && Number.isInteger(value) && value >= -365243219162 && value <= latestEpochDay;
}
function isProviderOutcome(value) {
    return typeof value === 'string' && (artifactOutcomes.has(value) || providerFailures.has(value));
}
function previewAdmission(start, end, selectionRequired) {
    const requested = Math.max(0, Math.min(end - start + 1, 2147483647));
    const decision = end < start ? 'invalid-date-range' : selectionRequired ? 'selection-required' : 'ready';
    return { requested, decision };
}
/** Plan the query dates before a synthetic preview can open a provider. */
function planAndroidRawPreviewRequest(request) {
    if (request.length !== 4)
        return undefined;
    const [, start, end, selectionRequired] = request;
    if (!isEpochDay(start) || !isEpochDay(end) || typeof selectionRequired !== 'boolean')
        return undefined;
    const { requested, decision } = previewAdmission(start, end, selectionRequired);
    if (decision !== 'ready')
        return JSON.stringify([decision, requested, null]);
    if (end === latestEpochDay)
        return undefined;
    return JSON.stringify([decision, requested, [start, end + 1]]);
}
/** Reduce the native raw preview outcomes without reading artifact content. */
function compareAndroidRawPreview(request) {
    if (request.length !== 5)
        return undefined;
    const [, start, end, selectionRequired, outcomes] = request;
    if (!isEpochDay(start) || !isEpochDay(end) || typeof selectionRequired !== 'boolean' ||
        (outcomes !== null && (!Array.isArray(outcomes) || outcomes.length === 0 || outcomes.length > 64 ||
            !outcomes.every(isProviderOutcome))))
        return undefined;
    const { requested, decision } = previewAdmission(start, end, selectionRequired);
    const refused = (reason, issue) => JSON.stringify([requested, 0, reason, [issue], 0, [1, start, start]]);
    if (decision === 'invalid-date-range')
        return refused('UNKNOWN', 'RAW_INVALID_DATE_RANGE');
    if (decision === 'selection-required')
        return refused('NO_HEALTH_DATA', 'RAW_SELECTION_REQUIRED');
    if (outcomes === null)
        return refused('RAW_UNSUPPORTED_PROVIDER', 'RAW_PROVIDER_UNAVAILABLE');
    let files = 0;
    let failure = null;
    const issues = [];
    for (const outcome of outcomes) {
        if (artifactOutcomes.has(outcome))
            files++;
        else
            failure ??= providerFailures.get(outcome) ?? null;
        if (outcome !== 'complete')
            issues.push(outcome);
    }
    return JSON.stringify([requested, files === 0 ? 0 : requested, files === 0 ? failure : null,
        issues, files, [requested, start, end]]);
}

return Object.freeze(exports);
})();
modules["encoding/base64-url.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {

default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.encodeBase64UrlNoPad = encodeBase64UrlNoPad;
// Portable URL_SAFE_NO_PAD byte encoding shared by stored-data chunk operations.
function encodeBase64UrlNoPad(bytes) {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    let result = '';
    for (let at = 0; at < bytes.length; at += 3) {
        const a = bytes[at], b = bytes[at + 1], c = bytes[at + 2];
        result += alphabet[a >> 2] + alphabet[((a & 3) << 4) | ((b ?? 0) >> 4)];
        if (b !== undefined)
            result += alphabet[((b & 15) << 2) | ((c ?? 0) >> 6)];
        if (c !== undefined)
            result += alphabet[c & 63];
    }
    return result;
}

return Object.freeze(exports);
})();
modules["encoding/base64-url-decode.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {

default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.decodeBase64UrlNoPad = decodeBase64UrlNoPad;
/** Locked base64 URL_SAFE_NO_PAD rules, including canonical unused trailing bits. */
function decodeBase64UrlNoPad(text) {
    if (typeof text !== 'string' || text.length % 4 === 1)
        return undefined;
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const bytes = new Uint8Array(Math.floor(text.length * 6 / 8));
    let bits = 0, count = 0, at = 0;
    for (let i = 0; i < text.length; i++) {
        const digit = alphabet.indexOf(text[i]);
        if (digit < 0)
            return undefined;
        bits = (bits << 6) | digit;
        count += 6;
        if (count >= 8) {
            count -= 8;
            bytes[at++] = (bits >> count) & 255;
        }
        bits &= (1 << count) - 1;
    }
    return bits === 0 ? bytes : undefined;
}

return Object.freeze(exports);
})();
modules["encoding/base64-standard-decode.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {
case "./base64-url-decode.js": return modules["encoding/base64-url-decode.js"];
default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.decodeBase64 = decodeBase64;
const base64_url_decode_js_1 = require("./base64-url-decode.js");
/** Decode standard padded Base64 within a caller-provided byte bound. */
function decodeBase64(text, maximumBytes) {
    if (typeof text !== 'string' || text.length > Math.ceil(maximumBytes / 3) * 4 ||
        text.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text))
        return undefined;
    const compact = text.replace(/=+$/, '').replaceAll('+', '-').replaceAll('/', '_');
    if (text.length !== Math.ceil(compact.length / 4) * 4)
        return undefined;
    const bytes = (0, base64_url_decode_js_1.decodeBase64UrlNoPad)(compact);
    return bytes && bytes.length <= maximumBytes ? bytes : undefined;
}

return Object.freeze(exports);
})();
modules["encoding/utf8.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {

default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.scalarAt = scalarAt;
exports.utf8Scalar = utf8Scalar;
exports.scalarBytes = scalarBytes;
exports.encodeUtf8 = encodeUtf8;
exports.decodeUtf8 = decodeUtf8;
exports.compareStrings = compareStrings;
/** Strict Unicode scalar operations; no ambient decoder/locale/normalization authority. */
function scalarAt(value, index) {
    const first = value.charCodeAt(index);
    if (first >= 0xd800 && first <= 0xdbff) {
        const second = value.charCodeAt(index + 1);
        return second >= 0xdc00 && second <= 0xdfff
            ? { scalar: 0x10000 + (first - 0xd800) * 0x400 + second - 0xdc00, next: index + 2 } : undefined;
    }
    return first >= 0xdc00 && first <= 0xdfff || !Number.isFinite(first) ? undefined : { scalar: first, next: index + 1 };
}
function utf8Scalar(bytes, index) {
    const first = bytes[index];
    if (first === undefined)
        return undefined;
    if (first < 0x80)
        return { scalar: first, next: index + 1 };
    const count = first >= 0xc2 && first <= 0xdf ? 2 : first >= 0xe0 && first <= 0xef ? 3 : first >= 0xf0 && first <= 0xf4 ? 4 : 0;
    if (count === 0 || index + count > bytes.length)
        return undefined;
    let scalar = first & (count === 2 ? 31 : count === 3 ? 15 : 7);
    for (let at = 1; at < count; at++) {
        const byte = bytes[index + at];
        if ((byte & 0xc0) !== 0x80)
            return undefined;
        scalar = scalar * 64 + (byte & 63);
    }
    if (scalar < (count === 2 ? 0x80 : count === 3 ? 0x800 : 0x10000)
        || scalar > 0x10ffff || scalar >= 0xd800 && scalar <= 0xdfff)
        return undefined;
    return { scalar, next: index + count };
}
function scalarBytes(scalar) {
    if (scalar < 0x80)
        return [scalar];
    if (scalar < 0x800)
        return [0xc0 | scalar >> 6, 0x80 | scalar & 63];
    if (scalar < 0x10000)
        return [0xe0 | scalar >> 12, 0x80 | scalar >> 6 & 63, 0x80 | scalar & 63];
    return [0xf0 | scalar >> 18, 0x80 | scalar >> 12 & 63, 0x80 | scalar >> 6 & 63, 0x80 | scalar & 63];
}
function encodeUtf8(value) {
    let length = 0;
    for (let at = 0; at < value.length;) {
        const next = scalarAt(value, at);
        if (!next)
            return undefined;
        length += next.scalar < 0x80 ? 1 : next.scalar < 0x800 ? 2 : next.scalar < 0x10000 ? 3 : 4;
        at = next.next;
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (let at = 0; at < value.length;) {
        const next = scalarAt(value, at);
        for (const byte of scalarBytes(next.scalar))
            bytes[offset++] = byte;
        at = next.next;
    }
    return bytes;
}
function decodeUtf8(bytes) {
    let value = '';
    for (let at = 0; at < bytes.length;) {
        const next = utf8Scalar(bytes, at);
        if (!next)
            return undefined;
        value += String.fromCodePoint(next.scalar);
        at = next.next;
    }
    return value;
}
function compareStrings(left, right) {
    let a = 0;
    let b = 0;
    let result = 0;
    // Validate both complete inputs even when an earlier scalar already decides ordering.
    while (a < left.length || b < right.length) {
        const x = a < left.length ? scalarAt(left, a) : undefined;
        const y = b < right.length ? scalarAt(right, b) : undefined;
        if (a < left.length && !x || b < right.length && !y)
            throw Error('invalid_unicode_scalar');
        if (result === 0)
            result = !x ? -1 : !y ? 1 : x.scalar < y.scalar ? -1 : x.scalar > y.scalar ? 1 : 0;
        if (x)
            a = x.next;
        if (y)
            b = y.next;
    }
    return result;
}

return Object.freeze(exports);
})();
modules["operations/internal/automation-android-raw-preview-bytes.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {
case "../../encoding/base64-url.js": return modules["encoding/base64-url.js"];
case "../../encoding/base64-standard-decode.js": return modules["encoding/base64-standard-decode.js"];
case "../../encoding/utf8.js": return modules["encoding/utf8.js"];
default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.compareAndroidRawPreviewWindow = compareAndroidRawPreviewWindow;
exports.planAndroidRawPreviewWindows = planAndroidRawPreviewWindows;
exports.compareAndroidRawPreviewBytes = compareAndroidRawPreviewBytes;
const base64_url_js_1 = require("../../encoding/base64-url.js");
const base64_standard_decode_js_1 = require("../../encoding/base64-standard-decode.js");
const utf8_js_1 = require("../../encoding/utf8.js");
const maximumFrameBytes = 4096;
const maximumNativeInt = 2147483647;
const maximumPreviewBytes = 60 * 1024;
function isNonnegativeInteger(value) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
function isByteList(value) {
    return Array.isArray(value) && value.length <= maximumFrameBytes &&
        value.every(byte => isNonnegativeInteger(byte) && byte <= 255);
}
function decodeWindow(bytes) {
    let text = '';
    let retainedBytes = 0;
    for (let offset = 0; offset < bytes.length;) {
        const decoded = (0, utf8_js_1.utf8Scalar)(bytes, offset);
        if (!decoded) {
            // Invalid scalar prefixes and isolated continuation bytes contribute no text.
            offset++;
            continue;
        }
        text += String.fromCodePoint(decoded.scalar);
        retainedBytes += decoded.next - offset;
        offset = decoded.next;
    }
    return { text, retainedBytes };
}
function readPreviewWindows(request, chunk) {
    if (request.length !== 7)
        return undefined;
    const [, total, maximum, headLimit, tailLimit, headSize, tailSize] = request;
    if (!isNonnegativeInteger(total) || !isNonnegativeInteger(maximum) || maximum === 0 || maximum > maximumPreviewBytes ||
        !isNonnegativeInteger(headLimit) || !isNonnegativeInteger(tailLimit) || headLimit + tailLimit > maximum ||
        !isNonnegativeInteger(headSize) || (tailSize !== null && !isNonnegativeInteger(tailSize)))
        return undefined;
    if (total <= maximum ? tailSize !== null || headSize !== total : headSize !== headLimit || tailSize !== tailLimit)
        return undefined;
    const bytes = (0, base64_standard_decode_js_1.decodeBase64)(chunk, maximumPreviewBytes);
    if (!bytes || bytes.length !== headSize + (tailSize ?? 0))
        return undefined;
    return { total, head: bytes.subarray(0, headSize), tail: tailSize === null ? null : bytes.subarray(headSize) };
}
/** Full Android windows travel in the native byte channel. The reply stays bounded even for controls. */
function compareAndroidRawPreviewWindow(request, chunk) {
    const windows = readPreviewWindows(request, chunk);
    if (!windows)
        return undefined;
    const head = decodeWindow(windows.head);
    const tail = decodeWindow(windows.tail ?? new Uint8Array());
    const omitted = windows.tail === null ? 0
        : Math.min(maximumNativeInt, windows.total - head.retainedBytes - tail.retainedBytes);
    const encodedHead = (0, utf8_js_1.encodeUtf8)(head.text);
    const encodedTail = (0, utf8_js_1.encodeUtf8)(tail.text);
    if (!encodedHead || !encodedTail)
        return undefined;
    return JSON.stringify([(0, base64_url_js_1.encodeBase64UrlNoPad)(encodedHead), (0, base64_url_js_1.encodeBase64UrlNoPad)(encodedTail), omitted]);
}
function isContinuation(byte) {
    return (byte & 0xc0) === 0x80;
}
function incompleteScalar(bytes, start) {
    const first = bytes[start];
    const length = first >= 0xc2 && first <= 0xdf ? 2
        : first >= 0xe0 && first <= 0xef ? 3 : first >= 0xf0 && first <= 0xf4 ? 4 : 0;
    if (bytes.length - start >= length)
        return false;
    const second = bytes[start + 1];
    if (second !== undefined && ((first === 0xe0 && second < 0xa0) || (first === 0xed && second > 0x9f) ||
        (first === 0xf0 && second < 0x90) || (first === 0xf4 && second > 0x8f)))
        return false;
    for (let at = start + 1; at < bytes.length; at++) {
        if (!isContinuation(bytes[at]))
            return false;
    }
    return true;
}
function retainedEnd(bytes, start, allowIncompleteEnd) {
    let at = start;
    while (at < bytes.length) {
        const scalar = (0, utf8_js_1.utf8Scalar)(bytes, at);
        if (!scalar)
            return allowIncompleteEnd && incompleteScalar(bytes, at) ? at : undefined;
        at = scalar.next;
    }
    return at;
}
/** Select contiguous windows into a canonical native artifact. Kotlin retains the actual bytes. */
function planAndroidRawPreviewWindows(request, chunk) {
    const windows = readPreviewWindows(request, chunk);
    if (!windows)
        return undefined;
    const { head, tail, total } = windows;
    const end = retainedEnd(head, 0, tail !== null);
    if (end === undefined)
        return undefined;
    if (tail === null)
        return JSON.stringify([end, 0, 0]);
    let start = 0;
    while (start < tail.length && isContinuation(tail[start]))
        start++;
    if (start > 3 || retainedEnd(tail, start, false) === undefined)
        return undefined;
    return JSON.stringify([end, start, Math.min(maximumNativeInt, total - end - (tail.length - start))]);
}
/** Decode the two raw preview windows separately and preserve native omitted-byte accounting. */
function compareAndroidRawPreviewBytes(request) {
    if (request.length !== 7)
        return undefined;
    const [, total, maximum, headLimit, tailLimit, head, tail] = request;
    if (!isNonnegativeInteger(total) || !isNonnegativeInteger(maximum) || maximum === 0 || maximum > maximumNativeInt ||
        !isNonnegativeInteger(headLimit) || !isNonnegativeInteger(tailLimit) || headLimit + tailLimit > maximum ||
        !isByteList(head) || (tail !== null && !isByteList(tail)) ||
        head.length + (tail?.length ?? 0) > maximumFrameBytes)
        return undefined;
    if (total <= maximum) {
        if (tail !== null || head.length !== total)
            return undefined;
        return JSON.stringify([decodeWindow(Uint8Array.from(head)).text, '', 0]);
    }
    if (tail === null || head.length !== headLimit || tail.length !== tailLimit)
        return undefined;
    const first = decodeWindow(Uint8Array.from(head));
    const last = decodeWindow(Uint8Array.from(tail));
    const omitted = Math.min(maximumNativeInt, total - first.retainedBytes - last.retainedBytes);
    return JSON.stringify([first.text, last.text, omitted]);
}

return Object.freeze(exports);
})();
modules["operations/internal/automation-android-raw-manifest.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {
case "../../encoding/base64-standard-decode.js": return modules["encoding/base64-standard-decode.js"];
case "../../encoding/utf8.js": return modules["encoding/utf8.js"];
default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.selectAndroidRawTypeScope = selectAndroidRawTypeScope;
exports.compareAndroidRawManifest = compareAndroidRawManifest;
exports.compareAndroidRawReportNormalization = compareAndroidRawReportNormalization;
exports.compareAndroidRawReportIssues = compareAndroidRawReportIssues;
exports.compareAndroidRawReportChunk = compareAndroidRawReportChunk;
const base64_standard_decode_js_1 = require("../../encoding/base64-standard-decode.js");
const utf8_js_1 = require("../../encoding/utf8.js");
const providerStatuses = new Set(['FAILED', 'PARTIAL', 'COMPLETE']);
const reportPrecedence = new Map([
    'EXPORTED', 'HISTORY_PERMISSION_MISSING', 'READ_ERROR', 'PERMISSION_NOT_GRANTED',
    'FEATURE_UNAVAILABLE', 'UNSUPPORTED_BY_PROVIDER', 'NOT_SELECTED',
].map((status, rank) => [status, rank]));
function isRank(value) {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < 256;
}
function isMetricList(value) {
    return Array.isArray(value) && value.length <= 256 && value.every(isRank);
}
function isDefinition(value) {
    return Array.isArray(value) && value.length === 2 && isRank(value[0]) && isMetricList(value[1]);
}
function isReport(value) {
    return Array.isArray(value) && value.length === 2 && isRank(value[0]) &&
        typeof value[1] === 'string' && reportPrecedence.has(value[1]);
}
function rawTypeSelection(selectedScope, selected) {
    const selection = new Set(selected);
    return (metrics) => !selectedScope || metrics.some(metric => selection.has(metric));
}
/** Select the declared type ranks to capture without moving provider names or metric IDs. */
function selectAndroidRawTypeScope(request) {
    if (request.length !== 4)
        return undefined;
    const [, selectedScope, selected, definitions] = request;
    if (typeof selectedScope !== 'boolean' || !isMetricList(selected) ||
        !Array.isArray(definitions) || definitions.length === 0 || definitions.length > 128 ||
        !definitions.every(isDefinition) || definitions.reduce((count, [, metrics]) => count + metrics.length, 0) > 1024 ||
        new Set(definitions.map(([type]) => type)).size !== definitions.length)
        return undefined;
    const includes = rawTypeSelection(selectedScope, selected);
    return JSON.stringify([definitions.filter(([, metrics]) => includes(metrics)).map(([type]) => type)]);
}
/** Reduce stabilized provider reports to the native raw manifest terminal status. */
function readFrame(request, reportLimit) {
    if (request.length !== 6)
        return undefined;
    const [, providerStatus, selectedScope, selected, definitions, reports] = request;
    if (typeof providerStatus !== 'string' || !providerStatuses.has(providerStatus) ||
        typeof selectedScope !== 'boolean' || !isMetricList(selected) ||
        !Array.isArray(definitions) || definitions.length === 0 || definitions.length > 128 || !definitions.every(isDefinition) ||
        !Array.isArray(reports) || reports.length > reportLimit || !reports.every(isReport) ||
        definitions.reduce((count, [, metrics]) => count + metrics.length, 0) > 1024)
        return undefined;
    const byType = new Map(definitions);
    if (byType.size !== definitions.length)
        return undefined;
    return { providerStatus, selectedScope, selected, definitions, byType, reports };
}
function finalStatus(providerStatus, selectedScope, selected, byType, reports) {
    if (providerStatus === 'FAILED' || providerStatus === 'PARTIAL')
        return providerStatus;
    const includes = rawTypeSelection(selectedScope, selected);
    const knownMetrics = new Set([...byType.values()].flat());
    const unknownSelection = selectedScope && selected.some(metric => !knownMetrics.has(metric));
    const incomplete = reports.some(([type, status]) => {
        if (!selectedScope)
            return status === 'READ_ERROR' || status === 'HISTORY_PERMISSION_MISSING';
        const metrics = byType.get(type);
        return status !== 'EXPORTED' && metrics !== undefined && includes(metrics);
    });
    return unknownSelection || incomplete ? 'PARTIAL' : 'COMPLETE';
}
function compareAndroidRawManifest(request) {
    const frame = readFrame(request, 128);
    if (!frame)
        return undefined;
    const { providerStatus, selectedScope, selected, byType, reports } = frame;
    return JSON.stringify([finalStatus(providerStatus, selectedScope, selected, byType, reports)]);
}
function normalizeReports(frame, providerIssueTypes) {
    const { providerStatus, selectedScope, selected, definitions, byType, reports } = frame;
    let incomplete = false;
    const issues = [];
    const hasIssue = new Set(providerIssueTypes);
    const retained = new Map();
    const winners = new Map();
    for (const [index, [type, status]] of reports.entries()) {
        const prior = retained.get(type);
        if (prior !== undefined) {
            incomplete = true;
            issues.push(['duplicate_type_report', null]);
        }
        if (prior === undefined || reportPrecedence.get(status) > reportPrecedence.get(prior)) {
            retained.set(type, status);
            winners.set(type, index);
        }
    }
    const includes = rawTypeSelection(selectedScope, selected);
    for (const [type, metrics] of definitions) {
        const inScope = includes(metrics);
        const supplied = retained.get(type);
        if (inScope && (supplied === undefined || supplied === 'NOT_SELECTED')) {
            issues.push([supplied === undefined ? 'type_report_missing' : 'invalid_type_status', type]);
            hasIssue.add(type);
            retained.set(type, 'READ_ERROR');
        }
        else if (supplied === undefined) {
            retained.set(type, 'NOT_SELECTED');
        }
    }
    for (const type of retained.keys()) {
        if (!byType.has(type)) {
            incomplete = true;
            retained.delete(type);
            issues.push(['unknown_type_report', null]);
        }
    }
    for (const [type, status] of retained) {
        if (status !== 'EXPORTED' && status !== 'NOT_SELECTED' && !hasIssue.has(type)) {
            issues.push(['type_status_issue_missing', type]);
        }
    }
    if (providerStatus === 'PARTIAL')
        issues.push(['provider_partial_status', null]);
    const normalized = definitions.map(([type]) => [type, retained.get(type)]);
    const effective = incomplete && providerStatus !== 'FAILED' ? 'PARTIAL' : providerStatus;
    return [effective, normalized, finalStatus(effective, selectedScope, selected, byType, normalized),
        issues, definitions.map(([type]) => winners.get(type) ?? null)];
}
/** Normalize bounded provider reports before resolving the final manifest status. */
function compareAndroidRawReportNormalization(request) {
    const frame = readFrame(request, 256);
    if (!frame)
        return undefined;
    const [effective, normalized, final] = normalizeReports(frame, []);
    return JSON.stringify([effective, normalized, final]);
}
/** Compare recovery issues as ordered codes and optional type ranks. */
function readReportIssues(request) {
    if (request.length !== 7 || !isMetricList(request[6]))
        return undefined;
    const frame = readFrame(request.slice(0, 6), 256);
    if (!frame || !request[6].every(type => frame.byType.has(type)))
        return undefined;
    return normalizeReports(frame, request[6]);
}
function compareAndroidRawReportIssues(request) {
    const result = readReportIssues(request);
    return result && JSON.stringify(result.slice(0, 4));
}
/** A bounded JSON projection of ranks, booleans and fixed status names in the byte channel. */
function compareAndroidRawReportChunk(control, chunk) {
    if (control.length !== 1)
        return undefined;
    const bytes = (0, base64_standard_decode_js_1.decodeBase64)(chunk, 16 * 1024);
    if (!bytes)
        return undefined;
    const json = (0, utf8_js_1.decodeUtf8)(bytes);
    if (json === undefined)
        return undefined;
    let frame;
    try {
        frame = JSON.parse(json);
    }
    catch {
        return undefined;
    }
    if (!Array.isArray(frame))
        return undefined;
    if (frame[0] === 'android-raw-type-scope-v1')
        return selectAndroidRawTypeScope(frame);
    if (frame[0] === 'android-raw-report-selection-v1') {
        const result = readReportIssues(frame);
        return result && JSON.stringify(result);
    }
    if (frame[0] === 'android-raw-report-issues')
        return compareAndroidRawReportIssues(frame);
    if (frame[0] === 'android-raw-manifest-status')
        return compareAndroidRawManifest(frame);
    return undefined;
}

return Object.freeze(exports);
})();
modules["operations/internal/automation-android-raw-termination.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {

default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.compareAndroidRawProviderTermination = compareAndroidRawProviderTermination;
const terminalStatuses = new Set(['COMPLETE', 'PARTIAL', 'FAILED']);
const otherEvents = new Set(['PENDING', 'RUNNING', 'CANCELLED', 'item']);
const streamEnds = new Set(['closed', 'cancelled', 'failed']);
/** Resolve whether a provider stream may proceed to native raw finalization. */
function compareAndroidRawProviderTermination(request) {
    if (request.length !== 3)
        return undefined;
    const [, events, end] = request;
    if (!Array.isArray(events) || events.length > 256 ||
        !events.every(event => typeof event === 'string' && (terminalStatuses.has(event) || otherEvents.has(event))) ||
        typeof end !== 'string' || !streamEnds.has(end))
        return undefined;
    let terminal = null;
    for (const event of events) {
        if (terminal !== null)
            return JSON.stringify(['output-after-terminal', null]);
        if (event === 'CANCELLED')
            return JSON.stringify(['cancelled', null]);
        if (terminalStatuses.has(event))
            terminal = event;
    }
    if (end === 'cancelled')
        return JSON.stringify(['cancelled', null]);
    if (end === 'failed')
        terminal = 'FAILED';
    return JSON.stringify([terminal === null ? 'missing-terminal' : 'terminal', terminal]);
}

return Object.freeze(exports);
})();
modules["encoding/numbers.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {
case "./utf8.js": return modules["encoding/utf8.js"];
default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.exactScalars = void 0;
exports.serdeNumberSteps = serdeNumberSteps;
const utf8_js_1 = require("./utf8.js");
const U64_MAX = 18446744073709551615n;
const I64_MIN = -9223372036854775808n;
const I64_MAX = 9223372036854775807n;
const powers = Array.from({ length: 309 }, (_, exponent) => Number('1e' + exponent));
const digit = (code) => code >= 48 && code <= 57;
function parseInteger(decimal, signed, bits = 64) {
    if (decimal.length > (bits === 64 ? 20 : 40) || !/^(?:0|[1-9][0-9]*|-[1-9][0-9]*)$/.test(decimal))
        return undefined;
    const value = BigInt(decimal);
    const minimum = bits === 64 ? I64_MIN : -(1n << 127n);
    const maximum = bits === 64 ? I64_MAX : (1n << 127n) - 1n;
    const unsignedMaximum = bits === 64 ? U64_MAX : (1n << 128n) - 1n;
    return signed ? value >= minimum && value <= maximum ? value : undefined
        : value >= 0n && value <= unsignedMaximum ? value : undefined;
}
function binary64Bits(value) {
    if (!Number.isFinite(value))
        return undefined;
    const view = new DataView(new ArrayBuffer(8));
    view.setFloat64(0, value, false);
    return view.getUint32(0, false).toString(16).padStart(8, '0') + view.getUint32(4, false).toString(16).padStart(8, '0');
}
function binary64FromBits(bits) {
    if (!/^[0-9a-f]{16}$/.test(bits))
        return undefined;
    const view = new DataView(new ArrayBuffer(8));
    view.setUint32(0, parseInt(bits.slice(0, 8), 16), false);
    view.setUint32(4, parseInt(bits.slice(8), 16), false);
    const value = view.getFloat64(0, false);
    return Number.isFinite(value) ? value : undefined;
}
function fromParts(positive, significand, exponent) {
    let value = Number(significand);
    while (true) {
        const power = powers[Math.abs(exponent)];
        if (power !== undefined) {
            value = exponent >= 0 ? value * power : value / power;
            break;
        }
        if (value === 0)
            break;
        if (exponent >= 0)
            return undefined;
        value /= 1e308;
        exponent += 308;
    }
    const bits = binary64Bits(positive ? value : -value);
    return bits === undefined ? undefined : { representation: 'binary64', bits };
}
/** Internal cooperative engine: each pause bounds number-token scanning to 65,536 code units. */
function* serdeNumberSteps(text) {
    let at = 0;
    let work = 0;
    const positive = text.charCodeAt(0) !== 45;
    if (!positive)
        at++;
    let significand = 0n;
    let exponent = 0;
    let overflow = false;
    const first = text.charCodeAt(at);
    if (!digit(first))
        return undefined;
    if (first === 48 && digit(text.charCodeAt(at + 1)))
        return undefined;
    while (digit(text.charCodeAt(at))) {
        const next = BigInt(text.charCodeAt(at) - 48);
        if (!overflow && significand <= (U64_MAX - next) / 10n)
            significand = significand * 10n + next;
        else {
            overflow = true;
            exponent++;
        }
        at++;
        if (++work === 65520) {
            work = 0;
            yield;
        }
    }
    let floating = overflow;
    if (text.charCodeAt(at) === 46) {
        floating = true;
        at++;
        const begin = at;
        // Integer overflow retains its exponent, and decimal overflow discards all subsequent
        // fraction digits without changing the exponent, matching Serde's two separate paths.
        let decimalOverflow = false;
        while (digit(text.charCodeAt(at))) {
            const next = BigInt(text.charCodeAt(at) - 48);
            if (!decimalOverflow && significand <= (U64_MAX - next) / 10n) {
                significand = significand * 10n + next;
                exponent--;
            }
            else
                decimalOverflow = true;
            at++;
            if (++work === 65520) {
                work = 0;
                yield;
            }
        }
        if (at === begin)
            return undefined;
    }
    let exponentOverflow = false;
    let exponentPositive = true;
    if (text.charCodeAt(at) === 101 || text.charCodeAt(at) === 69) {
        floating = true;
        at++;
        if (text.charCodeAt(at) === 43 || text.charCodeAt(at) === 45)
            exponentPositive = text.charCodeAt(at++) !== 45;
        const begin = at;
        let magnitude = 0;
        while (digit(text.charCodeAt(at))) {
            const next = text.charCodeAt(at) - 48;
            if (magnitude > Math.floor((2147483647 - next) / 10))
                exponentOverflow = true;
            else if (!exponentOverflow)
                magnitude = magnitude * 10 + next;
            at++;
            if (++work === 65520) {
                work = 0;
                yield;
            }
        }
        if (at === begin)
            return undefined;
        exponent = Math.max(-2147483648, Math.min(2147483647, exponent + (exponentPositive ? magnitude : -magnitude)));
    }
    if (at !== text.length)
        return undefined;
    if (exponentOverflow)
        return significand !== 0n && exponentPositive ? undefined : fromParts(positive, 0n, 0);
    if (!floating) {
        if (positive)
            return { representation: 'unsigned_integer', decimal: significand.toString() };
        if (significand !== 0n && -significand >= I64_MIN)
            return { representation: 'signed_integer', decimal: (-significand).toString() };
    }
    return fromParts(positive, significand, exponent);
}
function parseSerdeNumber(text) {
    const steps = serdeNumberSteps(text);
    let result = steps.next();
    while (!result.done)
        result = steps.next();
    return result.value;
}
function formatSerdeNumber(value) {
    if (value.representation === 'signed_integer')
        return parseInteger(value.decimal, true)?.toString();
    if (value.representation === 'unsigned_integer')
        return parseInteger(value.decimal, false)?.toString();
    const number = binary64FromBits(value.bits);
    if (number === undefined)
        return undefined;
    if (number === 0)
        return Object.is(number, -0) ? '-0.0' : '0.0';
    // ECMAScript provides shortest correctly rounded decimal digits. Select the locked zmij1.0.23
    // f64 notation window (-5..15), explicit positive exponent and float-integer suffix separately.
    // This is independently differential-tested against the locked Rust serializer, not JSON.stringify.
    const negative = number < 0;
    const shortest = Math.abs(number).toString();
    const [mantissa = '', rawExponent] = shortest.split('e');
    const point = mantissa.indexOf('.');
    const wholeDigits = point < 0 ? mantissa.length : point;
    let digits = mantissa.replace('.', '');
    let exponent = (rawExponent === undefined ? 0 : Number(rawExponent)) + wholeDigits - 1;
    while (digits.startsWith('0')) {
        digits = digits.slice(1);
        exponent--;
    }
    while (digits.endsWith('0'))
        digits = digits.slice(0, -1);
    let output;
    if (exponent >= -5 && exponent <= 15) {
        const place = exponent + 1;
        output = place <= 0 ? '0.' + '0'.repeat(-place) + digits
            : place >= digits.length ? digits + '0'.repeat(place - digits.length) + '.0'
                : digits.slice(0, place) + '.' + digits.slice(place);
    }
    else
        output = digits[0] + (digits.length > 1 ? '.' + digits.slice(1) : '') + 'e' + (exponent >= 0 ? '+' : '') + exponent;
    return (negative ? '-' : '') + output;
}
exports.exactScalars = {
    encodeUtf8: utf8_js_1.encodeUtf8,
    decodeUtf8: utf8_js_1.decodeUtf8,
    compareStrings: utf8_js_1.compareStrings,
    parseI64: decimal => parseInteger(decimal, true), parseU64: decimal => parseInteger(decimal, false),
    parseI128: decimal => parseInteger(decimal, true, 128), parseU128: decimal => parseInteger(decimal, false, 128),
    binary64Bits, binary64FromBits, parseSerdeNumber, formatSerdeNumber,
};

return Object.freeze(exports);
})();
modules["operations/internal/automation-android-raw-range-admission.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {
case "../../encoding/numbers.js": return modules["encoding/numbers.js"];
default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.compareAndroidRawRangeAdmission = compareAndroidRawRangeAdmission;
const numbers_js_1 = require("../../encoding/numbers.js");
function readInstant(value) {
    if (!Array.isArray(value) || value.length !== 2)
        return undefined;
    const [seconds, nanos] = value;
    if (typeof seconds !== 'string' || typeof nanos !== 'number' ||
        !Number.isInteger(nanos) || nanos < 0 || nanos > 999999999)
        return undefined;
    const exactSeconds = numbers_js_1.exactScalars.parseI64(seconds);
    return exactSeconds === undefined ? undefined : [exactSeconds, nanos];
}
function before(left, right) {
    return left[0] < right[0] || (left[0] === right[0] && left[1] < right[1]);
}
/** Compare native raw point and interval admissions at exact half-open boundaries. */
function compareAndroidRawRangeAdmission(request) {
    if (request.length !== 6)
        return undefined;
    const [, behavior, requestStart, requestEnd, recordStart, recordEnd] = request;
    const lower = readInstant(requestStart);
    const upper = readInstant(requestEnd);
    const start = recordStart === null ? null : readInstant(recordStart);
    const end = recordEnd === null ? null : readInstant(recordEnd);
    if (!lower || !upper || !before(lower, upper) || start === undefined || end === undefined)
        return undefined;
    if (behavior === 'UNBOUNDED_NON_TEMPORAL')
        return JSON.stringify([true]);
    if (behavior === 'INSTANT' && start !== null && end === null) {
        return JSON.stringify([!before(start, lower) && before(start, upper)]);
    }
    if (behavior === 'OVERLAP' && start !== null && end !== null) {
        return JSON.stringify([before(start, upper) && before(lower, end)]);
    }
    return undefined;
}

return Object.freeze(exports);
})();
modules["operations/internal/automation-android-raw-accounting.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {
case "../../encoding/base64-standard-decode.js": return modules["encoding/base64-standard-decode.js"];
default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.compareAndroidRawManifestAccounting = compareAndroidRawManifestAccounting;
exports.compareAndroidRawManifestAccountingRanks = compareAndroidRawManifestAccountingRanks;
const base64_standard_decode_js_1 = require("../../encoding/base64-standard-decode.js");
const maximumRows = 128;
const absentRank = 0xffff;
const headerBytes = 5;
const maximumRankFrameBytes = headerBytes + maximumRows * (1 + 3 + 1) * 2;
function isRank(value) {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 640;
}
function isOptionalRank(value) {
    return value === null || isRank(value);
}
function isRecord(value) {
    return Array.isArray(value) && value.length === 3 && isRank(value[0]) &&
        isOptionalRank(value[1]) && isOptionalRank(value[2]);
}
function increment(counts, key) {
    counts.set(key, (counts.get(key) ?? 0) + 1);
}
/** Compare raw manifest counts from the bounded, already-emitted records and issues. */
function compareAndroidRawManifestAccounting(request) {
    if (request.length !== 5)
        return undefined;
    const [, medical, declared, records, issues] = request;
    if (!isRank(medical) || !Array.isArray(declared) || declared.length > maximumRows || !declared.every(isRank) ||
        new Set(declared).size !== declared.length || !Array.isArray(records) || records.length > maximumRows ||
        !records.every(isRecord) || !Array.isArray(issues) || issues.length > maximumRows || !issues.every(isOptionalRank)) {
        return undefined;
    }
    const definitionKeys = new Set(declared);
    const typeCounts = new Map();
    const recordCounts = new Map();
    const issueCounts = new Map();
    for (const [wire, endpoint, medicalCandidate] of records) {
        increment(typeCounts, wire);
        const subtype = wire === medical && medicalCandidate !== null && definitionKeys.has(medicalCandidate)
            ? medicalCandidate : wire;
        increment(recordCounts, endpoint ?? subtype);
    }
    for (const issue of issues) {
        if (issue !== null)
            increment(issueCounts, issue);
    }
    const wireCounts = [...typeCounts].sort(([left], [right]) => left - right);
    const reports = [...declared].sort((left, right) => left - right).map(key => [
        key, recordCounts.get(key) ?? 0, issueCounts.get(key) ?? 0,
    ]);
    return JSON.stringify([records.length, issues.length, wireCounts, reports]);
}
/** Three row counts, then little-endian medical, declaration, record and issue ranks. */
function compareAndroidRawManifestAccountingRanks(request, chunk) {
    if (request.length !== 1)
        return undefined;
    const bytes = (0, base64_standard_decode_js_1.decodeBase64)(chunk, maximumRankFrameBytes);
    if (!bytes || bytes.length < headerBytes)
        return undefined;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const definitionCount = view.getUint8(0);
    const recordCount = view.getUint8(1);
    const issueCount = view.getUint8(2);
    if (definitionCount > maximumRows || recordCount > maximumRows || issueCount > maximumRows ||
        bytes.length !== headerBytes + (definitionCount + recordCount * 3 + issueCount) * 2)
        return undefined;
    let offset = 3;
    function rank() {
        const value = view.getUint16(offset, true);
        offset += 2;
        return value;
    }
    function optionalRank() {
        const value = rank();
        return value === absentRank ? null : value;
    }
    const medical = rank();
    const definitions = Array.from({ length: definitionCount }, rank);
    const records = Array.from({ length: recordCount }, () => [rank(), optionalRank(), optionalRank()]);
    const issues = Array.from({ length: issueCount }, optionalRank);
    return compareAndroidRawManifestAccounting([request[0], medical, definitions, records, issues]);
}

return Object.freeze(exports);
})();
modules["operations/internal/automation-android-refresh-settlement.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {

default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.compareAndroidRefreshSettlement = compareAndroidRefreshSettlement;
function isNativeCount(value) {
    return typeof value === 'number' && Number.isInteger(value) && value >= -2147483648 && value <= 2147483647;
}
/** Compare whether the native result satisfies the admitted Today Refresh slot. */
function compareAndroidRefreshSettlement(request) {
    if (request.length !== 8)
        return undefined;
    const [, slot, hasOwnerDay, raw, cancelled, successes, total, unresolved] = request;
    if ((slot !== null && (typeof slot !== 'number' || !Number.isSafeInteger(slot))) ||
        typeof hasOwnerDay !== 'boolean' || typeof raw !== 'boolean' || typeof cancelled !== 'boolean' ||
        !isNativeCount(successes) || !isNativeCount(total) || typeof unresolved !== 'boolean')
        return undefined;
    const settled = raw && !cancelled ? total > 0 && successes === total : !unresolved;
    return JSON.stringify([hasOwnerDay && settled ? slot : null]);
}

return Object.freeze(exports);
})();
modules["operations/internal/automation-apple-due.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {
case "./automation-refresh-occurrence.js": return modules["operations/internal/automation-refresh-occurrence.js"];
default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.compareAppleAutomationDue = compareAppleAutomationDue;
const automation_refresh_occurrence_js_1 = require("./automation-refresh-occurrence.js");
function isOptionalMillis(value) {
    return value === null || (0, automation_refresh_occurrence_js_1.isAutomationRefreshTimestamp)(value);
}
function isCandidate(value) {
    return value === null || (Array.isArray(value) && value.length === 2 &&
        (0, automation_refresh_occurrence_js_1.isAutomationRefreshTimestamp)(value[0]) && typeof value[1] === 'boolean');
}
function isProfileCandidate(value) {
    return value === null || (Array.isArray(value) && value.length === 3 &&
        (0, automation_refresh_occurrence_js_1.isAutomationRefreshTimestamp)(value[0]) && typeof value[1] === 'boolean' && typeof value[2] === 'boolean');
}
/** Select eligible Apple occurrences from civil-calendar facts captured by the native scheduler. */
function compareAppleAutomationDue(request) {
    if (request.length !== 10)
        return undefined;
    const [, mode, enabled, refreshEnabled, now, enabledAt, lastCompleted, lastRefresh, completed, refresh] = request;
    if ((mode !== 'legacy' && mode !== 'profile') || typeof enabled !== 'boolean' || typeof refreshEnabled !== 'boolean' ||
        !(0, automation_refresh_occurrence_js_1.isAutomationRefreshTimestamp)(now) || !isOptionalMillis(enabledAt) || !isOptionalMillis(lastCompleted) ||
        !isOptionalMillis(lastRefresh) || !isProfileCandidate(completed) || !isCandidate(refresh) ||
        (mode === 'legacy' && lastCompleted !== null))
        return undefined;
    if (!enabled)
        return '[]';
    const due = [];
    const eligible = (fire, matches) => matches && fire <= now && (enabledAt === null || fire > enabledAt);
    if (completed !== null && eligible(completed[0], completed[1]) &&
        (mode === 'legacy' || (completed[2] && (lastCompleted === null || completed[0] > lastCompleted)))) {
        due.push(['completed-day', completed[0]]);
    }
    if (refreshEnabled && refresh !== null && eligible(...refresh) && (lastRefresh === null || refresh[0] > lastRefresh)) {
        due.push(['today-refresh', refresh[0]]);
    }
    // Preserve native kind order when two occurrences share the same fire time.
    return JSON.stringify(due.sort((first, second) => first[1] - second[1]));
}

return Object.freeze(exports);
})();
modules["operations/internal/automation-composer-draft.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {

default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.applyAutomationComposerDraft = applyAutomationComposerDraft;
exports.isAutomationComposerDraftEmpty = isAutomationComposerDraftEmpty;
exports.toggleAutomationComposerField = toggleAutomationComposerField;
exports.toggleAutomationComposerNote = toggleAutomationComposerNote;
/** Apply staged overrides to current native choices without opening or saving a profile. */
function applyAutomationComposerDraft(draft, saved) {
    const fields = new Map();
    for (const [key, { enabled, canEnable }] of saved.fields) {
        const staged = draft.fields.get(key);
        fields.set(key, staged !== undefined && (!staged || canEnable) ? staged : enabled);
    }
    const note = {
        enabled: draft.note ?? saved.note.enabled,
        ...(saved.note.only === undefined ? {} : { only: draft.note === false ? false : saved.note.only }),
    };
    return { fields, note };
}
function isAutomationComposerDraftEmpty(draft) {
    return draft.fields.size === 0 && draft.note === undefined;
}
/** Native supplies the current saved selection for this metric. */
function toggleAutomationComposerField(draft, metricId, saved) {
    const next = !(draft.fields.get(metricId) ?? saved);
    const fields = new Map(draft.fields);
    if (next === saved) {
        fields.delete(metricId);
    }
    else {
        fields.set(metricId, next);
    }
    return { ...draft, fields };
}
/** Native supplies the current saved daily-note switch and applies any requested edit. */
function toggleAutomationComposerNote(draft, saved) {
    const next = !(draft.note ?? saved);
    return next === saved ? { fields: draft.fields } : { fields: draft.fields, note: next };
}

return Object.freeze(exports);
})();
modules["operations/internal/automation-output-choices.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {

default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isAutomationOutputFormat = isAutomationOutputFormat;
exports.projectAutomationOutputChoices = projectAutomationOutputChoices;
exports.projectAutomationOutputFrame = projectAutomationOutputFrame;
exports.verifyAutomationOutputValues = verifyAutomationOutputValues;
const formatOrder = ['markdown', 'obsidian_bases', 'json', 'csv'];
function isAutomationOutputFormat(value) {
    return formatOrder.some(format => format === value);
}
/** Resolves output choices that use the same rules in both native automation views. */
function projectAutomationOutputChoices(input) {
    const { mode, style, selectedMetrics, availableMetrics, dailyNoteEnabled, labels } = input;
    if (mode !== 'formatted' || (style !== 'summary' && style !== 'composer') ||
        !Number.isSafeInteger(selectedMetrics) || selectedMetrics < 0 ||
        !Number.isSafeInteger(availableMetrics) || availableMetrics < 0)
        return undefined;
    const selected = new Set(input.formats);
    const formats = formatOrder.filter(format => selected.has(format));
    if (formats.length !== selected.size)
        return undefined;
    const composer = style === 'composer';
    const notesOnly = selected.has('markdown') && !selected.has('json') && !selected.has('csv');
    const choices = {};
    if (composer || selectedMetrics < availableMetrics)
        choices.metrics = labels.metrics;
    if (composer || !notesOnly) {
        const names = formats.map(format => labels.formats[format]);
        if (names.some(name => name === undefined))
            return undefined;
        const joined = names.join(' + ');
        // The native composers display different placeholders when format copy is empty.
        if (composer && joined === '')
            return undefined;
        if (joined !== '')
            choices.formats = joined;
    }
    if (dailyNoteEnabled)
        choices.note = labels.noteUpdate;
    else if (composer)
        choices.note = labels.noteLeave;
    return choices;
}
function projectAutomationOutputFrame(frame) {
    if (!Array.isArray(frame) || frame.length !== 8)
        return undefined;
    const [operation, selectedMetrics, availableMetrics, rows, dailyNoteEnabled, metrics, noteUpdate, noteLeave] = frame;
    const style = operation === 'summary-output' ? 'summary' : operation === 'output' ? 'composer' : undefined;
    if (!style || typeof selectedMetrics !== 'number' || typeof availableMetrics !== 'number'
        || typeof dailyNoteEnabled !== 'boolean' || typeof metrics !== 'string' || typeof noteUpdate !== 'string'
        || typeof noteLeave !== 'string' || !Array.isArray(rows) || rows.length > formatOrder.length)
        return undefined;
    const formats = [];
    const labels = {};
    for (const row of rows) {
        if (!Array.isArray(row) || row.length !== 2)
            return undefined;
        const [format, label] = row;
        if (!isAutomationOutputFormat(format) || typeof label !== 'string' || formats.includes(format))
            return undefined;
        formats.push(format);
        labels[format] = label;
    }
    return projectAutomationOutputChoices({ mode: 'formatted', style, selectedMetrics, availableMetrics,
        formats, dailyNoteEnabled, labels: { metrics, formats: labels, noteUpdate, noteLeave } });
}
function verifyAutomationOutputValues(frame, nativeValues, style) {
    if (!Array.isArray(frame) || frame[0] !== (style === 'summary' ? 'summary-output' : 'output'))
        return undefined;
    const projected = projectAutomationOutputFrame(frame);
    if (!projected)
        return undefined;
    const values = { ...nativeValues };
    for (const token of ['metrics', 'formats', 'note']) {
        if (values[token] !== projected[token])
            return undefined;
        delete values[token];
    }
    return { ...values, ...projected };
}

return Object.freeze(exports);
})();
modules["operations/internal/automation-sentence.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {

default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.automationDayPeriod = automationDayPeriod;
exports.projectAutomationSentence = projectAutomationSentence;
const automationSentenceTokens = ['when', 'range', 'metrics', 'where', 'formats', 'note'];
// Native emphasis uses grapheme boundaries on Apple and code units on Android.
const splitSensitive = /[\p{M}\p{Cf}\p{Sk}\p{Regional_Indicator}\u0D4E\u1100-\u11FF\uA960-\uA97F\uD7B0-\uD7FF\r\n]/u;
function automationDayPeriod(hour) {
    if (!Number.isSafeInteger(hour))
        return undefined;
    if (hour >= 5 && hour < 12)
        return 'morning';
    if (hour >= 12 && hour < 17)
        return 'afternoon';
    if (hour >= 17 && hour < 21)
        return 'evening';
    return 'night';
}
function isToken(name) {
    return automationSentenceTokens.some((token) => token === name);
}
/** Resolves the shared native grammar, returning undefined for ambiguous templates or emphasis. */
function projectAutomationSentence(template, values, emphasis = {}) {
    const groupPattern = /\[([^\[\]]*)\]/gu;
    const placeholderPattern = /\{([^{}\[\]]*)\}/gu;
    const delimiters = /[\[\]{}]/u;
    if (/[\[\]{}][\p{M}\u200C\u200D]|[\p{Cf}\u0D4E][\[\]{}]/u.test(template))
        return undefined;
    if (delimiters.test(template.replace(/\[[^\[\]]*\]|\{[^{}\[\]]*\}/gu, '')))
        return undefined;
    const segments = [];
    function appendText(text) {
        if (text === '')
            return;
        const last = segments.at(-1);
        if (last?.kind === 'text')
            segments[segments.length - 1] = { kind: 'text', text: last.text + text };
        else
            segments.push({ kind: 'text', text });
    }
    let rejected = false;
    const resolved = template.replace(groupPattern, (_, group) => {
        let complete = true;
        for (const [, name = ''] of group.matchAll(placeholderPattern)) {
            // Native implementations disagree on unknown placeholders in optional groups.
            if (!isToken(name))
                rejected = true;
            else if (values[name] === undefined)
                complete = false;
        }
        if (delimiters.test(group.replace(placeholderPattern, '')))
            rejected = true;
        return complete ? group : '';
    });
    if (rejected)
        return undefined;
    let cursor = 0;
    for (const match of resolved.matchAll(placeholderPattern)) {
        const [placeholder, token = ''] = match;
        appendText(resolved.slice(cursor, match.index));
        cursor = match.index + placeholder.length;
        if (!isToken(token)) {
            appendText(placeholder);
            continue;
        }
        const value = values[token];
        if (value === undefined) {
            appendText(placeholder);
            continue;
        }
        const part = emphasis[token];
        if (!part || part === value) {
            segments.push({ kind: 'choice', token, text: value });
            continue;
        }
        // Keep partial emphasis to text where the two native searches agree.
        if (splitSensitive.test(part) || splitSensitive.test(value) ||
            part !== part.normalize('NFC') || value !== value.normalize('NFC'))
            return undefined;
        const index = value.indexOf(part);
        if (index < 0)
            segments.push({ kind: 'choice', token, text: value });
        else {
            appendText(value.slice(0, index));
            segments.push({ kind: 'choice', token, text: part });
            appendText(value.slice(index + part.length));
        }
    }
    appendText(resolved.slice(cursor));
    return segments;
}

return Object.freeze(exports);
})();
modules["operations/internal/automation-timing-presentation.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {
case "./automation-sentence.js": return modules["operations/internal/automation-sentence.js"];
default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isAutomationTimingUnit = isAutomationTimingUnit;
exports.projectAutomationTiming = projectAutomationTiming;
const automation_sentence_js_1 = require("./automation-sentence.js");
function isAutomationTimingUnit(unit) {
    return unit === 'day' || unit === 'week' || unit === 'month';
}
function validInterval(interval, limit) {
    return isAutomationTimingUnit(interval.unit) && Number.isSafeInteger(interval.count) &&
        interval.count >= 1 && interval.count <= limit;
}
/** Selects the native timing phrase and emphasis, leaving clock, weekday and plural formatting to the host. */
function projectAutomationTiming(style, schedule) {
    if (style !== 'composer' && style !== 'summary')
        return undefined;
    if (schedule === null)
        return { kind: 'manual', paused: false, emphasis: 'none' };
    const { platform, cadence, isEnabled, hour, weekday, refreshMinutes } = schedule;
    if (typeof isEnabled !== 'boolean' || !Number.isSafeInteger(hour) || hour < 0 || hour > 23 ||
        !Number.isSafeInteger(weekday) || weekday < 1 || weekday > 7 ||
        (refreshMinutes !== null && ![30, 60, 180, 360, 720].includes(refreshMinutes)))
        return undefined;
    if (platform === 'apple') {
        if (cadence.kind === 'custom' ? !validInterval(cadence, 365) :
            cadence.kind !== 'daily' && cadence.kind !== 'weekly')
            return undefined;
    }
    else if (platform !== 'android' || !validInterval(cadence, 2147483647))
        return undefined;
    const paused = platform === 'apple' && style === 'summary' && !isEnabled;
    if (style === 'summary' && refreshMinutes !== null && (platform === 'apple' || isEnabled)) {
        const emphasis = paused ? 'paused' : platform === 'apple' && refreshMinutes !== 60 ? 'refresh-interval' : 'none';
        return refreshMinutes < 60
            ? { kind: 'refresh', unit: 'minute', count: refreshMinutes, paused, emphasis }
            : { kind: 'refresh', unit: 'hour', count: refreshMinutes / 60, paused, emphasis };
    }
    if (platform === 'android' && !isEnabled)
        return { kind: 'manual', paused: false, emphasis: 'none' };
    const clock = paused ? 'paused' : 'clock';
    if (platform === 'apple') {
        if (cadence.kind === 'custom') {
            return { kind: 'custom', unit: cadence.unit, count: cadence.count, paused, emphasis: clock };
        }
        if (cadence.kind === 'weekly')
            return { kind: 'weekly', weekday, paused, emphasis: paused ? 'paused' : 'weekday' };
    }
    else {
        if (cadence.count !== 1)
            return { kind: 'custom', unit: cadence.unit, count: cadence.count, paused, emphasis: clock };
        if (cadence.unit === 'month')
            return { kind: 'monthly', paused, emphasis: clock };
        if (cadence.unit === 'week')
            return { kind: 'weekly', weekday, paused, emphasis: clock };
    }
    const period = (0, automation_sentence_js_1.automationDayPeriod)(hour);
    return period && { kind: 'daily', period, paused, emphasis: clock };
}

return Object.freeze(exports);
})();
modules["operations/internal/automation-schedule-draft.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {
case "./automation-timing-presentation.js": return modules["operations/internal/automation-timing-presentation.js"];
default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.androidScheduleFrequency = androidScheduleFrequency;
exports.projectAutomationCustomRepeat = projectAutomationCustomRepeat;
exports.automationScheduleStepTarget = automationScheduleStepTarget;
exports.compareAutomationScheduleDraft = compareAutomationScheduleDraft;
const automation_timing_presentation_js_1 = require("./automation-timing-presentation.js");
function frequencyOf(draft) {
    if (draft.platform === 'apple')
        return draft.frequency;
    return androidScheduleFrequency(draft.count, draft.unit);
}
function androidScheduleFrequency(count, unit) {
    if (count === 1 && unit === 'day')
        return 'daily';
    if (count === 1 && unit === 'week')
        return 'weekly';
    return 'custom';
}
function projectAutomationCustomRepeat(platform, persisted) {
    if (persisted === 'custom')
        return { command: 'c-keep' };
    return platform === 'android' ? { command: 'c2today', count: 2 } : { command: 'ctoday' };
}
function automationScheduleStepTarget(value, delta, max) {
    const next = value + delta;
    return next >= 1 && next <= max ? next : undefined;
}
// Android permits older persisted counts above the editor's upper limit. Its buttons
// can only move to an in-range value, so a count of 367 cannot be decremented here.
function step(platform, value, delta, max) {
    const next = value + delta;
    if (platform === 'apple')
        return Math.min(Math.max(1, next), max);
    return automationScheduleStepTarget(value, delta, max) ?? value;
}
function editSchedule(draft, edit) {
    const frequency = frequencyOf(draft);
    if (edit[0] === 'repeat') {
        const [, selected, today] = edit;
        const custom = selected === 'custom' ? projectAutomationCustomRepeat(draft.platform, frequency) : undefined;
        const anchorDay = custom && custom.command !== 'c-keep' ? today : draft.anchorDay;
        if (draft.platform === 'apple')
            return { ...draft, frequency: selected, anchorDay };
        // Android stores the segment selection separately from its persisted cadence.
        const next = draft.selection === undefined ? draft : { ...draft, selection: selected };
        if (custom)
            return custom.command === 'c2today' ? { ...next, count: custom.count, anchorDay } : next;
        return { ...next, count: 1, unit: selected === 'daily' ? 'day' : 'week' };
    }
    if (edit[0] === 'lookback')
        return { ...draft, lookbackDays: step(draft.platform, draft.lookbackDays, edit[1], 30) };
    if ((draft.platform === 'android' ? draft.selection ?? frequency : frequency) !== 'custom')
        return undefined;
    if (edit[0] === 'interval')
        return { ...draft, count: step(draft.platform, draft.count, edit[1], 365) };
    if (edit[0] === 'unit')
        return { ...draft, unit: edit[1] };
    if (edit[0] === 'start')
        return { ...draft, anchorDay: edit[1] };
    return undefined;
}
function isFrequency(value) {
    return value === 'daily' || value === 'weekly' || value === 'custom';
}
function integerIn(value, min, max) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}
function isAnchorDay(value) {
    return integerIn(value, -365243219162, 365241780471); // java.time.LocalDate epoch day range
}
function decodeEdit(value) {
    if (!Array.isArray(value))
        return undefined;
    const [kind, selection, today] = value;
    if (kind === 'repeat' && value.length === 3 && isFrequency(selection) && isAnchorDay(today)) {
        return [kind, selection, today];
    }
    if (value.length !== 2)
        return undefined;
    if ((kind === 'interval' || kind === 'lookback') && (selection === -1 || selection === 1))
        return [kind, selection];
    if (kind === 'unit' && (0, automation_timing_presentation_js_1.isAutomationTimingUnit)(selection))
        return [kind, selection];
    if (kind === 'start' && isAnchorDay(selection))
        return [kind, selection];
    return undefined;
}
/** Stage a cadence, anchor, or lookback edit using native calendar days. Saving stays with the caller. */
function compareAutomationScheduleDraft(request) {
    if (request.length !== 4)
        return undefined;
    const [, platform, frame, command] = request;
    if (!Array.isArray(frame) || (frame.length !== 5 && frame.length !== 6))
        return undefined;
    const [frequency, count, unit, anchorDay, lookbackDays, selection] = frame;
    if (!(0, automation_timing_presentation_js_1.isAutomationTimingUnit)(unit) || !isAnchorDay(anchorDay))
        return undefined;
    let draft;
    if (platform === 'apple' && frame.length === 5 && isFrequency(frequency) &&
        integerIn(count, Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER) &&
        integerIn(lookbackDays, Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER)) {
        draft = { count, unit, anchorDay, lookbackDays, platform, frequency };
    }
    else if (platform === 'android' && frequency === null && integerIn(count, 1, 2147483647) &&
        integerIn(lookbackDays, 1, 30) && (frame.length === 5 || isFrequency(selection))) {
        draft = { count, unit, anchorDay, lookbackDays, platform, ...(isFrequency(selection) ? { selection } : {}) };
    }
    else {
        return undefined;
    }
    const edit = decodeEdit(command);
    const next = edit && editSchedule(draft, edit);
    if (!next)
        return undefined;
    const result = [frequencyOf(next), next.count, next.unit, next.anchorDay, next.lookbackDays];
    if (next.platform === 'android' && next.selection !== undefined)
        result.push(next.selection);
    return JSON.stringify(result);
}

return Object.freeze(exports);
})();
modules["operations/internal/automation-schedule-clock.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {

default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.decodeAutomationScheduleClock = decodeAutomationScheduleClock;
function decodeAutomationScheduleClock(input) {
    if (!Array.isArray(input) || input.length !== 2)
        return undefined;
    const [hour, minute] = input;
    if (typeof hour !== 'number' || !Number.isInteger(hour) || hour < 0 || hour > 23 ||
        typeof minute !== 'number' || !Number.isInteger(minute) || minute < 0 || minute > 59)
        return undefined;
    return [hour, minute];
}

return Object.freeze(exports);
})();
modules["operations/internal/automation-schedule-weekday.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {

default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isScheduleIsoWeekday = isScheduleIsoWeekday;
exports.projectScheduleWeekdayEdit = projectScheduleWeekdayEdit;
function isScheduleIsoWeekday(value) {
    return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 7;
}
/** Project a weekday change in the visible Weekly mode, using native ISO weekdays. */
function projectScheduleWeekdayEdit(frame, selection) {
    if (!Array.isArray(frame) || frame.length !== 2 || frame[0] !== 'weekly' ||
        !isScheduleIsoWeekday(frame[1]) || !isScheduleIsoWeekday(selection))
        return undefined;
    return ['weekly', selection];
}

return Object.freeze(exports);
})();
modules["operations/internal/automation-today-policy.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {

default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.automationRefreshMinutes = void 0;
exports.decodeAutomationTodayPolicy = decodeAutomationTodayPolicy;
exports.projectAutomationTodayPolicy = projectAutomationTodayPolicy;
exports.automationRefreshMinutes = [30, 60, 180, 360, 720];
function isRefreshMinutes(value) {
    return exports.automationRefreshMinutes.some(minutes => minutes === value);
}
/** A null include-today field represents an unsupported control. */
function decodeAutomationTodayPolicy(state) {
    if (!Array.isArray(state) || state.length !== 3)
        return undefined;
    const [refreshEnabled, minutes, includeToday] = state;
    if (typeof refreshEnabled !== 'boolean' || !isRefreshMinutes(minutes) ||
        (includeToday !== null && typeof includeToday !== 'boolean'))
        return undefined;
    return [refreshEnabled, minutes, includeToday];
}
/** Projects the draft fields only. */
function projectAutomationTodayPolicy(state, action) {
    const draft = decodeAutomationTodayPolicy(state);
    if (!draft || !Array.isArray(action) || action.length !== 2)
        return undefined;
    const [refreshEnabled, minutes, includeToday] = draft;
    const [kind, value] = action;
    switch (kind) {
        case 'refresh-enabled':
            return typeof value === 'boolean' ? [value, minutes, includeToday] : undefined;
        case 'refresh-interval':
            return refreshEnabled && isRefreshMinutes(value) ? [true, value, includeToday] : undefined;
        case 'include-today':
            return typeof includeToday === 'boolean' && typeof value === 'boolean' ? [refreshEnabled, minutes, value] : undefined;
        default:
            return undefined;
    }
}

return Object.freeze(exports);
})();
modules["operations/internal/automation-range-presentation.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {

default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.projectAutomationRange = projectAutomationRange;
/** Projects the range label and template choice. The native host supplies localized copy. */
function projectAutomationRange(style, schedule) {
    if (style !== 'composer' && style !== 'summary')
        return undefined;
    if (schedule === null)
        return { kind: 'yesterday', dayCount: 1 };
    if (!Number.isSafeInteger(schedule.lookbackDays) || typeof schedule.todayRefreshEnabled !== 'boolean' ||
        (schedule.platform === 'apple' ? typeof schedule.includeToday !== 'boolean' :
            schedule.platform !== 'android' || typeof schedule.isEnabled !== 'boolean'))
        return undefined;
    // A paused Apple summary retains the Today Refresh range. Android's uses the saved lookback.
    const today = style === 'summary' && schedule.todayRefreshEnabled &&
        (schedule.platform === 'apple' || schedule.isEnabled);
    if (today)
        return { kind: 'today', dayCount: 1 };
    const days = schedule.lookbackDays + (schedule.platform === 'apple' && schedule.includeToday ? 1 : 0);
    if (!Number.isSafeInteger(days))
        return undefined;
    return days > 1 ? { kind: 'rolling', dayCount: days } : { kind: 'yesterday', dayCount: 1 };
}

return Object.freeze(exports);
})();
modules["operations/internal/automation-schedule-presentation-frame.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {
case "./automation-range-presentation.js": return modules["operations/internal/automation-range-presentation.js"];
case "./automation-timing-presentation.js": return modules["operations/internal/automation-timing-presentation.js"];
default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.projectAutomationRangeFrame = projectAutomationRangeFrame;
exports.projectAutomationTimingFrame = projectAutomationTimingFrame;
exports.matchesAutomationSentenceSchedule = matchesAutomationSentenceSchedule;
const automation_range_presentation_js_1 = require("./automation-range-presentation.js");
const automation_timing_presentation_js_1 = require("./automation-timing-presentation.js");
function projectAutomationRangeFrame(decoded) {
    if (decoded.length !== 5 || (decoded[0] !== 'range' && decoded[0] !== 'summary-range'))
        return undefined;
    const [, platform, lookbackDays, todayRefreshEnabled, platformOption] = decoded;
    if ((platform !== 'apple' && platform !== 'android') ||
        typeof todayRefreshEnabled !== 'boolean' || typeof platformOption !== 'boolean')
        return undefined;
    if (lookbackDays === null && (todayRefreshEnabled || platformOption))
        return undefined;
    if (lookbackDays !== null && (typeof lookbackDays !== 'number' || !Number.isSafeInteger(lookbackDays)))
        return undefined;
    const schedule = lookbackDays === null ? null : platform === 'apple'
        ? { platform, lookbackDays, todayRefreshEnabled, includeToday: platformOption }
        : { platform, lookbackDays, todayRefreshEnabled, isEnabled: platformOption };
    const result = (0, automation_range_presentation_js_1.projectAutomationRange)(decoded[0] === 'summary-range' ? 'summary' : 'composer', schedule);
    if (!result)
        return undefined;
    return [result.kind, result.dayCount];
}
function projectAutomationTimingFrame(decoded) {
    if (decoded.length !== 4 || decoded[0] !== 'timing')
        return undefined;
    const [, style, platform, frame] = decoded;
    if ((style !== 'summary' && style !== 'composer') || (platform !== 'apple' && platform !== 'android'))
        return undefined;
    let schedule = null;
    if (frame !== null) {
        if (!Array.isArray(frame) || frame.length !== 7)
            return undefined;
        const [hour, weekday, isEnabled, refreshMinutes, kind, unit, count] = frame;
        if (typeof hour !== 'number' || typeof weekday !== 'number' || typeof isEnabled !== 'boolean' ||
            (refreshMinutes !== null && typeof refreshMinutes !== 'number'))
            return undefined;
        const settings = { hour, weekday, isEnabled, refreshMinutes };
        if (platform === 'apple' && (kind === 'daily' || kind === 'weekly')) {
            if (unit !== null || count !== null)
                return undefined;
            schedule = { ...settings, platform, cadence: { kind } };
        }
        else {
            if (!(0, automation_timing_presentation_js_1.isAutomationTimingUnit)(unit) || typeof count !== 'number')
                return undefined;
            if (platform === 'apple' && kind === 'custom')
                schedule = { ...settings, platform, cadence: { kind, unit, count } };
            else if (platform === 'android' && kind === null)
                schedule = { ...settings, platform, cadence: { unit, count } };
            else
                return undefined;
        }
    }
    const result = (0, automation_timing_presentation_js_1.projectAutomationTiming)(style, schedule);
    if (!result)
        return undefined;
    const detail = 'period' in result ? result.period : 'weekday' in result ? result.weekday :
        'unit' in result ? result.unit : null;
    return [result.kind, result.paused, result.emphasis, detail, 'count' in result ? result.count : null];
}
/** Compares both scheduling choices before the native sentence can be mounted. */
function matchesAutomationSentenceSchedule(frame, style) {
    if (!Array.isArray(frame) || frame.length !== 4)
        return false;
    const [range, nativeRange, timing, nativeTiming] = frame;
    if (!Array.isArray(range) || range[0] !== (style === 'summary' ? 'summary-range' : 'range') ||
        !Array.isArray(timing) || timing[1] !== style || range[1] !== timing[2] ||
        !Array.isArray(nativeRange) || !Array.isArray(nativeTiming))
        return false;
    const projectedRange = projectAutomationRangeFrame(range);
    const projectedTiming = projectAutomationTimingFrame(timing);
    return projectedRange !== undefined && projectedRange.length === nativeRange.length &&
        projectedRange.every((value, index) => value === nativeRange[index]) &&
        projectedTiming !== undefined && projectedTiming.length === nativeTiming.length &&
        projectedTiming.every((value, index) => value === nativeTiming[index]);
}

return Object.freeze(exports);
})();
modules["operations/internal/automation-composer-draft-host.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {
case "./automation-apple-pending.js": return modules["operations/internal/automation-apple-pending.js"];
case "./automation-apple-window.js": return modules["operations/internal/automation-apple-window.js"];
case "./automation-apple-cadence.js": return modules["operations/internal/automation-apple-cadence.js"];
case "./automation-android-cadence.js": return modules["operations/internal/automation-android-cadence.js"];
case "./automation-android-due.js": return modules["operations/internal/automation-android-due.js"];
case "./automation-android-residual.js": return modules["operations/internal/automation-android-residual.js"];
case "./automation-android-retry-checkpoint.js": return modules["operations/internal/automation-android-retry-checkpoint.js"];
case "./automation-android-retry-disposition.js": return modules["operations/internal/automation-android-retry-disposition.js"];
case "./automation-android-raw-ranges.js": return modules["operations/internal/automation-android-raw-ranges.js"];
case "./automation-android-raw-aggregate.js": return modules["operations/internal/automation-android-raw-aggregate.js"];
case "./automation-android-raw-providers.js": return modules["operations/internal/automation-android-raw-providers.js"];
case "./automation-android-raw-preview.js": return modules["operations/internal/automation-android-raw-preview.js"];
case "./automation-android-raw-preview-bytes.js": return modules["operations/internal/automation-android-raw-preview-bytes.js"];
case "./automation-android-raw-manifest.js": return modules["operations/internal/automation-android-raw-manifest.js"];
case "./automation-android-raw-termination.js": return modules["operations/internal/automation-android-raw-termination.js"];
case "./automation-android-raw-range-admission.js": return modules["operations/internal/automation-android-raw-range-admission.js"];
case "./automation-android-raw-accounting.js": return modules["operations/internal/automation-android-raw-accounting.js"];
case "./automation-android-refresh-settlement.js": return modules["operations/internal/automation-android-refresh-settlement.js"];
case "./automation-apple-due.js": return modules["operations/internal/automation-apple-due.js"];
case "./automation-composer-draft.js": return modules["operations/internal/automation-composer-draft.js"];
case "./automation-output-choices.js": return modules["operations/internal/automation-output-choices.js"];
case "./automation-refresh-occurrence.js": return modules["operations/internal/automation-refresh-occurrence.js"];
case "./automation-schedule-draft.js": return modules["operations/internal/automation-schedule-draft.js"];
case "./automation-schedule-clock.js": return modules["operations/internal/automation-schedule-clock.js"];
case "./automation-schedule-weekday.js": return modules["operations/internal/automation-schedule-weekday.js"];
case "./automation-today-policy.js": return modules["operations/internal/automation-today-policy.js"];
case "./automation-schedule-presentation-frame.js": return modules["operations/internal/automation-schedule-presentation-frame.js"];
default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.compareAutomationComposerDraft = compareAutomationComposerDraft;
const automation_apple_pending_js_1 = require("./automation-apple-pending.js");
const automation_apple_window_js_1 = require("./automation-apple-window.js");
const automation_apple_cadence_js_1 = require("./automation-apple-cadence.js");
const automation_android_cadence_js_1 = require("./automation-android-cadence.js");
const automation_android_due_js_1 = require("./automation-android-due.js");
const automation_android_residual_js_1 = require("./automation-android-residual.js");
const automation_android_retry_checkpoint_js_1 = require("./automation-android-retry-checkpoint.js");
const automation_android_retry_disposition_js_1 = require("./automation-android-retry-disposition.js");
const automation_android_raw_ranges_js_1 = require("./automation-android-raw-ranges.js");
const automation_android_raw_aggregate_js_1 = require("./automation-android-raw-aggregate.js");
const automation_android_raw_providers_js_1 = require("./automation-android-raw-providers.js");
const automation_android_raw_preview_js_1 = require("./automation-android-raw-preview.js");
const automation_android_raw_preview_bytes_js_1 = require("./automation-android-raw-preview-bytes.js");
const automation_android_raw_manifest_js_1 = require("./automation-android-raw-manifest.js");
const automation_android_raw_termination_js_1 = require("./automation-android-raw-termination.js");
const automation_android_raw_range_admission_js_1 = require("./automation-android-raw-range-admission.js");
const automation_android_raw_accounting_js_1 = require("./automation-android-raw-accounting.js");
const automation_android_refresh_settlement_js_1 = require("./automation-android-refresh-settlement.js");
const automation_apple_due_js_1 = require("./automation-apple-due.js");
const automation_composer_draft_js_1 = require("./automation-composer-draft.js");
const automation_output_choices_js_1 = require("./automation-output-choices.js");
const automation_refresh_occurrence_js_1 = require("./automation-refresh-occurrence.js");
const automation_schedule_draft_js_1 = require("./automation-schedule-draft.js");
const automation_schedule_clock_js_1 = require("./automation-schedule-clock.js");
const automation_schedule_weekday_js_1 = require("./automation-schedule-weekday.js");
const automation_today_policy_js_1 = require("./automation-today-policy.js");
const automation_schedule_presentation_frame_js_1 = require("./automation-schedule-presentation-frame.js");
const maximumRequestLength = 32 * 1024;
const maximumStagedFields = 512;
function reject() {
    throw Error('automation_composer_draft_request_rejected');
}
function isMetricKey(value) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
function optionalBoolean(value) {
    return value === null || typeof value === 'boolean';
}
function projectedDraft(rows, note) {
    if (!Array.isArray(rows) || rows.length > maximumStagedFields || !optionalBoolean(note))
        reject();
    const fields = new Map();
    for (const pair of rows) {
        if (!Array.isArray(pair) || pair.length !== 2)
            reject();
        const [key, value] = pair;
        if (!isMetricKey(key) || typeof value !== 'boolean' || fields.has(key))
            reject();
        fields.set(key, value);
    }
    return note === null ? { fields } : { fields, note };
}
function compareApplication(decoded) {
    if (decoded.length !== 5)
        reject();
    const [, stagedFields, stagedNote, savedFields, savedNote] = decoded;
    const draft = projectedDraft(stagedFields, stagedNote);
    if (!Array.isArray(savedFields) || savedFields.length > maximumStagedFields ||
        !Array.isArray(savedNote) || savedNote.length !== 2)
        reject();
    const [enabled, only] = savedNote;
    if (typeof enabled !== 'boolean' || !optionalBoolean(only))
        reject();
    const fields = new Map();
    for (const row of savedFields) {
        if (!Array.isArray(row) || row.length !== 3)
            reject();
        const [key, enabled, canEnable] = row;
        if (!isMetricKey(key) || typeof enabled !== 'boolean' || typeof canEnable !== 'boolean' || fields.has(key))
            reject();
        fields.set(key, { enabled, canEnable });
    }
    const result = (0, automation_composer_draft_js_1.applyAutomationComposerDraft)(draft, { fields, note: only === null ? { enabled } : { enabled, only } });
    return JSON.stringify([[...result.fields].sort(([a], [b]) => a - b), [result.note.enabled, result.note.only ?? null]]);
}
function compareOutput(decoded) {
    const result = (0, automation_output_choices_js_1.projectAutomationOutputFrame)(decoded);
    if (!result)
        reject();
    return JSON.stringify([result.metrics ?? null, result.formats ?? null, result.note ?? null]);
}
function compareRefreshOccurrence(decoded) {
    if (decoded.length !== 4)
        reject();
    const [, input, today, tomorrow] = decoded;
    if (!Array.isArray(input) || input.length !== 7 || !Array.isArray(today) || today.length > 48 ||
        (tomorrow !== null && !(0, automation_refresh_occurrence_js_1.isAutomationRefreshTimestamp)(tomorrow)))
        reject();
    const [now, preferredMinuteOfDay, intervalMinutes, enabled, refreshEnabled, enabledAtMillis, lastSuccessMillis] = input;
    if (typeof preferredMinuteOfDay !== 'number' || typeof intervalMinutes !== 'number' ||
        typeof enabled !== 'boolean' || typeof refreshEnabled !== 'boolean' || !(0, automation_refresh_occurrence_js_1.isAutomationRefreshTimestamp)(now) ||
        (enabledAtMillis !== null && !(0, automation_refresh_occurrence_js_1.isAutomationRefreshTimestamp)(enabledAtMillis)) ||
        (lastSuccessMillis !== null && !(0, automation_refresh_occurrence_js_1.isAutomationRefreshTimestamp)(lastSuccessMillis)))
        reject();
    if ((!enabled || !refreshEnabled) && (today.length !== 0 || tomorrow !== null))
        reject();
    let offset = 0;
    const result = (0, automation_refresh_occurrence_js_1.evaluateAutomationRefresh)({ preferredMinuteOfDay, intervalMinutes, enabled, refreshEnabled, enabledAtMillis, lastSuccessMillis }, now, { resolve(day) {
            if (day === 'tomorrow')
                return tomorrow;
            const slot = today[offset++];
            if (slot !== null && !(0, automation_refresh_occurrence_js_1.isAutomationRefreshTimestamp)(slot))
                reject();
            return slot;
        } });
    if (!result || offset !== today.length)
        reject();
    return JSON.stringify([result.nextMillis, result.dueMillis]);
}
/** Compare native editor choices using bounded synthetic inputs and local metric keys. */
function compareAutomationComposerDraft(request, chunk = '') {
    if (typeof request !== 'string' || request.length > maximumRequestLength)
        reject();
    let decoded;
    try {
        decoded = JSON.parse(request);
    }
    catch {
        reject();
    }
    if (!Array.isArray(decoded))
        reject();
    if (decoded[0] === 'android-raw-preview-window-v1')
        return (0, automation_android_raw_preview_bytes_js_1.compareAndroidRawPreviewWindow)(decoded, chunk) ?? reject();
    if (decoded[0] === 'android-raw-preview-window-v2')
        return (0, automation_android_raw_preview_bytes_js_1.planAndroidRawPreviewWindows)(decoded, chunk) ?? reject();
    if (decoded[0] === 'android-raw-manifest-accounting-ranks-v1')
        return (0, automation_android_raw_accounting_js_1.compareAndroidRawManifestAccountingRanks)(decoded, chunk) ?? reject();
    if (decoded[0] === 'android-raw-report-chunk-v1')
        return (0, automation_android_raw_manifest_js_1.compareAndroidRawReportChunk)(decoded, chunk) ?? reject();
    if (chunk !== '')
        reject();
    if (decoded[0] === 'apply')
        return compareApplication(decoded);
    if (decoded[0] === 'output' || decoded[0] === 'summary-output')
        return compareOutput(decoded);
    if (decoded[0] === 'range' || decoded[0] === 'summary-range' || decoded[0] === 'timing') {
        const result = decoded[0] === 'timing' ? (0, automation_schedule_presentation_frame_js_1.projectAutomationTimingFrame)(decoded) : (0, automation_schedule_presentation_frame_js_1.projectAutomationRangeFrame)(decoded);
        if (!result)
            reject();
        return JSON.stringify(result);
    }
    if (decoded[0] === 'apple-pending-dates')
        return (0, automation_apple_pending_js_1.compareAppleAutomationPending)(decoded) ?? reject();
    if (decoded[0] === 'apple-export-window')
        return (0, automation_apple_window_js_1.compareAppleAutomationWindow)(decoded) ?? reject();
    if (decoded[0] === 'apple-scheduled-cadence')
        return (0, automation_apple_cadence_js_1.compareAppleAutomationCadence)(decoded) ?? reject();
    if (decoded[0] === 'apple-scheduled-due')
        return (0, automation_apple_due_js_1.compareAppleAutomationDue)(decoded) ?? reject();
    if (decoded[0] === 'android-scheduled-cadence')
        return (0, automation_android_cadence_js_1.compareAndroidAutomationCadence)(decoded) ?? reject();
    if (decoded[0] === 'android-scheduled-due')
        return (0, automation_android_due_js_1.compareAndroidAutomationDue)(decoded) ?? reject();
    if (decoded[0] === 'android-scheduled-residual')
        return (0, automation_android_residual_js_1.compareAndroidAutomationResidual)(decoded) ?? reject();
    if (decoded[0] === 'android-scheduled-residual-groups')
        return (0, automation_android_residual_js_1.compareAndroidAutomationResidualGroups)(decoded) ?? reject();
    if (decoded[0] === 'android-scheduled-retry-checkpoint')
        return (0, automation_android_retry_checkpoint_js_1.compareAndroidRetryCheckpoint)(decoded) ?? reject();
    if (decoded[0] === 'android-scheduled-retry-disposition')
        return (0, automation_android_retry_disposition_js_1.compareAndroidRetryDisposition)(decoded) ?? reject();
    if (decoded[0] === 'android-scheduled-raw-ranges')
        return (0, automation_android_raw_ranges_js_1.compareAndroidScheduledRawRanges)(decoded) ?? reject();
    if (decoded[0] === 'android-raw-result-aggregate')
        return (0, automation_android_raw_aggregate_js_1.compareAndroidRawAggregate)(decoded) ?? reject();
    if (decoded[0] === 'android-raw-provider-selection')
        return (0, automation_android_raw_providers_js_1.compareAndroidRawProviderSelection)(decoded) ?? reject();
    if (decoded[0] === 'android-raw-preview-summary')
        return (0, automation_android_raw_preview_js_1.compareAndroidRawPreview)(decoded) ?? reject();
    if (decoded[0] === 'android-raw-preview-request')
        return (0, automation_android_raw_preview_js_1.planAndroidRawPreviewRequest)(decoded) ?? reject();
    if (decoded[0] === 'android-raw-preview-bytes')
        return (0, automation_android_raw_preview_bytes_js_1.compareAndroidRawPreviewBytes)(decoded) ?? reject();
    if (decoded[0] === 'android-raw-manifest-status')
        return (0, automation_android_raw_manifest_js_1.compareAndroidRawManifest)(decoded) ?? reject();
    if (decoded[0] === 'android-raw-report-normalization')
        return (0, automation_android_raw_manifest_js_1.compareAndroidRawReportNormalization)(decoded) ?? reject();
    if (decoded[0] === 'android-raw-report-issues')
        return (0, automation_android_raw_manifest_js_1.compareAndroidRawReportIssues)(decoded) ?? reject();
    if (decoded[0] === 'android-raw-provider-termination')
        return (0, automation_android_raw_termination_js_1.compareAndroidRawProviderTermination)(decoded) ?? reject();
    if (decoded[0] === 'android-raw-range-admission')
        return (0, automation_android_raw_range_admission_js_1.compareAndroidRawRangeAdmission)(decoded) ?? reject();
    if (decoded[0] === 'android-raw-manifest-accounting')
        return (0, automation_android_raw_accounting_js_1.compareAndroidRawManifestAccounting)(decoded) ?? reject();
    if (decoded[0] === 'android-scheduled-refresh-settlement')
        return (0, automation_android_refresh_settlement_js_1.compareAndroidRefreshSettlement)(decoded) ?? reject();
    if (decoded[0] === 'refresh-occurrence')
        return compareRefreshOccurrence(decoded);
    if (decoded[0] === 'schedule-edit')
        return (0, automation_schedule_draft_js_1.compareAutomationScheduleDraft)(decoded) ?? reject();
    if (decoded[0] === 'schedule-clock-edit') {
        if (decoded.length !== 3 || !(0, automation_schedule_clock_js_1.decodeAutomationScheduleClock)(decoded[1]))
            reject();
        const selection = (0, automation_schedule_clock_js_1.decodeAutomationScheduleClock)(decoded[2]);
        return selection ? JSON.stringify(selection) : reject();
    }
    if (decoded[0] === 'schedule-weekday-edit') {
        if (decoded.length !== 3)
            reject();
        const result = (0, automation_schedule_weekday_js_1.projectScheduleWeekdayEdit)(decoded[1], decoded[2]);
        return result ? JSON.stringify(result) : reject();
    }
    if (decoded[0] === 'schedule-today-edit' && decoded.length === 3) {
        const result = (0, automation_today_policy_js_1.projectAutomationTodayPolicy)(decoded[1], decoded[2]);
        return result ? JSON.stringify(result) : reject();
    }
    if (decoded.length !== 4)
        reject();
    const [stagedFields, stagedNote, metricKey, saved] = decoded;
    if ((metricKey !== null && !isMetricKey(metricKey)) || typeof saved !== 'boolean')
        reject();
    const draft = projectedDraft(stagedFields, stagedNote);
    const next = metricKey === null
        ? (0, automation_composer_draft_js_1.toggleAutomationComposerNote)(draft, saved)
        : (0, automation_composer_draft_js_1.toggleAutomationComposerField)(draft, metricKey, saved);
    if (next.fields.size > maximumStagedFields)
        reject();
    const orderedFields = [...next.fields].sort(([left], [right]) => left - right);
    return JSON.stringify([orderedFields, next.note ?? null, (0, automation_composer_draft_js_1.isAutomationComposerDraftEmpty)(next)]);
}

return Object.freeze(exports);
})();

return Object.freeze({execute: modules["operations/internal/automation-composer-draft-host.js"].compareAutomationComposerDraft});
})();

globalThis.RN$registerCallableModule("ComposerDraftCallable", function () {
  return {
    execute(token, request) {
      let response = null;
      try {
        response = globalThis.HealthMdAutomationComposerDraftHost.execute(request);
      } catch {
        // The test host translates null into a fixed rejection.
      }
      globalThis.__healthmdComposerDraftComplete(token, response);
    },
  };
});
