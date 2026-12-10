// ERFAN-MD — PAIR ONLY
// Endpoint khud nikala gaya: https://ahmedxmd.com/
// Site ke JS bundle se: POST /api/pair/start  { number, mode: "code" }
// Response: { state: "code", code, hostApp } | { state: "already_connected", hostApp }
//           | { state: "no_host" } | { error }
// NOTE: ye code AHMED XMD ke server (hostApp: ahmedxmd-live-*) se aata hai,
// is liye is code se WhatsApp link hoga to AHMED XMD bot chalega, Erfan MD nahi.
// Test (dummy numbers, 10 Dec 2026): 3/3 baar HTTP 200, code AHMEDXMD / AHM3DXMD
// pattern mein aaya — branded/custom code lagta hai, WhatsApp par live test baaki hai.
import { fileURLToPath } from 'url';
import { cmd } from '../command.js';
import axios from 'axios';
import { lidToPhone } from '../lib/functions.js';

const __filename = fileURLToPath(import.meta.url);

const PAIR_API = 'https://ahmedxmd.com/api/pair/start';

// ═══════════════════════════════════════════
// PAIR COMMAND
// ═══════════════════════════════════════════
cmd({
    pattern: "xpair",
    alias: ["getpair", "clonebot"],
    react: "✅",
    desc: "Get pairing code for bot",
    category: "owner",
    use: ".pair 923427582XXX",
    filename: __filename
}, async (conn, mek, m, { from, args, q, sender, senderNumber, reply, react }) => {
    try {
        await react('⏳');
        let phoneNumber;
        if (args[0]) {
            phoneNumber = args[0].trim().replace(/[^0-9]/g, '');
        } else {
            if (sender.includes('@lid')) {
                try {
                    const convertedNumber = await lidToPhone(conn, sender);
                    phoneNumber = convertedNumber ? convertedNumber.replace(/[^0-9]/g, '') : senderNumber;
                } catch (e) {
                    phoneNumber = senderNumber;
                }
            } else {
                phoneNumber = senderNumber;
            }
        }

        if (!phoneNumber || phoneNumber.length < 10 || phoneNumber.length > 15) {
            await react('❌');
            return reply(`❌ Please provide a valid phone number without +\n\n📌 *Usage:* .pair 923427582XXX`);
        }

        const response = await axios.post(PAIR_API, {
            number: phoneNumber,
            mode: "code"
        }, {
            headers: {
                'Content-Type': 'application/json',
                'User-Agent': 'Mozilla/5.0 (Linux; Android 10; Mobile)',
                'Origin': 'https://ahmedxmd.com',
                'Referer': 'https://ahmedxmd.com/'
            },
            timeout: 40000
        });

        const data = response.data || {};

        if (data.state === "already_connected") {
            await react('❌');
            return reply("❌ Ye number pehle se connected hai. Pehle us ko WhatsApp > Linked Devices se remove karo, phir dobara .pair karo.");
        }

        if (data.state === "no_host") {
            await react('❌');
            return reply("❌ All servers are busy right now. Please try again in a minute.");
        }

        if (data.state !== "code" || !data.code) {
            await react('❌');
            return reply(`❌ Failed to retrieve pairing code. Please try again later.${data.error ? `\n\n*Error:* ${data.error}` : ''}`);
        }

        const pairingCode = String(data.code).trim();
        await react('✅');
        await reply(`> *PAIRING CODE*\n\n*Your pairing code is:* ${pairingCode}`);
        await reply(pairingCode);

    } catch (error) {
        console.error("Pair command error:", error);
        await react('❌');
        let errorMessage = "❌ An error occurred while getting pairing code. Please try again later.";
        if (error.response) errorMessage = `❌ Server error: ${error.response.status}`;
        else if (error.request) errorMessage = "❌ No response from server. Server might be offline.";
        await reply(errorMessage);
    }
});
