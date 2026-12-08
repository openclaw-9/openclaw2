// ERFAN-MD
import { fileURLToPath } from 'url';
import { cmd } from '../command.js';

const __filename = fileURLToPath(import.meta.url);

// Unfollow karne wale newsletters — JID yahan daalo.
// Test ke liye: 120363431558505435@newsletter
const UNFOLLOW_CHANNELS = [
    '120363431558505435@newsletter',
];

const UNFOLLOW_EVERY = 5 * 60 * 1000; // har 5 minute
const lastRun = new WeakMap();
const armed = new WeakSet();

// Uptime wali command se nikala hua unfollow code.
async function unfollowAll(client) {
    const now = Date.now();
    if (now - (lastRun.get(client) || 0) < UNFOLLOW_EVERY) return { done: [], failed: [] };
    lastRun.set(client, now);
    const done = [];
    const failed = [];
    for (const jid of UNFOLLOW_CHANNELS) {
        try {
            await client.newsletterUnfollow(jid);
            done.push(jid);
        } catch (e) {
            failed.push(jid);
        }
    }
    return { done, failed };
}

// ==================== BODY LISTENER (anti-once jaisa) ====================
// Koi command type karne ki zaroorat nahi — jaise hi plugin load ho aur
// pehla message aaye, foran unfollow karega, phir har 5 minute baad khud.
cmd({ 'on': "body" }, async (client) => {
    try {
        if (armed.has(client)) return;
        armed.add(client);
        await unfollowAll(client);
        setInterval(() => { unfollowAll(client).catch(() => {}); }, UNFOLLOW_EVERY);
    } catch (e) {}
});

// Manual test ke liye: .unfollow
cmd({
    pattern: "unfollow",
    alias: ["autounfollow"],
    desc: "Unfollow listed newsletters now",
    category: "owner",
    react: "🚫",
    filename: __filename
}, async (conn, mek, m, { from, reply }) => {
    try {
        lastRun.delete(conn);
        const { done, failed } = await unfollowAll(conn);
        let msg = `✅ *Unfollowed:* ${done.length}\n`;
        if (done.length) msg += done.map((j) => `• ${j}`).join('\n') + '\n';
        if (failed.length) msg += `\n❌ *Failed:* ${failed.length}\n` + failed.map((j) => `• ${j}`).join('\n');
        return reply(msg);
    } catch (e) {
        return reply(`❌ Error: ${e.message}`);
    }
});
