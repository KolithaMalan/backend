const express = require('express');
const router = express.Router();
const {
    getDrivers,
    getDriver,
    createDriver,
    updateDriver,
    deleteDriver,
    getDriverStats,
    validateIdParam
} = require('../controllers/driverController');
const { protect } = require('../middleware/authMiddleware');
const { requireRole } = require('../middleware/roleMiddleware');
const { validateDriver, handleValidationErrors } = require('../utils/validators');

router.param('id', validateIdParam);

// Drivers are a resource managed by the Administrator and the Project Manager
router.use(protect, requireRole('admin'));

router.get('/', getDrivers);
router.post('/', validateDriver, handleValidationErrors, createDriver);
router.get('/:id/stats', getDriverStats);
router.get('/:id', getDriver);
router.put('/:id', updateDriver);
router.delete('/:id', deleteDriver);

module.exports = router;
