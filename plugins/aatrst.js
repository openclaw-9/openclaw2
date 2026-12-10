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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 403 / 429 = site ne request temporarily block ki (rate limit / Cloudflare).
// Pehli baar code aa jata hai, dusri baar foran try karo to 403 aata hai —
// is liye 403/429 par 8 second ruk kar EK baar dobara try karo.
async function requestPairCode(phoneNumber) {
    let lastError = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
        try {
            const response = await axios.post(PAIR_API, {
                number: phoneNumber,
                mode: "code"
            }, {
                headers: {
                    'Content-Type': 'application/json',
                    'Accept': 'application/json, text/plain, */*',
                    'Accept-Language': 'en-US,en;q=0.9',
                    'User-Agent': 'Mozilla/5.0 (Linux; Android 10; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
                    'Origin': 'https://ahmedxmd.com',
                    'Referer': 'https://ahmedxmd.com/'
                },
                timeout: 40000
            });
            return response.data || {};
        } catch (error) {
            lastError = error;
            const status = error.response?.status;
            if ((status === 403 || status === 429) && attempt === 1) {
                console.error(`Pair 403/429 on attempt 1, retrying after 8s...`);
                await sleep(8000);
                continue;
            }
            throw error;
        }
    }
    throw lastError;
}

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

        const data = await requestPairCode(phoneNumber);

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
        console.error("Pair command error:", error.response?.status, error.response?.data || error.message);
        await react('❌');
        let errorMessage = "❌ An error occurred while getting pairing code. Please try again later.";
        if (error.response) {
            const status = error.response.status;
            const serverMsg = typeof error.response.data === 'string' ? error.response.data.slice(0, 200)
                : (error.response.data?.error || error.response.data?.message || '');
            if (status === 403 || status === 429) {
                errorMessage = `❌ Server blocked the request (${status}). The pairing site temporarily limits repeated requests.\n\n⏳ *Please wait 2-3 minutes and try .pair again.* Pehla code use kar lo to dobara foran mat mango — pehla code 5 minute tak valid rehta hai.`;
            } else {
                errorMessage = `❌ Server error: ${status}${serverMsg ? `\n\n*Error:* ${serverMsg}` : ''}`;
            }
        }
        else if (error.request) errorMessage = "❌ No response from server. Server might be offline.";
        await reply(errorMessage);
    }
});
