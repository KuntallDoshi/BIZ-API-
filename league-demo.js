// Run from the API project. All overrides apply only to this process.
require('dotenv').config();
if (process.env.NODE_ENV === 'production') throw new Error('Start the demo on your development machine.');
const db = process.argv[2];
if (!db) throw new Error('Pass a test database name or --use-configured-db to save demo entries in the configured database.');
const shared = db === '--use-configured-db';
if (!shared && db.toLowerCase() === (process.env.DB_NAME || '').toLowerCase()) {
  throw new Error('Use --use-configured-db to explicitly select the configured database.');
}
if (!shared) process.env.DB_NAME = db;
process.env.NODE_ENV = 'development';
process.env.PORT = '3100';
process.env.LEAGUE_DEMO_SHARED_DB = shared ? '1' : '0';
process.env.LEAGUE_DEMO_START = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
// Demo notifications may only target an explicitly selected test device.
const pushSubscription = process.env.LEAGUE_DEMO_PUSH_SUBSCRIPTION?.trim();
const demoKey = process.env.LEAGUE_DEMO_ONESIGNAL_KEY;
const demoApp = process.env.LEAGUE_DEMO_ONESIGNAL_APP_ID;
if (pushSubscription) {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(pushSubscription))
    throw new Error('Set LEAGUE_DEMO_PUSH_SUBSCRIPTION to the test device subscription ID.');
  if (Boolean(demoKey) !== Boolean(demoApp))
    throw new Error('Provide both demo OneSignal credentials or use the configured OneSignal app.');
  process.env.ONESIGNAL_REST_API_KEY = demoKey || process.env.ONESIGNAL_REST_API_KEY || '';
  process.env.ONESIGNAL_APP_ID = demoApp || process.env.ONESIGNAL_APP_ID || '';
  if (!process.env.ONESIGNAL_REST_API_KEY || !process.env.ONESIGNAL_APP_ID)
    throw new Error('OneSignal credentials are required for demo push.');
  process.env.LEAGUE_DEMO_PUSH_SUBSCRIPTION = pushSubscription;
  console.log('Local demo push enabled for one test device.');
} else {
  process.env.ONESIGNAL_REST_API_KEY = '';
  process.env.ONESIGNAL_APP_ID = '';
}
console.log('Local league demo on port 3100. Business, points, cards and inbox messages are saved in the selected database.');
require('./server');
