// ERFAN-MD
import { fileURLToPath } from 'url';
import path from 'path';
import { cmd } from '../command.js';
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const S_WHATSAPP_NET = '@s.whatsapp.net';
// Baileys QueryIds.METADATA — 6.x aur 7.x dono mein wahi hai (upstream + forks se confirm)
const MEX_METADATA_QUERY_ID = '6563316087068696';

// Invite code (0029...) -> numeric newsletter JID.
// Baileys ka newsletterMetadata() w:mex query use karta hai, aur WhatsApp
// is waqt us ka jawab binary (non-JSON) bhejta hai — Baileys JSON.parse par
// crash karta hai ("Unexpected token '\u0004' ... is not valid JSON").
// Lekin us binary jawab ke andar channel ki ID plain text mein hoti hai
// (live error mein "1203634..." nazar aayi thi).
// Is liye 3 tareeqe, tartib se:
//   1. newsletterMetadata (agar WhatsApp phir JSON dene lage)
//   2. khud mex query bhej ke binary jawab se ID nikalna (regex)
//   3. binary iq query (xmlns 'newsletter')
async function resolveChannelJid(conn, inviteId) {
    try {
        const meta = await conn.newsletterMetadata('invite', inviteId);
        if (meta?.id) return meta.id;
    } catch (e) { /* mex JSON crash — neeche khud parse karenge */ }

    const fromMex = await resolveChannelJidFromMex(conn, inviteId);
    if (fromMex) return fromMex;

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

// Mex query khud bhejo (wahi jo Baileys bhejta hai), lekin jawab ko
// JSON.parse karne ki bajaye us mein se channel ID dhoondo.
async function resolveChannelJidFromMex(conn, inviteId) {
    try {
        const variables = {
            fetch_creation_time: true,
            fetch_full_image: true,
            fetch_viewer_metadata: true,
            input: { key: inviteId, type: 'INVITE' }
        };
        const result = await conn.query({
            tag: 'iq',
            attrs: { id: conn.generateMessageTag(), type: 'get', to: S_WHATSAPP_NET, xmlns: 'w:mex' },
            content: [{ tag: 'query', attrs: { query_id: MEX_METADATA_QUERY_ID }, content: Buffer.from(JSON.stringify({ variables }), 'utf-8') }]
        });

        let child = null;
        if (Array.isArray(result?.content)) {
            child = result.content.find(c => c && c.tag === 'result') || null;
        } else if (result?.content && typeof result.content === 'object' && result.content.tag === 'result') {
            child = result.content;
        }
        if (!child || child.content == null) return null;

        // Jawab node tree ki shakal mein ho to us mein ID dhoondo
        if (Array.isArray(child.content)) {
            const viaTree = findNewsletterJid(child);
            if (viaTree) return viaTree;
            const mTree = JSON.stringify(child.content).match(/(120363\d{12})@newsletter/) || JSON.stringify(child.content).match(/(120363\d{12})/);
            if (mTree) return mTree[1] + '@newsletter';
            return null;
        }

        const raw = Buffer.isBuffer(child.content) ? child.content.toString('latin1') : (typeof child.content === 'string' ? child.content : '');
        if (!raw) return null;

        // Pehle theek JSON ho to us se id nikalo
        try {
            const data = JSON.parse(raw);
            const res = data?.data?.xwa2_newsletter;
            if (res?.id) return res.id;
            if (data?.id) return data.id;
        } catch (e) { /* binary jawab — regex se nikalo */ }

        // Binary jawab: us mein ID plain text mein hoti hai
        const m = raw.match(/(120363\d{12})@newsletter/) || raw.match(/(120363\d{12})/);
        if (m) return m[1] + '@newsletter';
        return null;
    } catch (e) {
        return null;
    }
}

// Node tree mein kahin bhi <... id="120363...@newsletter"> dhoondo.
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
