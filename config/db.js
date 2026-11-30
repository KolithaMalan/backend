// backend/config/db.js
const mongoose = require('mongoose');

const MAX_RETRY_DELAY_MS = 30000;

// Connection options tuned for a long-running server on Railway.
// The driver reconnects automatically after a dropped connection;
// these settings control how long it waits and how many sockets it keeps.
const options = {
    maxPoolSize: Number(process.env.MONGO_MAX_POOL_SIZE) || 10,
    minPoolSize: 1,
    serverSelectionTimeoutMS: 10000, // fail a query after 10s if no server is reachable
    socketTimeoutMS: 45000,
    heartbeatFrequencyMS: 10000,
    retryWrites: true
};

let listenersAttached = false;

const attachListeners = () => {
    if (listenersAttached) return;
    listenersAttached = true;

    const conn = mongoose.connection;
    conn.on('connected', () => console.log(`✅ MongoDB connected: ${conn.host}/${conn.name}`));
    conn.on('reconnected', () => console.log('🔁 MongoDB reconnected'));
    conn.on('disconnected', () => console.warn('⚠️  MongoDB disconnected - driver will try to reconnect'));
    // Log only: never throw from here, an 'error' event must not crash the process
    conn.on('error', (err) => console.error(`❌ MongoDB error: ${err.message}`));
};

/**
 * Connect to MongoDB, retrying with exponential backoff instead of exiting.
 * Resolves once the first connection succeeds.
 */
const connectDB = async () => {
    const uri = process.env.MONGODB_URI;

    if (!uri) {
        // Without a URI there is nothing to retry; this is a configuration error.
        throw new Error('MONGODB_URI is not set. Add it to the Railway service variables.');
    }

    attachListeners();

    let attempt = 0;
    // eslint-disable-next-line no-constant-condition
    while (true) {
        attempt += 1;
        try {
            await mongoose.connect(uri, options);
            return mongoose.connection;
        } catch (error) {
            const delay = Math.min(1000 * 2 ** (attempt - 1), MAX_RETRY_DELAY_MS);
            console.error(`❌ MongoDB connection attempt ${attempt} failed: ${error.message}. Retrying in ${delay / 1000}s...`);
            await new Promise((resolve) => setTimeout(resolve, delay));
        }
    }
};

const isDBConnected = () => mongoose.connection.readyState === 1;

/** Ping the database; resolves true/false and never throws. */
const pingDB = async (timeoutMs = 3000) => {
    if (!isDBConnected()) return false;
    try {
        await Promise.race([
            mongoose.connection.db.admin().ping(),
            new Promise((_, reject) => setTimeout(() => reject(new Error('ping timeout')), timeoutMs))
        ]);
        return true;
    } catch {
        return false;
    }
};

const closeDB = async () => {
    // Mongoose 7+ removed the callback form of close(); it returns a promise.
    await mongoose.connection.close(false);
};

module.exports = connectDB;
module.exports.connectDB = connectDB;
module.exports.isDBConnected = isDBConnected;
module.exports.pingDB = pingDB;
module.exports.closeDB = closeDB;
