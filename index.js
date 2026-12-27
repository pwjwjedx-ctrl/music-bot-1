require('dotenv').config();
const { Client, GatewayIntentBits } = require('discord.js');
const { Shoukaku, Connectors } = require('shoukaku');

const PREFIX = process.env.PREFIX || '!';

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildVoiceStates
  ]
});

const NODES = [{
  name: 'jirayu',
  url: 'lavalink.jirayu.net:443',
  auth: 'youshallnotpass',
  secure: true
}];

const shoukaku = new Shoukaku(new Connectors.DiscordJS(client), NODES, {
  moveOnDisconnect: false,
  resume: false,
  reconnectTries: 5,
  restTimeout: 15000
});

shoukaku.on('ready', (name) => console.log(`[lavalink] ${name} ready`));
shoukaku.on('error', (name, err) => console.error(`[lavalink error] ${name}:`, err?.message || err));
shoukaku.on('close', (name, code, reason) => console.log(`[lavalink] ${name} closed ${code} ${reason}`));

const queues = new Map();

function playNext(guildId) {
  const q = queues.get(guildId);
  if (!q) return;
  const track = q.tracks[0];
  if (!track) {
    setTimeout(() => {
      const qq = queues.get(guildId);
      if (qq && !qq.tracks.length) {
        try { qq.player.disconnect(); } catch {}
        queues.delete(guildId);
      }
    }, 60000);
    return;
  }
  try {
    q.player.playTrack({ track: { encoded: track.encoded } });
    q.textChannel.send(`🎵 يشغّل: **${track.info?.title || 'unknown'}**`).catch(() => {});
  } catch (e) {
    console.error('[play err]', e.message);
  }
}

async function resolveTrack(player, query) {
  const sources = [query, `scsearch:${query}`, `ytsearch:${query}`];
  for (const q of sources) {
    try {
      const res = await player.node.rest.resolve(q);
      if (res.loadType === 'track' && res.data) return res.data;
      if (res.loadType === 'search' && res.data?.length) return res.data[0];
      if (res.loadType === 'playlist' && res.data?.tracks?.length) return res.data.tracks[0];
    } catch (e) {}
  }
  return null;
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
    if (!q) {
      const node = shoukaku.options.nodeResolver(shoukaku.nodes) || [...shoukaku.nodes.values()][0];
      if (!node) return message.reply('لا يوجد سيرفر Lavalink متاح حالياً.');
      let player;
      try {
        player = await node.joinVoiceChannel({
          guildId: message.guild.id,
          channelId: vc.id,
          deaf: true
        });
      } catch (e) {
        return message.reply(`فشل الاتصال بالصوت: ${e.message}`);
      }
      q = { player, tracks: [], textChannel: message.channel };
      queues.set(message.guild.id, q);

      player.on('end', () => { q.tracks.shift(); playNext(message.guild.id); });
      player.on('exception', (d) => {
        console.error('[exception]', d?.exception?.message || d);
        q.tracks.shift(); playNext(message.guild.id);
      });
      player.on('stuck', () => { try { q.player.stopPlaying(); } catch {} });
      player.on('closed', () => queues.delete(message.guild.id));
    }

    const status = await message.reply('جاري البحث...');
    const track = await resolveTrack(q.player, query);
    if (!track) {
      status.edit('ما لقيت الأغنية.').catch(() => {});
      return;
    }
    status.delete().catch(() => {});
    q.tracks.push(track);
    message.channel.send(`➕ أُضيفت: **${track.info?.title || query}**`);
    if (q.tracks.length === 1) playNext(message.guild.id);

  } else if (cmd === 'skip') {
    const q = queues.get(message.guild.id);
    if (!q || !q.tracks.length) return message.reply('ما فيه شي يشغّل.');
    q.player.stopPlaying();
    message.reply('⏭️ تخطي.');

  } else if (cmd === 'stop') {
    const q = queues.get(message.guild.id);
    if (!q) return message.reply('ما فيه شي.');
    q.tracks = [];
    try { q.player.stopPlaying(); } catch {}
    try { q.player.disconnect(); } catch {}
    queues.delete(message.guild.id);
    message.reply('⏹️ توقف وخرج.');

  } else if (cmd === 'queue') {
    const q = queues.get(message.guild.id);
    if (!q || !q.tracks.length) return message.reply('القائمة فاضية.');
    message.reply(q.tracks.map((t, i) => `${i === 0 ? '▶' : i + '.'} ${t.info?.title || 'unknown'}`).join('\n'));

  } else if (cmd === 'volume') {
    const q = queues.get(message.guild.id);
    if (!q) return message.reply('ما فيه شي يشغّل.');
    const v = parseInt(args[0], 10);
    if (isNaN(v) || v < 0 || v > 200) return message.reply('usage: !volume 0-200');
    try { q.player.setGlobalVolume(v); } catch {}
    message.reply(`🔊 الصوت: ${v}%`);

  } else if (cmd === 'pause') {
    const q = queues.get(message.guild.id);
    if (!q) return message.reply('ما فيه شي.');
    try { q.player.setPaused(true); } catch {}
    message.reply('⏸️ توقف مؤقت.');

  } else if (cmd === 'resume') {
    const q = queues.get(message.guild.id);
    if (!q) return message.reply('ما فيه شي.');
    try { q.player.setPaused(false); } catch {}
    message.reply('▶️ استئناف.');
  }
});

client.login(process.env.TOKEN);