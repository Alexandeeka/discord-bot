const { Client, GatewayIntentBits, Events } = require('discord.js');

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
});

// Ganti ID di bawah sesuai ID channel dan role di server Discord kamu
const WELCOME_CHANNEL_ID = process.env.WELCOME_CHANNEL_ID || 'ID_CHANNEL_WELCOME';
const GOODBYE_CHANNEL_ID = process.env.GOODBYE_CHANNEL_ID || 'ID_CHANNEL_GOODBYE';
const AUTO_ROLE_ID = process.env.AUTO_ROLE_ID || 'ID_ROLE_MEMBER';

client.once(Events.ClientReady, (readyClient) => {
  console.log(`Bot aktif sebagai ${readyClient.user.tag}`);
});

client.on(Events.GuildMemberAdd, async (member) => {
  try {
    if (AUTO_ROLE_ID && AUTO_ROLE_ID !== 'ID_ROLE_MEMBER') {
      const role = await member.guild.roles.fetch(AUTO_ROLE_ID).catch(() => null);
      if (role) {
        await member.roles.add(role);
      }
    }

    if (WELCOME_CHANNEL_ID && WELCOME_CHANNEL_ID !== 'ID_CHANNEL_WELCOME') {
      const channel = await member.guild.channels.fetch(WELCOME_CHANNEL_ID).catch(() => null);
      if (channel && channel.isTextBased()) {
        await channel.send(`Selamat datang di **${member.guild.name}**, <@${member.id}>! Semoga betah dan ikuti aturan server ya.`);
      }
    }
  } catch (err) {
    console.error('Error pada GuildMemberAdd:', err);
  }
});

client.on(Events.GuildMemberRemove, async (member) => {
  try {
    if (GOODBYE_CHANNEL_ID && GOODBYE_CHANNEL_ID !== 'ID_CHANNEL_GOODBYE') {
      const channel = await member.guild.channels.fetch(GOODBYE_CHANNEL_ID).catch(() => null);
      if (channel && channel.isTextBased()) {
        await channel.send(`**${member.user.tag}** telah meninggalkan **${member.guild.name}**. Sampai jumpa!`);
      }
    }
  } catch (err) {
    console.error('Error pada GuildMemberRemove:', err);
  }
});

client.on(Events.MessageCreate, async (message) => {
  if (message.author.bot || !message.guild) return;

  if (message.content === '!ping') {
    await message.reply(`Pong! Latency: ${Math.round(client.ws.ping)}ms`);
  }
});

const token = process.env.DISCORD_TOKEN;

if (!token) {
  console.error('DISCORD_TOKEN belum diatur di environment variables!');
  process.exit(1);
}

client.login(token);
