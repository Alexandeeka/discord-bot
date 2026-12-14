require('dotenv').config();
const fs = require('fs');
const path = require('path');
const {
  Client,
  GatewayIntentBits,
  SlashCommandBuilder,
  REST,
  Routes,
  PermissionFlagsBits,
  EmbedBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  Events,
} = require('discord.js');
const {
  joinVoiceChannel,
  createAudioPlayer,
  createAudioResource,
  AudioPlayerStatus,
  NoSubscriberBehavior,
} = require('@discordjs/voice');
const ytdl = require('@distube/ytdl-core');
const play = require('play-dl');
const ffmpegPath = require('ffmpeg-static');

if (ffmpegPath && !process.env.FFMPEG_PATH) {
  process.env.FFMPEG_PATH = ffmpegPath;
}

const TOKEN = process.env.DISCORD_TOKEN;
const CLIENT_ID = process.env.CLIENT_ID || process.env.CLIENT;
const GUILD_ID = process.env.GUILD_ID;
const SEW_USER_ID = process.env.SEW_USER_ID || '';
const YOUTUBE_COOKIE = process.env.YOUTUBE_COOKIE || '';

const DATA_FILE = path.join(__dirname, 'bot-data.json');

function loadData() {
  const defaultData = {
    welcome: {},
    goodbye: {},
    inviteTracker: {},
    inviteCounts: {},
    reactionRoles: {},
  };

  try {
    if (!fs.existsSync(DATA_FILE)) {
      fs.writeFileSync(DATA_FILE, JSON.stringify(defaultData, null, 2));
      return defaultData;
    }
    const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    return {
      welcome: raw.welcome || {},
      goodbye: raw.goodbye || {},
      inviteTracker: raw.inviteTracker || {},
      inviteCounts: raw.inviteCounts || {},
      reactionRoles: raw.reactionRoles || {},
    };
  } catch (err) {
    console.error('Gagal membaca bot-data.json, pakai data default:', err.message);
    return defaultData;
  }
}

const store = loadData();

function saveData() {
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify(store, null, 2));
  } catch (err) {
    console.error('Gagal menyimpan bot-data.json:', err.message);
  }
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessageReactions,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildInvites,
  ],
  partials: ['MESSAGE', 'CHANNEL', 'REACTION'],
});

const inviteCache = new Map();        // guildId -> Map(code -> { uses, inviter })
const musicSessions = new Map();      // guildId -> { connection, player, title }
const pendingChannelPick = new Map(); // `${userId}:${type}` -> channelId

const BORDERS = {
  diamond: '◆─◇──◆',
  stars: '✦──✧──✦',
  box: '┌─────┐',
  dots: '·°∘✧·°∘',
  line: '──────',
  brackets: '【───】',
  none: '',
};

const ARROWS = {
  arrow: '➤',
  bold: '➣',
  long: '➔',
  chevron: '›',
  sparkle: '✦',
  diamond: '❖',
  star: '✧',
  heart: '❥',
  triangle: '▸',
  dot: '•',
};

const INFO_KEYS = [
  'member',
  'invite_by',
  'total_invite',
  'total_member',
  'account_age',
  'inviter_rank',
  'invite_code',
  'link_uses',
];

function formatSewTag() {
  return SEW_USER_ID ? `<@${SEW_USER_ID}>` : '@Sew [Owner]';
}

function getMaintenanceMessage() {
  return `🛠️ **open control is under maintenance right now.** It will be back soon, thank you for your patience! > ${formatSewTag()}`;
}

function resolveColor(input, fallback = '#5865F2') {
  if (!input || typeof input !== 'string') return fallback;
  const trimmed = input.trim();
  if (/^#?[0-9A-Fa-f]{6}$/.test(trimmed)) {
    return trimmed.startsWith('#') ? trimmed : `#${trimmed}`;
  }
  return fallback;
}

function formatDuration(seconds) {
  const sec = Number(seconds);
  if (!Number.isFinite(sec) || sec <= 0) return 'Live';
  const mins = Math.floor(sec / 60);
  const rem = Math.floor(sec % 60);
  return `${mins}:${String(rem).padStart(2, '0')}`;
}

function formatAccountAge(createdTimestamp) {
  const diffMs = Math.max(0, Date.now() - createdTimestamp);
  const days = Math.floor(diffMs / (1000 * 60 * 60 * 24));
  if (days < 30) return `${days} hari (< 1 bulan)`;
  const months = Math.floor(days / 30);
  return `${months} bulan (${days} hari)`;
}

function getInviterRank(guild, inviterId) {
  const guildCounts = store.inviteCounts[guild.id] || {};
  const entries = Object.entries(guildCounts).sort((a, b) => b[1] - a[1]);
  const idx = entries.findIndex(([id]) => id === inviterId);
  return idx === -1 ? 'Unranked' : `#${idx + 1}`;
}

function applyPlaceholders(text, member, inviterTag = 'Unknown', inviterTotal = 0) {
  const guild = member.guild;
  return text
    .replaceAll('{user}', `${member}`)
    .replaceAll('{username}', member.user.username)
    .replaceAll('{server}', guild.name)
    .replaceAll('{count}', `${guild.memberCount}`)
    .replaceAll('{inviter}', inviterTag)
    .replaceAll('{invites}', `${inviterTotal}`);
}

function applyImageIfValid(embed, imageUrl) {
  if (!imageUrl) return embed;
  const trimmed = imageUrl.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    return embed.setImage(trimmed);
  }
  return embed;
}

function parseInfoSelection(rawInfoString) {
  if (!rawInfoString || !rawInfoString.trim()) {
    return ['member', 'invite_by', 'total_invite', 'total_member'];
  }
  const parts = rawInfoString
    .split(',')
    .map((s) => s.trim().toLowerCase().replace(/\s+/g, '_'))
    .filter((k) => INFO_KEYS.includes(k));

  const unique = [...new Set(parts)].slice(0, 5);
  return unique.length ? unique : ['member', 'invite_by', 'total_invite', 'total_member'];
}

function buildInviteCardEmbed(cfg, member, meta = {}) {
  const borderLine = BORDERS[cfg.borderStyle] ?? BORDERS.diamond;
  const arrow = ARROWS[cfg.arrowStyle] ?? ARROWS.arrow;
  const selectedInfo = Array.isArray(cfg.infoShow) && cfg.infoShow.length
    ? cfg.infoShow.slice(0, 5)
    : ['member', 'invite_by', 'total_invite', 'total_member'];

  const inviterMention = meta.inviterId ? `<@${meta.inviterId}>` : meta.inviterTag || 'Unknown';
  const totalInvites = meta.totalInvites ?? 0;
  const inviteCode = meta.inviteCode || 'Direct / Unknown';
  const linkUses = meta.linkUses ?? 0;
  const inviterRank = meta.inviterRank || 'Unranked';
  const accountAge = formatAccountAge(member.user.createdTimestamp);

  const infoMap = {
    member: `${arrow} **Member:** ${member}`,
    invite_by: `${arrow} **Invite By:** ${inviterMention}`,
    total_invite: `${arrow} **Total Invite:** ${totalInvites}`,
    total_member: `${arrow} **Total Member:** ${member.guild.memberCount}`,
    account_age: `${arrow} **Account Age:** ${accountAge}`,
    inviter_rank: `${arrow} **Inviter Rank:** ${inviterRank}`,
    invite_code: `${arrow} **Invite Code:** \`${inviteCode}\``,
    link_uses: `${arrow} **Link Uses:** ${linkUses}`,
  };

  const lines = [];
  if (borderLine) lines.push(borderLine);
  for (const key of selectedInfo) {
    if (infoMap[key]) lines.push(infoMap[key]);
  }

  return new EmbedBuilder()
    .setColor(resolveColor(cfg.color, '#5865F2'))
    .setTitle('INVITE TRACKER')
    .setDescription(lines.join('\n'));
}

async function cacheGuildInvites(guild) {
  try {
    const invites = await guild.invites.fetch();
    const map = new Map();
    invites.forEach((inv) =>
      map.set(inv.code, {
        uses: inv.uses || 0,
        inviter: inv.inviter || null,
      })
    );
    inviteCache.set(guild.id, map);
  } catch (err) {
    console.error(`Gagal fetch invites di ${guild.name}:`, err.message);
  }
}

function getYtdlAgent() {
  if (!YOUTUBE_COOKIE) return undefined;
  const cookies = YOUTUBE_COOKIE.split(';')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((pair) => {
      const idx = pair.indexOf('=');
      if (idx === -1) return null;
      return {
        name: pair.slice(0, idx).trim(),
        value: pair.slice(idx + 1).trim(),
      };
    })
    .filter(Boolean);

  return cookies.length ? ytdl.createAgent(cookies) : undefined;
}

// Definisi Slash Commands (deskripsi <= 100 karakter semua)
const commands = [
  new SlashCommandBuilder()
    .setName('ping')
    .setDescription('Cek latency bot dan API Discord'),

  new SlashCommandBuilder()
    .setName('reactionrole')
    .setDescription('Kelola reaction role')
    .addSubcommand((sub) =>
      sub
        .setName('make')
        .setDescription('Buat pesan reaction role')
        .addChannelOption((opt) =>
          opt.setName('channel').setDescription('Channel tujuan').setRequired(true)
        )
        .addStringOption((opt) =>
          opt.setName('title').setDescription('Judul embed').setRequired(true)
        )
        .addStringOption((opt) =>
          opt.setName('description').setDescription('Deskripsi embed').setRequired(true)
        )
        .addStringOption((opt) =>
          opt.setName('emoji').setDescription('Emoji (contoh: ✅)').setRequired(true)
        )
        .addRoleOption((opt) =>
          opt.setName('role').setDescription('Role yang diberikan').setRequired(true)
        )
        .addStringOption((opt) =>
          opt.setName('warna').setDescription('Warna hex embed (contoh: #5865F2)')
        )
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles),

  new SlashCommandBuilder()
    .setName('welcome')
    .setDescription('Kelola pesan sambutan member baru')
    .addSubcommand((sub) =>
      sub.setName('set').setDescription('Pilih channel lalu atur welcome message')
    )
    .addSubcommand((sub) =>
      sub.setName('test').setDescription('Tes kirim welcome message sekarang')
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

  new SlashCommandBuilder()
    .setName('goodbye')
    .setDescription('Kelola pesan perpisahan member keluar')
    .addSubcommand((sub) =>
      sub.setName('set').setDescription('Pilih channel lalu atur goodbye message')
    )
    .addSubcommand((sub) =>
      sub.setName('test').setDescription('Tes kirim goodbye message sekarang')
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

  new SlashCommandBuilder()
    .setName('invites')
    .setDescription('Kelola invite tracker')
    .addSubcommandGroup((group) =>
      group
        .setName('tracker')
        .setDescription('Atur invite tracker')
        .addSubcommand((sub) =>
          sub
            .setName('status')
            .setDescription('Aktifkan atau nonaktifkan invite tracker')
            .addStringOption((opt) =>
              opt
                .setName('state')
                .setDescription('Pilih status tracker')
                .setRequired(true)
                .addChoices(
                  { name: 'active', value: 'active' },
                  { name: 'deactivate', value: 'deactivate' }
                )
            )
            .addChannelOption((opt) =>
              opt.setName('channel').setDescription('Channel log join card')
            )
            .addStringOption((opt) =>
              opt
                .setName('info')
                .setDescription('Max 5 (koma): member,invite_by,total_invite,total_member,account_age,inviter_rank,invite_code')
            )
            .addStringOption((opt) =>
              opt
                .setName('border')
                .setDescription('Gaya border')
                .addChoices(
                  { name: 'Diamond line (◆─◇──◆)', value: 'diamond' },
                  { name: 'Stars (✦──✧──✦)', value: 'stars' },
                  { name: 'Box corners (┌─────┐)', value: 'box' },
                  { name: 'Soft dots (·°∘✧·°∘)', value: 'dots' },
                  { name: 'Thin line (──────)', value: 'line' },
                  { name: 'Brackets (【───】)', value: 'brackets' },
                  { name: 'No border', value: 'none' }
                )
            )
            .addStringOption((opt) =>
              opt
                .setName('arrow')
                .setDescription('Gaya arrow')
                .addChoices(
                  { name: 'Arrow (➤)', value: 'arrow' },
                  { name: 'Bold arrow (➣)', value: 'bold' },
                  { name: 'Long arrow (➔)', value: 'long' },
                  { name: 'Chevron (›)', value: 'chevron' },
                  { name: 'Sparkle (✦)', value: 'sparkle' },
                  { name: 'Diamond (❖)', value: 'diamond' },
                  { name: 'Soft star (✧)', value: 'star' },
                  { name: 'Heart tail (❥)', value: 'heart' },
                  { name: 'Triangle (▸)', value: 'triangle' },
                  { name: 'Dot (•)', value: 'dot' }
                )
            )
            .addStringOption((opt) =>
              opt.setName('pesan').setDescription('Pesan sambutan opsional ({user}, {server})')
            )
            .addStringOption((opt) =>
              opt.setName('warna').setDescription('Warna hex embed (contoh: #5865F2)')
            )
        )
        .addSubcommand((sub) =>
          sub.setName('test').setDescription('Tes kirim invite tracker card sekarang')
        )
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

  new SlashCommandBuilder()
    .setName('play')
    .setDescription('Putar lagu dari link atau judul YouTube')
    .addStringOption((opt) =>
      opt
        .setName('lagu')
        .setDescription('Masukkan link YouTube atau judul lagu')
        .setRequired(true)
    ),
].map((c) => c.toJSON());

client.once(Events.ClientReady, async (readyClient) => {
  const rest = new REST({ version: '10' }).setToken(TOKEN);

  try {
    console.log('Mendaftarkan slash commands...');
    if (GUILD_ID) {
      await rest.put(Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID), {
        body: commands,
      });
      console.log(`Slash commands terdaftar di guild ${GUILD_ID}`);
    } else {
      await rest.put(Routes.applicationCommands(CLIENT_ID), {
        body: commands,
      });
      console.log('Slash commands terdaftar secara global');
    }
  } catch (err) {
    console.error('Gagal mendaftarkan slash commands:', err);
  }

  for (const [, guild] of readyClient.guilds.cache) {
    await cacheGuildInvites(guild);
  }

  console.log(`Bot online sebagai ${readyClient.user.tag}`);
});

client.on(Events.InviteCreate, async (invite) => {
  if (invite.guild) await cacheGuildInvites(invite.guild);
});

client.on(Events.InviteDelete, async (invite) => {
  if (invite.guild) await cacheGuildInvites(invite.guild);
});

function buildConfigModal(type, existing) {
  const isWelcome = type === 'welcome';
  const modal = new ModalBuilder()
    .setCustomId(`modal_${type}_set`)
    .setTitle(isWelcome ? 'Welcome message' : 'Goodbye message');

  const titleInput = new TextInputBuilder()
    .setCustomId(`${type}_title`)
    .setLabel('Embed title')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setValue(existing?.title || (isWelcome ? 'WELCOME' : 'GOODBYE'));

  const descInput = new TextInputBuilder()
    .setCustomId(`${type}_desc`)
    .setLabel('Description ({user}, {server}, {count})')
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(true)
    .setValue(
      existing?.description ||
        (isWelcome ? 'Hello {user}, Welcome to {server}!' : 'Goodbye {user}!')
    );

  const imageInput = new TextInputBuilder()
    .setCustomId(`${type}_image`)
    .setLabel('Banner image URL (opsional)')
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setValue(existing?.imageUrl || '');

  const colorInput = new TextInputBuilder()
    .setCustomId(`${type}_color`)
    .setLabel('Warna hex embed (contoh: #5865F2)')
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setValue(existing?.color || (isWelcome ? '#5865F2' : '#ED4245'));

  modal.addComponents(
    new ActionRowBuilder().addComponents(titleInput),
    new ActionRowBuilder().addComponents(descInput),
    new ActionRowBuilder().addComponents(imageInput),
    new ActionRowBuilder().addComponents(colorInput)
  );

  return modal;
}

client.on(Events.InteractionCreate, async (interaction) => {
  if (interaction.isButton() && interaction.customId === 'open_controls_btn') {
    return interaction.reply({
      content: getMaintenanceMessage(),
    });
  }

  if (interaction.isButton() && interaction.customId.startsWith('music_')) {
    const session = musicSessions.get(interaction.guildId);
    if (!session) {
      return interaction.reply({
        content: 'Tidak ada lagu yang sedang berjalan.',
        ephemeral: true,
      });
    }

    if (interaction.customId === 'music_toggle') {
      if (session.player.state.status === AudioPlayerStatus.Paused) {
        session.player.unpause();
        return interaction.reply({ content: '▶️ Musik dilanjutkan.', ephemeral: true });
      }
      session.player.pause();
      return interaction.reply({ content: '⏸️ Musik dijeda.', ephemeral: true });
    }

    if (interaction.customId === 'music_clear') {
      session.player.stop(true);
      session.connection.destroy();
      musicSessions.delete(interaction.guildId);
      return interaction.reply({ content: '⏹️ Pemutaran dihentikan.', ephemeral: true });
    }

    return interaction.reply({
      content: 'Kontrol antrean tambahan sedang disederhanakan.',
      ephemeral: true,
    });
  }

  if (
    interaction.isChannelSelectMenu() &&
    (interaction.customId === 'pick_channel_welcome' ||
      interaction.customId === 'pick_channel_goodbye')
  ) {
    const type = interaction.customId === 'pick_channel_welcome' ? 'welcome' : 'goodbye';
    const selectedChannelId = interaction.values[0];
    pendingChannelPick.set(`${interaction.user.id}:${type}`, selectedChannelId);

    const existing =
      type === 'welcome'
        ? store.welcome[interaction.guildId]
        : store.goodbye[interaction.guildId];

    const modal = buildConfigModal(type, existing);
    return interaction.showModal(modal);
  }

  if (interaction.isModalSubmit()) {
    if (interaction.customId === 'modal_welcome_set') {
      const pickedId =
        pendingChannelPick.get(`${interaction.user.id}:welcome`) ||
        store.welcome[interaction.guildId]?.channelId ||
        interaction.channelId;

      const title = interaction.fields.getTextInputValue('welcome_title').trim() || 'WELCOME';
      const description =
        interaction.fields.getTextInputValue('welcome_desc').trim() ||
        'Hello {user}, Welcome to {server}!';
      const imageUrl = interaction.fields.getTextInputValue('welcome_image').trim();
      const color = resolveColor(
        interaction.fields.getTextInputValue('welcome_color'),
        '#5865F2'
      );

      store.welcome[interaction.guildId] = {
        channelId: pickedId,
        title,
        description,
        imageUrl,
        color,
      };
      saveData();

      return interaction.reply({
        content: `Welcome message tersimpan untuk <#${pickedId}> (warna \`${color}\`). Pakai \`/welcome test\` untuk mencoba kirim.`,
        ephemeral: true,
      });
    }

    if (interaction.customId === 'modal_goodbye_set') {
      const pickedId =
        pendingChannelPick.get(`${interaction.user.id}:goodbye`) ||
        store.goodbye[interaction.guildId]?.channelId ||
        interaction.channelId;

      const title = interaction.fields.getTextInputValue('goodbye_title').trim() || 'GOODBYE';
      const description =
        interaction.fields.getTextInputValue('goodbye_desc').trim() || 'Goodbye {user}!';
      const imageUrl = interaction.fields.getTextInputValue('goodbye_image').trim();
      const color = resolveColor(
        interaction.fields.getTextInputValue('goodbye_color'),
        '#ED4245'
      );

      store.goodbye[interaction.guildId] = {
        channelId: pickedId,
        title,
        description,
        imageUrl,
        color,
      };
      saveData();

      return interaction.reply({
        content: `Goodbye message tersimpan untuk <#${pickedId}> (warna \`${color}\`). Pakai \`/goodbye test\` untuk mencoba kirim.`,
        ephemeral: true,
      });
    }
  }

  if (!interaction.isChatInputCommand()) return;

  // /ping -> tampilan seperti screenshot dengan icon & nama server di bawah
  if (interaction.commandName === 'ping') {
    const sent = await interaction.reply({
      content: 'Mengukur latency...',
      fetchReply: true,
    });

    const msgLatency = Math.max(0, sent.createdTimestamp - interaction.createdTimestamp);
    const apiPing = Math.max(0, Math.round(client.ws.ping));
    const guildName = interaction.guild?.name || client.user.username;
    const guildIcon = interaction.guild?.iconURL({ extension: 'png', size: 128 });

    const embed = new EmbedBuilder()
      .setColor('#2B2D31')
      .setTitle(`${client.user.username}✨`)
      .setDescription(
        `\`\`\`\n` +
          `Message Latency    :${msgLatency}ms\n` +
          `Api Ping (Websocket) :${apiPing}ms\n` +
          `\`\`\``
      )
      .setFooter({
        text: guildName,
        ...(guildIcon ? { iconURL: guildIcon } : {}),
      });

    return interaction.editReply({
      content: null,
      embeds: [embed],
    });
  }

  // /reactionrole make
  if (interaction.commandName === 'reactionrole') {
    const sub = interaction.options.getSubcommand();
    if (sub === 'make') {
      const channel = interaction.options.getChannel('channel', true);
      const title = interaction.options.getString('title', true);
      const rawDesc = interaction.options.getString('description', true);
      const emoji = interaction.options.getString('emoji', true).trim();
      const role = interaction.options.getRole('role', true);
      const color = resolveColor(interaction.options.getString('warna'), '#5865F2');

      try {
        const description = rawDesc.includes('{roles}')
          ? rawDesc.replaceAll('{roles}', `<@&${role.id}>`)
          : `${rawDesc} ${emoji} <@&${role.id}>`;

        const embed = new EmbedBuilder()
          .setColor(color)
          .setTitle(title)
          .setDescription(description);

        const msg = await channel.send({ embeds: [embed] });
        await msg.react(emoji);
        store.reactionRoles[msg.id] = { emoji, roleId: role.id, color };
        saveData();

        await interaction.reply({
          content: `Reaction role dibuat di ${channel} (${emoji} → **${role.name}**).`,
          ephemeral: true,
        });
      } catch (err) {
        console.error(err);
        await interaction.reply({
          content: 'Gagal membuat reaction role. Cek izin bot & format emoji.',
          ephemeral: true,
        });
      }
    }
  }

  // /welcome set & /welcome test
  if (interaction.commandName === 'welcome') {
    const sub = interaction.options.getSubcommand();

    if (sub === 'set') {
      const selectMenu = new ChannelSelectMenuBuilder()
        .setCustomId('pick_channel_welcome')
        .setPlaceholder('Pilih channel welcome...')
        .setChannelTypes([ChannelType.GuildText, ChannelType.GuildAnnouncement]);

      return interaction.reply({
        content: 'Pilih channel tujuan untuk **Welcome message**:',
        components: [new ActionRowBuilder().addComponents(selectMenu)],
        ephemeral: true,
      });
    }

    if (sub === 'test') {
      const wc = store.welcome[interaction.guildId];
      if (!wc?.channelId) {
        return interaction.reply({
          content: 'Welcome message belum diatur. Jalankan `/welcome set` dulu.',
          ephemeral: true,
        });
      }

      const ch = interaction.guild.channels.cache.get(wc.channelId);
      if (!ch?.isTextBased()) {
        return interaction.reply({
          content: 'Channel welcome tidak ditemukan atau bukan text channel.',
          ephemeral: true,
        });
      }

      const embed = new EmbedBuilder()
        .setColor(resolveColor(wc.color, '#5865F2'))
        .setTitle(wc.title)
        .setDescription(applyPlaceholders(wc.description, interaction.member));
      applyImageIfValid(embed, wc.imageUrl);

      await ch.send({
        content: `${interaction.member}`,
        embeds: [embed],
      });

      return interaction.reply({
        content: `Tes welcome terkirim ke ${ch}.`,
        ephemeral: true,
      });
    }
  }

  // /goodbye set & /goodbye test
  if (interaction.commandName === 'goodbye') {
    const sub = interaction.options.getSubcommand();

    if (sub === 'set') {
      const selectMenu = new ChannelSelectMenuBuilder()
        .setCustomId('pick_channel_goodbye')
        .setPlaceholder('Pilih channel goodbye...')
        .setChannelTypes([ChannelType.GuildText, ChannelType.GuildAnnouncement]);

      return interaction.reply({
        content: 'Pilih channel tujuan untuk **Goodbye message**:',
        components: [new ActionRowBuilder().addComponents(selectMenu)],
        ephemeral: true,
      });
    }

    if (sub === 'test') {
      const gb = store.goodbye[interaction.guildId];
      if (!gb?.channelId) {
        return interaction.reply({
          content: 'Goodbye message belum diatur. Jalankan `/goodbye set` dulu.',
          ephemeral: true,
        });
      }

      const ch = interaction.guild.channels.cache.get(gb.channelId);
      if (!ch?.isTextBased()) {
        return interaction.reply({
          content: 'Channel goodbye tidak ditemukan atau bukan text channel.',
          ephemeral: true,
        });
      }

      const embed = new EmbedBuilder()
        .setColor(resolveColor(gb.color, '#ED4245'))
        .setTitle(gb.title)
        .setDescription(applyPlaceholders(gb.description, interaction.member));
      applyImageIfValid(embed, gb.imageUrl);

      await ch.send({
        content: `${interaction.member}`,
        embeds: [embed],
      });

      return interaction.reply({
        content: `Tes goodbye terkirim ke ${ch}.`,
        ephemeral: true,
      });
    }
  }

  // /invites tracker status & /invites tracker test
  if (interaction.commandName === 'invites') {
    const group = interaction.options.getSubcommandGroup(false);
    const sub = interaction.options.getSubcommand();

    if (group === 'tracker' && sub === 'status') {
      const prev = store.inviteTracker[interaction.guildId] || {
        active: false,
        logChannelId: store.welcome[interaction.guildId]?.channelId || interaction.channelId,
        infoShow: ['member', 'invite_by', 'total_invite', 'total_member'],
        borderStyle: 'diamond',
        arrowStyle: 'arrow',
        greetingMessage: '',
        color: '#5865F2',
      };

      const state = interaction.options.getString('state', true);
      const pickedChannel = interaction.options.getChannel('channel');
      const rawInfo = interaction.options.getString('info');
      const borderStyle = interaction.options.getString('border') || prev.borderStyle || 'diamond';
      const arrowStyle = interaction.options.getString('arrow') || prev.arrowStyle || 'arrow';
      const pesan = interaction.options.getString('pesan');
      const color = resolveColor(interaction.options.getString('warna'), prev.color || '#5865F2');

      const isActive = state === 'active';
      const logChannelId = pickedChannel?.id || prev.logChannelId || interaction.channelId;
      const infoShow = rawInfo !== null ? parseInfoSelection(rawInfo) : prev.infoShow;
      const greetingMessage = pesan !== null ? pesan : prev.greetingMessage || '';

      store.inviteTracker[interaction.guildId] = {
        active: isActive,
        logChannelId,
        infoShow,
        borderStyle,
        arrowStyle,
        greetingMessage,
        color,
      };
      saveData();

      if (isActive && interaction.guild) {
        await cacheGuildInvites(interaction.guild);
      }

      return interaction.reply({
        content: `Invite tracker sekarang **${isActive ? 'active' : 'deactivate'}** (Log channel: <#${logChannelId}>, Info: \`${infoShow.join(', ')}\`).`,
        ephemeral: true,
      });
    }

    if (group === 'tracker' && sub === 'test') {
      const cfg = store.inviteTracker[interaction.guildId] || {
        active: true,
        logChannelId: store.welcome[interaction.guildId]?.channelId || interaction.channelId,
        infoShow: ['member', 'invite_by', 'total_invite', 'total_member'],
        borderStyle: 'diamond',
        arrowStyle: 'arrow',
        greetingMessage: 'Selamat datang {user} di {server}!',
        color: '#5865F2',
      };

      const ch = interaction.guild.channels.cache.get(cfg.logChannelId || interaction.channelId);
      if (!ch?.isTextBased()) {
        return interaction.reply({
          content: 'Channel log invite tracker tidak ditemukan.',
          ephemeral: true,
        });
      }

      const currentCount = store.inviteCounts[interaction.guildId]?.[interaction.user.id] || 1;
      const cardEmbed = buildInviteCardEmbed(cfg, interaction.member, {
        inviterId: interaction.user.id,
        inviterTag: interaction.user.tag,
        totalInvites: currentCount,
        inviterRank: getInviterRank(interaction.guild, interaction.user.id),
        inviteCode: 'TESTCODE',
        linkUses: currentCount,
      });

      const greetingText = cfg.greetingMessage
        ? `${interaction.member} • ${applyPlaceholders(
            cfg.greetingMessage,
            interaction.member,
            interaction.user.tag,
            currentCount
          )}`
        : `${interaction.member}`;

      await ch.send({
        content: greetingText,
        embeds: [cardEmbed],
      });

      return interaction.reply({
        content: `Tes invite tracker card terkirim ke ${ch}.`,
        ephemeral: true,
      });
    }
  }

  // /play
  if (interaction.commandName === 'play') {
    const query = interaction.options.getString('lagu', true).trim();
    const voiceChannel = interaction.member?.voice?.channel;

    if (!voiceChannel) {
      return interaction.reply({
        content: 'Kamu harus masuk ke voice channel dulu.',
        ephemeral: true,
      });
    }

    const botPerms = voiceChannel.permissionsFor(interaction.guild.members.me);
    if (
      !botPerms?.has(PermissionFlagsBits.Connect) ||
      !botPerms?.has(PermissionFlagsBits.Speak)
    ) {
      return interaction.reply({
        content: 'Bot tidak punya izin **Connect** atau **Speak** di voice channel tersebut.',
        ephemeral: true,
      });
    }

    await interaction.deferReply();

    try {
      let videoUrl = query;
      let title = query;
      let author = interaction.user.displayName || interaction.user.username;
      let durationText = '—';
      let thumbnailUrl = null;
      let audioStream = null;
      let streamType = undefined;

      const agent = getYtdlAgent();

      if (ytdl.validateURL(query)) {
        const info = await ytdl.getBasicInfo(query, agent ? { agent } : undefined);
        videoUrl = info.videoDetails.video_url;
        title = info.videoDetails.title;
        author = info.videoDetails.author?.name || author;
        durationText = formatDuration(info.videoDetails.lengthSeconds);
        thumbnailUrl = info.videoDetails.thumbnails?.at(-1)?.url || null;
      } else {
        const searchRes = await fetch(
          `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`
        );
        const html = await searchRes.text();
        const match = html.match(/"videoId":"([a-zA-Z0-9_-]{11})"/);
        if (!match) {
          return interaction.editReply(`Lagu **"${query}"** tidak ditemukan.`);
        }
        videoUrl = `https://www.youtube.com/watch?v=${match[1]}`;
        const info = await ytdl.getBasicInfo(videoUrl, agent ? { agent } : undefined);
        title = info.videoDetails.title;
        author = info.videoDetails.author?.name || author;
        durationText = formatDuration(info.videoDetails.lengthSeconds);
        thumbnailUrl = info.videoDetails.thumbnails?.at(-1)?.url || null;
      }

      try {
        audioStream = ytdl(videoUrl, {
          filter: 'audioonly',
          quality: 'highestaudio',
          highWaterMark: 1 << 25,
          ...(agent ? { agent } : {}),
        });
      } catch (ytdlErr) {
        if (/sign in to confirm you’re not a bot|bot/i.test(ytdlErr.message || '')) {
          const fallback = await play.stream(videoUrl);
          audioStream = fallback.stream;
          streamType = fallback.type;
        } else {
          throw ytdlErr;
        }
      }

      const connection = joinVoiceChannel({
        channelId: voiceChannel.id,
        guildId: interaction.guildId,
        adapterCreator: interaction.guild.voiceAdapterCreator,
      });

      const resource = createAudioResource(
        audioStream,
        streamType ? { inputType: streamType } : undefined
      );

      const player = createAudioPlayer({
        behaviors: {
          noSubscriber: NoSubscriberBehavior.Pause,
        },
      });

      player.play(resource);
      connection.subscribe(player);
      musicSessions.set(interaction.guildId, {
        connection,
        player,
        title,
      });

      player.on(AudioPlayerStatus.Idle, () => {
        musicSessions.delete(interaction.guildId);
        connection.destroy();
      });

      player.on('error', (playerErr) => {
        console.error('Audio player error:', playerErr);
        musicSessions.delete(interaction.guildId);
        connection.destroy();
      });

      const addedEmbed = new EmbedBuilder()
        .setColor('#2ECC71')
        .setDescription(`Added **${title}** • starts now`);

      const nowPlayingEmbed = new EmbedBuilder()
        .setColor('#2B2D31')
        .setDescription(
          `Added by ${interaction.user}\n` +
            `**${title}**\n` +
            `${author} • \`${durationText}\`\n\n` +
            `Up next: — • Autoplay on`
        );

      if (thumbnailUrl) {
        nowPlayingEmbed.setThumbnail(thumbnailUrl);
      }

      const controlRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId('music_prev')
          .setLabel('⏮')
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId('music_toggle')
          .setLabel('⏯')
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId('music_next')
          .setLabel('⏭')
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId('music_clear')
          .setLabel('⏹')
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId('music_shuffle')
          .setLabel('🔀')
          .setStyle(ButtonStyle.Secondary)
      );

      const openControlsRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId('open_controls_btn')
          .setLabel('Open controls')
          .setStyle(ButtonStyle.Secondary)
      );

      await interaction.editReply({
        embeds: [addedEmbed, nowPlayingEmbed],
        components: [controlRow, openControlsRow],
      });
    } catch (err) {
      console.error('Gagal memutar lagu:', err);
      await interaction.editReply(
        `Gagal memutar lagu (\`${err.message || 'stream error'}\`).`
      );
    }
  }
});

// Member Join -> Invite Tracker + Welcome
client.on(Events.GuildMemberAdd, async (member) => {
  let inviterTag = 'Unknown';
  let inviterId = null;
  let nextCount = 0;
  let inviteCode = 'Unknown';
  let linkUses = 0;

  const trackerCfg = store.inviteTracker[member.guild.id];

  if (trackerCfg?.active) {
    try {
      const oldInvites = inviteCache.get(member.guild.id) || new Map();
      const newInvites = await member.guild.invites.fetch();

      const usedInvite = newInvites.find(
        (inv) => (inv.uses || 0) > (oldInvites.get(inv.code)?.uses || 0)
      );

      const updatedMap = new Map();
      newInvites.forEach((inv) =>
        updatedMap.set(inv.code, {
          uses: inv.uses || 0,
          inviter: inv.inviter || null,
        })
      );
      inviteCache.set(member.guild.id, updatedMap);

      if (usedInvite) {
        inviteCode = usedInvite.code;
        linkUses = usedInvite.uses || 0;
        if (usedInvite.inviter) {
          inviterId = usedInvite.inviter.id;
          inviterTag = usedInvite.inviter.tag;
          if (!store.inviteCounts[member.guild.id]) {
            store.inviteCounts[member.guild.id] = {};
          }
          nextCount = (store.inviteCounts[member.guild.id][usedInvite.inviter.id] || 0) + 1;
          store.inviteCounts[member.guild.id][usedInvite.inviter.id] = nextCount;
          saveData();
        }
      }

      if (trackerCfg.logChannelId) {
        const logCh = member.guild.channels.cache.get(trackerCfg.logChannelId);
        if (logCh?.isTextBased()) {
          const trackerEmbed = buildInviteCardEmbed(trackerCfg, member, {
            inviterId,
            inviterTag,
            totalInvites: nextCount,
            inviterRank: inviterId ? getInviterRank(member.guild, inviterId) : 'Unranked',
            inviteCode,
            linkUses,
          });

          const mentions = [
            `${member}`,
            inviterId ? `<@${inviterId}>` : null,
            trackerCfg.greetingMessage
              ? applyPlaceholders(trackerCfg.greetingMessage, member, inviterTag, nextCount)
              : null,
          ]
            .filter(Boolean)
            .join(' • ');

          await logCh.send({
            content: mentions,
            embeds: [trackerEmbed],
          }).catch(console.error);
        }
      }
    } catch (err) {
      console.error('Invite tracker error:', err.message);
    }
  }

  const wc = store.welcome[member.guild.id];
  if (wc?.channelId) {
    const ch = member.guild.channels.cache.get(wc.channelId);
    if (ch?.isTextBased()) {
      const embed = new EmbedBuilder()
        .setColor(resolveColor(wc.color, '#5865F2'))
        .setTitle(wc.title)
        .setDescription(applyPlaceholders(wc.description, member, inviterTag, nextCount));

      applyImageIfValid(embed, wc.imageUrl);

      await ch.send({
        content: `${member}`,
        embeds: [embed],
      }).catch(console.error);
    }
  }
});

// Member Leave -> Goodbye
client.on(Events.GuildMemberRemove, async (member) => {
  const gb = store.goodbye[member.guild.id];
  if (!gb?.channelId) return;

  const ch = member.guild.channels.cache.get(gb.channelId);
  if (ch?.isTextBased()) {
    const embed = new EmbedBuilder()
      .setColor(resolveColor(gb.color, '#ED4245'))
      .setTitle(gb.title)
      .setDescription(applyPlaceholders(gb.description, member));

    applyImageIfValid(embed, gb.imageUrl);

    await ch.send({
      content: `${member}`,
      embeds: [embed],
    }).catch(console.error);
  }
});

// Reaction Add -> Beri Role
client.on(Events.MessageReactionAdd, async (reaction, user) => {
  if (user.bot) return;
  if (reaction.partial) {
    try {
      await reaction.fetch();
    } catch {
      return;
    }
  }

  const cfg = store.reactionRoles[reaction.message.id];
  if (!cfg) return;

  const fullEmoji = reaction.emoji.id
    ? `<:${reaction.emoji.name}:${reaction.emoji.id}>`
    : reaction.emoji.name;

  if (fullEmoji !== cfg.emoji && reaction.emoji.name !== cfg.emoji) return;

  const guildMember = await reaction.message.guild?.members
    .fetch(user.id)
    .catch(() => null);
  if (guildMember) {
    await guildMember.roles.add(cfg.roleId).catch(console.error);
  }
});

// Reaction Remove -> Lepas Role
client.on(Events.MessageReactionRemove, async (reaction, user) => {
  if (user.bot) return;
  if (reaction.partial) {
    try {
      await reaction.fetch();
    } catch {
      return;
    }
  }

  const cfg = store.reactionRoles[reaction.message.id];
  if (!cfg) return;

  const fullEmoji = reaction.emoji.id
    ? `<:${reaction.emoji.name}:${reaction.emoji.id}>`
    : reaction.emoji.name;

  if (fullEmoji !== cfg.emoji && reaction.emoji.name !== cfg.emoji) return;

  const guildMember = await reaction.message.guild?.members
    .fetch(user.id)
    .catch(() => null);
  if (guildMember) {
    await guildMember.roles.remove(cfg.roleId).catch(console.error);
  }
});

client.login(TOKEN);
