// ERFAN-MD
import { fileURLToPath } from 'url';
import path from 'path';
import { cmd } from '../command.js';
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const S_WHATSAPP_NET = '@s.whatsapp.net';

// Invite code (0029...) -> numeric newsletter JID.
// Baileys 7.x ka newsletterMetadata() w:mex GraphQL query use karta hai, aur
// WhatsApp is waqt us ka jawab binary (non-JSON) bhejta hai — Baileys usay
// JSON.parse karne ki koshish karta hai aur crash karta hai:
//   "Unexpected token '\u0004' ... is not valid JSON"
// Isi liye .cid (aur .chreact / .vote bhi) fail hote hain.
// Fix: pehle mex try karo, fail ho to raw binary iq query
// (xmlns 'newsletter') se JID nikalo. Ye fallback sirf tab chalta hai
// jab mex pehle se fail ho chuka ho, is liye jo kaam kar raha hai woh
// nahi tootega.
async function resolveChannelJid(conn, inviteId) {
    try {
        const meta = await conn.newsletterMetadata('invite', inviteId);
        if (meta?.id) return meta.id;
    } catch (e) { /* mex failed — fall through to binary iq */ }
    try {
        const result = await conn.query({
            tag: 'iq',
            attrs: { id: conn.generateMessageTag(), type: 'get', xmlns: 'newsletter', to: S_WHATSAPP_NET },
            content: [{ tag: 'query', attrs: { type: 'invite', invite: inviteId } }]
        });
        return findNewsletterJid(result) || null;
    } catch (e) {
        return null;
    }
}

// iq jawab ke node tree mein kahin bhi <... id="120363...@newsletter"> dhoondo.
function findNewsletterJid(node) {
    if (!node || typeof node !== 'object') return null;
    const attrs = node.attrs || {};
    if (typeof attrs.id === 'string' && /^\d+@newsletter$/.test(attrs.id)) return attrs.id;
    if (typeof attrs.jid === 'string' && /^\d+@newsletter$/.test(attrs.jid)) return attrs.jid;
    const content = node.content;
    if (Array.isArray(content)) {
        for (const child of content) {
            const hit = findNewsletterJid(child);
            if (hit) return hit;
        }
    }
    return null;
}

cmd({
  pattern: "cid",
  alias: ["newsletter", "id"],
  react: "📡",
  desc: "Get WhatsApp Channel info from link",
  category: "whatsapp",
  filename: __filename
}, async (conn, mek, m, {
  from,
  args,
  q,
  reply
}) => {
  try {
    if (!q) return reply("❎ Please provide a WhatsApp Channel link.\n\n*Example:* .cinfo https://whatsapp.com/channel/123456789");

    const match = q.match(/whatsapp\.com\/channel\/([\w-]+)/);
    if (!match) return reply("⚠️ *Invalid channel link format.*\n\nMake sure it looks like:\nhttps://whatsapp.com/channel/xxxxxxxxx");

    const inviteId = match[1];

    const channelJid = await resolveChannelJid(conn, inviteId);
    if (!channelJid) return reply("❌ Channel not found or inaccessible.");

    // Sirf newsletter ID — kuch aur nahi. Na table, na naam,
    // na followers, na date, na image, na ek dot tak.
    return reply(channelJid);

  } catch (error) {
    console.error("❌ Error in .cinfo plugin:", error);
    reply("⚠️ An unexpected error occurred.");
  }
});
