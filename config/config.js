module.exports = {
    // Ride distance threshold for PM approval
    PM_APPROVAL_THRESHOLD_KM: 15,

    // Maximum pending rides per user
    MAX_PENDING_RIDES_USER: 3,

    // Booking window (in days)
    MAX_ADVANCE_BOOKING_DAYS: 14,

    // Roles (Driver is no longer a login role - drivers are a resource, see models/Driver.js)
    ROLES: {
        USER: 'user',
        ADMIN: 'admin',
        PROJECT_MANAGER: 'project_manager'
    },

    // Role hierarchy: a higher level passes every check for a lower level.
    // Project Manager > Administrator (Receptionist) > Requestor
    ROLE_LEVELS: {
        user: 1,
        admin: 2,
        project_manager: 3
    },

    // Requests older than this (by createdAt) are hidden from the Admin / PM dashboards.
    // Nothing is deleted - reports and exports still use the full history.
    DASHBOARD_VISIBLE_DAYS: 30,

    // Ride statuses during which an assigned vehicle and driver are booked for the slot
    BLOCKING_RIDE_STATUSES: ['assigned', 'in_progress'],

    // Used to fill in an end time for rides created before end times existed
    LEGACY_RIDE_DURATION_MINUTES: 120,

    // All scheduled dates/times are entered in Sri Lanka time (no DST)
    APP_UTC_OFFSET: process.env.APP_UTC_OFFSET || '+05:30',

    // Ride statuses
    RIDE_STATUS: {
        PENDING: 'pending',
        AWAITING_PM: 'awaiting_pm',
        AWAITING_ADMIN: 'awaiting_admin',
        PM_APPROVED: 'pm_approved',
        APPROVED: 'approved',
        ASSIGNED: 'assigned',
        IN_PROGRESS: 'in_progress',
        COMPLETED: 'completed',
        REJECTED: 'rejected',
        CANCELLED: 'cancelled'
    },

    // Vehicle statuses
    VEHICLE_STATUS: {
        AVAILABLE: 'available',
        BUSY: 'busy',
        MAINTENANCE: 'maintenance'
    },

    // Ride types
    RIDE_TYPE: {
        ONE_WAY: 'one_way',
        RETURN: 'return'
    },

    // System accounts. Passwords are NOT stored in code: the seeder reads
    // SEED_PM_PASSWORD / SEED_ADMIN_PASSWORD from the environment.
    HARDCODED_USERS: {
        PROJECT_MANAGER: {
            name: 'Amal Fernando',
            email: 'amal.fernando@ltl.lk',
            phone: '0777224705',
            role: 'project_manager'
        },
        ADMIN: {
            name: 'Theshani Malindya',
            email: 'receptionist.sobadhanavi@ltl.lk',
            phone: '0741615398',
            role: 'admin'
        }
    },

    // Initial Vehicles
    // abilashini ,  heshani
    INITIAL_VEHICLES: [
        { vehicleNumber: 'NB-1985', type: 'Car', status: 'available' },
        { vehicleNumber: 'PA-4473', type: 'Car', status: 'available' },
        { vehicleNumber: 'NC-3888', type: 'Car', status: 'available' },
        { vehicleNumber: 'KH-5330', type: 'Car', status: 'available' }
    ]
};
