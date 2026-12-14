require('dotenv').config();
const {
  Client,
  GatewayIntentBits,
  SlashCommandBuilder,
  REST,
  Routes,
  PermissionFlagsBits,
} = require('discord.js');
const {
  joinVoiceChannel,
  createAudioPlayer,
  createAudioResource,
  AudioPlayerStatus,
  NoSubscriberBehavior,
} = require('@discordjs/voice');
const play = require('play-dl');

const TOKEN = process.env.DISCORD_TOKEN;
const CLIENT_ID = process.env.CLIENT_ID;
const GUILD_ID = process.env.GUILD_ID;

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessageReactions,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildInvites, // Wajib untuk Invite Tracker
  ],
  partials: ['MESSAGE', 'CHANNEL', 'REACTION'],
});

// Penyimpanan di memori (reset saat restart/redeploy; pakai DB/JSON kalau mau permanen)
const welcomeChannels = new Map(); // guildId -> channelId
const goodbyeChannels = new Map(); // guildId -> channelId
const reactionRoles = new Map(); // messageId -> { emoji, roleId }
const inviteCache = new Map(); // guildId -> Map(code -> uses)
const inviteCounts = new Map(); // guildId -> Map(inviterId -> totalInvites)

// Helper sinkronisasi cache invite per guild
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

// Definisi Slash Commands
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
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles),

  new SlashCommandBuilder()
    .setName('welcome')
    .setDescription('Kelola pesan sambutan member baru')
    .addSubcommand((sub) =>
      sub
        .setName('set')
        .setDescription('Atur channel welcome')
        .addChannelOption((opt) =>
          opt.setName('channel').setDescription('Channel tujuan welcome').setRequired(true)
        )
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

  new SlashCommandBuilder()
    .setName('goodbye')
    .setDescription('Kelola pesan perpisahan member keluar')
    .addSubcommand((sub) =>
      sub
        .setName('set')
        .setDescription('Atur channel goodbye')
        .addChannelOption((opt) =>
          opt.setName('channel').setDescription('Channel tujuan goodbye').setRequired(true)
        )
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

  new SlashCommandBuilder()
    .setName('play')
    .setDescription('Putar lagu dari judul atau link YouTube')
    .addStringOption((opt) =>
      opt
        .setName('lagu')
        .setDescription('Masukkan judul lagu atau link YouTube')
        .setRequired(true)
    ),

  new SlashCommandBuilder()
    .setName('invites')
    .setDescription('Cek jumlah invite member')
    .addUserOption((opt) =>
      opt.setName('user').setDescription('Target member (opsional)')
    ),
].map((c) => c.toJSON());

// Registrasi Slash Commands + Cache Invite saat Ready
client.once('ready', async () => {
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

  for (const [, guild] of client.guilds.cache) {
    await cacheGuildInvites(guild);
  }

  console.log(`Bot online sebagai ${client.user.tag}`);
});

// Perbarui cache invite kalau ada invite baru dibuat/dihapus
client.on('inviteCreate', async (invite) => {
  if (invite.guild) await cacheGuildInvites(invite.guild);
});

client.on('inviteDelete', async (invite) => {
  if (invite.guild) await cacheGuildInvites(invite.guild);
});

// Handler Slash Commands
client.on('interactionCreate', async (interaction) => {
  if (!interaction.isChatInputCommand()) return;

  // /reactionrole make
  if (interaction.commandName === 'reactionrole') {
    const sub = interaction.options.getSubcommand();
    if (sub === 'make') {
      const channel = interaction.options.getChannel('channel', true);
      const pesan = interaction.options.getString('pesan', true);
      const emoji = interaction.options.getString('emoji', true);
      const role = interaction.options.getRole('role', true);

      try {
        const msg = await channel.send(pesan);
        await msg.react(emoji);
        reactionRoles.set(msg.id, { emoji, roleId: role.id });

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
    const sub = interaction.options.getSubcommand();
    if (sub === 'set') {
      const channel = interaction.options.getChannel('channel', true);
      welcomeChannels.set(interaction.guildId, channel.id);
      await interaction.reply({
        content: `Channel welcome disetel ke ${channel}.`,
        ephemeral: true,
      });
    }
  }

  // /goodbye set
  if (interaction.commandName === 'goodbye') {
    const sub = interaction.options.getSubcommand();
    if (sub === 'set') {
      const channel = interaction.options.getChannel('channel', true);
      goodbyeChannels.set(interaction.guildId, channel.id);
      await interaction.reply({
        content: `Channel goodbye disetel ke ${channel}.`,
        ephemeral: true,
      });
    }
  }

  // /play (judul lagu atau link YouTube)
  if (interaction.commandName === 'play') {
    const query = interaction.options.getString('lagu', true).trim();
    const voiceChannel = interaction.member?.voice?.channel;

    if (!query) {
      return interaction.reply({
        content: 'Kamu harus mengisi judul lagu atau link YouTube!',
        ephemeral: true,
      });
    }

    if (!voiceChannel) {
      return interaction.reply({
        content: 'Masuk ke voice channel dulu sebelum pakai `/play`!',
        ephemeral: true,
      });
    }

    await interaction.deferReply();

    try {
      let videoUrl;
      let title;

      const isYtLink = play.yt_validate(query) === 'video';
      if (isYtLink) {
        const info = await play.video_info(query);
        videoUrl = info.video_details.url;
        title = info.video_details.title;
      } else {
        const searched = await play.search(query, { limit: 1 });
        if (!searched.length) {
          return interaction.editReply(`Lagu **"${query}"** tidak ditemukan.`);
        }
        videoUrl = searched[0].url;
        title = searched[0].title;
      }

      const connection = joinVoiceChannel({
        channelId: voiceChannel.id,
        guildId: interaction.guildId,
        adapterCreator: interaction.guild.voiceAdapterCreator,
      });

      const stream = await play.stream(videoUrl);
      const resource = createAudioResource(stream.stream, {
        inputType: stream.type,
      });

      const player = createAudioPlayer({
        behaviors: {
          noSubscriber: NoSubscriberBehavior.Pause,
        },
      });

      player.play(resource);
      connection.subscribe(player);

      player.on(AudioPlayerStatus.Idle, () => {
        connection.destroy();
      });

      player.on('error', (err) => {
        console.error('Audio player error:', err);
        connection.destroy();
      });

      await interaction.editReply(`Memutar: **${title}** di **${voiceChannel.name}**`);
    } catch (err) {
      console.error('Gagal memutar lagu:', err);
      await interaction.editReply(
        'Gagal memutar lagu. Pastikan link/judul valid dan bot punya izin masuk voice channel.'
      );
    }
  }

  // /invites
  if (interaction.commandName === 'invites') {
    const targetUser = interaction.options.getUser('user') || interaction.user;
    const guildMap = inviteCounts.get(interaction.guildId) || new Map();
    const total = guildMap.get(targetUser.id) || 0;
    await interaction.reply(`${targetUser} memiliki **${total}** invite tercatat.`);
  }
});

// Member Join -> Welcome + Invite Tracker
client.on('guildMemberAdd', async (member) => {
  let inviterText = '';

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
      const guildCounts = inviteCounts.get(member.guild.id) || new Map();
      const nextCount = (guildCounts.get(usedInvite.inviter.id) || 0) + 1;
      guildCounts.set(usedInvite.inviter.id, nextCount);
      inviteCounts.set(member.guild.id, guildCounts);

      inviterText = ` Diundang oleh **${usedInvite.inviter.tag}** (total **${nextCount}** invite).`;
    }
  } catch (err) {
    console.error('Invite tracker error:', err.message);
  }

  const welcomeId = welcomeChannels.get(member.guild.id);
  if (welcomeId) {
    const ch = member.guild.channels.cache.get(welcomeId);
    if (ch) {
      ch.send(
        `Selamat datang di **${member.guild.name}**, ${member}!${inviterText}`
      ).catch(console.error);
    }
  }
});

// Member Leave -> Goodbye
client.on('guildMemberRemove', async (member) => {
  const goodbyeId = goodbyeChannels.get(member.guild.id);
  if (!goodbyeId) return;

  const ch = member.guild.channels.cache.get(goodbyeId);
  if (ch) {
    ch.send(`Sampai jumpa, **${member.user?.tag || member.id}** telah keluar dari **${member.guild.name}**.`).catch(
      console.error
    );
  }
});

// Reaction Add -> Beri Role
client.on('messageReactionAdd', async (reaction, user) => {
  if (user.bot) return;
  if (reaction.partial) {
    try {
      await reaction.fetch();
    } catch {
      return;
    }
  }

  const cfg = reactionRoles.get(reaction.message.id);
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
