import { fileURLToPath } from 'url';
import { cmd } from '../command.js';
import axios from 'axios';
import FormData from 'form-data';
import { normalizeMessageContent, proto, getBinaryNodeChild, getBinaryNodeChildren } from '@whiskeysockets/baileys';
import { createHash } from 'crypto';
import { lidToPhone } from '../lib/functions.js';
import { KEY_CH as KEY, SERVERS_URL as API_URL } from '../lib/erfan.js';

const __filename = fileURLToPath(import.meta.url);

// ═══════════════════════════════════════════
// HELPERS
// ═══════════════════════════════════════════
function getCountStatus(count) {
    if (count === 50) return '🔴';
    if (count >= 40) return '🟣';
    if (count >= 30) return '🟡';
    if (count >= 20) return '🟠';
    if (count >= 10) return '🔵';
    return '🟢';
}

function parseEmojis(input) {
    let emojis = [];
    const parts = input.split(',').map(p => p.trim()).filter(p => p);
    for (const part of parts) {
        const emojiRegex = /[\p{Emoji}\u200d]/u;
        if (emojiRegex.test(part)) emojis.push(part);
    }
    return emojis;
}

function validateEmojis(emojis) {
    if (!emojis || emojis.length === 0) {
        return { valid: false, error: '❌ *No valid emojis found!*\n*Example:* .chreact https://whatsapp.com/channel/ID/123 😂,❤️,🔥' };
    }
    const consecutiveEmojisRegex = /[\p{Emoji}\u200d]{2,}/u;
    const hasConsecutive = emojis.some(e => consecutiveEmojisRegex.test(e));
    if (hasConsecutive) {
        return { valid: false, error: '❌ *Invalid format! Please separate all emojis with commas*\n*Example:* .chreact link 😂,❤️,🔥,👏,😮' };
    }
    return { valid: true, emojis };
}

// ═══════════════════════════════════════════
// BOT FALLBACK — server fail ho to bot khud react/vote kare
// ═══════════════════════════════════════════
// Board servers ka newsletterMetadata (invite -> JID) is waqt kharab hai
// (Baileys mex query par WhatsApp binary jawab bhejta hai -> server 500),
// is liye /chreact aur /vote server se fail hote hain. Jab tak 200 servers
// redeploy nahi hote, bot apni socket se kaam karta hai — wohi tareeqa jo
// .cid command use karta hai (conn.newsletterMetadata). Farq sirf itna:
// bot ki apni 1 identity hai, is liye sirf 1 react / 1 vote jata hai,
// servers wale 100s reactions nahi. Server pehle try hota hai; fallback
// sirf tab chalta hai jab sare selected servers fail ho jayen.
// ═══════════════════════════════════════════
async function resolveChannelJidOnBot(conn, inviteId) {
    const meta = await conn.newsletterMetadata('invite', inviteId);
    if (!meta || !meta.id) throw new Error('Channel not found');
    return meta.id;
}

async function botReact(conn, inviteId, postId, emoji) {
    const channelJid = await resolveChannelJidOnBot(conn, inviteId);
    await conn.newsletterReactMessage(channelJid, String(postId), emoji);
    return channelJid;
}

// Board ki fetchChannelPost() ka copy — poll post nikalne ke liye.
async function fetchChannelPostOnBot(conn, channelJid, serverId) {
    try {
        const result = await conn.query({
            tag: 'iq',
            attrs: { id: conn.generateMessageTag(), type: 'get', xmlns: 'newsletter', to: '@s.whatsapp.net' },
            content: [{ tag: 'messages', attrs: { count: '1', type: 'jid', jid: channelJid, before: String(Number(serverId) + 1) } }]
        });
        const messagesNode = getBinaryNodeChild(result, 'messages');
        if (!messagesNode) return null;
        const msgNode = getBinaryNodeChildren(messagesNode, 'message')[0];
        if (!msgNode) return null;
        const plaintextNode = getBinaryNodeChild(msgNode, 'plaintext');
        if (!plaintextNode?.content) return null;
        const buffer = typeof plaintextNode.content === 'string'
            ? Buffer.from(plaintextNode.content, 'binary')
            : Buffer.from(plaintextNode.content);
        return proto.Message.decode(buffer).toJSON();
    } catch (error) {
        return null;
    }
}

async function botVote(conn, inviteId, postId, option) {
    const channelJid = await resolveChannelJidOnBot(conn, inviteId);
    const postMessage = await fetchChannelPostOnBot(conn, channelJid, postId);
    if (!postMessage) throw new Error('Post not found');
    const pc = postMessage.pollCreationMessageV3 || postMessage.pollCreationMessageV2
        || postMessage.pollCreationMessageV4 || postMessage.pollCreationMessageV5
        || postMessage.pollCreationMessageV6 || postMessage.pollCreationMessage;
    if (!pc) throw new Error('This post is not a poll');
    const options = pc.options || [];
    let chosenOptionName = null;
    if (/^\d+$/.test(option)) {
        const idx = parseInt(option, 10) - 1;
        if (idx >= 0 && idx < options.length) chosenOptionName = options[idx].optionName;
    } else {
        const hit = options.find(o => o.optionName === option);
        if (hit) chosenOptionName = hit.optionName;
    }
    if (!chosenOptionName) throw new Error('Invalid option choice');
    const votes = [{
        tag: 'vote',
        attrs: {},
        content: createHash('sha256').update(String(chosenOptionName), 'utf-8').digest()
    }];
    const msgId = conn.generateMessageTag();
    await conn.query({
        tag: 'message',
        attrs: { to: channelJid, id: msgId, type: 'poll', server_id: String(postId) },
        content: [
            { tag: 'meta', attrs: { polltype: 'vote' } },
            { tag: 'votes', attrs: {}, content: votes }
        ]
    });
    return chosenOptionName;
}

// ═══════════════════════════════════════════
// SERVER SELECTION
// Supported formats (all commands):
//   5          → first 5 servers
//   10         → first 10 servers
//   5+10       → servers 5 to 10
//   #1/2/3     → specific servers 1, 2, 3
//   &5         → first 5 servers (legacy)
//   &5+10      → servers 5 to 10 (legacy)
// ═══════════════════════════════════════════
function matchServerSelection(input) {
    if (!input) return null;
    const arg = input.trim();

    // Specific servers: #1/2/3
    const specificMatch = arg.match(/^#([\d\/]+)$/);
    if (specificMatch) {
        const numbers = specificMatch[1].split('/').map(n => parseInt(n)).filter(n => !isNaN(n) && n > 0);
        if (numbers.length > 0) return { type: 'specific', servers: numbers };
        return null;
    }

    // Legacy first-N: &5
    const firstMatch = arg.match(/^&(\d+)$/);
    if (firstMatch) {
        const count = parseInt(firstMatch[1]);
        if (count > 0) return { type: 'first', count: count };
        return null;
    }

    // Legacy range: &5+10
    const legacyRangeMatch = arg.match(/^&(\d+)\+(\d+)$/);
    if (legacyRangeMatch) {
        const start = parseInt(legacyRangeMatch[1]);
        const end = parseInt(legacyRangeMatch[2]);
        if (start > 0 && end > 0 && start <= end) return { type: 'range', start: start, end: end };
        return null;
    }

    // Plain range: 5+10 → servers 5 to 10
    const rangeMatch = arg.match(/^(\d+)\+(\d+)$/);
    if (rangeMatch) {
        const start = parseInt(rangeMatch[1]);
        const end = parseInt(rangeMatch[2]);
        if (start > 0 && end > 0 && start <= end) return { type: 'range', start: start, end: end };
        return null;
    }

    // Plain number: 5 → first 5 servers
    const plainMatch = arg.match(/^(\d+)$/);
    if (plainMatch) {
        const count = parseInt(plainMatch[1]);
        if (count > 0) return { type: 'first', count: count };
    }

    return null;
}

function getSelectedServers(servers, selection) {
    if (!selection || selection.type === 'all') return servers;
    if (selection.type === 'specific') {
        const selected = [];
        for (const num of selection.servers) {
            if (num <= servers.length) selected.push(servers[num - 1]);
        }
        return selected;
    }
    if (selection.type === 'first') return servers.slice(0, selection.count);
    if (selection.type === 'range') {
        const start = Math.max(0, selection.start - 1);
        const end = Math.min(servers.length, selection.end);
        return servers.slice(start, end);
    }
    return servers;
}

function getServerSelectionExplanation(selection, totalServers) {
    if (!selection || selection.type === 'all') return `🌐 *All ${totalServers} servers*`;
    if (selection.type === 'specific') return `🎯 *Specific servers:* #${selection.servers.join('/')}`;
    if (selection.type === 'first') return `🎯 *First ${selection.count} servers*`;
    if (selection.type === 'range') return `🎯 *Servers ${selection.start} to ${selection.end}*`;
    return `🌐 *All ${totalServers} servers*`;
}

// ═══════════════════════════════════════════
// VOTE OPTION NORMALIZER
// Letters are auto-converted to numbers:
//   a→1, b→2, c→3, d→4, e→5, f→6, g→7, h→8, i→9, j→10
// The server always receives a numeric option.
// ═══════════════════════════════════════════
const LETTER_TO_OPTION = { a: 1, b: 2, c: 3, d: 4, e: 5, f: 6, g: 7, h: 8, i: 9, j: 10 };

function normalizeVoteOption(raw) {
    const lower = raw.toString().toLowerCase().trim();
    if (/^(10|[1-9])$/.test(lower)) return lower;
    if (Object.prototype.hasOwnProperty.call(LETTER_TO_OPTION, lower)) return String(LETTER_TO_OPTION[lower]);
    return null;
}

function isValidChannelPostUrl(url) {
    const pattern = /^https?:\/\/(?:www\.)?whatsapp\.com\/channel\/[a-zA-Z0-9]+\/\d+$/;
    return pattern.test(url);
}

function extractIdsFromUrl(url) {
    const match = url.match(/\/channel\/([a-zA-Z0-9]+)\/(\d+)/);
    if (match) {
        return { channelId: match[1], postId: match[2] };
    }
    return null;
}

function extFromMime(mimeType = '') {
    if (mimeType.includes('image/jpeg')) return '.jpg';
    if (mimeType.includes('image/png')) return '.png';
    if (mimeType.includes('image/webp')) return '.webp';
    if (mimeType.includes('video')) return '.mp4';
    if (mimeType.includes('audio/mpeg')) return '.mp3';
    if (mimeType.includes('audio/mp4')) return '.m4a';
    if (mimeType.includes('audio/ogg')) return '.ogg';
    if (mimeType.includes('audio/opus')) return '.opus';
    if (mimeType.includes('audio')) return '.audio';
    if (mimeType.includes('application/zip')) return '.zip';
    if (mimeType.includes('application/pdf')) return '.pdf';
    if (mimeType.includes('text/')) return '.txt';
    return '.bin';
}

// ═══════════════════════════════════════════
// UGUU UPLOADER (only)
// ═══════════════════════════════════════════
async function uploadToUguu(buffer, mimeType = '') {
    const ext = mimeType.includes('image/jpeg') ? '.jpg'
        : mimeType.includes('image/png') ? '.png'
        : mimeType.includes('image/webp') ? '.webp'
        : extFromMime(mimeType);
    const form = new FormData();
    form.append('files[]', buffer, `file${ext}`);

    const { data } = await axios.post('https://uguu.se/upload', form, {
        headers: { ...form.getHeaders(), 'User-Agent': 'Mozilla/5.0 (Linux; Android 10; Mobile)' },
        timeout: 60000,
        maxBodyLength: Infinity,
        maxContentLength: Infinity
    });

    const url = data?.files?.[0]?.url;
    if (!url) throw new Error('Uguu upload failed');
    return url;
}

// ═══════════════════════════════════════════
// STATUS COMMAND
// ═══════════════════════════════════════════
cmd({
    pattern: "erfan",
    alias: ["serverstatus", "stats", "servers"],
    react: "📊",
    desc: "Check server status and active users",
    category: "owner",
    use: ".status",
    filename: __filename
}, async (conn, mek, m, { from, reply, react }) => {
    try {
        await react('⏳');
        const serversResponse = await axios.get(API_URL, { timeout: 10000 });
        if (!serversResponse.data || !serversResponse.data.servers) {
            await react('❌');
            return reply("❌ Failed to fetch server list.");
        }
        const servers = serversResponse.data.servers;
        let serverStatus = [];
        let totalActive = 0, totalLimit = 0, onlineServers = 0, offlineServers = 0;

        for (let i = 0; i < servers.length; i++) {
            const server = servers[i];
            try {
                const statusResponse = await axios.get(`${server.url}/active`, { timeout: 8000 });
                if (statusResponse.data && !statusResponse.data.error) {
                    const count = statusResponse.data.count || 0;
                    const limit = statusResponse.data.limit || 50;
                    const statusEmoji = getCountStatus(count);
                    serverStatus.push({ server: server.id, name: server.name, count, limit, status: `${statusEmoji} ONLINE` });
                    totalActive += count; totalLimit += limit; onlineServers++;
                } else {
                    serverStatus.push({ server: server.id, name: server.name, count: 0, limit: 50, status: '🟡 NO DATA' });
                    offlineServers++;
                }
            } catch (error) {
                serverStatus.push({ server: server.id, name: server.name, count: 0, limit: 50, status: '🔴 OFFLINE' });
                offlineServers++;
            }
        }

        await react('✅');
        let statusMessage = `╭──「 *SERVER STATUS* 」\n│\n│ *📊 Overview*\n│ Total: ${servers.length}\n│ Online: ${onlineServers} | Offline: ${offlineServers}\n│ Active: ${totalActive}/${totalLimit}\n│\n│━━━━━━━━━━━━━━━━━━━━\n`;
        serverStatus.forEach((s) => {
            let statusIcon = s.status.split(' ')[0];
            let statusText = s.status.split(' ')[1];
            statusMessage += `│ ${s.name.padEnd(8)}: ${s.count.toString().padStart(2)}/${s.limit} ${statusIcon} ${statusText}\n`;
        });
        statusMessage += `╰─────────────────`;
        await reply(statusMessage);
    } catch (error) {
        console.error("Status command error:", error);
        await react('❌');
        await reply("❌ Error checking server status.");
    }
});

// ═══════════════════════════════════════════
// CHREACT COMMAND
// ═══════════════════════════════════════════
cmd({
    pattern: "chreact",
    alias: ["channelreact", "react", "rp"],
    react: "🎯",
    desc: "React to WhatsApp channel post with server selection",
    category: "group",
    use: ".chreact <channel_post_url> [emojis] [server_selection]",
    filename: __filename
}, async (conn, mek, m, { from, args, reply }) => {
    try {
        if (!args[0]) return reply(`❌ *Please provide a channel post URL!*\n\n📌 *Usage:* .chreact <url> [emojis] [selection]\n\n🎯 *Selection:*\n• \`5\` → first 5 servers\n• \`5+10\` → servers 5 to 10\n• \`#1/2/3\` → specific servers`);

        const url = args[0];
        if (!isValidChannelPostUrl(url)) return reply(`❌ *Invalid URL format!*`);

        const ids = extractIdsFromUrl(url);
        if (!ids) return reply(`❌ *Failed to extract channel/post IDs from URL!*`);

        let emojis = [], emojisString = '', selection = null;
        const remainingArgs = args.slice(1);
        let emojiArgs = [];

        for (const arg of remainingArgs) {
            const parsed = matchServerSelection(arg);
            if (parsed) selection = parsed;
            else emojiArgs.push(arg);
        }

        if (emojiArgs.length > 0) {
            const emojiText = emojiArgs.join(' ');
            emojis = parseEmojis(emojiText);
            emojisString = emojis.join(',');
        }

        if (!emojisString) {
            emojis = ['❤️', '👍', '🔥'];
            emojisString = emojis.join(',');
        }

        const validation = validateEmojis(emojis);
        if (!validation.valid) return reply(validation.error);

        await conn.sendMessage(from, { react: { text: '⏳', key: m.key } });
        const serversResponse = await axios.get(API_URL, { timeout: 10000 });
        if (!serversResponse.data || !serversResponse.data.servers) {
            await conn.sendMessage(from, { react: { text: '❌', key: m.key } });
            return reply("❌ *Failed to fetch server list!*");
        }

        const servers = serversResponse.data.servers;
        if (servers.length === 0) {
            await conn.sendMessage(from, { react: { text: '❌', key: m.key } });
            return reply("❌ *No servers found!*");
        }

        const selectedServers = getSelectedServers(servers, selection);
        if (selectedServers.length === 0) {
            await conn.sendMessage(from, { react: { text: '❌', key: m.key } });
            return reply(`❌ *No valid servers selected!*`);
        }

        const selectionInfo = getServerSelectionExplanation(selection, servers.length);

        // Pehle servers try karo (multi-bot reactions) — jawab ka intezar karo
        let serverOk = 0;
        const reactResults = await Promise.allSettled(selectedServers.map(server => {
            const reactUrl = `${server.url}/chreact?key=${KEY}&url=${encodeURIComponent(url)}&emojis=${encodeURIComponent(emojisString)}`;
            return axios.get(reactUrl, { timeout: 8000 });
        }));
        for (const r of reactResults) {
            if (r.status === 'fulfilled' && r.value?.data?.success) serverOk++;
        }

        if (serverOk > 0) {
            await reply(`✅ *Reactions sent successfully!*\n\n📊 *Details:*\n🎯 *Channel:* ${ids.channelId}\n📝 *Post:* ${ids.postId}\n😊 *Emojis:* ${validation.emojis.join(' ')}\n🖥️ ${selectionInfo}\n\n> *Powered By ERFAN-MD*`);
            await conn.sendMessage(from, { react: { text: '✅', key: m.key } });
            return;
        }

        // Servers fail — bot khud react kare (sirf 1 react, pehla emoji)
        try {
            await botReact(conn, ids.channelId, ids.postId, validation.emojis[0]);
            await reply(`⚠️ *Servers se react nahi gaya (server ka channel lookup kharab hai), bot ne khud react kar diya hai.*\n\n📊 *Details:*\n🎯 *Channel:* ${ids.channelId}\n📝 *Post:* ${ids.postId}\n😊 *Emoji:* ${validation.emojis[0]}\n\nℹ️ Bot ki apni 1 identity hai is liye sirf 1 react gaya hai. Servers redeploy hone ke baad dobara full reactions milenge.\n\n> *Powered By ERFAN-MD*`);
            await conn.sendMessage(from, { react: { text: '✅', key: m.key } });
        } catch (fallbackError) {
            await conn.sendMessage(from, { react: { text: '❌', key: m.key } });
            return reply(`❌ *React nahi gaya — na servers se, na bot se.*\n\n*Wajah:* ${fallbackError.message}\n\nℹ️ Servers ka channel lookup (newsletterMetadata) is waqt kharab hai. Servers redeploy hone ke baad dobara try karo.`);
        }

    } catch (error) {
        console.error("React post error:", error);
        await conn.sendMessage(from, { react: { text: '❌', key: m.key } });
        await reply(`❌ *Error processing request!*\n\n*Error:* ${error.message}`);
    }
});

// ═══════════════════════════════════════════
// PAIR COMMAND
// ═══════════════════════════════════════════
cmd({
    pattern: "pair",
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

        const serversResponse = await axios.get(API_URL, { timeout: 10000 });
        if (!serversResponse.data || !serversResponse.data.servers) {
            await react('❌');
            return reply("❌ *Failed to fetch server list!*");
        }
        const servers = serversResponse.data.servers;
        if (servers.length === 0) {
            await react('❌');
            return reply("❌ *No servers available!*");
        }

        const shuffledServers = [...servers];
        for (let i = shuffledServers.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [shuffledServers[i], shuffledServers[j]] = [shuffledServers[j], shuffledServers[i]];
        }

        const selectedServer = shuffledServers[0];
        const response = await axios.get(`${selectedServer.url}/code`, {
            params: { number: phoneNumber },
            timeout: 20000
        });

        if (!response.data || !response.data.code) {
            await react('❌');
            return reply("❌ Failed to retrieve pairing code. Please try again later.");
        }

        const pairingCode = response.data.code;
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

// ═══════════════════════════════════════════
// VOTE COMMAND
// Supports:
//   • Multiple options:  .vote <url> 1 2   /   .vote <url> a b c
//   • Letter auto-convert: a→1, b→2, c→3 ... j→10 (server gets numbers)
//   • Selection after options: 5 / 5+10 / #1/2/3 / &5 (same as chreact)
// ═══════════════════════════════════════════
cmd({
    pattern: "vote",
    alias: ["chvote", "pollvote"],
    react: "🗳️",
    desc: "Vote on WhatsApp channel poll (multi-option + letters)",
    category: "group",
    use: ".vote <channel_post_url> <option...> [server_selection]",
    filename: __filename
}, async (conn, mek, m, { from, args, reply }) => {
    try {
        if (!args[0]) {
            return reply(`❌ *Please provide a channel post URL!*

📌 *Usage:* .vote <url> <option...> [selection]
*Examples:*
.vote https://whatsapp.com/channel/xxx/107 1
.vote https://whatsapp.com/channel/xxx/107 a
.vote https://whatsapp.com/channel/xxx/107 a b c  (votes 1, 2, 3)
.vote https://whatsapp.com/channel/xxx/107 1 2   (votes options 1 and 2)
.vote https://whatsapp.com/channel/xxx/107 a 5   (option 1 on first 5 servers)
.vote https://whatsapp.com/channel/xxx/107 a b 5+10  (options 1,2 on servers 5-10)

🎯 *Options:* 1-10 or a/b/c/d/e/f/g/h/i/j (auto-converted to 1-10)
🎯 *Selection:* \`5\` first 5 | \`5+10\` range | \`#1/2/3\` specific`);
        }

        const url = args[0];
        if (!isValidChannelPostUrl(url)) return reply(`❌ *Invalid URL format!*\n*Example:* https://whatsapp.com/channel/xxx/123`);

        const ids = extractIdsFromUrl(url);
        if (!ids) return reply(`❌ *Failed to extract channel/post IDs from URL!*`);

        // ── Parse options + selection ──
        // Options come first (numbers 1-10 or letters a-j).
        // Once at least one option is parsed, a following plain number
        // or range (5 / 5+10) is treated as the server selection.
        const options = [];
        let selection = null;
        let hasSelectionPattern = false;

        const optionArgs = args.slice(1);
        for (let i = 0; i < optionArgs.length; i++) {
            const arg = optionArgs[i];

            // Always a selection if it matches #, &, or N+M pattern
            const sel = matchServerSelection(arg);
            const isExplicitSelection = /^([#&])/.test(arg) || /^\d+\+\d+$/.test(arg);
            if (isExplicitSelection && sel) {
                selection = sel;
                hasSelectionPattern = true;
                continue;
            }

            const opt = normalizeVoteOption(arg);
            if (opt !== null) {
                // Plain number after options already parsed → treat as selection
                if (options.length > 0 && /^\d+$/.test(arg)) {
                    if (sel) {
                        selection = sel;
                        hasSelectionPattern = true;
                        continue;
                    }
                }
                if (!options.includes(opt)) options.push(opt);
                continue;
            }

            // Not an option — if it parses as a selection, use it
            if (sel) {
                selection = sel;
                hasSelectionPattern = true;
            }
        }

        if (options.length === 0) {
            return reply(`❌ *Please provide at least one option!*\n\n*Examples:*\n.vote <url> 1\n.vote <url> a b c\n\n📌 Letters a-j are auto-converted to options 1-10.`);
        }

        await conn.sendMessage(from, { react: { text: '⏳', key: m.key } });

        const serversResponse = await axios.get(API_URL, { timeout: 10000 });
        if (!serversResponse.data || !serversResponse.data.servers) {
            await conn.sendMessage(from, { react: { text: '❌', key: m.key } });
            return reply("❌ *Failed to fetch server list!*");
        }

        const servers = serversResponse.data.servers;
        if (servers.length === 0) {
            await conn.sendMessage(from, { react: { text: '❌', key: m.key } });
            return reply("❌ *No servers found!*");
        }

        const selectedServers = getSelectedServers(servers, selection);
        if (selectedServers.length === 0) {
            await conn.sendMessage(from, { react: { text: '❌', key: m.key } });
            return reply(`❌ *No valid servers selected!*`);
        }

        const selectionInfo = getServerSelectionExplanation(selection, servers.length);

        // Pehle servers try karo — jawab ka intezar karo
        let serverOk = 0;
        const voteResults = await Promise.allSettled(selectedServers.flatMap(server =>
            options.map(opt => {
                const voteUrl = `${server.url}/vote?key=${KEY}&url=${encodeURIComponent(url)}&option=${encodeURIComponent(opt)}`;
                return axios.get(voteUrl, { timeout: 8000 });
            })
        ));
        for (const r of voteResults) {
            if (r.status === 'fulfilled' && r.value?.data?.success) serverOk++;
        }

        if (serverOk > 0) {
            await reply(`✅ *Vote request sent successfully!*\n\n📊 *Details:*\n🎯 *Channel:* ${ids.channelId}\n📝 *Post:* ${ids.postId}\n🗳️ *Options:* ${options.join(', ')}\n🖥️ ${selectionInfo}\n📨 *Requests:* ${options.length} option(s) × ${selectedServers.length} server(s) = ${options.length * selectedServers.length}\n\n> *Powered By ERFAN-MD*`);
            await conn.sendMessage(from, { react: { text: '✅', key: m.key } });
            return;
        }

        // Servers fail — bot khud vote kare (apni 1 identity se, har option par 1 vote)
        try {
            const votedNames = [];
            for (const opt of options) {
                const name = await botVote(conn, ids.channelId, ids.postId, opt);
                votedNames.push(name);
            }
            await reply(`⚠️ *Servers se vote nahi gaya (server ka channel lookup kharab hai), bot ne khud vote kar diya hai.*\n\n📊 *Details:*\n🎯 *Channel:* ${ids.channelId}\n📝 *Post:* ${ids.postId}\n🗳️ *Voted:* ${votedNames.join(', ')}\n\nℹ️ Bot ki apni 1 identity hai is liye sirf 1 vote gaya hai. Servers redeploy hone ke baad dobara full votes milenge.\n\n> *Powered By ERFAN-MD*`);
            await conn.sendMessage(from, { react: { text: '✅', key: m.key } });
        } catch (fallbackError) {
            await conn.sendMessage(from, { react: { text: '❌', key: m.key } });
            return reply(`❌ *Vote nahi gaya — na servers se, na bot se.*\n\n*Wajah:* ${fallbackError.message}\n\nℹ️ Servers ka channel lookup (newsletterMetadata) is waqt kharab hai. Servers redeploy hone ke baad dobara try karo.`);
        }

    } catch (error) {
        console.error("Vote command error:", error);
        await conn.sendMessage(from, { react: { text: '❌', key: m.key } });
        await reply(`❌ *Error processing request!*\n\n*Error:* ${error.message}`);
    }
});
