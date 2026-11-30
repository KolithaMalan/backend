const mongoose = require('mongoose');

// A driver is a bookable resource (like a vehicle), not a user who logs in.
// Drivers migrated from the old 'driver' user accounts keep their original _id,
// so existing rides that reference them still resolve.
const driverSchema = new mongoose.Schema({
    name: {
        type: String,
        required: [true, 'Driver name is required'],
        trim: true,
        maxlength: [50, 'Name cannot exceed 50 characters']
    },
    phone: {
        type: String,
        required: [true, 'Phone number is required'],
        trim: true,
        match: [/^0\d{9}$/, 'Please provide a valid Sri Lankan phone number (e.g. 0771234567)']
    },
    email: {
        type: String,
        trim: true,
        lowercase: true,
        default: null
    },
    licenseNumber: {
        type: String,
        trim: true,
        default: null
    },
    notes: {
        type: String,
        trim: true,
        maxlength: 500,
        default: ''
    },
    // Inactive drivers can't be assigned. Removing a driver deactivates it so
    // old rides keep showing the driver's name.
    isActive: {
        type: Boolean,
        default: true
    },
    totalRides: {
        type: Number,
        default: 0
    },
    totalDistance: {
        type: Number,
        default: 0
    },
    migratedFromUser: {
        type: Boolean,
        default: false
    },
    // Short-lived lock used while assigning, so two people can't book the same
    // driver at the same moment (see services/bookingService.js)
    bookingLock: {
        token: { type: String, default: null },
        expiresAt: { type: Date, default: null }
    }
}, { timestamps: true });

driverSchema.index({ isActive: 1, name: 1 });

driverSchema.set('toJSON', {
    transform: (doc, ret) => {
        delete ret.bookingLock;
        return ret;
    }
});

module.exports = mongoose.model('Driver', driverSchema);
