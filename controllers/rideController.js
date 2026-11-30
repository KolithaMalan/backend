const mongoose = require('mongoose');
const Ride = require('../models/Ride');
const User = require('../models/User');
const Vehicle = require('../models/Vehicle');
const Driver = require('../models/Driver');
const config = require('../config/config');
const { calculateDistance, generateId } = require('../utils/helpers');
const {
    isValidDateString,
    isValidTimeString,
    normalizeTime,
    toInstant,
    todayString,
    addDays,
    localTimeString,
    rideSlot,
    nextBookableSlot
} = require('../utils/time');
const { roleLevel } = require('../middleware/roleMiddleware');
const { BookingError, assertNoConflicts, withBookingLocks, getAvailability } = require('../services/bookingService');
const {
    notifyRideCreated,
    notifyPMApproved,
    notifyRideAssigned,
    notifyRideReassigned,
    notifyAdminApproved,
    notifyRideRejected,
    notifyRideCompleted,
    safeSendEmail
} = require('../services/notificationService');
const { sendSMS } = require('../services/smsService');

const ADMIN_LEVEL = roleLevel('admin');
const isStaff = (user) => roleLevel(user?.role) >= ADMIN_LEVEL; // Admin or PM

const REQUESTER_FIELDS = 'name email phone';
const DRIVER_FIELDS = 'name phone email isActive';
const VEHICLE_FIELDS = 'vehicleNumber type status';

/** Requests created before this are hidden from the Admin / PM dashboards (not deleted). */
const dashboardCutoff = () => new Date(Date.now() - config.DASHBOARD_VISIBLE_DAYS * 24 * 60 * 60 * 1000);

const fail = (res, status, message, extra = {}) =>
    res.status(status).json({ success: false, message, ...extra });

const serverError = (res, label, error) => {
    console.error(`${label}:`, error);
    return fail(res, 500, 'Server error. Please try again.');
};

const handleBookingError = (res, error, label) => {
    if (error instanceof BookingError) {
        return fail(res, error.statusCode, error.message, error.details ? { conflicts: error.details } : {});
    }
    return serverError(res, label, error);
};

const populateRide = (query) => query
    .populate('requester', REQUESTER_FIELDS)
    .populate('assignedDriver', DRIVER_FIELDS)
    .populate('assignedVehicle', VEHICLE_FIELDS);

// @desc    Create new ride request
// @route   POST /api/rides
// @access  Private (All authenticated users)
const createRide = async (req, res) => {
    try {
        const {
            rideType,
            pickupLocation,
            destinationLocation,
            scheduledDate,
            scheduledTime,
            scheduledEndTime,
            scheduledEndDate,
            requiredVehicleType
        } = req.body;
        const requester = req.user;

        const validVehicleTypes = ['van', 'cab', 'land_master'];
        if (!requiredVehicleType || !validVehicleTypes.includes(requiredVehicleType)) {
            return fail(res, 400, 'Please select a valid vehicle type (Van, Cab, or Land Master)');
        }

        // ---- Time slot validation (all in Sri Lanka time) ----
        if (!isValidDateString(scheduledDate)) return fail(res, 400, 'Please provide a valid date (YYYY-MM-DD)');
        if (!isValidTimeString(scheduledTime)) return fail(res, 400, 'Please provide a valid start time (HH:MM)');
        // Older app versions don't send an end time: default to a 2-hour slot
        const hasEndTime = scheduledEndTime !== undefined && scheduledEndTime !== null && scheduledEndTime !== '';
        if (hasEndTime && !isValidTimeString(scheduledEndTime)) return fail(res, 400, 'Please provide a valid end time (HH:MM)');
        if (scheduledEndDate && !isValidDateString(scheduledEndDate)) return fail(res, 400, 'Please provide a valid end date (YYYY-MM-DD)');

        const today = todayString();
        if (scheduledDate < today) return fail(res, 400, 'Cannot book rides for past dates');
        if (scheduledDate > addDays(today, config.MAX_ADVANCE_BOOKING_DAYS)) {
            return fail(res, 400, `Booking must be within ${config.MAX_ADVANCE_BOOKING_DAYS} days from today`);
        }

        const start = toInstant(scheduledDate, scheduledTime);
        const end = hasEndTime
            ? toInstant(scheduledEndDate || scheduledDate, scheduledEndTime)
            : new Date(start.getTime() + config.LEGACY_RIDE_DURATION_MINUTES * 60000);

        if (end <= start) return fail(res, 400, 'End time must be after the start time');

        const earliest = nextBookableSlot();
        if (start < earliest) {
            return fail(res, 400, `Cannot book rides for past times. Earliest available time is ${localTimeString(earliest)}`);
        }

        // ---- Distance ----
        let baseDistance;
        if (req.body.distance !== undefined && req.body.distance !== null && !isNaN(req.body.distance)) {
            baseDistance = parseFloat(req.body.distance);
        } else {
            baseDistance = calculateDistance(
                pickupLocation.coordinates.lat,
                pickupLocation.coordinates.lng,
                destinationLocation.coordinates.lat,
                destinationLocation.coordinates.lng
            );
        }
        const calculatedDistance = rideType === 'return' ? baseDistance * 2 : baseDistance;

        // ---- Approval flow (unchanged) ----
        // PM's own requests are approved straight away. Otherwise the Admin
        // approves; rides over the threshold also involve the PM.
        let status = 'awaiting_admin';
        let requiresPMApproval = false;
        let isPMApproved = false;

        if (requester.role === 'project_manager') {
            status = 'approved';
            isPMApproved = true;
        } else if (calculatedDistance > config.PM_APPROVAL_THRESHOLD_KM) {
            requiresPMApproval = true;
        }

        let rideId = generateId(6);
        while (await Ride.exists({ rideId })) rideId = generateId(6);

        const ride = await Ride.create({
            rideId,
            requester: requester._id,
            requesterRole: requester.role,
            rideType,
            pickupLocation,
            destinationLocation,
            distance: baseDistance,
            calculatedDistance,
            scheduledDate,
            scheduledTime: normalizeTime(scheduledTime),
            scheduledEndTime: hasEndTime ? normalizeTime(scheduledEndTime) : localTimeString(end),
            scheduledStart: start,
            scheduledEnd: end,
            requiredVehicleType,
            status,
            requiresPMApproval,
            isPMApproved
        });

        await ride.populate('requester', REQUESTER_FIELDS);

        // Notifications are best-effort and never fail the request
        await notifyRideCreated(ride, requester);

        res.status(201).json({
            success: true,
            message: 'Ride request created successfully',
            ride
        });
    } catch (error) {
        return serverError(res, 'Create ride error', error);
    }
};

// @desc    Get rides (filtered by role)
// @route   GET /api/rides
// @access  Private
const getRides = async (req, res) => {
    try {
        const { status, startDate, endDate } = req.query;
        const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
        const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 10, 1), 200);
        const user = req.user;

        const query = {};

        if (isStaff(user)) {
            // Admin and PM see every request, except ones older than the dashboard window
            query.createdAt = { $gte: dashboardCutoff() };
        } else {
            // Requestors see only their own requests
            query.requester = user._id;
        }

        if (status) {
            query.status = Array.isArray(status) ? { $in: status } : status;
        }

        if (startDate || endDate) {
            query.scheduledDate = {};
            if (startDate) query.scheduledDate.$gte = new Date(startDate);
            if (endDate) query.scheduledDate.$lte = new Date(endDate);
        }

        const [rides, total] = await Promise.all([
            populateRide(Ride.find(query))
                .sort({ createdAt: -1 })
                .skip((page - 1) * limit)
                .limit(limit),
            Ride.countDocuments(query)
        ]);

        res.status(200).json({
            success: true,
            count: rides.length,
            total,
            totalPages: Math.ceil(total / limit),
            currentPage: page,
            rides
        });
    } catch (error) {
        return serverError(res, 'Get rides error', error);
    }
};

// @desc    Get single ride
// @route   GET /api/rides/:id
// @access  Private (owner, Admin, PM)
const getRide = async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) return fail(res, 404, 'Ride not found');

        const ride = await populateRide(Ride.findById(req.params.id))
            .populate('approvedBy.pm.user', 'name')
            .populate('approvedBy.admin.user', 'name')
            .populate('rejectedBy.user', 'name')
            .populate('completedBy', 'name');

        if (!ride) return fail(res, 404, 'Ride not found');

        const ownerId = ride.requester?._id?.toString();
        if (!isStaff(req.user) && ownerId !== req.user._id.toString()) {
            return fail(res, 403, 'Not authorized to view this ride');
        }

        res.status(200).json({ success: true, ride });
    } catch (error) {
        return serverError(res, 'Get ride error', error);
    }
};

// @desc    Long-distance rides waiting for the PM
// @route   GET /api/rides/awaiting-pm
// @access  Private (PM)
const getRidesAwaitingPM = async (req, res) => {
    try {
        const rides = await Ride.find({
            status: 'awaiting_admin',
            requiresPMApproval: true,
            isPMApproved: false,
            isAdminApproved: false,
            createdAt: { $gte: dashboardCutoff() }
        })
            .populate('requester', REQUESTER_FIELDS)
            .sort({ createdAt: -1 });

        res.status(200).json({ success: true, count: rides.length, rides });
    } catch (error) {
        return serverError(res, 'Get PM rides error', error);
    }
};

// @desc    Rides waiting for Admin approval
// @route   GET /api/rides/awaiting-admin
// @access  Private (Admin, PM)
const getRidesAwaitingAdmin = async (req, res) => {
    try {
        const rides = await Ride.find({
            status: 'awaiting_admin',
            createdAt: { $gte: dashboardCutoff() }
        })
            .populate('requester', REQUESTER_FIELDS)
            .sort({ createdAt: -1 });

        res.status(200).json({ success: true, count: rides.length, rides });
    } catch (error) {
        return serverError(res, 'Get admin rides error', error);
    }
};

// @desc    Approved rides waiting for a vehicle + driver
// @route   GET /api/rides/ready-for-assignment
// @access  Private (Admin, PM)
const getRidesReadyForAssignment = async (req, res) => {
    try {
        const rides = await Ride.find({
            status: { $in: ['approved', 'pm_approved'] },
            createdAt: { $gte: dashboardCutoff() }
        })
            .populate('requester', REQUESTER_FIELDS)
            .sort({ scheduledStart: 1, scheduledDate: 1, scheduledTime: 1 });

        res.status(200).json({ success: true, count: rides.length, rides });
    } catch (error) {
        return serverError(res, 'Get assignment rides error', error);
    }
};

// @desc    PM approves a long-distance ride
// @route   PUT /api/rides/:id/pm-approve
// @access  Private (PM)
const pmApproveRide = async (req, res) => {
    try {
        const ride = await Ride.findOneAndUpdate(
            {
                _id: req.params.id,
                status: { $in: ['awaiting_admin', 'awaiting_pm'] },
                requiresPMApproval: true
            },
            {
                $set: {
                    status: 'approved',
                    isPMApproved: true,
                    'approvedBy.pm.user': req.user._id,
                    'approvedBy.pm.approvedAt': new Date()
                }
            },
            { returnDocument: 'after' }
        );

        if (!ride) {
            const exists = await Ride.findById(req.params.id).select('status requiresPMApproval');
            if (!exists) return fail(res, 404, 'Ride not found');
            if (!exists.requiresPMApproval) return fail(res, 400, 'This ride does not require PM approval');
            return fail(res, 400, 'This ride is not awaiting PM approval');
        }

        await ride.populate('requester', REQUESTER_FIELDS);
        await notifyPMApproved(ride, req.user);

        res.status(200).json({
            success: true,
            message: 'Ride approved successfully. A vehicle and driver can now be assigned.',
            ride
        });
    } catch (error) {
        return serverError(res, 'PM approve error', error);
    }
};

// @desc    PM rejects a long-distance ride
// @route   PUT /api/rides/:id/pm-reject
// @access  Private (PM)
const pmRejectRide = async (req, res) => {
    try {
        const reason = (req.body.reason || '').trim();

        const ride = await Ride.findOneAndUpdate(
            {
                _id: req.params.id,
                status: { $in: ['awaiting_admin', 'awaiting_pm'] },
                requiresPMApproval: true
            },
            {
                $set: {
                    status: 'rejected',
                    'rejectedBy.user': req.user._id,
                    'rejectedBy.role': 'project_manager',
                    'rejectedBy.rejectedAt': new Date(),
                    'rejectedBy.reason': reason || null
                }
            },
            { returnDocument: 'after' }
        );

        if (!ride) {
            const exists = await Ride.findById(req.params.id).select('status requiresPMApproval');
            if (!exists) return fail(res, 404, 'Ride not found');
            if (!exists.requiresPMApproval) return fail(res, 400, 'This ride does not require PM approval');
            return fail(res, 400, 'This ride cannot be rejected at this stage');
        }

        await ride.populate('requester', REQUESTER_FIELDS);
        await notifyRideRejected(ride, req.user, reason);

        // Let the Admin know (best-effort)
        const admin = await User.findOne({ email: config.HARDCODED_USERS.ADMIN.email });
        if (admin) {
            await safeSendEmail({
                to: admin.email,
                subject: `PM Rejected Ride #${ride.rideId}`,
                html: `
                    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
                        <h2 style="color: #b42318;">PM Rejected Ride Request</h2>
                        <p>Project Manager ${req.user.name} has rejected ride request #${ride.rideId}.</p>
                        <div style="background: #f5f5f5; padding: 15px; border-radius: 8px; margin: 20px 0;">
                            <p><strong>Ride ID:</strong> ${ride.rideId}</p>
                            <p><strong>Requester:</strong> ${ride.requester?.name || 'N/A'}</p>
                            <p><strong>Distance:</strong> ${ride.calculatedDistance} km</p>
                            <p><strong>Date:</strong> ${new Date(ride.scheduledDate).toLocaleDateString()}</p>
                            ${reason ? `<p><strong>Reason:</strong> ${reason}</p>` : ''}
                        </div>
                    </div>
                `
            });
            await sendSMS({
                to: admin.phone,
                message: `RideManager: PM rejected ride #${ride.rideId} (${ride.calculatedDistance}km). ${reason ? 'Reason: ' + reason.substring(0, 80) : ''}`
            });
        }

        res.status(200).json({
            success: true,
            message: 'Ride rejected successfully. Requester and Admin have been notified.',
            ride
        });
    } catch (error) {
        return serverError(res, 'PM reject error', error);
    }
};

// @desc    Admin (or PM) approves a ride
// @route   PUT /api/rides/:id/admin-approve
// @access  Private (Admin, PM)
const adminApproveRide = async (req, res) => {
    try {
        const note = (req.body.note || '').trim();
        const ride = await Ride.findById(req.params.id);

        if (!ride) return fail(res, 404, 'Ride not found');
        if (ride.status !== 'awaiting_admin') return fail(res, 400, 'This ride is not awaiting admin approval');

        if (ride.requiresPMApproval && !note) {
            return fail(res, 400, `Approval note is required for long-distance rides (>${config.PM_APPROVAL_THRESHOLD_KM}km)`);
        }

        const update = {
            status: 'approved',
            isAdminApproved: true,
            'approvedBy.admin.user': req.user._id,
            'approvedBy.admin.approvedAt': new Date()
        };
        if (ride.requiresPMApproval) update['approvedBy.admin.note'] = note;

        // Conditional update so two approvers clicking at once can't double-approve
        const updated = await Ride.findOneAndUpdate(
            { _id: ride._id, status: 'awaiting_admin' },
            { $set: update },
            { returnDocument: 'after' }
        );
        if (!updated) return fail(res, 409, 'This ride was just updated by someone else. Please refresh.');

        await updated.populate('requester', REQUESTER_FIELDS);
        await notifyAdminApproved(updated, req.user, note || 'No note provided');

        res.status(200).json({
            success: true,
            message: 'Ride approved. You can now assign a vehicle and driver.',
            ride: updated
        });
    } catch (error) {
        return serverError(res, 'Admin approve error', error);
    }
};

// @desc    Admin (or PM) rejects a ride
// @route   PUT /api/rides/:id/admin-reject
// @access  Private (Admin, PM)
const adminRejectRide = async (req, res) => {
    try {
        const reason = (req.body.reason || '').trim();

        if (!reason) return fail(res, 400, 'Rejection reason is required');
        if (reason.length < 10) return fail(res, 400, 'Please provide a more detailed reason (at least 10 characters)');

        const ride = await Ride.findOneAndUpdate(
            { _id: req.params.id, status: { $in: ['awaiting_admin', 'approved', 'pm_approved'] } },
            {
                $set: {
                    status: 'rejected',
                    'rejectedBy.user': req.user._id,
                    'rejectedBy.role': req.user.role,
                    'rejectedBy.rejectedAt': new Date(),
                    'rejectedBy.reason': reason
                }
            },
            { returnDocument: 'after' }
        );

        if (!ride) {
            const exists = await Ride.exists({ _id: req.params.id });
            return exists
                ? fail(res, 400, 'This ride cannot be rejected at this stage')
                : fail(res, 404, 'Ride not found');
        }

        await ride.populate('requester', REQUESTER_FIELDS);
        await notifyRideRejected(ride, req.user, reason);

        // Long-distance ride rejected by the Admin: let the PM know (best-effort)
        if (ride.requiresPMApproval && req.user.role !== 'project_manager') {
            const pm = await User.findOne({ email: config.HARDCODED_USERS.PROJECT_MANAGER.email });
            if (pm) {
                await safeSendEmail({
                    to: pm.email,
                    subject: `Admin Rejected Ride #${ride.rideId}`,
                    html: `
                        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
                            <h2 style="color: #b42318;">Admin Rejected Long Distance Ride</h2>
                            <p>Admin ${req.user.name} has rejected ride request #${ride.rideId}.</p>
                            <div style="background: #f5f5f5; padding: 15px; border-radius: 8px; margin: 20px 0;">
                                <p><strong>Ride ID:</strong> #${ride.rideId}</p>
                                <p><strong>Requester:</strong> ${ride.requester?.name || 'N/A'}</p>
                                <p><strong>Distance:</strong> ${ride.calculatedDistance} km</p>
                                <p><strong>Date:</strong> ${new Date(ride.scheduledDate).toLocaleDateString()}</p>
                            </div>
                            <div style="background: #fef3f2; padding: 15px; border-radius: 8px; border-left: 4px solid #b42318;">
                                <h4 style="color: #b42318; margin-top: 0;">Rejection Reason:</h4>
                                <p style="margin: 0;">${reason}</p>
                            </div>
                        </div>
                    `
                });
                await sendSMS({
                    to: pm.phone,
                    message: `RideManager: Admin rejected ride #${ride.rideId} (${ride.calculatedDistance}km). Reason: ${reason.substring(0, 80)}${reason.length > 80 ? '...' : ''}`
                });
            }
        }

        res.status(200).json({
            success: true,
            message: 'Ride rejected. Requester has been notified.',
            ride
        });
    } catch (error) {
        return serverError(res, 'Admin reject error', error);
    }
};

// @desc    Assign a vehicle + driver. Both become busy for the ride's slot.
// @route   PUT /api/rides/:id/assign
// @access  Private (Admin, PM)
const assignDriverAndVehicle = async (req, res) => {
    try {
        const { driverId, vehicleId } = req.body;

        const ride = await Ride.findById(req.params.id);
        if (!ride) return fail(res, 404, 'Ride not found');
        if (!['approved', 'pm_approved'].includes(ride.status)) {
            return fail(res, 400, 'Ride must be approved before assignment');
        }

        const { start, end } = rideSlot(ride);
        if (!start) return fail(res, 400, 'This ride has no valid scheduled time');

        const { vehicle, driver } = await withBookingLocks({ vehicleId, driverId }, async (lockedVehicle, lockedDriver) => {
            await assertNoConflicts({ vehicle: lockedVehicle, driver: lockedDriver, start, end, excludeRideId: ride._id });

            // Conditional write: if someone else assigned this ride meanwhile, stop.
            const updated = await Ride.findOneAndUpdate(
                { _id: ride._id, status: { $in: ['approved', 'pm_approved'] } },
                {
                    $set: {
                        assignedDriver: lockedDriver._id,
                        assignedVehicle: lockedVehicle._id,
                        assignedBy: req.user._id,
                        status: 'assigned',
                        scheduledStart: start,
                        scheduledEnd: end
                    }
                }
            );
            if (!updated) throw new BookingError('This ride was just assigned by someone else. Please refresh.', 409);

            return { vehicle: lockedVehicle, driver: lockedDriver };
        });

        const populated = await populateRide(Ride.findById(ride._id));
        await notifyRideAssigned(populated, driver, vehicle);

        res.status(200).json({
            success: true,
            message: `Vehicle ${vehicle.vehicleNumber} and driver ${driver.name} assigned`,
            ride: populated
        });
    } catch (error) {
        return handleBookingError(res, error, 'Assign error');
    }
};

// @desc    Change the vehicle and/or driver of an assigned ride
// @route   PUT /api/rides/:id/reassign
// @access  Private (Admin, PM)
const reassignDriverAndVehicle = async (req, res) => {
    try {
        const { driverId, vehicleId } = req.body;

        const ride = await Ride.findById(req.params.id)
            .populate('assignedDriver', DRIVER_FIELDS)
            .populate('assignedVehicle', VEHICLE_FIELDS);

        if (!ride) return fail(res, 404, 'Ride not found');
        if (ride.status !== 'assigned') return fail(res, 400, 'Only assigned rides can be reassigned');

        const oldDriver = ride.assignedDriver;
        const oldVehicle = ride.assignedVehicle;
        const { start, end } = rideSlot(ride);

        const { vehicle, driver } = await withBookingLocks({ vehicleId, driverId }, async (lockedVehicle, lockedDriver) => {
            // The ride itself is excluded, so keeping the same car or driver is fine
            await assertNoConflicts({ vehicle: lockedVehicle, driver: lockedDriver, start, end, excludeRideId: ride._id });

            const updated = await Ride.findOneAndUpdate(
                { _id: ride._id, status: 'assigned' },
                {
                    $set: {
                        previousDriver: oldDriver?._id || null,
                        previousVehicle: oldVehicle?._id || null,
                        assignedDriver: lockedDriver._id,
                        assignedVehicle: lockedVehicle._id,
                        assignedBy: req.user._id,
                        scheduledStart: start,
                        scheduledEnd: end
                    }
                }
            );
            if (!updated) throw new BookingError('This ride was just changed by someone else. Please refresh.', 409);

            return { vehicle: lockedVehicle, driver: lockedDriver };
        });

        const populated = await populateRide(Ride.findById(ride._id));
        const driverChanged = oldDriver && oldDriver._id.toString() !== driver._id.toString();
        await notifyRideReassigned(populated, driver, vehicle, driverChanged ? oldDriver : null);

        res.status(200).json({
            success: true,
            message: 'Ride reassigned successfully. All parties have been notified.',
            ride: populated
        });
    } catch (error) {
        return handleBookingError(res, error, 'Reassign error');
    }
};

// @desc    Mark a ride completed. The ride's distance is added to the vehicle's
//          mileage (no odometer entry needed).
// @route   PUT /api/rides/:id/complete
// @access  Private (Admin, PM)
const completeRide = async (req, res) => {
    try {
        // Atomic status change so a double click can't add the mileage twice
        const ride = await Ride.findOneAndUpdate(
            { _id: req.params.id, status: { $in: ['assigned', 'in_progress'] } },
            { $set: { status: 'completed', endTime: new Date(), completedBy: req.user._id } },
            { returnDocument: 'after' }
        );

        if (!ride) {
            const exists = await Ride.findById(req.params.id).select('status');
            if (!exists) return fail(res, 404, 'Ride not found');
            return fail(res, 400, exists.status === 'completed'
                ? 'This ride is already completed'
                : 'Only assigned rides can be marked as completed');
        }

        const distance = Math.round((Number(ride.calculatedDistance) || 0) * 10) / 10;
        ride.actualDistance = distance;
        if (!ride.startTime) ride.startTime = ride.scheduledStart || null;
        await ride.save();

        await Promise.all([
            ride.assignedVehicle && Vehicle.updateOne(
                { _id: ride.assignedVehicle },
                { $inc: { totalMileage: distance, monthlyMileage: distance, totalRides: 1 }, $set: { updatedAt: new Date() } }
            ),
            ride.assignedDriver && Driver.updateOne(
                { _id: ride.assignedDriver },
                { $inc: { totalRides: 1, totalDistance: distance } }
            ),
            User.updateOne(
                { _id: ride.requester },
                { $inc: { totalRides: 1, totalDistance: distance } }
            )
        ]);

        const populated = await populateRide(Ride.findById(ride._id));
        await notifyRideCompleted(populated);

        res.status(200).json({
            success: true,
            message: 'Ride marked as completed',
            ride: populated,
            actualDistance: distance
        });
    } catch (error) {
        return serverError(res, 'Complete ride error', error);
    }
};

// @desc    Cancel ride (before approval)
// @route   PUT /api/rides/:id/cancel
// @access  Private (owner, Admin, PM)
const cancelRide = async (req, res) => {
    try {
        const ride = await Ride.findById(req.params.id);
        if (!ride) return fail(res, 404, 'Ride not found');

        if (ride.requester.toString() !== req.user._id.toString() && !isStaff(req.user)) {
            return fail(res, 403, 'Not authorized to cancel this ride');
        }

        const cancellableStatuses = ['pending', 'awaiting_pm', 'awaiting_admin'];
        if (!cancellableStatuses.includes(ride.status)) {
            return fail(res, 400, 'Ride can only be cancelled before it is approved');
        }

        ride.status = 'cancelled';
        await ride.save();

        res.status(200).json({ success: true, message: 'Ride cancelled successfully', ride });
    } catch (error) {
        return serverError(res, 'Cancel ride error', error);
    }
};

// @desc    Delete a pending / cancelled / rejected ride
// @route   DELETE /api/rides/:id
// @access  Private (owner, Admin, PM)
const deleteRide = async (req, res) => {
    try {
        const ride = await Ride.findById(req.params.id);
        if (!ride) return fail(res, 404, 'Ride not found');

        if (ride.requester.toString() !== req.user._id.toString() && !isStaff(req.user)) {
            return fail(res, 403, 'Not authorized to delete this ride');
        }

        const deletableStatuses = ['pending', 'awaiting_pm', 'awaiting_admin', 'cancelled', 'rejected'];
        if (!deletableStatuses.includes(ride.status)) {
            return fail(res, 400, 'Only pending, cancelled, or rejected rides can be deleted');
        }

        await Ride.findByIdAndDelete(req.params.id);
        res.status(200).json({ success: true, message: 'Ride request deleted successfully' });
    } catch (error) {
        return serverError(res, 'Delete ride error', error);
    }
};

// @desc    Requestor's own ride statistics
// @route   GET /api/rides/my-stats
// @access  Private
const getMyRideStats = async (req, res) => {
    try {
        const userId = req.user._id;

        const [totalRides, completedRides, pendingRides, distanceResult] = await Promise.all([
            Ride.countDocuments({ requester: userId }),
            Ride.countDocuments({ requester: userId, status: 'completed' }),
            Ride.countDocuments({
                requester: userId,
                status: { $in: ['pending', 'awaiting_pm', 'awaiting_admin', 'approved', 'assigned'] }
            }),
            Ride.aggregate([
                { $match: { requester: userId, status: 'completed' } },
                { $group: { _id: null, totalDistance: { $sum: { $ifNull: ['$actualDistance', '$calculatedDistance'] } } } }
            ])
        ]);

        const totalDistance = distanceResult.length > 0 ? distanceResult[0].totalDistance : 0;

        res.status(200).json({
            success: true,
            stats: {
                totalRides,
                completedRides,
                pendingRides,
                totalDistance: Math.round(totalDistance * 10) / 10
            }
        });
    } catch (error) {
        return serverError(res, 'Get stats error', error);
    }
};

/** Resolve the slot to check from ?rideId=, ?start&end, or legacy ?date&time */
const resolveSlotFromQuery = async (q) => {
    const rideId = q.rideId || q.excludeRideId;
    if (rideId && mongoose.isValidObjectId(rideId)) {
        const ride = await Ride.findById(rideId).select('scheduledDate scheduledTime scheduledEndTime scheduledStart scheduledEnd');
        if (ride && !q.start) {
            const slot = rideSlot(ride);
            return { ...slot, excludeRideId: ride._id };
        }
    }
    if (q.start && q.end) {
        const start = new Date(q.start);
        const end = new Date(q.end);
        if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
            throw new BookingError('start and end must be valid ISO date-times', 400);
        }
        if (end <= start) throw new BookingError('End time must be after the start time', 400);
        return { start, end, excludeRideId: rideId };
    }
    if (q.date && q.time) {
        const slot = rideSlot({ scheduledDate: q.date, scheduledTime: q.time, scheduledEndTime: q.endTime });
        if (!slot.start) throw new BookingError('Invalid date or time', 400);
        return { ...slot, excludeRideId: rideId };
    }
    throw new BookingError('Provide rideId, or start and end', 400);
};

// @desc    Vehicles and drivers flagged available / busy for a slot
// @route   GET /api/rides/availability?start=ISO&end=ISO[&excludeRideId=]  or  ?rideId=
// @access  Private (Admin, PM)
const getSlotAvailability = async (req, res) => {
    try {
        const slot = await resolveSlotFromQuery(req.query);
        const availability = await getAvailability(slot);
        res.status(200).json({ success: true, ...availability });
    } catch (error) {
        return handleBookingError(res, error, 'Availability error');
    }
};

// Backwards-compatible wrappers used by the old assignment form
const getAvailableDrivers = async (req, res) => {
    try {
        const slot = await resolveSlotFromQuery(req.query);
        const { drivers } = await getAvailability(slot);
        res.status(200).json({ success: true, drivers });
    } catch (error) {
        return handleBookingError(res, error, 'Get available drivers error');
    }
};

const getAvailableVehicles = async (req, res) => {
    try {
        const slot = await resolveSlotFromQuery(req.query);
        const { vehicles } = await getAvailability(slot);
        res.status(200).json({ success: true, vehicles });
    } catch (error) {
        return handleBookingError(res, error, 'Get available vehicles error');
    }
};

module.exports = {
    createRide,
    getRides,
    getRide,
    getRidesAwaitingPM,
    getRidesAwaitingAdmin,
    getRidesReadyForAssignment,
    pmApproveRide,
    pmRejectRide,
    adminApproveRide,
    adminRejectRide,
    assignDriverAndVehicle,
    reassignDriverAndVehicle,
    completeRide,
    cancelRide,
    deleteRide,
    getMyRideStats,
    getSlotAvailability,
    getAvailableDrivers,
    getAvailableVehicles
};
