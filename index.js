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
  Events,
} = require('discord.js');
const {
  joinVoiceChannel,
  createAudioPlayer,
  createAudioResource,
  AudioPlayerStatus,
  NoSubscriberBehavior,
  getVoiceConnection,
} = require('@discordjs/voice');
const ytdl = require('@distube/ytdl-core');
const ffmpegPath = require('ffmpeg-static');

if (ffmpegPath && !process.env.FFMPEG_PATH) {
  process.env.FFMPEG_PATH = ffmpegPath;
}

const TOKEN = process.env.DISCORD_TOKEN;
const CLIENT_ID = process.env.CLIENT_ID || process.env.CLIENT;
const GUILD_ID = process.env.GUILD_ID;
const SEW_USER_ID = process.env.SEW_USER_ID || '';

const DATA_FILE = path.join(__dirname, 'bot-data.json');

function loadData() {
  const defaultData = {
    welcome: {},        // guildId -> { channelId, title, description, imageUrl, color }
    goodbye: {},        // guildId -> { channelId, title, description, imageUrl, color }
    inviteTracker: {},  // guildId -> { active, logChannelId, color }
    inviteCounts: {},   // guildId -> { inviterId -> count }
    reactionRoles: {},  // messageId -> { emoji, roleId, color }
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

const inviteCache = new Map(); // guildId -> Map(code -> uses)
const musicSessions = new Map(); // guildId -> { connection, player, title, guildId }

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

async function cacheGuildInvites(guild) {
  try {
    const invites = await guild.invites.fetch();
    const map = new Map();
    invites.forEach((inv) => map.set(inv.code, inv.uses || 0));
    inviteCache.set(guild.id, map);
  } catch (err) {
    console.error(`Gagal fetch invites di ${guild.name}:`, err.message);
  }
}

// Definisi Slash Commands (tanpa /stop)
const commands = [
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
          opt.setName('pesan').setDescription('Isi pesan').setRequired(true)
        )
        .addStringOption((opt) =>
          opt.setName('emoji').setDescription('Emoji (contoh: ✅ atau 🎉)').setRequired(true)
        )
        .addRoleOption((opt) =>
          opt.setName('role').setDescription('Role yang diberikan').setRequired(true)
        )
        .addStringOption((opt) =>
          opt.setName('warna').setDescription('Warna hex embed (contoh: #5865F2 atau #2ECC71)')
        )
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles),

  new SlashCommandBuilder()
    .setName('welcome')
    .setDescription('Kelola pesan sambutan member baru')
    .addSubcommand((sub) =>
      sub.setName('set').setDescription('Buka form atur welcome message')
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

  new SlashCommandBuilder()
    .setName('goodbye')
    .setDescription('Kelola pesan perpisahan member keluar')
    .addSubcommand((sub) =>
      sub.setName('set').setDescription('Buka form atur goodbye message')
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

  new SlashCommandBuilder()
    .setName('invite')
    .setDescription('Kelola invite tracker')
    .addSubcommandGroup((group) =>
      group
        .setName('tracker')
        .setDescription('Atur status invite tracker')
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
              opt
                .setName('channel')
                .setDescription('Channel log join card (opsional)')
            )
            .addStringOption((opt) =>
              opt.setName('warna').setDescription('Warna hex embed tracker (contoh: #5865F2)')
            )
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

  new SlashCommandBuilder()
    .setName('controls')
    .setDescription('Buka panel kontrol musik'),
].map((c) => c.toJSON());

// Registrasi Slash Commands + Cache Invite saat Ready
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

// Handler Slash Commands, Modal & Button
client.on(Events.InteractionCreate, async (interaction) => {
  // Tombol Open Controls -> Maintenance dengan tag Sew
  if (interaction.isButton() && interaction.customId === 'open_controls_btn') {
    return interaction.reply({
      content: getMaintenanceMessage(),
    });
  }

  // Tombol kontrol visual di kartu musik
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
      content: 'Mode antrean/navigasi cepat sedang disederhanakan.',
      ephemeral: true,
    });
  }

  if (interaction.isModalSubmit()) {
    if (interaction.customId === 'modal_welcome_set') {
      const channelInput = interaction.fields.getTextInputValue('wc_channel').replace(/[<#>]/g, '').trim();
      const title = interaction.fields.getTextInputValue('wc_title').trim() || 'WELCOME';
      const description =
        interaction.fields.getTextInputValue('wc_desc').trim() || 'Hello {user}, Welcome to {server}!';
      const imageUrl = interaction.fields.getTextInputValue('wc_image').trim();
      const color = resolveColor(interaction.fields.getTextInputValue('wc_color'), '#5865F2');

      const targetChannelId = channelInput || interaction.channelId;
      store.welcome[interaction.guildId] = {
        channelId: targetChannelId,
        title,
        description,
        imageUrl,
        color,
      };
      saveData();

      return interaction.reply({
        content: `Welcome message tersimpan untuk <#${targetChannelId}> (warna \`${color}\`).`,
        ephemeral: true,
      });
    }

    if (interaction.customId === 'modal_goodbye_set') {
      const channelInput = interaction.fields.getTextInputValue('gb_channel').replace(/[<#>]/g, '').trim();
      const title = interaction.fields.getTextInputValue('gb_title').trim() || 'GOODBYE';
      const description =
        interaction.fields.getTextInputValue('gb_desc').trim() || 'Goodbye {user}!';
      const imageUrl = interaction.fields.getTextInputValue('gb_image').trim();
      const color = resolveColor(interaction.fields.getTextInputValue('gb_color'), '#ED4245');

      const targetChannelId = channelInput || interaction.channelId;
      store.goodbye[interaction.guildId] = {
        channelId: targetChannelId,
        title,
        description,
        imageUrl,
        color,
      };
      saveData();

      return interaction.reply({
        content: `Goodbye message tersimpan untuk <#${targetChannelId}> (warna \`${color}\`).`,
        ephemeral: true,
      });
    }
  }

  if (!interaction.isChatInputCommand()) return;

  // /reactionrole make
  if (interaction.commandName === 'reactionrole') {
    const sub = interaction.options.getSubcommand();
    if (sub === 'make') {
      const channel = interaction.options.getChannel('channel', true);
      const pesan = interaction.options.getString('pesan', true);
      const emoji = interaction.options.getString('emoji', true).trim();
      const role = interaction.options.getRole('role', true);
      const color = resolveColor(interaction.options.getString('warna'), '#5865F2');

      try {
        const embed = new EmbedBuilder()
          .setColor(color)
          .setTitle('ROLE VERIFICATION')
          .setDescription(
            pesan.includes('{roles}')
              ? pesan.replaceAll('{roles}', `<@&${role.id}>`)
              : `${pesan} ${emoji} <@&${role.id}>`
          );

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

  // /welcome set
  if (interaction.commandName === 'welcome') {
    const existing = store.welcome[interaction.guildId];
    const modal = new ModalBuilder()
      .setCustomId('modal_welcome_set')
      .setTitle('Welcome message');

    const channelInput = new TextInputBuilder()
      .setCustomId('wc_channel')
      .setLabel('Channel ID (kosongkan = channel ini)')
      .setStyle(TextInputStyle.Short)
      .setRequired(false)
      .setValue(existing?.channelId || interaction.channelId);

    const titleInput = new TextInputBuilder()
      .setCustomId('wc_title')
      .setLabel('Embed title')
      .setStyle(TextInputStyle.Short)
      .setRequired(true)
      .setValue(existing?.title || 'WELCOME');

    const descInput = new TextInputBuilder()
      .setCustomId('wc_desc')
      .setLabel('Description ({user}, {server}, {count})')
      .setStyle(TextInputStyle.Paragraph)
      .setRequired(true)
      .setValue(existing?.description || 'Hello {user}, Welcome to {server}!');

    const imageInput = new TextInputBuilder()
      .setCustomId('wc_image')
      .setLabel('Banner image URL (opsional)')
      .setStyle(TextInputStyle.Short)
      .setRequired(false)
      .setValue(existing?.imageUrl || '');

    const colorInput = new TextInputBuilder()
      .setCustomId('wc_color')
      .setLabel('Embed color hex (contoh: #5865F2)')
      .setStyle(TextInputStyle.Short)
      .setRequired(false)
      .setValue(existing?.color || '#5865F2');

    modal.addComponents(
      new ActionRowBuilder().addComponents(channelInput),
      new ActionRowBuilder().addComponents(titleInput),
      new ActionRowBuilder().addComponents(descInput),
      new ActionRowBuilder().addComponents(imageInput),
      new ActionRowBuilder().addComponents(colorInput)
    );

    return interaction.showModal(modal);
  }

  // /goodbye set
  if (interaction.commandName === 'goodbye') {
    const existing = store.goodbye[interaction.guildId];
    const modal = new ModalBuilder()
      .setCustomId('modal_goodbye_set')
      .setTitle('Goodbye message');

    const channelInput = new TextInputBuilder()
      .setCustomId('gb_channel')
      .setLabel('Channel ID (kosongkan = channel ini)')
      .setStyle(TextInputStyle.Short)
      .setRequired(false)
      .setValue(existing?.channelId || interaction.channelId);

    const titleInput = new TextInputBuilder()
      .setCustomId('gb_title')
      .setLabel('Embed title')
      .setStyle(TextInputStyle.Short)
      .setRequired(true)
      .setValue(existing?.title || 'GOODBYE');

    const descInput = new TextInputBuilder()
      .setCustomId('gb_desc')
      .setLabel('Description ({user}, {server}, {count})')
      .setStyle(TextInputStyle.Paragraph)
      .setRequired(true)
      .setValue(existing?.description || 'Goodbye {user}!');

    const imageInput = new TextInputBuilder()
      .setCustomId('gb_image')
      .setLabel('Banner image URL (opsional)')
      .setStyle(TextInputStyle.Short)
      .setRequired(false)
      .setValue(existing?.imageUrl || '');

    const colorInput = new TextInputBuilder()
      .setCustomId('gb_color')
      .setLabel('Embed color hex (contoh: #ED4245)')
      .setStyle(TextInputStyle.Short)
      .setRequired(false)
      .setValue(existing?.color || '#ED4245');

    modal.addComponents(
      new ActionRowBuilder().addComponents(channelInput),
      new ActionRowBuilder().addComponents(titleInput),
      new ActionRowBuilder().addComponents(descInput),
      new ActionRowBuilder().addComponents(imageInput),
      new ActionRowBuilder().addComponents(colorInput)
    );

    return interaction.showModal(modal);
  }

  // /invite tracker status <active|deactivate>
  if (interaction.commandName === 'invite') {
    const sub = interaction.options.getSubcommand();
    if (sub === 'status') {
      const state = interaction.options.getString('state', true);
      const pickedChannel = interaction.options.getChannel('channel');
      const color = resolveColor(
        interaction.options.getString('warna'),
        store.inviteTracker[interaction.guildId]?.color || '#5865F2'
      );
      const prev = store.inviteTracker[interaction.guildId] || {
        active: false,
        logChannelId: store.welcome[interaction.guildId]?.channelId || interaction.channelId,
      };

      const isActive = state === 'active';
      const logChannelId = pickedChannel?.id || prev.logChannelId || interaction.channelId;

      store.inviteTracker[interaction.guildId] = {
        active: isActive,
        logChannelId,
        color,
      };
      saveData();

      if (isActive && interaction.guild) {
        await cacheGuildInvites(interaction.guild);
      }

      return interaction.reply({
        content: `Invite tracker sekarang **${isActive ? 'active' : 'deactivate'}** (Log channel: <#${logChannelId}>).`,
        ephemeral: true,
      });
    }
  }

  // /controls
  if (interaction.commandName === 'controls') {
    return interaction.reply({
      content: getMaintenanceMessage(),
    });
  }

  // /play -> tampilan gaya Green Bot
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
    if (!botPerms?.has(PermissionFlagsBits.Connect) || !botPerms?.has(PermissionFlagsBits.Speak)) {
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

      if (ytdl.validateURL(query)) {
        const info = await ytdl.getBasicInfo(query);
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
        const info = await ytdl.getBasicInfo(videoUrl);
        title = info.videoDetails.title;
        author = info.videoDetails.author?.name || author;
        durationText = formatDuration(info.videoDetails.lengthSeconds);
        thumbnailUrl = info.videoDetails.thumbnails?.at(-1)?.url || null;
      }

      const connection = joinVoiceChannel({
        channelId: voiceChannel.id,
        guildId: interaction.guildId,
        adapterCreator: interaction.guild.voiceAdapterCreator,
      });

      const audioStream = ytdl(videoUrl, {
        filter: 'audioonly',
        quality: 'highestaudio',
        highWaterMark: 1 << 25,
      });

      audioStream.on('error', (streamErr) => {
        console.error('YTDL stream error:', streamErr);
      });

      const resource = createAudioResource(audioStream);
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
        guildId: interaction.guildId,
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
        `Gagal memutar lagu (\`${err.message || 'stream error'}\`). Pastikan link/judul valid dan bot punya izin masuk voice channel.`
      );
    }
  }
});

// Member Join -> Welcome + Invite Tracker
client.on(Events.GuildMemberAdd, async (member) => {
  let inviterTag = 'Unknown';
  let nextCount = 0;
  const trackerCfg = store.inviteTracker[member.guild.id];

  if (trackerCfg?.active) {
    try {
      const oldInvites = inviteCache.get(member.guild.id) || new Map();
      const newInvites = await member.guild.invites.fetch();

      const usedInvite = newInvites.find(
        (inv) => (inv.uses || 0) > (oldInvites.get(inv.code) || 0)
      );

      const updatedMap = new Map();
      newInvites.forEach((inv) => updatedMap.set(inv.code, inv.uses || 0));
      inviteCache.set(member.guild.id, updatedMap);

      if (usedInvite?.inviter) {
        inviterTag = usedInvite.inviter.tag;
        if (!store.inviteCounts[member.guild.id]) {
          store.inviteCounts[member.guild.id] = {};
        }
        nextCount = (store.inviteCounts[member.guild.id][usedInvite.inviter.id] || 0) + 1;
        store.inviteCounts[member.guild.id][usedInvite.inviter.id] = nextCount;
        saveData();
      }

      if (trackerCfg.logChannelId) {
        const logCh = member.guild.channels.cache.get(trackerCfg.logChannelId);
        if (logCh?.isTextBased()) {
          const trackerEmbed = new EmbedBuilder()
            .setColor(resolveColor(trackerCfg.color, '#5865F2'))
            .setTitle('INVITE TRACKER')
            .setDescription(
              `◆─◇──◆\n` +
                `➤ **Member:** ${member}\n` +
                `➤ **Invite By:** ${inviterTag}\n` +
                `➤ **Total Invite:** ${nextCount}\n` +
                `➤ **Total Member:** ${member.guild.memberCount}`
            );
          await logCh.send({ embeds: [trackerEmbed] }).catch(console.error);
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

client.login(TOKEN);
