require('dotenv').config();
const { Client, GatewayIntentBits } = require('discord.js');
const { joinVoiceChannel, createAudioPlayer, createAudioResource, AudioPlayerStatus, StreamType, NoSubscriberBehavior } = require('@discordjs/voice');
const { spawn } = require('child_process');

const PREFIX = process.env.PREFIX || '!';
const YTDLP = process.env.YTDLP_PATH || 'yt-dlp';
const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildVoiceStates
  ]
});

const queues = new Map();

function makeQueue(guild, voiceChannel, textChannel) {
  const connection = joinVoiceChannel({
    channelId: voiceChannel.id,
    guildId: guild.id,
    adapterCreator: guild.voiceAdapterCreator
  });
  connection.on('stateChange', (o, n) => console.log('[voice]', o.status, '->', n.status));
  connection.on('error', (e) => console.error('[voice err]', e.message));
  const player = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Play } });
  connection.subscribe(player);
  const q = { connection, player, songs: [], playing: false, textChannel, procs: [] };
  queues.set(guild.id, q);
  player.on('stateChange', (o, n) => console.log('[player]', o.status, '->', n.status));
  player.on(AudioPlayerStatus.Idle, () => { killProcs(q); q.songs.shift(); playNext(guild.id); });
  player.on('error', (e) => { console.error('[player err]', e.message); killProcs(q); q.songs.shift(); playNext(guild.id); });
  return q;
}

function killProcs(q) {
  if (!q.procs) return;
  for (const p of q.procs) { try { if (!p.killed) p.kill('SIGKILL'); } catch {} }
  q.procs = [];
}

function ytdlpInfo(query) {
  return new Promise((resolve, reject) => {
    const isUrl = query.startsWith('http');
    const target = isUrl ? query : `scsearch1:${query}`;
    const args = ['--no-playlist', '--dump-json', '--format', 'bestaudio/best', '--quiet', '--no-warnings', target];
    const p = spawn(YTDLP, args);
    let out = '', err = '';
    p.stdout.on('data', d => out += d);
    p.stderr.on('data', d => err += d);
    p.on('error', reject);
    p.on('close', code => {
      if (code === 0 && out.trim()) {
        try { return resolve(JSON.parse(out.trim().split('\n')[0])); } catch (e) { return reject(e); }
      }
      if (!isUrl) {
        const args2 = ['--no-playlist', '--dump-json', '--format', 'bestaudio/best', '--quiet', '--no-warnings', `ytsearch1:${query}`];
        const p2 = spawn(YTDLP, args2);
        let out2 = '', err2 = '';
        p2.stdout.on('data', d => out2 += d);
        p2.stderr.on('data', d => err2 += d);
        p2.on('error', reject);
        p2.on('close', code2 => {
          if (code2 !== 0 || !out2.trim()) return reject(new Error(err2 || err || 'yt-dlp failed'));
          try { resolve(JSON.parse(out2.trim().split('\n')[0])); } catch (e) { reject(e); }
        });
      } else {
        reject(new Error(err || 'yt-dlp failed'));
      }
    });
  });
}

function buildResource(url, q) {
  const ytdlp = spawn(YTDLP, ['-f', 'bestaudio', '-o', '-', '--quiet', '--no-warnings', url], { stdio: ['ignore', 'pipe', 'pipe'] });
  const ffmpeg = spawn(FFMPEG, ['-i', 'pipe:0', '-analyzeduration', '0', '-loglevel', '0', '-f', 's16le', '-ar', '48000', '-ac', '2', 'pipe:1'], { stdio: ['pipe', 'pipe', 'ignore'] });
  ytdlp.stdout.pipe(ffmpeg.stdin);
  ytdlp.stderr.on('data', d => { const t = d.toString().trim(); if (t) console.log('[yt-dlp]', t.slice(0,200)); });
  ffmpeg.stderr.on('data', d => { const t = d.toString().trim(); if (t) console.log('[ffmpeg]', t.slice(0,200)); });
  q.procs = [ytdlp, ffmpeg];
  return createAudioResource(ffmpeg.stdout, { inputType: StreamType.Raw });
}

function playNext(guildId) {
  const q = queues.get(guildId);
  if (!q) return;
  const song = q.songs[0];
  if (!song) {
    q.playing = false;
    setTimeout(() => {
      const qq = queues.get(guildId);
      if (qq && !qq.playing && !qq.songs.length) { try { qq.connection.destroy(); } catch {} queues.delete(guildId); }
    }, 60000);
    return;
  }
  q.playing = true;
  const resource = buildResource(song.url, q);
  q.player.play(resource);
  console.log('[music] playing:', song.title);
  q.textChannel.send(`🎵 يشغّل: **${song.title}**`).catch(() => {});
}

client.once('ready', () => console.log(`logged in as ${client.user.tag}`));

client.on('messageCreate', async (message) => {
  if (message.author.bot || !message.guild || !message.content.startsWith(PREFIX)) return;
  const args = message.content.slice(PREFIX.length).trim().split(/\s+/);
  const cmd = args.shift().toLowerCase();

  if (cmd === 'play' || cmd === 'p') {
    const vc = message.member.voice.channel;
    if (!vc) return message.reply('ادخل قناة صوتية أولاً.');
    const query = args.join(' ');
    if (!query) return message.reply('اكتب اسم الأغنية أو الرابط.');
    let q = queues.get(message.guild.id);
    if (!q) q = makeQueue(message.guild, vc, message.channel);
    const status = await message.reply('جاري البحث...');
    try {
      const info = await ytdlpInfo(query);
      status.delete().catch(() => {});
      q.songs.push({ title: info.title || query, url: info.webpage_url || info.url });
      message.channel.send(`➕ أُضيفت: **${info.title || query}**`);
      if (!q.playing) playNext(message.guild.id);
    } catch (e) {
      status.edit(`فشل: ${e.message}`).catch(() => {});
    }
  } else if (cmd === 'skip') {
    const q = queues.get(message.guild.id);
    if (!q || !q.songs.length) return message.reply('ما فيه شي يشغّل.');
    q.player.stop();
    message.reply('⏭️ تخطي.');
  } else if (cmd === 'stop') {
    const q = queues.get(message.guild.id);
    if (!q) return message.reply('ما فيه شي.');
    q.songs = [];
    killProcs(q);
    try { q.player.stop(); q.connection.destroy(); } catch {}
    queues.delete(message.guild.id);
    message.reply('⏹️ توقف وخرج.');
  } else if (cmd === 'queue') {
    const q = queues.get(message.guild.id);
    if (!q || !q.songs.length) return message.reply('القائمة فاضية.');
    message.reply(q.songs.map((s, i) => `${i === 0 ? '▶' : i + '.'} ${s.title}`).join('\n'));
  }
});

client.login(process.env.TOKEN);