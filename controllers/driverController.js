const mongoose = require('mongoose');
const Driver = require('../models/Driver');
const Ride = require('../models/Ride');
const { BLOCKING_RIDE_STATUSES } = require('../config/config');
const { getMonthRange } = require('../utils/helpers');

const fail = (res, status, message) => res.status(status).json({ success: false, message });
const serverError = (res, label, error) => {
    if (error.name === 'ValidationError') {
        return fail(res, 400, Object.values(error.errors).map((e) => e.message).join(', '));
    }
    console.error(`${label}:`, error);
    return fail(res, 500, 'Server error. Please try again.');
};

/** Upcoming / current bookings for a driver (assigned rides that haven't ended) */
const upcomingBookingsFor = (driverId) =>
    Ride.countDocuments({
        assignedDriver: driverId,
        status: { $in: BLOCKING_RIDE_STATUSES },
        scheduledEnd: { $gt: new Date() }
    });

// @desc    List drivers
// @route   GET /api/drivers?includeInactive=true&search=
// @access  Private (Admin, PM)
const getDrivers = async (req, res) => {
    try {
        const query = {};
        if (req.query.includeInactive !== 'true') query.isActive = true;
        if (req.query.search) {
            const rx = new RegExp(req.query.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
            query.$or = [{ name: rx }, { phone: rx }, { email: rx }];
        }

        const drivers = await Driver.find(query).sort({ isActive: -1, name: 1 });
        res.status(200).json({ success: true, count: drivers.length, drivers });
    } catch (error) {
        return serverError(res, 'Get drivers error', error);
    }
};

// @desc    Get one driver
// @route   GET /api/drivers/:id
// @access  Private (Admin, PM)
const getDriver = async (req, res) => {
    try {
        const driver = await Driver.findById(req.params.id);
        if (!driver) return fail(res, 404, 'Driver not found');
        res.status(200).json({ success: true, driver });
    } catch (error) {
        return serverError(res, 'Get driver error', error);
    }
};

// @desc    Add a driver
// @route   POST /api/drivers
// @access  Private (Admin, PM)
const createDriver = async (req, res) => {
    try {
        const { name, phone, email, licenseNumber, notes } = req.body;

        const duplicate = await Driver.findOne({ phone, isActive: true });
        if (duplicate) return fail(res, 400, `A driver with phone ${phone} already exists (${duplicate.name})`);

        const driver = await Driver.create({
            name,
            phone,
            email: email || null,
            licenseNumber: licenseNumber || null,
            notes: notes || ''
        });

        res.status(201).json({ success: true, message: 'Driver added successfully', driver });
    } catch (error) {
        return serverError(res, 'Create driver error', error);
    }
};

// @desc    Edit a driver
// @route   PUT /api/drivers/:id
// @access  Private (Admin, PM)
const updateDriver = async (req, res) => {
    try {
        const driver = await Driver.findById(req.params.id);
        if (!driver) return fail(res, 404, 'Driver not found');

        const { name, phone, email, licenseNumber, notes, isActive } = req.body;

        if (phone && phone !== driver.phone) {
            const duplicate = await Driver.findOne({ phone, isActive: true, _id: { $ne: driver._id } });
            if (duplicate) return fail(res, 400, `A driver with phone ${phone} already exists (${duplicate.name})`);
            driver.phone = phone;
        }
        if (name !== undefined) driver.name = name;
        if (email !== undefined) driver.email = email || null;
        if (licenseNumber !== undefined) driver.licenseNumber = licenseNumber || null;
        if (notes !== undefined) driver.notes = notes || '';

        if (isActive === false && driver.isActive) {
            const upcoming = await upcomingBookingsFor(driver._id);
            if (upcoming > 0) {
                return fail(res, 400, `${driver.name} has ${upcoming} upcoming booking(s). Reassign them before deactivating.`);
            }
        }
        if (typeof isActive === 'boolean') driver.isActive = isActive;

        await driver.save();
        res.status(200).json({ success: true, message: 'Driver updated successfully', driver });
    } catch (error) {
        return serverError(res, 'Update driver error', error);
    }
};

// @desc    Remove a driver. Drivers referenced by past rides are deactivated
//          (so history still shows their name); unused drivers are deleted.
// @route   DELETE /api/drivers/:id
// @access  Private (Admin, PM)
const deleteDriver = async (req, res) => {
    try {
        const driver = await Driver.findById(req.params.id);
        if (!driver) return fail(res, 404, 'Driver not found');

        const upcoming = await upcomingBookingsFor(driver._id);
        if (upcoming > 0) {
            return fail(res, 400, `${driver.name} has ${upcoming} upcoming booking(s). Reassign them before removing.`);
        }

        const referenced = await Ride.exists({ $or: [{ assignedDriver: driver._id }, { previousDriver: driver._id }] });
        if (referenced) {
            driver.isActive = false;
            await driver.save();
        } else {
            await driver.deleteOne();
        }

        res.status(200).json({ success: true, message: 'Driver removed successfully' });
    } catch (error) {
        return serverError(res, 'Delete driver error', error);
    }
};

// @desc    Driver statistics
// @route   GET /api/drivers/:id/stats
// @access  Private (Admin, PM)
const getDriverStats = async (req, res) => {
    try {
        const driver = await Driver.findById(req.params.id);
        if (!driver) return fail(res, 404, 'Driver not found');

        const { start, end } = getMonthRange(new Date());
        const [totalAssigned, completed, upcoming, monthly] = await Promise.all([
            Ride.countDocuments({ assignedDriver: driver._id }),
            Ride.countDocuments({ assignedDriver: driver._id, status: 'completed' }),
            upcomingBookingsFor(driver._id),
            Ride.aggregate([
                { $match: { assignedDriver: driver._id, status: 'completed', endTime: { $gte: start, $lte: end } } },
                { $group: { _id: null, rides: { $sum: 1 }, distance: { $sum: { $ifNull: ['$actualDistance', '$calculatedDistance'] } } } }
            ])
        ]);

        res.status(200).json({
            success: true,
            stats: {
                driver,
                totalAssigned,
                completed,
                upcoming,
                monthlyRides: monthly[0]?.rides || 0,
                monthlyDistance: Math.round((monthly[0]?.distance || 0) * 10) / 10,
                totalDistance: Math.round((driver.totalDistance || 0) * 10) / 10
            }
        });
    } catch (error) {
        return serverError(res, 'Driver stats error', error);
    }
};

const validateIdParam = (req, res, next, id) => {
    if (!mongoose.isValidObjectId(id)) return fail(res, 404, 'Driver not found');
    next();
};

module.exports = {
    getDrivers,
    getDriver,
    createDriver,
    updateDriver,
    deleteDriver,
    getDriverStats,
    validateIdParam
};
