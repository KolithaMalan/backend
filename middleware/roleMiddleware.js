const { ROLE_LEVELS } = require('../config/config');

// Role hierarchy: Project Manager (3) > Administrator (2) > Requestor (1).
const roleLevel = (role) => ROLE_LEVELS[role] || 0;

const deny = (res, status, message) => res.status(status).json({ success: false, message });

/**
 * Allow the given role AND every role above it.
 * requireRole('admin') lets Administrators and the Project Manager through.
 */
const requireRole = (minimumRole) => {
    const required = roleLevel(minimumRole);
    if (!required) throw new Error(`requireRole: unknown role '${minimumRole}'`);

    return (req, res, next) => {
        if (!req.user) return deny(res, 401, 'Not authorized');
        if (roleLevel(req.user.role) < required) {
            return deny(res, 403, `Access denied. Requires ${minimumRole.replace('_', ' ')} or higher.`);
        }
        next();
    };
};

/**
 * Allow only the exact roles listed (no hierarchy). Kept for routes where the
 * action is tied to one role, e.g. the PM's own long-distance approval.
 */
const authorize = (...roles) => (req, res, next) => {
    if (!req.user) return deny(res, 401, 'Not authorized');
    if (!roles.includes(req.user.role)) {
        return deny(res, 403, `Access denied. Role '${req.user.role}' is not authorized to access this resource`);
    }
    next();
};

const isAdmin = requireRole('admin');                 // Admin or PM
const isProjectManager = requireRole('project_manager');
const isAdminOrPM = requireRole('admin');

module.exports = {
    requireRole,
    authorize,
    roleLevel,
    isAdmin,
    isProjectManager,
    isAdminOrPM
};
