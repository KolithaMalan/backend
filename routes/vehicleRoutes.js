const express = require('express');
const router = express.Router();
const {
    getVehicles,
    getVehicle,
    createVehicle,
    updateVehicle,
    deleteVehicle,
    getAvailableVehicles,
    getVehicleStats,
    getVehicleMileageSummary,
    resetMonthlyMileage,
    getVehicleCounts,
    setMaintenance
} = require('../controllers/vehicleController');
const { protect } = require('../middleware/authMiddleware');
const { requireRole } = require('../middleware/roleMiddleware');

const staff = requireRole('admin'); // Administrator and Project Manager

// ✅ All routes require authentication
router.use(protect);

// ✅ CRITICAL: Specific routes MUST come before :id routes

// ✅ Collection routes - Admin + PM have full access
router.get('/', staff, getVehicles);
router.post('/', staff, createVehicle); // ✅ PM can create

// ✅ Specific static routes
router.get('/available', staff, getAvailableVehicles);
router.get('/counts', staff, getVehicleCounts);
router.get('/mileage-summary', staff, getVehicleMileageSummary);
router.post('/reset-monthly-mileage', staff, resetMonthlyMileage); // ✅ PM can reset

// ✅ Routes with :id parameters (must come after static routes)
router.get('/:id/stats', staff, getVehicleStats);
router.put('/:id/maintenance', staff, setMaintenance); // ✅ PM can set maintenance

// ✅ Single resource routes - PM can edit/delete
router.get('/:id', staff, getVehicle);
router.put('/:id', staff, updateVehicle); // ✅ PM can update
router.delete('/:id', staff, deleteVehicle); // ✅ PM can delete

module.exports = router;
