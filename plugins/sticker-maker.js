// ERFAN-MD
import { fileURLToPath } from 'url';
import path from 'path';
import { cmd } from '../command.js';
import crypto from 'crypto';
import webp from 'node-webpmux';
import axios from 'axios';
import fs from 'fs-extra';
import os from 'os';
import { exec } from 'child_process';
import { promisify } from 'util';
import { Sticker, createSticker, StickerTypes } from 'wa-sticker-formatter';
import Config from '../config.js';
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const execAsync = promisify(exec);

// Max length for a (sound) sticker video, in seconds.
// WhatsApp sound stickers are trimmed to 6s in most bots, longer
// clips only make the WebP too big to send.
const STICKER_MAX_SECONDS = 6;

async function trimVideoToSticker(inputPath, outputPath) {
    // -t 6  = keep only the first 6 seconds of a long video
    // fps=15, 512x512 square crop = sticker size, -an = no audio in the WebP
    const command = `ffmpeg -y -i "${inputPath}" -t ${STICKER_MAX_SECONDS} -vf "fps=15,scale=512:512:force_original_aspect_ratio=increase,crop=512:512" -c:v libwebp_anim -loop 0 -preset default -an -q:v 75 "${outputPath}"`;
    await execAsync(command);
}

function tmpFile(ext) {
    return path.join(os.tmpdir(), `erfan-sticker-${crypto.randomBytes(8).toString('hex')}.${ext}`);
}

// Take Sticker 

cmd(
    {
        pattern: 'take',
        alias: ['rename', 'stake'],
        desc: 'Create a sticker with a custom pack name.',
        category: 'sticker',
        use: '<reply media or URL>',
        filename: __filename,
    },
    async (conn, mek, m, { quoted, args, q, reply, from }) => {
        if (!mek.quoted) return reply(`*Reply to any sticker.*`);
        if (!q) return reply(`*Please provide a pack name using .take <packname>*`);

        let mime = mek.quoted.mtype;
        let pack = q;

        if (mime === "imageMessage" || mime === "stickerMessage") {
            let media = await mek.quoted.download();
            let sticker = new Sticker(media, {
                pack: pack, 
                type: StickerTypes.FULL,
                categories: ["🤩", "🎉"],
                id: "12345",
                quality: 75,
                background: 'transparent',
            });
            const buffer = await sticker.toBuffer();
            return conn.sendMessage(mek.chat, { sticker: buffer }, { quoted: mek });
        } else {
            return reply("*Uhh, Please reply to an image.*");
        }
    }
);

//Sticker create 

cmd(
    {
        pattern: 'sticker',
        alias: ['s', 'stickergif'],
        desc: 'Create a sticker from an image, video, or URL.',
        category: 'sticker',
        use: '<reply media or URL>',
        filename: __filename,
    },
    async (conn, mek, m, { quoted, args, q, reply, from }) => {
        if (!mek.quoted) return reply(`*Reply to any Image or Video, Sir.*`);
        let mime = mek.quoted.mtype;
        let pack = Config.STICKER_NAME || "Jawad TechX";
        
        if (mime === "imageMessage" || mime === "stickerMessage") {
            let media = await mek.quoted.download();
            let sticker = new Sticker(media, {
                pack: pack, 
                type: StickerTypes.FULL,
                categories: ["🤩", "🎉"], 
                id: "12345",
                quality: 75, 
                background: 'transparent',
            });
            const buffer = await sticker.toBuffer();
            return conn.sendMessage(mek.chat, { sticker: buffer }, { quoted: mek });
        } else if (mime === "videoMessage") {
            // Long video: auto-trim to the first 6 seconds and crop to
            // 512x512, then send it as an animated sticker. No reply
            // asking the user to trim it first.
            const inputPath = tmpFile('mp4');
            const outputPath = tmpFile('webp');
            try {
                let media = await mek.quoted.download();
                await fs.writeFile(inputPath, media);
                await trimVideoToSticker(inputPath, outputPath);
                let buffer = await fs.readFile(outputPath);
                // If the WebP is still too big for WhatsApp, re-encode once at lower quality.
                if (buffer.length > 950 * 1024) {
                    const lowPath = tmpFile('webp');
                    try {
                        await execAsync(`ffmpeg -y -i "${outputPath}" -q:v 50 -loop 0 "${lowPath}"`);
                        buffer = await fs.readFile(lowPath);
                    } finally {
                        await fs.remove(lowPath).catch(() => {});
                    }
                }
                return conn.sendMessage(mek.chat, { sticker: buffer }, { quoted: mek });
            } catch (e) {
                return reply(`*Sticker nahi ban saka. Video lambi ho to bhi ye khud trim karta hai, ffmpeg install hona chahiye.*\n${e.message || e}`);
            } finally {
                await fs.remove(inputPath).catch(() => {});
                await fs.remove(outputPath).catch(() => {});
            }
        } else {
            return reply("*Uhh, Please reply to an image.*");
        }
    }
);

// Sound Sticker — video with audio, sticker plays its sound on tap.
// Needs: npm install wa-sound-sticker  (and ffmpeg on PATH).
// The package is loaded only when this command runs, so .sticker / .take
// keep working even if it is not installed yet.

cmd(
    {
        pattern: 'soundsticker',
        alias: ['ssticker', 'audiosticker', 'sstick'],
        desc: 'Create a sound sticker from a video with audio.',
        category: 'sticker',
        use: '<reply video>',
        filename: __filename,
    },
    async (conn, mek, m, { quoted, args, q, reply, from }) => {
        if (!mek.quoted) return reply(`*Reply to any Video, Sir.*`);
        let mime = mek.quoted.mtype;
        if (mime !== "videoMessage") return reply(`*Uhh, Please reply to a video with audio.*`);

        let pack = Config.STICKER_NAME || "Erfan MD";
        const inputPath = tmpFile('mp4');
        const trimmedPath = tmpFile('mp4');
        try {
            let media = await mek.quoted.download();
            await fs.writeFile(inputPath, media);

            // Long video: trim to the first 6 seconds first, so the
            // sound sticker does not go over WhatsApp's size limit.
            try {
                await execAsync(`ffmpeg -y -i "${inputPath}" -t ${STICKER_MAX_SECONDS} -c copy "${trimmedPath}"`);
            } catch (e) {
                // If -c copy fails (odd codec), fall back to the full video.
                await fs.copy(inputPath, trimmedPath);
            }

            let sendSoundSticker;
            try {
                ({ sendSoundSticker } = await import('wa-sound-sticker'));
            } catch (e) {
                return reply(`*Sound sticker ke liye pehle ye install karo:*\n\`npm install wa-sound-sticker\`\n\nPhir bot restart karo aur dobara .soundsticker try karo.`);
            }

            await sendSoundSticker(conn, mek.chat, {
                filePath: trimmedPath,
                useVideoAudio: true,
                fit: 'cover',
                packName: pack,
                publisher: 'Erfan MD',
                emojis: ['🔊'],
            });
            return;
        } catch (e) {
            return reply(`*Sound sticker nahi ban saka.*\n${e.message || e}`);
        } finally {
            await fs.remove(inputPath).catch(() => {});
            await fs.remove(trimmedPath).catch(() => {});
        }
    }
);
