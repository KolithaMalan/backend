// Time helpers for ride slots.
// Users enter dates/times in Sri Lanka time; the server runs in UTC on Railway.
// Everything here converts explicitly with APP_UTC_OFFSET so the server's own
// timezone never matters.
const { APP_UTC_OFFSET, LEGACY_RIDE_DURATION_MINUTES } = require('../config/config');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;

const offsetMinutes = (() => {
    const m = /^([+-])(\d{2}):(\d{2})$/.exec(APP_UTC_OFFSET);
    if (!m) throw new Error(`Invalid APP_UTC_OFFSET '${APP_UTC_OFFSET}', expected e.g. +05:30`);
    return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
})();

const pad = (n) => String(n).padStart(2, '0');

const isValidDateString = (s) => typeof s === 'string' && DATE_RE.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
const isValidTimeString = (s) => typeof s === 'string' && TIME_RE.test(s);

const normalizeTime = (s) => {
    const [, h, m] = TIME_RE.exec(s);
    return `${pad(Number(h))}:${m}`;
};

/**
 * Calendar day ("YYYY-MM-DD") of a stored scheduledDate.
 * scheduledDate is saved from a "YYYY-MM-DD" string, i.e. midnight UTC.
 */
const dayString = (value) => {
    if (!value) return null;
    if (typeof value === 'string') {
        if (DATE_RE.test(value)) return value;
        if (DATE_RE.test(value.slice(0, 10))) return value.slice(0, 10);
    }
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
};

/** Local (Sri Lanka) date + "HH:mm" -> exact instant */
const toInstant = (dateStr, timeStr) => {
    const day = dayString(dateStr);
    if (!day || !isValidTimeString(timeStr)) return null;
    const d = new Date(`${day}T${normalizeTime(timeStr)}:00${APP_UTC_OFFSET}`);
    return Number.isNaN(d.getTime()) ? null : d;
};

/** Today's date in Sri Lanka as "YYYY-MM-DD" */
const todayString = (now = new Date()) =>
    new Date(now.getTime() + offsetMinutes * 60000).toISOString().slice(0, 10);

const addDays = (dayStr, n) => {
    const d = new Date(`${dayStr}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
};

/** Instant -> local "HH:mm" */
const localTimeString = (date) => {
    const d = new Date(new Date(date).getTime() + offsetMinutes * 60000);
    return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
};

/** Instant -> local "YYYY-MM-DD" */
const localDateString = (date) => todayString(new Date(date));

/**
 * Start/end of a ride's slot. Uses scheduledStart/End when present, otherwise
 * derives them (rides created before end times existed get a default duration).
 */
const rideSlot = (ride) => {
    let start = ride.scheduledStart ? new Date(ride.scheduledStart) : toInstant(ride.scheduledDate, ride.scheduledTime);
    if (!start) return { start: null, end: null };

    let end = ride.scheduledEnd ? new Date(ride.scheduledEnd) : null;
    if (!end && ride.scheduledEndTime) {
        end = toInstant(ride.scheduledDate, ride.scheduledEndTime);
        if (end && end <= start) end = null;
    }
    if (!end) end = new Date(start.getTime() + LEGACY_RIDE_DURATION_MINUTES * 60000);
    return { start, end };
};

/** Half-open interval overlap: [aStart, aEnd) and [bStart, bEnd) */
const overlaps = (aStart, aEnd, bStart, bEnd) => aStart < bEnd && aEnd > bStart;

/** Earliest bookable start: the next :00 or :30 boundary after now */
const nextBookableSlot = (now = new Date()) => {
    const step = 30 * 60000;
    return new Date(Math.floor(now.getTime() / step) * step + step);
};

module.exports = {
    isValidDateString,
    isValidTimeString,
    normalizeTime,
    dayString,
    toInstant,
    todayString,
    addDays,
    localTimeString,
    localDateString,
    rideSlot,
    overlaps,
    nextBookableSlot
};
