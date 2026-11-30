const express = require('express');
const router = express.Router();
const {
    getUsers,
    getUser,
    createUser,
    updateUser,
    deleteUser,
    resetUserPassword,
    getUserCounts
} = require('../controllers/userController');
const { protect } = require('../middleware/authMiddleware');
const { requireRole } = require('../middleware/roleMiddleware');

const staff = requireRole('admin'); // Administrator and Project Manager
const { validateCreateUser, handleValidationErrors } = require('../utils/validators');

// ✅ All routes require authentication
router.use(protect);

// ✅ UPDATED: Admin + PM have FULL access to all user operations
router.get('/', staff, getUsers);
router.get('/counts', staff, getUserCounts);
// Drivers moved to /api/drivers (they are a resource, not user accounts)

// ✅ UPDATED: PM can now CREATE users
router.post('/', staff, validateCreateUser, handleValidationErrors, createUser);

// ✅ UPDATED: PM can now view/edit/delete individual users
router.get('/:id', staff, getUser);
router.put('/:id', staff, updateUser);
router.delete('/:id', staff, deleteUser);
router.put('/:id/reset-password', staff, resetUserPassword);

module.exports = router;
