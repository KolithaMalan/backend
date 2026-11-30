#!/usr/bin/env node
// Run pending data migrations.
//   npm run migrate -- --dry-run     show what would change, change nothing
//   npm run migrate                  apply pending migrations
// On Railway:  railway run npm run migrate -- --dry-run   (then without --dry-run)
require('dotenv').config();
const mongoose = require('mongoose');
const { migrations } = require('./migrations');

const dryRun = process.argv.includes('--dry-run');
const log = (msg) => console.log(msg);

const main = async () => {
    if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is not set');

    await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 15000 });
    console.log(`🔌 Connected to ${mongoose.connection.host}/${mongoose.connection.name}${dryRun ? '  (DRY RUN - nothing will be changed)' : ''}\n`);

    const applied = mongoose.connection.db.collection('migrations');

    for (const m of migrations) {
        const done = await applied.findOne({ _id: m.id });
        if (done) {
            console.log(`✔ ${m.id} already applied on ${done.appliedAt.toISOString()}`);
            continue;
        }

        console.log(`▶ ${m.id}: ${m.description}`);
        const result = await m.run({ dryRun, log: (msg) => log(`    ${msg}`) });

        if (!dryRun) {
            await applied.insertOne({ _id: m.id, appliedAt: new Date(), result });
            console.log(`✅ ${m.id} applied\n`);
        } else {
            console.log('');
        }
    }

    console.log(dryRun ? 'Dry run finished. Run again without --dry-run to apply.' : 'All migrations applied.');
};

main()
    .then(() => mongoose.connection.close())
    .then(() => process.exit(0))
    .catch(async (err) => {
        console.error('❌ Migration failed:', err);
        await mongoose.connection.close().catch(() => {});
        process.exit(1);
    });
