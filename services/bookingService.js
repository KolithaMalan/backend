// Double-booking protection for vehicles and drivers.
//
// Rule: a vehicle or driver is busy for a ride's slot while that ride is in a
// blocking status (assigned / in_progress). Two slots conflict when
//   newStart < existingEnd AND newEnd > existingStart
// so back-to-back bookings (10:00-12:00 then 12:00-14:00) are allowed.
// Vehicles and drivers are checked separately.
//
// Concurrency: before checking and writing, we take a short-lived lock on the
// vehicle and driver documents with an atomic findOneAndUpdate. Two people
// assigning the same car at the same moment are serialized, so the second one
// sees the first booking and gets a conflict. This works on any MongoDB
// deployment (no replica set / transactions required).
const crypto = require('crypto');
const mongoose = require('mongoose');
const Ride = require('../models/Ride');
const Vehicle = require('../models/Vehicle');
const Driver = require('../models/Driver');
const { BLOCKING_RIDE_STATUSES } = require('../config/config');
const { localTimeString, localDateString } = require('../utils/time');

const LOCK_TTL_MS = 15000;
const LOCK_RETRIES = 25;
const LOCK_RETRY_DELAY_MS = 200;

class BookingError extends Error {
    constructor(message, statusCode = 409, details = undefined) {
        super(message);
        this.name = 'BookingError';
        this.statusCode = statusCode;
        this.details = details;
    }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const describeSlot = (ride) =>
    `${localDateString(ride.scheduledStart)} ${localTimeString(ride.scheduledStart)}-${localTimeString(ride.scheduledEnd)}`;

/** Rides that block `field` (assignedVehicle / assignedDriver) in [start, end) */
const overlapQuery = (field, ids, start, end, excludeRideId) => {
    const query = {
        [field]: Array.isArray(ids) ? { $in: ids } : ids,
        status: { $in: BLOCKING_RIDE_STATUSES },
        scheduledStart: { $lt: end },
        scheduledEnd: { $gt: start }
    };
    if (excludeRideId && mongoose.isValidObjectId(excludeRideId)) {
        query._id = { $ne: excludeRideId };
    }
    return query;
};

/** Returns the first conflicting ride for the vehicle and for the driver (or null). */
const findConflicts = async ({ vehicleId, driverId, start, end, excludeRideId }) => {
    const [vehicleConflict, driverConflict] = await Promise.all([
        vehicleId
            ? Ride.findOne(overlapQuery('assignedVehicle', vehicleId, start, end, excludeRideId))
                .select('rideId scheduledStart scheduledEnd').lean()
            : null,
        driverId
            ? Ride.findOne(overlapQuery('assignedDriver', driverId, start, end, excludeRideId))
                .select('rideId scheduledStart scheduledEnd').lean()
            : null
    ]);
    return { vehicleConflict, driverConflict };
};

const assertNoConflicts = async ({ vehicle, driver, start, end, excludeRideId }) => {
    const { vehicleConflict, driverConflict } = await findConflicts({
        vehicleId: vehicle?._id,
        driverId: driver?._id,
        start,
        end,
        excludeRideId
    });

    const messages = [];
    if (vehicleConflict) {
        messages.push(`Vehicle ${vehicle.vehicleNumber} is already booked ${describeSlot(vehicleConflict)} (Ride #${vehicleConflict.rideId}).`);
    }
    if (driverConflict) {
        messages.push(`Driver ${driver.name} is already booked ${describeSlot(driverConflict)} (Ride #${driverConflict.rideId}).`);
    }
    if (messages.length) {
        throw new BookingError(messages.join(' '), 409, {
            vehicleConflict: vehicleConflict ? { rideId: vehicleConflict.rideId, start: vehicleConflict.scheduledStart, end: vehicleConflict.scheduledEnd } : null,
            driverConflict: driverConflict ? { rideId: driverConflict.rideId, start: driverConflict.scheduledStart, end: driverConflict.scheduledEnd } : null
        });
    }
};

// ---------------------------------------------------------------- locks

const acquireLock = async (Model, id, token, label) => {
    for (let attempt = 0; attempt < LOCK_RETRIES; attempt += 1) {
        const now = new Date();
        const doc = await Model.findOneAndUpdate(
            {
                _id: id,
                $or: [
                    { 'bookingLock.token': null },
                    { 'bookingLock.expiresAt': { $lt: now } }
                ]
            },
            { $set: { bookingLock: { token, expiresAt: new Date(now.getTime() + LOCK_TTL_MS) } } },
            { returnDocument: 'after' }
        );
        if (doc) return doc;

        // Either it doesn't exist, or someone else holds the lock right now
        const exists = await Model.exists({ _id: id });
        if (!exists) throw new BookingError(`Selected ${label} not found`, 400);
        await sleep(LOCK_RETRY_DELAY_MS);
    }
    throw new BookingError(`The selected ${label} is being booked by someone else right now. Please try again.`, 409);
};

const releaseLock = (Model, id, token) =>
    Model.updateOne(
        { _id: id, 'bookingLock.token': token },
        { $set: { bookingLock: { token: null, expiresAt: null } } }
    ).catch((err) => console.error(`Failed to release booking lock on ${Model.modelName} ${id}: ${err.message}`));

/**
 * Lock the vehicle and driver, run fn(vehicle, driver), always release.
 * The lock order is fixed (vehicle, then driver) so two requests can't deadlock.
 */
const withBookingLocks = async ({ vehicleId, driverId }, fn) => {
    if (!mongoose.isValidObjectId(vehicleId)) throw new BookingError('Please select a valid vehicle', 400);
    if (!mongoose.isValidObjectId(driverId)) throw new BookingError('Please select a valid driver', 400);

    const token = crypto.randomUUID();
    const held = [];
    try {
        const vehicle = await acquireLock(Vehicle, vehicleId, token, 'vehicle');
        held.push([Vehicle, vehicleId]);
        const driver = await acquireLock(Driver, driverId, token, 'driver');
        held.push([Driver, driverId]);

        if (!vehicle.isActive) throw new BookingError(`Vehicle ${vehicle.vehicleNumber} has been removed`, 400);
        if (vehicle.status === 'maintenance') throw new BookingError(`Vehicle ${vehicle.vehicleNumber} is under maintenance`, 400);
        if (!driver.isActive) throw new BookingError(`Driver ${driver.name} is inactive`, 400);

        return await fn(vehicle, driver);
    } finally {
        await Promise.all(held.map(([Model, id]) => releaseLock(Model, id, token)));
    }
};

// ---------------------------------------------------------------- availability

/**
 * Every active vehicle and driver, flagged available or busy for [start, end).
 */
const getAvailability = async ({ start, end, excludeRideId }) => {
    const [vehicles, drivers] = await Promise.all([
        Vehicle.find({ isActive: true }).select('vehicleNumber type status').sort({ vehicleNumber: 1 }).lean(),
        Driver.find({ isActive: true }).select('name phone email').sort({ name: 1 }).lean()
    ]);

    const blocking = await Ride.find({
        status: { $in: BLOCKING_RIDE_STATUSES },
        scheduledStart: { $lt: end },
        scheduledEnd: { $gt: start },
        ...(excludeRideId && mongoose.isValidObjectId(excludeRideId) && { _id: { $ne: excludeRideId } })
    }).select('rideId assignedVehicle assignedDriver scheduledStart scheduledEnd').lean();

    const busyVehicles = new Map();
    const busyDrivers = new Map();
    for (const r of blocking) {
        const info = { rideId: r.rideId, start: r.scheduledStart, end: r.scheduledEnd };
        if (r.assignedVehicle) busyVehicles.set(String(r.assignedVehicle), info);
        if (r.assignedDriver) busyDrivers.set(String(r.assignedDriver), info);
    }

    return {
        start,
        end,
        vehicles: vehicles.map((v) => {
            const conflict = busyVehicles.get(String(v._id)) || null;
            const reason = v.status === 'maintenance' ? 'maintenance' : conflict ? 'busy' : null;
            return { ...v, isAvailable: !reason, reason, conflict };
        }),
        drivers: drivers.map((d) => {
            const conflict = busyDrivers.get(String(d._id)) || null;
            return { ...d, isAvailable: !conflict, reason: conflict ? 'busy' : null, conflict };
        })
    };
};

module.exports = {
    BookingError,
    findConflicts,
    assertNoConflicts,
    withBookingLocks,
    getAvailability
};
