const fs = require('fs');
const http = require('http');
const {
  Client, GatewayIntentBits: G, Events, SlashCommandBuilder: Slash, EmbedBuilder, MessageFlags,
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType,
} = require('discord.js');
const { joinVoiceChannel, getVoiceConnection } = require('@discordjs/voice');

const {
  TOKEN, OWNER_IDS = '', KAYITCI_ROL_ID = '', KAYITSIZ_ROL_ID = '', KAYITLI_ROL_ID = '',
  ERKEK_ROL_ID = '', KIZ_ROL_ID = '', KAYIT_KANAL_ID = '', SOHBET_KANAL_ID = '',
  TAG = '', YONETICI_ROL_ID = '', DURUM = 'Beyazatlı Family', PORT = 3000,
} = process.env;
if (!TOKEN) throw new Error('TOKEN ortam değişkeni eksik!');
http.createServer((_, res) => res.end('Kayıt botu aktif')).listen(PORT);

let db = { names: {}, staff: {} };
try { db = JSON.parse(fs.readFileSync('data.json')); }
catch { try { if (process.env.VERI_JSON) db = JSON.parse(process.env.VERI_JSON); } catch { console.error('VERI_JSON bozuk'); } }
const save = () => fs.writeFileSync('data.json', JSON.stringify(db));

const client = new Client({
  intents: [G.Guilds, G.GuildMembers, G.GuildVoiceStates],
  presence: { activities: [{ name: DURUM, state: DURUM, type: 4 }] },
});

const ids = (v) => v.split(',').map((s) => s.trim()).filter(Boolean);
const isOwner = (i) => i.user.id === i.guild.ownerId || ids(OWNER_IDS).includes(i.user.id);
const isStaff = (i) => isOwner(i) || i.member.roles.cache.some((r) => ids(KAYITCI_ROL_ID).includes(r.id));

const card = (i, text, color = 0x5865f2) => new EmbedBuilder()
  .setColor(color)
  .setAuthor({ name: i.guild.name, iconURL: i.guild.iconURL() ?? undefined })
  .setDescription(text.slice(0, 4096))
  .setFooter({ text: i.user.tag, iconURL: i.user.displayAvatarURL() })
  .setTimestamp();

// Hedef üye, yetkiliden ve bottan aşağıda olmalı
function check(i, m) {
  if (!m || m.user.bot) throw new Error('Üye bulunamadı.');
  if (m.id === i.guild.ownerId || (i.user.id !== i.guild.ownerId && m.roles.highest.position >= i.member.roles.highest.position))
    throw new Error('Bu kişiye işlem yapamazsın.');
  return m;
}
const swapRoles = (m, add) => {
  const drop = [...ids(KAYITSIZ_ROL_ID), ...ids(KAYITLI_ROL_ID), ...ids(ERKEK_ROL_ID), ...ids(KIZ_ROL_ID), m.guild.id];
  return m.roles.set([...m.roles.cache.keys()].filter((id) => !drop.includes(id)).concat(add));
};

const commands = [], run = {};
function cmd(name, desc, build, fn) {
  const s = new Slash().setName(name).setDescription(desc).setContexts(0);
  build?.(s);
  commands.push(s.toJSON());
  run[name] = fn;
}
const user = (s) => s.addUserOption((o) => o.setName('kullanici').setDescription('Kullanıcı').setRequired(true));

cmd('kayit', 'Üyeyi kaydet', (s) => {
  user(s);
  s.addStringOption((o) => o.setName('isim').setDescription('İsim').setRequired(true).setMaxLength(20));
}, async (i) => {
  const m = check(i, i.options.getMember('kullanici'));
  if (!m.roles.cache.has(KAYITSIZ_ROL_ID)) throw new Error('Bu üye kayıtsız değil.');
  const name = i.options.getString('isim');
  const button = (g, label, style) => new ButtonBuilder().setCustomId(`kayit:${g}:${m.id}:${name}`).setLabel(label).setStyle(style);
  await i.editReply({
    embeds: [card(i, 'Aşağıdaki butonlardan cinsiyeti seç.', 0xfee75c).setTitle('📋 Kayıt Bekleniyor')
      .setThumbnail(m.user.displayAvatarURL({ size: 256 }))
      .addFields({ name: '👤 Üye', value: `${m}`, inline: true }, { name: '📝 İsim', value: `**${name}**`, inline: true })],
    components: [new ActionRowBuilder().addComponents(button('e', '👨 Erkek', ButtonStyle.Primary), button('k', '👩 Kız', ButtonStyle.Danger))],
  });
});

cmd('kayitsiz', 'Üyeyi kayıtsıza at', user, async (i) => {
  const m = check(i, i.options.getMember('kullanici'));
  if (!KAYITSIZ_ROL_ID) throw new Error('KAYITSIZ_ROL_ID eksik.');
  await swapRoles(m, ids(KAYITSIZ_ROL_ID));
  await m.setNickname('Kayıtsız');
  return `↩️ ${m} kayıtsıza atıldı.`;
});
cmd('isimler', 'Üyenin eski isimleri', user, (i) =>
  db.names[i.options.getUser('kullanici').id]?.slice(-15).join('\n') || 'Kayıtlı isim yok.');
cmd('teyit', 'Kayıt sıralaması', null, () => {
  const top = Object.entries(db.staff).sort(([, a], [, b]) => b.e + b.k - (a.e + a.k)).slice(0, 10);
  return '🏆 **Kayıt Sıralaması**\n\n' + (top.map(([id, v], n) => `${n + 1}. <@${id}>: **${v.e + v.k}** (Erkek ${v.e} • Kız ${v.k})`).join('\n') || 'Henüz kayıt yok.');
});
cmd('yedek', 'Kayıt verisini yedekle (sahip)', null, async (i) => {
  if (!isOwner(i)) throw new Error('Sadece sahip kullanabilir.');
  await i.editReply({ files: [{ attachment: Buffer.from(JSON.stringify(db)), name: 'veri.json' }] });
});

/* ---------- Ses ---------- */
function joinVoice(ch) {
  getVoiceConnection(ch.guild.id)?.destroy();
  joinVoiceChannel({ channelId: ch.id, guildId: ch.guild.id, adapterCreator: ch.guild.voiceAdapterCreator, selfDeaf: true, selfMute: true })
    .on('error', (e) => console.error('Ses:', e.message));
}
// Kayıtlı kanalda değilse geri girer
function keepVoice() {
  for (const g of client.guilds.cache.values()) {
    const ch = g.channels.cache.get(db.voice?.[g.id]);
    if (!ch) continue;
    const state = getVoiceConnection(g.id)?.state.status;
    if (!state || state === 'disconnected' || g.members.me?.voice.channelId !== ch.id) joinVoice(ch);
  }
}
setInterval(() => client.isReady() && keepVoice(), 60_000);

cmd('ses', 'Botu ses kanalına sok / çıkar', (s) => s
  .addSubcommand((c) => c.setName('katil').setDescription('Kanala katıl').addChannelOption((o) => o.setName('kanal').setDescription('Ses kanalı').setRequired(true).addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice)))
  .addSubcommand((c) => c.setName('ayril').setDescription('Kanaldan ayrıl')), (i) => {
  if (!isOwner(i) && !i.member.roles.cache.some((r) => ids(YONETICI_ROL_ID).includes(r.id)))
    throw new Error('Bu komutu sadece yönetici rolündekiler kullanabilir.');
  db.voice ??= {};
  if (i.options.getSubcommand() === 'ayril') {
    delete db.voice[i.guildId]; save(); getVoiceConnection(i.guildId)?.destroy();
    return '👋 Ayrıldım.';
  }
  const ch = i.options.getChannel('kanal');
  if (!ch.joinable) throw new Error('O kanala bağlanma iznim yok.');
  db.voice[i.guildId] = ch.id; save(); joinVoice(ch);
  return `🎧 ${ch} kanalına bağlanıyorum.`;
});

async function register(i, m, g, name) {
  const role = g === 'e' ? ERKEK_ROL_ID : KIZ_ROL_ID;
  if (!role || !KAYITSIZ_ROL_ID) throw new Error('Kayıt rol ID’leri Render’da eksik.');
  if (!m.roles.cache.has(KAYITSIZ_ROL_ID)) throw new Error('Bu üye kayıtsız değil.');
  const nick = `${TAG ? TAG + ' ' : ''}${name}`.slice(0, 32);
  await swapRoles(m, [...ids(role), ...ids(KAYITLI_ROL_ID)]);
  await m.setNickname(nick);
  (db.names[m.id] ??= []).push(nick);
  (db.staff[i.user.id] ??= { e: 0, k: 0 })[g]++;
  save();
  await i.guild.channels.cache.get(SOHBET_KANAL_ID)
    ?.send({ content: `🎉 ${m} aramıza katıldı, hoş geldin!`, allowedMentions: { users: [m.id] } }).catch(() => {});
  const stat = db.staff[i.user.id];
  return card(i, `${m} sunucumuza başarıyla kaydedildi! 🎉`, g === 'e' ? 0x3498db : 0xeb459e)
    .setTitle('✅ Kayıt Tamamlandı')
    .setThumbnail(m.user.displayAvatarURL({ size: 256 }))
    .addFields(
      { name: '📝 Yeni İsim', value: `**${nick}**`, inline: true },
      { name: '🎭 Cinsiyet', value: g === 'e' ? '👨 Erkek' : '👩 Kız', inline: true },
      { name: '🛡️ Kaydeden', value: `${i.user}`, inline: true },
      { name: '📊 Yetkilinin Toplam Kaydı', value: `**${stat.e + stat.k}** (👨 ${stat.e} • 👩 ${stat.k})` },
    );
}

client.on(Events.InteractionCreate, async (i) => {
  const button = i.isButton() && i.customId.startsWith('kayit:');
  if (!i.inGuild() || !(button || i.isChatInputCommand())) return;
  try {
    if (i.commandName !== 'ses' && !isStaff(i)) throw new Error('Bu işlemi sadece kayıt yetkilileri yapabilir.');
    if (button) {
      if (i.user.id !== i.message.interactionMetadata?.user.id) throw new Error('Butona sadece komutu kullanan basabilir.');
      await i.deferUpdate();
      const [, g, id, ...name] = i.customId.split(':');
      const m = check(i, await i.guild.members.fetch(id).catch(() => null));
      return await i.editReply({ embeds: [await register(i, m, g, name.join(':'))], components: [] });
    }
    await i.deferReply(i.commandName === 'yedek' ? { flags: MessageFlags.Ephemeral } : {});
    const out = await run[i.commandName](i);
    if (out) await i.editReply({ embeds: [card(i, out)] });
  } catch (err) {
    const msg = { embeds: [card(i, `❌ ${err.message}`, 0xed4245)], flags: MessageFlags.Ephemeral };
    if (!button && i.deferred) await i.deleteReply().catch(() => {});
    await (i.deferred || i.replied ? i.followUp(msg) : i.reply(msg)).catch(() => {});
  }
});

client.on(Events.GuildMemberAdd, async (m) => {
  if (m.user.bot || !KAYITSIZ_ROL_ID) return;
  await m.roles.add(ids(KAYITSIZ_ROL_ID)).catch((e) => console.error(e.message));
  await m.setNickname('Kayıtsız').catch(() => {});
  const staff = ids(KAYITCI_ROL_ID);
  await m.guild.channels.cache.get(KAYIT_KANAL_ID)?.send({
    content: `${m} ${staff.map((r) => `<@&${r}>`).join(' ')}`,
    allowedMentions: { users: [m.id], roles: staff },
    embeds: [new EmbedBuilder().setColor(0x5865f2)
      .setAuthor({ name: m.guild.name, iconURL: m.guild.iconURL() ?? undefined })
      .setTitle('🎊 Aramıza Hoş Geldin!')
      .setDescription(`Merhaba ${m}, seninle **${m.guild.memberCount}** kişi olduk! ✨\n\n> Kayıt olmak için **ismini** yaz, yetkililerimiz hemen ilgilenecek.`)
      .addFields(
        { name: '📅 Hesap Açılışı', value: `<t:${Math.floor(m.user.createdTimestamp / 1000)}:R>`, inline: true },
        { name: '🛡️ Kayıt Yetkilileri', value: staff.map((r) => `<@&${r}>`).join(' ') || 'Yetkililer', inline: true },
      )
      .setThumbnail(m.user.displayAvatarURL({ size: 256 })).setTimestamp()],
  }).catch((e) => console.error(e.message));
});

const setup = (g) => g.commands.set(commands).catch((e) => console.error(e.message));
client.on(Events.GuildCreate, setup);
client.once(Events.ClientReady, () => { console.log(`${client.user.tag} hazır`); client.guilds.cache.forEach(setup); keepVoice(); });
process.on('unhandledRejection', (e) => console.error(e));
client.login(TOKEN);
