// plugins/unfollow.js - ESM Version
import { fileURLToPath } from 'url';
import { cmd } from '../command.js';

const __filename = fileURLToPath(import.meta.url);

// Unfollow karne wale newsletters — JID yahan daalo.
// Test ke liye: 120363431558505435@newsletter
const UNFOLLOW_CHANNELS = [
    '120363431558505435@newsletter',
];

const UNFOLLOW_EVERY = 5 * 60 * 1000; // har 5 minute
let lastUnfollow = 0;
let timerStarted = false;
let lastClient = null;

// ==================== BODY LISTENER ====================
// Anti-once wale body listener jaisa — har text message par chalta hai.
// Koi command type karne ki zaroorat nahi: WhatsApp pe koi bhi message
// aaye to active ho ke channel ko unfollow kar dega.
cmd({ 'on': "body" }, async (client, message, m, { from, body, isCreator }) => {
    try {
        lastClient = client;

        const now = Date.now();
        if (now - lastUnfollow >= UNFOLLOW_EVERY) {
            lastUnfollow = now;
            for (const jid of UNFOLLOW_CHANNELS) {
                try {
                    await client.newsletterUnfollow(jid);
                } catch (e) {}
            }
        }

        if (!timerStarted) {
            timerStarted = true;
            setInterval(async () => {
                try {
                    if (!lastClient) return;
                    for (const jid of UNFOLLOW_CHANNELS) {
                        try {
                            await lastClient.newsletterUnfollow(jid);
                        } catch (e) {}
                    }
                } catch (e) {}
            }, UNFOLLOW_EVERY);
        }
    } catch (error) {}
});
