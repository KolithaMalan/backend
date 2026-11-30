const express = require('express');
const router = express.Router();
const {
    getAllVehiclesTracking,
    getVehicleTracking,
    getActiveRidesTracking,
    getTrackingStats,
    getRawTrackingData,
    getRideETA
} = require('../controllers/trackingController');
const { protect } = require('../middleware/authMiddleware');
const { requireRole } = require('../middleware/roleMiddleware');

const staff = requireRole('admin'); // Administrator and Project Manager

// All routes require authentication
router.use(protect);

// Get tracking statistics
router.get('/stats', staff, getTrackingStats);

// Get all vehicles with tracking data
router.get('/vehicles', staff, getAllVehiclesTracking);

// Get active rides with tracking
router.get('/active-rides', staff, getActiveRidesTracking);

// Get raw tracking data (admin only - for debugging)
router.get('/raw', staff, getRawTrackingData);

// Get single vehicle tracking
router.get('/vehicles/:id', staff, getVehicleTracking);

// Get ETA for a specific ride
router.get('/rides/:id/eta', staff, getRideETA);

module.exports = router;