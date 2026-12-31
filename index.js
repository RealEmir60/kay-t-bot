const fs = require('fs');
const http = require('http');
const {
  Client, GatewayIntentBits: G, Partials, Events, SlashCommandBuilder: Slash, EmbedBuilder, MessageFlags,
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType,
} = require('discord.js');
const { joinVoiceChannel, getVoiceConnection } = require('@discordjs/voice');

const {
  TOKEN, OWNER_IDS = '', KAYITCI_ROL_ID = '', KAYITSIZ_ROL_ID = '', KAYITLI_ROL_ID = '',
  ERKEK_ROL_ID = '', KIZ_ROL_ID = '', KAYIT_KANAL_ID = '', SOHBET_KANAL_ID = '',
  GELEN_GIDEN_KANAL_ID = '', TAG = '', YONETICI_ROL_ID = '', DURUM = 'Beyazatlı Family', PORT = 3000,
  GIRIS_SES_KANAL_ID = '', KATEGORI_ID = '', KAYIT_BEKLEME_SES_KANAL_ID = '',
} = process.env;
if (!TOKEN) throw new Error('TOKEN ortam değişkeni eksik!');
http.createServer((_, res) => res.end('Kayıt botu aktif')).listen(PORT);

let db = { names: {}, staff: {}, tempChannels: {} };
try { db = JSON.parse(fs.readFileSync('data.json')); }
catch { try { if (process.env.VERI_JSON) db = JSON.parse(process.env.VERI_JSON); } catch { console.error('VERI_JSON bozuk'); } }
db.tempChannels ??= {};
const save = () => {
  fs.writeFileSync('data.tmp', JSON.stringify(db));
  fs.renameSync('data.tmp', 'data.json');
};

const client = new Client({
  intents: [G.Guilds, G.GuildMembers, G.GuildVoiceStates],
  partials: [Partials.GuildMember],
  presence: { activities: [{ name: DURUM, state: DURUM, type: 4 }] },
});

const ids = (v) => v.split(',').map((s) => s.trim()).filter(Boolean);
const isOwner = (i) => i.user.id === i.guild.ownerId || ids(OWNER_IDS).includes(i.user.id);
const isStaff = (i) => isOwner(i) || i.member.roles.cache.some((r) => ids(KAYITCI_ROL_ID).includes(r.id));
const isUnregistered = (m) => ids(KAYITSIZ_ROL_ID).some((id) => m.roles.cache.has(id));

const KAYIT_BEKLEME = KAYIT_BEKLEME_SES_KANAL_ID || GIRIS_SES_KANAL_ID;

const card = (i, text, color = 0x5865f2) => new EmbedBuilder()
  .setColor(color)
  .setAuthor({ name: `${DURUM} • ${i.guild.name}`, iconURL: i.guild.iconURL() ?? undefined })
  .setDescription(String(text).slice(0, 4096))
  .setFooter({ text: `Kayıt Sistemi • ${i.user.tag}`, iconURL: i.user.displayAvatarURL() })
  .setTimestamp();

function check(i, m) {
  if (!m || m.user.bot) throw new Error('Üye bulunamadı.');
  if (m.id === i.guild.ownerId || (i.user.id !== i.guild.ownerId && m.roles.highest.position >= i.member.roles.highest.position))
    throw new Error('Bu kişiye işlem yapamazsın.');
  if (!m.manageable) throw new Error('Botun rolü bu üyenin altında, işlem yapamıyorum.');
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

const tagged = (name) => `${TAG ? TAG + ' ' : ''}${name}`.slice(0, 32);
const panelCard = (i, m, color, title, text) => card(i, text, color)
  .setTitle(title)
  .setThumbnail(m.user.displayAvatarURL({ size: 256 }));

cmd('kayit', 'Üye için isimli kayıt paneli oluştur', (s) => {
  user(s);
  s.addStringOption((o) => o.setName('isim').setDescription('İsim').setRequired(true).setMaxLength(20));
}, async (i) => {
  const m = check(i, i.options.getMember('kullanici'));
  if (!isUnregistered(m)) throw new Error('Bu üye kayıtsız değil.');
  const name = i.options.getString('isim');
  const button = (g, label, style) => new ButtonBuilder().setCustomId(`kayit:${g}:${m.id}:${name}`).setLabel(label).setStyle(style);
  await i.editReply({
    embeds: [panelCard(i, m, 0x2b2d31, '📋 Kayıt İşlemi',
      `${m} için kayıt hazır.\nDevam etmek için aşağıdan **cinsiyet** seç.`)
      .addFields(
        { name: 'Kayıt İsmi', value: `> ${tagged(name)}`, inline: false },
        { name: 'Hesap Açılışı', value: `> <t:${Math.floor(m.user.createdTimestamp / 1000)}:R>`, inline: true },
        { name: 'Sunucuya Katılım', value: `> <t:${Math.floor(m.joinedTimestamp / 1000)}:R>`, inline: true },
      )],
    components: [new ActionRowBuilder().addComponents(
      button('e', '👨 Erkek', ButtonStyle.Primary),
      button('k', '👩 Kız', ButtonStyle.Danger),
      button('x', '✖️ İptal', ButtonStyle.Secondary),
    )],
  });
});

cmd('kayitsiz', 'Üyenin kaydını sıfırla ve kayıtsız rolünü ver', user, async (i) => {
  const m = check(i, i.options.getMember('kullanici'));
  if (!KAYITSIZ_ROL_ID) throw new Error('KAYITSIZ_ROL_ID eksik.');
  await swapRoles(m, ids(KAYITSIZ_ROL_ID));
  await m.setNickname(null);
  await i.editReply({ embeds: [panelCard(i, m, 0xe67e22, '↩️ Kayıt Sıfırlandı', `${m} kayıtsıza alındı.`)
    .addFields({ name: 'İşlemi Yapan', value: `> ${i.user}` })] });
});
cmd('isimler', 'Üyenin önceki kayıt isimlerini görüntüle', user, (i) =>
  db.names[i.options.getUser('kullanici').id]?.slice(-15).join('\n') || 'Kayıtlı isim yok.');
cmd('teyit', 'Kayıt yetkililerinin kayıt sıralamasını göster', null, () => {
  const top = Object.entries(db.staff).sort(([, a], [, b]) => b.e + b.k - (a.e + a.k)).slice(0, 10);
  return '🏆 **Kayıt Sıralaması**\n\n' + (top.map(([id, v], n) => `${n + 1}. <@${id}>: **${v.e + v.k}** (Erkek ${v.e} • Kız ${v.k})`).join('\n') || 'Henüz kayıt yok.');
});
cmd('yedek', 'Kayıt verisini JSON dosyası olarak yedekle', null, async (i) => {
  if (!isOwner(i)) throw new Error('Sadece sahip kullanabilir.');
  await i.editReply({ files: [{ attachment: Buffer.from(JSON.stringify(db)), name: 'veri.json' }] });
});

/* ---------- Ses ---------- */
function joinVoice(ch) {
  getVoiceConnection(ch.guild.id)?.destroy();
  joinVoiceChannel({ channelId: ch.id, guildId: ch.guild.id, adapterCreator: ch.guild.voiceAdapterCreator, selfDeaf: true, selfMute: true })
    .on('error', (e) => console.error('Ses:', e.message));
}
function keepVoice() {
  for (const g of client.guilds.cache.values()) {
    const ch = g.channels.cache.get(db.voice?.[g.id]);
    if (!ch) continue;
    const state = getVoiceConnection(g.id)?.state.status;
    if (!state || state === 'disconnected' || g.members.me?.voice.channelId !== ch.id) joinVoice(ch);
  }
}
setInterval(() => client.isReady() && keepVoice(), 60_000);

cmd('ses', 'Kayıt botunun ses kanalına katılmasını veya ayrılmasını yönet', (s) => s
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

/* ---------- Otomatik Ses Kanalı ---------- */
async function createTempChannel(member) {
  const guild = member.guild;
  const category = guild.channels.cache.get(KATEGORI_ID);
  if (!category) {
    console.error('KATEGORI_ID bulunamadı veya geçersiz.');
    return;
  }

  const channelName = (member.nickname || member.user.username).slice(0, 100);

  try {
    const channel = await guild.channels.create({
      name: channelName,
      type: ChannelType.GuildVoice,
      parent: category.id,
      permissionOverwrites: [
        {
          id: member.id,
          allow: ['Connect', 'Speak', 'ViewChannel', 'ManageChannels'],
        },
        {
          id: guild.roles.everyone.id,
          allow: ['Connect', 'ViewChannel'],
        },
      ],
    });

    // ⚠️ KAYIT_BEKLEME kanalını asla tempChannels'e kaydetme
    if (channel.id !== KAYIT_BEKLEME) {
      db.tempChannels[channel.id] = member.id;
      save();
    }

    if (member.voice.channelId) {
      await member.voice.setChannel(channel).catch((e) => console.error('Taşıma hatası:', e.message));
    }

    return channel;
  } catch (e) {
    console.error('Geçici kanal oluşturulamadı:', e.message);
  }
}

client.on(Events.VoiceStateUpdate, async (oldState, newState) => {
  const member = newState.member;
  if (!member || member.user.bot) return;

  // Kayıt bekleme kanalına girince yeni kanal aç ve taşı
  if (KAYIT_BEKLEME && newState.channelId === KAYIT_BEKLEME && oldState.channelId !== KAYIT_BEKLEME) {
    const existing = Object.entries(db.tempChannels).find(([, ownerId]) => ownerId === member.id);
    if (existing) {
      const existingChannel = member.guild.channels.cache.get(existing[0]);
      if (existingChannel) {
        await member.voice.setChannel(existingChannel).catch(() => {});
        return;
      }
    }
    await createTempChannel(member);
  }

  // ⚠️ KAYIT_BEKLEME kanalını ASLA silme
  if (oldState.channelId
      && oldState.channelId !== KAYIT_BEKLEME
      && db.tempChannels[oldState.channelId]) {
    const oldChannel = member.guild.channels.cache.get(oldState.channelId);
    if (oldChannel && oldChannel.members.size === 0) {
      delete db.tempChannels[oldChannel.id];
      save();
      await oldChannel.delete().catch((e) => console.error('Kanal silinemedi:', e.message));
    }
  }
});

client.on(Events.GuildMemberUpdate, async (oldMember, newMember) => {
  const entry = Object.entries(db.tempChannels).find(([, ownerId]) => ownerId === newMember.id);
  if (!entry) return;
  const channel = newMember.guild.channels.cache.get(entry[0]);
  if (!channel) return;
  const newName = (newMember.nickname || newMember.user.username).slice(0, 100);
  if (channel.name !== newName) {
    await channel.setName(newName).catch(() => {});
  }
});

async function register(i, m, g, name) {
  const role = g === 'e' ? ERKEK_ROL_ID : KIZ_ROL_ID;
  if (!role || !KAYITSIZ_ROL_ID) throw new Error('Kayıt rol ID’leri Render’da eksik.');
  if (!isUnregistered(m)) throw new Error('Bu üye kayıtsız değil.');
  const nick = tagged(name);
  await swapRoles(m, [...ids(role), ...ids(KAYITLI_ROL_ID)]);
  await m.setNickname(nick);
  (db.names[m.id] ??= []).push(nick);
  (db.staff[i.user.id] ??= { e: 0, k: 0 })[g]++;
  save();
  const chatChannel = i.guild.channels.cache.get(SOHBET_KANAL_ID);
  if (chatChannel?.isTextBased()) {
    await chatChannel.send({
      content: `${m}`,
      allowedMentions: { users: [m.id] },
      embeds: [new EmbedBuilder().setColor(g === 'e' ? 0x3498db : 0xeb459e)
        .setAuthor({ name: `${DURUM} • Aramıza Yeni Biri Katıldı`, iconURL: i.guild.iconURL() ?? undefined })
        .setDescription(`### 🎉 Hoş geldin, ${nick}!\nSeni aramızda görmek çok güzel. Keyifli vakit geçirmeni dileriz.`)
        .setThumbnail(m.user.displayAvatarURL({ size: 256 }))
        .setFooter({ text: `${i.guild.name} • ${i.guild.memberCount} üye`, iconURL: i.guild.iconURL() ?? undefined })
        .setTimestamp()],
    }).catch((e) => console.error('Kayıt duyurusu gönderilemedi:', e.message));
  }
  return panelCard(i, m, 0x2ecc71, '✅ Kayıt Tamamlandı', `${m} başarıyla kaydedildi.`)
    .addFields(
      { name: 'Yeni İsim', value: `> ${nick}`, inline: false },
      { name: 'Cinsiyet', value: `> ${g === 'e' ? '👨 Erkek' : '👩 Kız'}`, inline: true },
      { name: 'Kaydeden', value: `> ${i.user}`, inline: true },
    );
}

const busy = new Set();

client.on(Events.InteractionCreate, async (i) => {
  const button = i.isButton() && i.customId.startsWith('kayit:');
  if (!i.inGuild() || !(button || i.isChatInputCommand())) return;
  try {
    if (i.commandName !== 'ses' && !isStaff(i)) throw new Error('Bu işlemi sadece kayıt yetkilileri yapabilir.');
    if (button) {
      if (i.user.id !== i.message.interactionMetadata?.user.id) throw new Error('Butona sadece komutu kullanan basabilir.');
      await i.deferUpdate();
      const [, g, id, ...name] = i.customId.split(':');
      if (g === 'x') return await i.editReply({ embeds: [card(i, 'Kayıt işlemi iptal edildi.', 0x95a5a6).setTitle('✖️ İptal Edildi')], components: [] });
      if (busy.has(id)) throw new Error('Bu üyenin kaydı zaten yapılıyor.');
      busy.add(id);
      try {
        const m = check(i, await i.guild.members.fetch(id).catch(() => null));
        return await i.editReply({ embeds: [await register(i, m, g, name.join(':'))], components: [] });
      } finally {
        busy.delete(id);
      }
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

async function sendWelcomeDM(m, voiceId) {
  const steps = [
    voiceId ? `🎙️ <#${voiceId}> ses kanalına katıl.` : '🎙️ Kayıt ses kanalına katıl.',
    '🗣️ Yetkiliye ismini söyle.',
    '✅ Yetkili kaydını yapınca sunucuya erişebilirsin.',
  ];
  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setAuthor({ name: `${DURUM} • Üye Kaydı`, iconURL: m.guild.iconURL() ?? undefined })
    .setTitle('👋 Hoş geldin!')
    .setDescription(`**${m.guild.name}** sunucusuna hoş geldin! Kayıt olmak için:\n\n${steps.join('\n')}`
      + (KAYIT_KANAL_ID ? `\n\n📍 Kayıt kanalı: <#${KAYIT_KANAL_ID}>` : ''))
    .setThumbnail(m.guild.iconURL({ size: 256 }))
    .setTimestamp();
  try {
    await m.send({ embeds: [embed] });
    return true;
  } catch (e) {
    console.error('DM gönderilemedi:', e.message);
    return false;
  }
}

client.on(Events.GuildMemberAdd, async (m) => {
  if (m.user.bot) return;

  const unregisteredRoles = ids(KAYITSIZ_ROL_ID);
  if (unregisteredRoles.length) {
    await m.roles.add(unregisteredRoles).catch((e) => console.error('Kayıtsız rolü verilemedi:', e.message));
  }

  const staffRoles = ids(KAYITCI_ROL_ID);
  const voiceId = KAYIT_BEKLEME || db.voice?.[m.guild.id];
  const dmSent = await sendWelcomeDM(m, voiceId);

  const registerChannel = m.guild.channels.cache.get(KAYIT_KANAL_ID);
  if (registerChannel?.isTextBased()) {
    const voiceInstruction = KAYIT_BEKLEME
      ? `🎙️ Kayıt olmak için <#${KAYIT_BEKLEME}> ses kanalına katıl; kayıt ekibimiz sana yardımcı olsun.`
      : '🎙️ Kayıt ses kanalına katılarak kayıt yetkililerimizle görüşebilirsin.';
    const welcome = new EmbedBuilder()
      .setColor(0x5865f2)
      .setAuthor({ name: `${DURUM} • Üye Kaydı`, iconURL: m.guild.iconURL() ?? undefined })
      .setTitle('🌟 Aramıza hoş geldin!')
      .setDescription(`Merhaba ${m}, **${m.guild.name}** ailesine hoş geldin!\n\nKayıt işlemini tamamlamak için kayıt ekibimizle görüşebilirsin.\n\n${voiceInstruction}`)
      .addFields(
        { name: '👥 Sunucu üyesi', value: `${m.guild.memberCount}`, inline: true },
        { name: '📅 Hesap açılışı', value: `<t:${Math.floor(m.user.createdTimestamp / 1000)}:R>`, inline: true },
        { name: '📩 Özel mesaj', value: dmSent ? 'Gönderildi' : 'Gönderilemedi (DM kapalı olabilir)', inline: true },
      )
      .setThumbnail(m.user.displayAvatarURL({ size: 256 }))
      .setFooter({ text: `Kayıt için hazır olduğunda ekibimiz yardımcı olacak • ${DURUM}` })
      .setTimestamp();
    const hiddenTag = staffRoles.length ? ` ||${staffRoles.map((id) => `<@&${id}>`).join(' ')}||` : '';
    const components = KAYIT_BEKLEME ? [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setLabel('🎙️ Kayıt Sesine Katıl')
          .setStyle(ButtonStyle.Link)
          .setURL(`https://discord.com/channels/${m.guild.id}/${KAYIT_BEKLEME}`)
      )
    ] : [];
    await registerChannel.send({
      content: `${m}${hiddenTag}`,
      allowedMentions: { users: [m.id], roles: staffRoles },
      embeds: [welcome],
      components,
    }).catch((e) => console.error('Hoş geldin mesajı gönderilemedi:', e.message));
  }

  const arrivals = m.guild.channels.cache.get(GELEN_GIDEN_KANAL_ID);
  if (arrivals?.isTextBased()) {
    const joined = new EmbedBuilder()
      .setColor(0x2ecc71)
      .setAuthor({ name: `${DURUM} • Üye Hareketleri`, iconURL: m.guild.iconURL() ?? undefined })
      .setTitle('📥 Yeni üye katıldı')
      .setDescription(`${m.user.tag} sunucuya katıldı.`)
      .addFields(
        { name: '👤 Üye', value: `${m} • \`${m.id}\``, inline: false },
        { name: '📅 Hesap açılışı', value: `<t:${Math.floor(m.user.createdTimestamp / 1000)}:F>`, inline: true },
        { name: '👥 Üye sayısı', value: `${m.guild.memberCount}`, inline: true },
      )
      .setThumbnail(m.user.displayAvatarURL({ size: 256 }))
      .setFooter({ text: m.guild.name })
      .setTimestamp();
    await arrivals.send({ embeds: [joined], allowedMentions: { parse: [] } })
      .catch((e) => console.error('Gelen üye kaydı gönderilemedi:', e.message));
  }
});

client.on(Events.GuildMemberRemove, async (m) => {
  if (m.user.bot) return;

  // ⚠️ KAYIT_BEKLEME kanalını ASLA silme
  const entry = Object.entries(db.tempChannels).find(([, ownerId]) => ownerId === m.id);
  if (entry && entry[0] !== KAYIT_BEKLEME) {
    const channel = m.guild.channels.cache.get(entry[0]);
    if (channel && channel.members.size === 0) {
      delete db.tempChannels[channel.id];
      save();
      await channel.delete().catch((e) => console.error('Kanal silinemedi:', e.message));
    }
  }

  const arrivals = m.guild.channels.cache.get(GELEN_GIDEN_KANAL_ID);
  if (!arrivals?.isTextBased()) return;
  const left = new EmbedBuilder()
    .setColor(0xe74c3c)
    .setAuthor({ name: `${DURUM} • Üye Hareketleri`, iconURL: m.guild.iconURL() ?? undefined })
    .setTitle('📤 Üye ayrıldı')
    .setDescription(`**${m.user.tag}** sunucudan ayrıldı.`)
    .addFields(
      { name: '👤 Üye', value: `\`${m.user.id}\``, inline: false },
      { name: '📅 Hesap açılışı', value: `<t:${Math.floor(m.user.createdTimestamp / 1000)}:F>`, inline: true },
      { name: '👥 Güncel üye sayısı', value: `${m.guild.memberCount}`, inline: true },
    )
    .setThumbnail(m.user.displayAvatarURL({ size: 256 }))
    .setFooter({ text: m.guild.name })
    .setTimestamp();
  await arrivals.send({ embeds: [left], allowedMentions: { parse: [] } })
    .catch((e) => console.error('Ayrılan üye kaydı gönderilemedi:', e.message));
});

const setup = (g) => g.commands.set(commands).catch((e) => console.error(e.message));
client.on(Events.GuildCreate, setup);
client.once(Events.ClientReady, async () => {
  console.log(`${client.user.tag} hazır`);
  client.guilds.cache.forEach(setup);
  keepVoice();

  // ⚠️ KAYIT_BEKLEME yanlışlıkla tempChannels'e girmişse temizle
  if (KAYIT_BEKLEME && db.tempChannels[KAYIT_BEKLEME]) {
    delete db.tempChannels[KAYIT_BEKLEME];
    save();
    console.log('KAYIT_BEKLEME, tempChannels listesinden temizlendi.');
  }

  // Not: Kategori içi otomatik temizlik KALDIRILDI.
  // Kayıt bekleme kanalı ve diğer kalıcı kanallar artık asla silinmez.
});
process.on('unhandledRejection', (e) => console.error(e));
client.login(TOKEN);
