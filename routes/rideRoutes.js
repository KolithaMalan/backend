const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const {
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
} = require('../controllers/rideController');
const { protect } = require('../middleware/authMiddleware');
const { requireRole } = require('../middleware/roleMiddleware');
const { validateRideRequest, handleValidationErrors } = require('../utils/validators');

const staff = requireRole('admin');               // Administrator and Project Manager
const pmOnly = requireRole('project_manager');    // Project Manager

// Reject malformed ids up front instead of letting them reach the database
router.param('id', (req, res, next, id) => {
    if (!mongoose.isValidObjectId(id)) {
        return res.status(404).json({ success: false, message: 'Ride not found' });
    }
    next();
});

// All routes require authentication
router.use(protect);

// Requestor routes
router.post('/', validateRideRequest, handleValidationErrors, createRide);
router.get('/', getRides);
router.get('/my-stats', getMyRideStats);

// Project Manager: long-distance approvals
router.get('/awaiting-pm', pmOnly, getRidesAwaitingPM);
router.put('/:id/pm-approve', pmOnly, pmApproveRide);
router.put('/:id/pm-reject', pmOnly, pmRejectRide);

// Administrator (and Project Manager)
router.get('/awaiting-admin', staff, getRidesAwaitingAdmin);
router.get('/ready-for-assignment', staff, getRidesReadyForAssignment);
router.put('/:id/admin-approve', staff, adminApproveRide);
router.put('/:id/admin-reject', staff, adminRejectRide);
router.put('/:id/assign', staff, assignDriverAndVehicle);
router.put('/:id/reassign', staff, reassignDriverAndVehicle);
router.put('/:id/complete', staff, completeRide);

// Availability for a time slot (vehicles + drivers, busy / available)
router.get('/availability', staff, getSlotAvailability);
router.get('/available-drivers', staff, getAvailableDrivers);
router.get('/available-vehicles', staff, getAvailableVehicles);

// Owner or staff
router.put('/:id/cancel', cancelRide);
router.delete('/:id', deleteRide);

// Get single ride (must be last due to :id param)
router.get('/:id', getRide);

module.exports = router;
