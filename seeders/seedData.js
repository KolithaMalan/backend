// Seeds the system accounts and initial vehicles. Safe to re-run: existing
// records are left untouched. Passwords come from the environment, never code.
//   SEED_PM_PASSWORD=... SEED_ADMIN_PASSWORD=... npm run seed
require('dotenv').config();
const mongoose = require('mongoose');
const User = require('../models/User');
const Vehicle = require('../models/Vehicle');
const config = require('../config/config');

const seedSystemUser = async (data, password, label) => {
    const existing = await User.findOne({ email: data.email });
    if (existing) {
        console.log(`ℹ️  ${label} already exists`);
        return;
    }
    if (!password) {
        console.warn(`⚠️  ${label} not created: set ${label === 'Project Manager' ? 'SEED_PM_PASSWORD' : 'SEED_ADMIN_PASSWORD'}`);
        return;
    }
    await User.create({ ...data, password, isHardcoded: true, status: 'available' });
    console.log(`✅ ${label} created (${data.email})`);
};

const seedDatabase = async () => {
    try {
        await mongoose.connect(process.env.MONGODB_URI);
        console.log('🔌 Connected to MongoDB');

        await seedSystemUser(config.HARDCODED_USERS.PROJECT_MANAGER, process.env.SEED_PM_PASSWORD, 'Project Manager');
        await seedSystemUser(config.HARDCODED_USERS.ADMIN, process.env.SEED_ADMIN_PASSWORD, 'Admin');

        for (const vehicleData of config.INITIAL_VEHICLES) {
            const existing = await Vehicle.findOne({ vehicleNumber: vehicleData.vehicleNumber });
            if (existing) {
                console.log(`ℹ️  Vehicle ${vehicleData.vehicleNumber} already exists`);
                continue;
            }
            await Vehicle.create({ ...vehicleData, isActive: true });
            console.log(`✅ Vehicle ${vehicleData.vehicleNumber} created`);
        }

        console.log('🎉 Seeding completed. Drivers are added from the dashboard (Drivers tab).');
        await mongoose.connection.close();
        process.exit(0);
    } catch (error) {
        console.error('❌ Seeding error:', error);
        process.exit(1);
    }
};

seedDatabase();
