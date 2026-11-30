// backend/server.js
require('dotenv').config();

const express = require('express');
const helmet = require('helmet');
const morgan = require('morgan');
const cookieParser = require('cookie-parser');
const cors = require('cors');
const { connectDB, isDBConnected, pingDB, closeDB } = require('./config/db');

// Import routes
const authRoutes = require('./routes/authRoutes');
const rideRoutes = require('./routes/rideRoutes');
const userRoutes = require('./routes/userRoutes');
const vehicleRoutes = require('./routes/vehicleRoutes');
const reportRoutes = require('./routes/reportRoutes');
const notificationRoutes = require('./routes/notificationRoutes');
const trackingRoutes = require('./routes/trackingRoutes');
const driverRoutes = require('./routes/driverRoutes');
const { protect } = require('./middleware/authMiddleware');
const { requireRole } = require('./middleware/roleMiddleware');
const { getSlotAvailability } = require('./controllers/rideController');

const NODE_ENV = process.env.NODE_ENV || 'development';
const IS_PROD = NODE_ENV === 'production';

// ---------------------------------------------------------------
// Process-level safety nets. Registered first so nothing slips past.
// ---------------------------------------------------------------

// A rejected promise nobody awaited (e.g. a background email) must NOT take
// the whole API down. Log it loudly and keep serving requests.
process.on('unhandledRejection', (reason) => {
    const err = reason instanceof Error ? reason : new Error(String(reason));
    console.error('❌ Unhandled promise rejection (server keeps running):', err.stack || err.message);
});

// After an uncaught exception the process state is unknown, so we log and exit.
// Railway's ON_FAILURE restart policy (railway.json) brings the service back.
process.on('uncaughtException', (err) => {
    console.error('💥 Uncaught exception - exiting so Railway can restart the service:', err.stack || err.message);
    process.exit(1);
});

// ---------------------------------------------------------------
// Environment check (log only - never print secret values)
// ---------------------------------------------------------------
const REQUIRED_ENV = ['MONGODB_URI', 'JWT_SECRET'];
const RECOMMENDED_ENV = ['NODE_ENV', 'JWT_EXPIRE', 'FRONTEND_URL'];
const missingRequired = REQUIRED_ENV.filter((k) => !process.env[k]);
const missingRecommended = RECOMMENDED_ENV.filter((k) => !process.env[k]);

if (missingRequired.length) {
    console.error(`❌ Missing required environment variables: ${missingRequired.join(', ')}`);
    process.exit(1); // configuration error: restarting won't help, fail fast and visibly
}
if (missingRecommended.length) {
    console.warn(`⚠️  Missing recommended environment variables: ${missingRecommended.join(', ')}`);
}

const app = express();

// Railway sits behind a proxy; needed for correct client IPs and secure cookies
app.set('trust proxy', 1);

// Security Middleware
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));

// CORS configuration
const allowedOrigins = [
    'http://localhost:3000',
    'http://localhost:5173',
    'http://127.0.0.1:3000',
    'http://127.0.0.1:5173',
    'https://vehicle-managment.vercel.app',
    ...(process.env.FRONTEND_URL || '').split(',').map((s) => s.trim())
].filter(Boolean);

const corsOptions = {
    origin(origin, callback) {
        if (!origin) return callback(null, true);
        if (origin.endsWith('.vercel.app') || allowedOrigins.includes(origin)) {
            return callback(null, true);
        }
        console.warn(`❌ CORS blocked origin: ${origin}`);
        const err = new Error('Not allowed by CORS');
        err.statusCode = 403;
        return callback(err);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Accept'],
    exposedHeaders: ['Content-Range', 'X-Content-Range'],
    optionsSuccessStatus: 200,
    maxAge: 86400
};

app.use(cors(corsOptions));

// Body parser
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));
app.use(cookieParser());

// Logging (skip health checks so Railway's probes don't flood the logs)
app.use(morgan(IS_PROD ? 'combined' : 'dev', {
    skip: (req) => req.path === '/health' || req.path === '/api/health'
}));

// ---------------------------------------------------------------
// Health checks
// ---------------------------------------------------------------
const healthHandler = async (req, res) => {
    const dbOk = await pingDB();
    res.status(dbOk ? 200 : 503).json({
        success: dbOk,
        status: dbOk ? 'ok' : 'degraded',
        database: dbOk ? 'connected' : 'unavailable',
        environment: NODE_ENV,
        uptime: Math.round(process.uptime()),
        memoryMB: Math.round(process.memoryUsage().rss / 1024 / 1024),
        timestamp: new Date().toISOString()
    });
};
app.get('/health', healthHandler);      // Railway health check path
app.get('/api/health', healthHandler);  // kept for backwards compatibility

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/rides', rideRoutes);
app.use('/api/users', userRoutes);
app.use('/api/vehicles', vehicleRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/tracking', trackingRoutes);
app.use('/api/drivers', driverRoutes);
// GET /api/availability?start=ISO&end=ISO[&excludeRideId=]  (also at /api/rides/availability)
app.get('/api/availability', protect, requireRole('admin'), getSlotAvailability);

// Root endpoint
app.get('/', (req, res) => {
    res.status(200).json({
        success: true,
        message: 'RideManager API',
        version: '2.0.0',
        endpoints: {
            health: '/health',
            auth: '/api/auth',
            rides: '/api/rides',
            users: '/api/users',
            vehicles: '/api/vehicles',
            reports: '/api/reports',
            notifications: '/api/notifications',
            tracking: '/api/tracking',
            drivers: '/api/drivers',
            availability: '/api/availability'
        }
    });
});

// 404 Handler
app.use((req, res) => {
    res.status(404).json({
        success: false,
        message: `Route ${req.method} ${req.originalUrl} not found`
    });
});

// Global error handler. Express 5 forwards errors thrown in async handlers here,
// so one failing request returns a 4xx/5xx instead of killing the server.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
    let status = err.statusCode || err.status || 500;
    let message = err.message || 'Internal Server Error';

    if (err.name === 'CastError') {
        status = 400;
        message = `Invalid ${err.path}: ${err.value}`;
    } else if (err.name === 'ValidationError') {
        status = 400;
        message = Object.values(err.errors || {}).map((e) => e.message).join(', ') || message;
    } else if (err.type === 'entity.parse.failed') {
        status = 400;
        message = 'Invalid JSON body';
    } else if (err.code === 11000) {
        status = 409;
        message = 'A record with that value already exists';
    }

    console.error(`❌ ${req.method} ${req.originalUrl} -> ${status}: ${err.message}`);
    if (status >= 500) console.error(err.stack);

    if (res.headersSent) return;
    res.status(status).json({
        success: false,
        message: status >= 500 && IS_PROD ? 'Internal Server Error' : message,
        ...(!IS_PROD && { stack: err.stack })
    });
});

// ---------------------------------------------------------------
// Startup
// ---------------------------------------------------------------
const PORT = Number(process.env.PORT) || 5000;
const HOST = '0.0.0.0';

const server = app.listen(PORT, HOST, () => {
    console.log('==================================================');
    console.log(' RideManager API starting');
    console.log(`  Port:         ${PORT} (host ${HOST})`);
    console.log(`  Environment:  ${NODE_ENV}`);
    console.log(`  Node:         ${process.version}`);
    console.log(`  Frontend URL: ${process.env.FRONTEND_URL || 'not set'}`);
    console.log(`  JWT secret:   ${process.env.JWT_SECRET ? 'set' : 'NOT SET'}`);
    console.log(`  Email:        ${process.env.GMAIL_REFRESH_TOKEN ? 'Gmail API configured' : 'not configured'}`);
    console.log(`  SMS:          ${process.env.NOTIFY_API_KEY ? 'Notify.lk configured' : 'not configured'}`);
    console.log(`  Tracking API: ${process.env.ORONLANKA_API_KEY ? 'configured' : 'not configured'}`);
    console.log('==================================================');
});

// Keep-alive must exceed the proxy's idle timeout to avoid dropped connections
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

server.on('error', (err) => {
    console.error(`💥 HTTP server error: ${err.message}`);
    process.exit(1);
});

connectDB()
    .then(async () => {
        console.log('✅ Database ready - API fully operational');
        // Safety net: give older rides a time slot so double-booking checks
        // see them. Additive and idempotent; a failure here is logged, not fatal.
        try {
            const { backfillRideSlots } = require('./migrations/migrations');
            const result = await backfillRideSlots.run({ dryRun: false, log: () => {} });
            if (result.updated) console.log(`🗓️  Backfilled time slots on ${result.updated} existing ride(s)`);
        } catch (err) {
            console.error(`⚠️  Ride slot backfill failed (continuing): ${err.message}`);
        }
    })
    .catch((err) => {
        console.error(`💥 Database setup failed: ${err.message}`);
        process.exit(1);
    });

// ---------------------------------------------------------------
// Graceful shutdown (Railway sends SIGTERM on redeploy)
// ---------------------------------------------------------------
let shuttingDown = false;
const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`👋 ${signal} received - shutting down gracefully...`);

    // Force-exit if connections don't drain in time
    setTimeout(() => {
        console.error('⏱️  Shutdown timed out - forcing exit');
        process.exit(1);
    }, 10000).unref();

    server.close(async () => {
        console.log('💤 HTTP server closed');
        try {
            if (isDBConnected()) await closeDB();
            console.log('💤 MongoDB connection closed');
        } catch (err) {
            console.error(`Error closing MongoDB: ${err.message}`);
        }
        process.exit(0);
    });
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

module.exports = app;
