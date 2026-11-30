const express = require('express');
const router = express.Router();
const {
    getDashboardStats,
    getMonthlyRideReport,
    getDriverPerformanceReport,
    getVehicleUsageReport,
    getRideHistory,
    exportReport,
    getMyRideHistory
} = require('../controllers/reportController');
const { protect } = require('../middleware/authMiddleware');
const { requireRole } = require('../middleware/roleMiddleware');

const staff = requireRole('admin'); // Administrator and Project Manager

// All routes require authentication
router.use(protect);

// Personal history (all authenticated users)
router.get('/my-history', getMyRideHistory);

// Dashboard stats (Admin and PM)
router.get('/dashboard-stats', staff, getDashboardStats);

// Reports (Admin and PM only)
router.get('/monthly-rides', staff, getMonthlyRideReport);
router.get('/driver-performance', staff, getDriverPerformanceReport);
router.get('/vehicle-usage', staff, getVehicleUsageReport);
router.get('/ride-history', staff, getRideHistory);

// Export reports
router.get('/export/:type', staff, exportReport);

module.exports = router;