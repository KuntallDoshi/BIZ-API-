const { poolPromise, sql } = require('../config/db');
const { normalizeSubscriptionId } = require('../features/notifications/pushSubscriptions');
const axios = require('axios');

const appId = process.env.ONESIGNAL_APP_ID;
const apiKey = process.env.ONESIGNAL_REST_API_KEY;
const localDemo = process.env.NODE_ENV === 'development' && Boolean(process.env.LEAGUE_DEMO_START);
const demoSubscription = normalizeSubscriptionId(process.env.LEAGUE_DEMO_PUSH_SUBSCRIPTION);
const maxSubscriptionsPerRequest = 20000;

async function sendPushToSubscriptions(ids, title, message, idempotencyKey) {
    if (!appId || !apiKey || (localDemo && !demoSubscription)) {
        console.warn('OneSignal push skipped: credentials or demo subscription are missing.');
        return { sent: false };
    }

    const subscriptions = [...new Set(ids.map(normalizeSubscriptionId).filter(id =>
        id && (!localDemo || id === demoSubscription)))];
    let sent = false;
    for (let offset = 0; offset < subscriptions.length; offset += maxSubscriptionsPerRequest) {
        const batch = subscriptions.slice(offset, offset + maxSubscriptionsPerRequest);
        try {
            const response = await axios.post('https://api.onesignal.com/notifications?c=push', {
                app_id: appId,
                target_channel: 'push',
                include_subscription_ids: batch,
                headings: { en: title },
                contents: { en: message },
                priority: 10,
                ...(idempotencyKey && offset === 0 ? { idempotency_key: idempotencyKey } : {}),
            }, {
                headers: { 'Content-Type': 'application/json', Authorization: 'Key ' + apiKey },
                timeout: 8000,
            });
            if (response.data?.id) {
                sent = true;
                if (response.data.errors) {
                    console.warn('OneSignal accepted a push but rejected some subscriptions.');
                }
            } else {
                console.warn('OneSignal accepted no devices for this push.');
            }
        } catch (error) {
            console.error('OneSignal push failed:', error.response?.status || error.code || 'request error');
        }
    }
    return { sent };
}

async function sendPushToMember(memberId, title, message, idempotencyKey) {
    try {
        const pool = await poolPromise;
        const { recordset } = await pool.request()
            .input('memberId', sql.Decimal(18, 0), memberId)
            .query(`SELECT DISTINCT p.PlayerID FROM dbo.tbl_OneSignalPlayers p
                WHERE p.MemberID = @memberId AND p.PlayerID IS NOT NULL
                  AND NOT EXISTS (SELECT 1 FROM dbo.tbl_OneSignalPlayers other
                    WHERE other.PlayerID = p.PlayerID AND other.MemberID <> p.MemberID)`);
        if (!recordset.some(row => normalizeSubscriptionId(row.PlayerID))) {
            console.warn('No unambiguous push subscription for member', memberId);
        }
        return await sendPushToSubscriptions(recordset.map(row => row.PlayerID), title, message, idempotencyKey);
    } catch (error) {
        console.error('Member push lookup failed:', error.message);
        return { sent: false };
    }
}

module.exports = { sendPushToMember, sendPushToSubscriptions };
