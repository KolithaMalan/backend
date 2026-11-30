// Data migrations for the v2 update. Each one is idempotent: running it twice
// is safe. Applied migrations are recorded in the `migrations` collection.
const mongoose = require('mongoose');
const { rideSlot } = require('../utils/time');

const col = (name) => mongoose.connection.db.collection(name);

/**
 * 001 - Driver role removed.
 * Copies every user with role 'driver' into the new `drivers` collection,
 * KEEPING THE SAME _id, so old rides (assignedDriver / previousDriver) and
 * vehicles (currentDriver) still point at the right driver. Then removes the
 * driver login accounts and their in-app notifications.
 */
const driversToResource = {
    id: '001-drivers-to-resource',
    description: 'Move driver user accounts into the drivers list (same ids) and remove driver logins',
    async run({ dryRun, log }) {
        const driverUsers = await col('users').find({ role: 'driver' }).toArray();
        log(`Found ${driverUsers.length} driver user account(s)`);
        if (!driverUsers.length) return { moved: 0, usersRemoved: 0 };

        let copied = 0;
        for (const u of driverUsers) {
            log(`  - ${u.name} (${u.phone || 'no phone'})`);
            if (dryRun) continue;
            const res = await col('drivers').updateOne(
                { _id: u._id },
                {
                    $setOnInsert: {
                        _id: u._id,
                        name: u.name,
                        phone: u.phone || '',
                        email: u.email || null,
                        licenseNumber: null,
                        notes: '',
                        isActive: true,
                        totalRides: u.totalRides || 0,
                        totalDistance: u.totalDistance || 0,
                        migratedFromUser: true,
                        bookingLock: { token: null, expiresAt: null },
                        createdAt: u.createdAt || new Date(),
                        updatedAt: new Date()
                    }
                },
                { upsert: true }
            );
            if (res.upsertedCount) copied += 1;
        }

        const ids = driverUsers.map((u) => u._id);
        if (dryRun) {
            const notifications = await col('notifications').countDocuments({ recipient: { $in: ids } });
            log(`Would copy ${driverUsers.length} driver(s), then delete ${driverUsers.length} login(s) and ${notifications} notification(s)`);
            return { dryRun: true };
        }

        // Only delete accounts whose driver record now definitely exists
        const present = await col('drivers').find({ _id: { $in: ids } }).project({ _id: 1 }).toArray();
        const safeIds = present.map((d) => d._id);

        const notif = await col('notifications').deleteMany({ recipient: { $in: safeIds } });
        const users = await col('users').deleteMany({ _id: { $in: safeIds }, role: 'driver' });

        log(`Copied ${copied} new driver(s); removed ${users.deletedCount} driver login(s) and ${notif.deletedCount} notification(s)`);
        return { copied, usersRemoved: users.deletedCount, notificationsRemoved: notif.deletedCount };
    }
};

/**
 * 002 - Time slots for double-booking checks.
 * Fills scheduledStart / scheduledEnd for rides created before end times existed
 * (default duration: LEGACY_RIDE_DURATION_MINUTES). Also run automatically at startup.
 */
const backfillRideSlots = {
    id: '002-ride-time-slots',
    description: 'Fill scheduledStart/scheduledEnd on existing rides',
    async run({ dryRun, log }) {
        const rides = await col('rides')
            .find({ $or: [{ scheduledStart: null }, { scheduledEnd: null }] })
            .project({ scheduledDate: 1, scheduledTime: 1, scheduledEndTime: 1, scheduledStart: 1, scheduledEnd: 1, rideId: 1 })
            .toArray();

        const ops = [];
        let skipped = 0;
        for (const r of rides) {
            const { start, end } = rideSlot(r);
            if (!start || !end) {
                skipped += 1;
                continue;
            }
            ops.push({
                updateOne: {
                    filter: { _id: r._id },
                    update: { $set: { scheduledStart: start, scheduledEnd: end } }
                }
            });
        }

        log(`${rides.length} ride(s) without a time slot; ${ops.length} can be filled, ${skipped} have no valid date/time`);
        if (!dryRun && ops.length) await col('rides').bulkWrite(ops, { ordered: false });
        return { updated: dryRun ? 0 : ops.length, skipped };
    }
};

/**
 * 003 - Vehicle status.
 * "Busy" is now calculated from bookings, so the stored status is only
 * 'available' or 'maintenance'.
 */
const resetVehicleStatus = {
    id: '003-vehicle-status',
    description: "Reset stored vehicle status 'busy' to 'available' (busy is now derived from bookings)",
    async run({ dryRun, log }) {
        const count = await col('vehicles').countDocuments({ status: 'busy' });
        log(`${count} vehicle(s) stored as 'busy'`);
        if (!dryRun && count) {
            await col('vehicles').updateMany({ status: 'busy' }, { $set: { status: 'available', currentRide: null } });
        }
        return { updated: dryRun ? 0 : count };
    }
};

module.exports = {
    migrations: [driversToResource, backfillRideSlots, resetVehicleStatus],
    backfillRideSlots
};
