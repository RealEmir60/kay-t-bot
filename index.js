'use strict';
/* ============================================================================
 *  BEYAZATLI FAMILY KAYIT BOTU — discord.js v14
 *  ---------------------------------------------------------------------------
 *  AKIŞ
 *   1) Üye katılır -> kayıtsız rolü verilir, kayıtsız duyuru kanalı ve DM'den
 *      "kayıt bekleme" ses kanalına yönlendirilir.
 *   2) Üye "kayıt bekleme" kanalına girer -> bot AYNI KATEGORİDE özel bir ses
 *      odası açar ve üyeyi oraya taşır.
 *   3) Yetkili /kayit komutuyla kaydı tamamlar.
 *   4) Oda, içindeki son kişi çıktıktan sonra gecikmeli olarak silinir.
 * ========================================================================== */

const fs = require('fs');
const http = require('http');
const {
  Client, GatewayIntentBits: G, Partials, Events,
  SlashCommandBuilder: Slash, EmbedBuilder, MessageFlags,
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  ChannelType, PermissionFlagsBits: P,
} = require('discord.js');
const { joinVoiceChannel, getVoiceConnection } = require('@discordjs/voice');

/* ------------------------------ 0. ORTAM ---------------------------------- */

const env = process.env;
const liste = (v) => String(v ?? '').split(',').map((s) => s.trim()).filter(Boolean);

const TOKEN = env.TOKEN;
if (!TOKEN) throw new Error('TOKEN ortam değişkeni eksik!');
const PORT = Number(env.PORT || 3000);

const MARKA = 'Beyazatlı Family';
const ETIKET = (env.TAG || '').trim();

const SAHIP_IDS = liste(env.OWNER_IDS);
const KAYITCI_ROLLERI = liste(env.KAYITCI_ROL_ID);
const YONETICI_ROLLERI = liste(env.YONETICI_ROL_ID);
const KAYITSIZ_ROLU = liste(env.KAYITSIZ_ROL_ID);
const KAYITLI_ROLU = liste(env.KAYITLI_ROL_ID);
const ERKEK_ROLU = liste(env.ERKEK_ROL_ID);
const KIZ_ROLU = liste(env.KIZ_ROL_ID);

/* .env ile verilebilecek hazır kanal kimlikleri.
   /kurulum komutu bunları otomatik oluşturup veritabanına yazar. */
const VARSAYILAN_AYAR = {
  kayitsizSohbet: env.KAYITSIZ_SOHBET_KANAL_ID || '',
  kayitBekleme: env.KAYIT_BEKLEME_SES_KANAL_ID || env.GIRIS_SES_KANAL_ID || '',
  kayitKategori: env.KAYIT_KATEGORI_ID || env.KATEGORI_ID || '',
  kayitLog: env.KAYIT_LOG_KANAL_ID || env.KAYIT_KANAL_ID || '',
  sohbet: env.SOHBET_KANAL_ID || '',
  gelenGiden: env.GELEN_GIDEN_KANAL_ID || '',
};

/* Kayıt odası davranışı */
const ODA_ADI = env.KAYIT_SES_ADI || '🎙️・kayıt ses {n}';
const ODA_LIMIT = Number(env.KAYIT_SES_LIMIT || 3); // 0 = sınırsız
const ODA_GIZLI = String(env.KAYIT_SES_GIZLI ?? 'true').toLowerCase() !== 'false';
const ODA_SILME_GECIKMESI = Number(env.KAYIT_SES_SILME_GECIKMESI || 8000);

/* ---------------------------- 1. VERİTABANI ------------------------------- */

let db;
try { db = JSON.parse(fs.readFileSync('data.json', 'utf8')); }
catch {
  try { db = JSON.parse(env.VERI_JSON || '{}'); }
  catch { db = {}; console.error('VERI_JSON bozuk, yok sayıldı.'); }
}
for (const k of ['isimler', 'yetkililer', 'odalar', 'ayarlar', 'sabitSes', 'karsilama']) db[k] ??= {};

/* Eski sürümün data.json'u ile uyumluluk (names / staff / tempChannels / voice) */
if (db.names) { db.isimler = { ...db.names, ...db.isimler }; delete db.names; }
if (db.staff) { db.yetkililer = { ...db.staff, ...db.yetkililer }; delete db.staff; }
if (db.voice) { db.sabitSes = { ...db.voice, ...db.sabitSes }; delete db.voice; }
if (db.tempChannels) {
  let no = 1;
  for (const [kanalId, uyeId] of Object.entries(db.tempChannels)) {
    db.odalar[kanalId] ??= { uye: uyeId, no: no++, sunucu: '', acilis: Date.now() };
  }
  delete db.tempChannels;
}

const kaydet = () => {
  try {
    fs.writeFileSync('data.tmp', JSON.stringify(db));
    fs.renameSync('data.tmp', 'data.json');
  } catch (e) { console.error('Veri kaydedilemedi:', e.message); }
};

const ayar = (guildId, anahtar) => db.ayarlar?.[guildId]?.[anahtar] || VARSAYILAN_AYAR[anahtar] || '';
function ayarla(guildId, anahtar, deger) {
  (db.ayarlar[guildId] ??= {})[anahtar] = deger;
  kaydet();
}

/* ------------------------------ 2. İSTEMCİ -------------------------------- */

http.createServer((_, res) => res.end('Kayıt botu aktif')).listen(PORT);

const client = new Client({
  intents: [G.Guilds, G.GuildMembers, G.GuildVoiceStates],
  partials: [Partials.GuildMember],
  presence: { status: 'online', activities: [{ name: MARKA, state: MARKA, type: 4 }] },
});

/* ------------------------------ 3. YARDIMCI ------------------------------- */

const sahipMi = (i) => i.user.id === i.guild.ownerId || SAHIP_IDS.includes(i.user.id);
const yetkiliMi = (i) => sahipMi(i)
  || i.member.roles.cache.some((r) => KAYITCI_ROLLERI.includes(r.id))
  || i.member.roles.cache.some((r) => YONETICI_ROLLERI.includes(r.id));
const kayitsizMi = (uye) => KAYITSIZ_ROLU.some((id) => uye.roles.cache.has(id));

/* Silinmiş / yanlış yazılmış rol kimlikleri kanal açmayı bozmasın */
const mevcutRoller = (guild, idler) => [...new Set(idler)].filter((id) => guild.roles.cache.has(id));

const kart = (i, metin, renk = 0x5865f2) => new EmbedBuilder()
  .setColor(renk)
  .setAuthor({ name: `${MARKA} • ${i.guild.name}`, iconURL: i.guild.iconURL() ?? undefined })
  .setDescription(String(metin).slice(0, 4096))
  .setFooter({ text: `${MARKA} • ${i.user.tag}`, iconURL: i.user.displayAvatarURL() })
  .setTimestamp();

const panelKart = (i, uye, renk, baslik, metin) => kart(i, metin, renk)
  .setTitle(baslik)
  .setThumbnail(uye.user.displayAvatarURL({ size: 256 }));

const etiketle = (isim) => `${ETIKET ? `${ETIKET} ` : ''}${isim}`.trim().slice(0, 32);

const beklemeButonu = (guildId, kanalId) => (kanalId ? [new ActionRowBuilder().addComponents(
  new ButtonBuilder()
    .setLabel('🎙️ Kayıt Sesine Katıl')
    .setStyle(ButtonStyle.Link)
    .setURL(`https://discord.com/channels/${guildId}/${kanalId}`),
)] : []);

function uyeDogrula(i, uye) {
  if (!uye) throw new Error('Üye bulunamadı.');
  if (uye.user.bot) throw new Error('Botlar kayıt edilemez.');
  const ben = uye.guild.members.me;
  if (uye.id === i.guild.ownerId
    || (i.user.id !== i.guild.ownerId && uye.roles.highest.position >= i.member.roles.highest.position)) {
    throw new Error('Bu üye senin rol seviyenin üstünde veya aynı seviyede, işlem yapamazsın.');
  }
  if (ben && uye.roles.highest.position >= ben.roles.highest.position) {
    throw new Error('Botun rolü bu üyenin altında. Bot rolünü rol listesinin yukarısına taşı.');
  }
  if (!uye.manageable) throw new Error('Bot bu üyeyi yönetemiyor (rol hiyerarşisi / izinler).');
  return uye;
}

function rolDegistir(uye, eklenecek) {
  const cikarilacak = [...KAYITSIZ_ROLU, ...KAYITLI_ROLU, ...ERKEK_ROLU, ...KIZ_ROLU];
  const korunacak = [...uye.roles.cache.keys()].filter((id) => !cikarilacak.includes(id));
  return uye.roles.set([...new Set([...korunacak, ...eklenecek])], 'Kayıt işlemi');
}

async function logGonder(guild, anahtar, baslik, aciklama, renk = 0x5865f2, alanlar = []) {
  const kanal = guild.channels.cache.get(ayar(guild.id, anahtar));
  if (!kanal?.isTextBased()) return;
  const embed = new EmbedBuilder()
    .setColor(renk)
    .setAuthor({ name: `${MARKA} • ${guild.name}`, iconURL: guild.iconURL() ?? undefined })
    .setTitle(baslik)
    .setDescription(aciklama)
    .setTimestamp();
  if (alanlar.length) embed.addFields(alanlar);
  await kanal.send({ embeds: [embed], allowedMentions: { parse: [] } })
    .catch((e) => console.error(`${anahtar} logu gönderilemedi:`, e.message));
}

/* --------------------------- 4. KAYIT ODALARI ----------------------------- */

const odaKilit = new Set();
const silmeZamanlayici = new Map();

function odaBul(uye) {
  for (const [kanalId, veri] of Object.entries(db.odalar)) {
    if (veri.uye !== uye.id || (veri.sunucu && veri.sunucu !== uye.guild.id)) continue;
    const kanal = uye.guild.channels.cache.get(kanalId);
    if (kanal) return kanal;
    delete db.odalar[kanalId];
    kaydet();
  }
  return null;
}

function siradakiNumara() {
  const dolu = new Set(Object.values(db.odalar).map((v) => v.no));
  let n = 1;
  while (dolu.has(n)) n++;
  return n;
}

async function kayitOdasiOlustur(uye) {
  const guild = uye.guild;
  // Önce bekleme kanalının kategorisi, yoksa ayarlı kayıt kategorisi
  const bekleme = guild.channels.cache.get(ayar(guild.id, 'kayitBekleme'));
  const kategori = bekleme?.parent ?? guild.channels.cache.get(ayar(guild.id, 'kayitKategori'));
  if (!kategori || kategori.type !== ChannelType.GuildCategory) {
    throw new Error('Kayıt bekleme kanalı bir kategoride değil. Kanalı bir kategoriye taşı ya da /kurulum kullan.');
  }

  const no = siradakiNumara();
  const isim = ODA_ADI
    .replaceAll('{n}', String(no))
    .replaceAll('{kullanici}', uye.user.username)
    .slice(0, 100);

  const izinler = [];
  if (ODA_GIZLI) izinler.push({ id: guild.roles.everyone.id, deny: [P.ViewChannel] });
  izinler.push({ id: uye.id, allow: [P.ViewChannel, P.Connect, P.Speak, P.Stream] });

  for (const rolId of mevcutRoller(guild, [...KAYITCI_ROLLERI, ...YONETICI_ROLLERI])) {
    izinler.push({ id: rolId, allow: [P.ViewChannel, P.Connect, P.Speak, P.MoveMembers] });
  }

  if (guild.members.me) {
    izinler.push({
      id: guild.members.me.id,
      allow: [P.ViewChannel, P.Connect, P.MoveMembers, P.ManageChannels],
    });
  }

  const kanal = await guild.channels.create({
    name: isim,
    type: ChannelType.GuildVoice,
    parent: kategori.id,
    userLimit: ODA_LIMIT > 0 ? ODA_LIMIT : undefined,
    permissionOverwrites: izinler,
    reason: `${uye.user.tag} için kayıt odası`,
  });

  db.odalar[kanal.id] = { uye: uye.id, no, sunucu: guild.id, acilis: Date.now() };
  kaydet();
  return kanal;
}

/** Üyeyi kayıt odasına alır; oda yoksa oluşturur. */
async function odayaAl(uye) {
  if (odaKilit.has(uye.id)) return null;
  odaKilit.add(uye.id);

  try {
    const guild = uye.guild;
    let kanal = odaBul(uye);
    if (!kanal) kanal = await kayitOdasiOlustur(uye);

    if (uye.voice.channelId !== kanal.id) {
      // Taşıma başarısızsa hata yakalanır; başarı mesajı yanlışlıkla gönderilmez.
      await uye.voice.setChannel(kanal, 'Kayıt odasına taşındı');
    }

    await logGonder(guild, 'kayitLog', '🎙️ Kayıt Odası Açıldı',
      `${uye} kayıt odasına alındı.`, 0x5865f2, [
        { name: 'Üye', value: `${uye} • \`${uye.id}\``, inline: true },
        { name: 'Oda', value: `${kanal}`, inline: true },
      ]);

    return kanal;
  } catch (e) {
    console.error('Kayıt odası işlemi:', e.message);

    await logGonder(uye.guild, 'kayitLog', '⚠️ Kayıt Odası Açılamadı',
      `${uye} kayıt odasına alınamadı.\n\`\`\`${e.message}\`\`\``, 0xe67e22);

    // Oda açıldıysa ama üye taşınamadıysa, boş oda da gecikmeli temizlenir.
    bosOdalariTemizle(uye.guild);
    return null;
  } finally {
    odaKilit.delete(uye.id);
  }
}

/** Boş kalan kayıt odalarını gecikmeli siler. */
function bosOdalariTemizle(guild) {
  for (const [kanalId, veri] of Object.entries(db.odalar)) {
    if (veri.sunucu && veri.sunucu !== guild.id) continue;

    const kanal = guild.channels.cache.get(kanalId);
    if (!kanal) {
      delete db.odalar[kanalId];
      kaydet();
      continue;
    }

    if (kanal.members.size > 0) {
      const zaman = silmeZamanlayici.get(kanalId);
      if (zaman) {
        clearTimeout(zaman);
        silmeZamanlayici.delete(kanalId);
      }
      continue;
    }

    if (silmeZamanlayici.has(kanalId)) continue;

    const zaman = setTimeout(async () => {
      const guncel = guild.channels.cache.get(kanalId);

      if (!guncel) {
        delete db.odalar[kanalId];
        kaydet();
        silmeZamanlayici.delete(kanalId);
        return;
      }

      if (guncel.members.size > 0) {
        silmeZamanlayici.delete(kanalId);
        return;
      }

      try {
        await guncel.delete('Kayıt odası boş kaldı');
        delete db.odalar[kanalId];
        kaydet();
      } catch (e) {
        console.error('Oda silinemedi:', e.message);
      } finally {
        silmeZamanlayici.delete(kanalId);
      }
    }, ODA_SILME_GECIKMESI);

    silmeZamanlayici.set(kanalId, zaman);
  }
}

/* --------------------------- 5. KOMUT ALTYAPISI --------------------------- */

const komutlar = [];
const calistir = {};

function komut(ad, aciklama, build, fn) {
  const s = new Slash().setName(ad).setDescription(aciklama).setContexts(0);
  build?.(s);
  komutlar.push(s.toJSON());
  calistir[ad] = fn;
}

const kullaniciOpsiyonu = (s) => s.addUserOption((o) =>
  o.setName('kullanici').setDescription('Kullanıcı').setRequired(true));

/* ------------------------------ 6. KOMUTLAR ------------------------------- */

komut('kayit', 'Üye için isimli kayıt paneli oluşturur', (s) => {
  kullaniciOpsiyonu(s);
  s.addStringOption((o) => o.setName('isim').setDescription('Kayıt ismi')
    .setRequired(true).setMinLength(1).setMaxLength(20));
}, async (i) => {
  const uye = uyeDogrula(i, i.options.getMember('kullanici'));
  if (!kayitsizMi(uye)) throw new Error('Bu üye kayıtsız değil, kaydı zaten yapılmış.');

  const isim = i.options.getString('isim').trim();
  if (!isim) throw new Error('Geçerli bir isim gir.');

  const dugme = (cinsiyet, etiket, stil) => new ButtonBuilder()
    .setCustomId(`kayit:${cinsiyet}:${uye.id}:${isim}`)
    .setLabel(etiket)
    .setStyle(stil);

  const alanlar = [
    { name: 'Kayıt İsmi', value: `> ${etiketle(isim)}`, inline: false },
    { name: 'Hesap Açılışı', value: `> <t:${Math.floor(uye.user.createdTimestamp / 1000)}:R>`, inline: true },
    { name: 'Sunucuya Katılım', value: `> <t:${Math.floor(uye.joinedTimestamp / 1000)}:R>`, inline: true },
  ];

  const oda = odaBul(uye);
  if (oda) alanlar.push({ name: 'Kayıt Odası', value: `> ${oda}`, inline: false });

  await i.editReply({
    embeds: [panelKart(i, uye, 0x2b2d31, '📋 Kayıt İşlemi',
      `${uye} için kayıt hazır.\nDevam etmek için aşağıdan **cinsiyet** seç.`).addFields(alanlar)],
    components: [
      new ActionRowBuilder().addComponents(
        dugme('e', '👨 Erkek', ButtonStyle.Primary),
        dugme('k', '👩 Kız', ButtonStyle.Danger),
        dugme('x', '✖️ İptal', ButtonStyle.Secondary),
      ),
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`oda:${uye.id}`)
          .setLabel('🎧 Kayıt Odasına Al')
          .setStyle(ButtonStyle.Secondary),
      ),
    ],
  });
});

komut('kayitsiz', 'Üyenin kaydını sıfırlar ve kayıtsız rolünü verir', kullaniciOpsiyonu, async (i) => {
  const uye = uyeDogrula(i, i.options.getMember('kullanici'));
  if (!KAYITSIZ_ROLU.length) throw new Error('KAYITSIZ_ROL_ID tanımlı değil.');

  await rolDegistir(uye, KAYITSIZ_ROLU);
  await uye.setNickname(null, 'Kayıt sıfırlandı').catch(() => {});

  return {
    embeds: [panelKart(i, uye, 0xe67e22, '↩️ Kayıt Sıfırlandı',
      `${uye} yeniden kayıtsız durumuna alındı.`)
      .addFields({ name: 'İşlemi Yapan', value: `> ${i.user}`, inline: true })],
  };
});

komut('isimler', 'Üyenin önceki kayıt isimlerini gösterir', kullaniciOpsiyonu, (i) => {
  const id = i.options.getUser('kullanici').id;
  const gecmis = db.isimler[id]?.slice(-15) ?? [];
  if (!gecmis.length) return 'Bu üyenin kayıtlı ismi yok.';
  return `📜 **${i.options.getUser('kullanici').tag}** isim geçmişi:\n\n${gecmis
    .map((n, s) => `\`${s + 1}.\` ${n}`).join('\n')}`;
});

komut('teyit', 'Kayıt yetkililerinin kayıt sıralamasını gösterir', null, () => {
  const siralama = Object.entries(db.yetkililer)
    .map(([id, v]) => [id, { e: v.e || 0, k: v.k || 0 }])
    .map(([id, v]) => [id, v, v.e + v.k])
    .sort((a, b) => b[2] - a[2])
    .slice(0, 10);

  if (!siralama.length) return '🏆 **Kayıt Sıralaması**\n\nHenüz kayıt yapılmamış.';

  const madalya = ['🥇', '🥈', '🥉'];
  return '🏆 **Kayıt Sıralaması**\n\n' + siralama.map(([id, v, toplam], s) =>
    `${madalya[s] ?? `\`${s + 1}.\``} <@${id}> — **${toplam}** kayıt (👨 ${v.e} • 👩 ${v.k})`).join('\n');
});

komut('yedek', 'Kayıt verisini JSON olarak yedekler', null, async (i) => {
  if (!sahipMi(i)) throw new Error('Bu komutu sadece sunucu sahibi kullanabilir.');
  await i.editReply({
    files: [{ attachment: Buffer.from(JSON.stringify(db, null, 2)), name: 'veri.json' }],
  });
});

komut('ses', 'Botun sabit duracağı ses kanalını yönetir', (s) => s
  .addSubcommand((c) => c.setName('katil').setDescription('Kanala katıl')
    .addChannelOption((o) => o.setName('kanal').setDescription('Ses kanalı').setRequired(true)
      .addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice)))
  .addSubcommand((c) => c.setName('ayril').setDescription('Kanaldan ayrıl')),
async (i) => {
  if (!sahipMi(i) && !i.member.roles.cache.some((r) => YONETICI_ROLLERI.includes(r.id))) {
    throw new Error('Bu komutu sadece yönetici rolündekiler kullanabilir.');
  }

  if (i.options.getSubcommand() === 'ayril') {
    delete db.sabitSes[i.guildId];
    kaydet();
    getVoiceConnection(i.guildId)?.destroy();
    return '👋 Ses kanalından ayrıldım.';
  }

  const kanal = i.options.getChannel('kanal');
  if (!kanal.joinable) throw new Error('O kanala bağlanma iznim yok.');

  db.sabitSes[i.guildId] = kanal.id;
  kaydet();
  sesKatil(kanal);
  return `🎧 ${kanal} kanalına bağlandım ve burada sabit kalacağım.`;
});

komut('ayarlar', 'Kayıt sistemi ayarlarını gösterir', null, (i) => {
  const g = i.guild;
  const satir = (ad, deger) => `**${ad}:** ${deger}`;
  const kanal = (id) => (id
    ? (g.channels.cache.get(id) ? `<#${id}>` : `\`${id}\` (kanal bulunamadı)`)
    : '❌ ayarlanmadı');
  const kategori = g.channels.cache.get(ayar(g.id, 'kayitKategori'));
  const odaSayisi = Object.values(db.odalar).filter((v) => v.sunucu === g.id).length;

  return [
    satir('Kayıtsız sohbet', kanal(ayar(g.id, 'kayitsizSohbet'))),
    satir('Kayıt bekleme sesi', kanal(ayar(g.id, 'kayitBekleme'))),
    satir('Kayıt kategorisi', kategori ? `📁 ${kategori.name}` : '❌ ayarlanmadı'),
    satir('Kayıt log kanalı', kanal(ayar(g.id, 'kayitLog'))),
    satir('Sohbet kanalı', kanal(ayar(g.id, 'sohbet'))),
    satir('Gelen-Giden kanalı', kanal(ayar(g.id, 'gelenGiden'))),
    satir('Sabit ses kanalı', kanal(db.sabitSes?.[g.id])),
    '',
    `**Açık kayıt odası:** ${odaSayisi}`,
  ].join('\n');
});

komut('kurulum', 'Kayıt sistemi için gerekli kanalları otomatik oluşturur', null, async (i) => {
  if (!sahipMi(i)) throw new Error('Bu komutu sadece sunucu sahibi kullanabilir.');

  const g = i.guild;
  const ben = g.members.me;
  if (!ben.permissions.has(P.ManageChannels)) {
    throw new Error('Botun **Kanalları Yönet** izni yok.');
  }

  const rapor = [];
  const yetkiliIdleri = mevcutRoller(g, [...KAYITCI_ROLLERI, ...YONETICI_ROLLERI]);

  /* --- Kayıt odaları kategorisi --- */
  let kategori = g.channels.cache.get(ayar(g.id, 'kayitKategori'));
  if (!kategori || kategori.type !== ChannelType.GuildCategory) {
    kategori = await g.channels.create({
      name: '🎙️・KAYIT ODALARI',
      type: ChannelType.GuildCategory,
      reason: 'Kayıt sistemi kurulumu',
    });
    ayarla(g.id, 'kayitKategori', kategori.id);
    rapor.push(`🆕 **Kayıt kategorisi:** ${kategori.name}`);
  } else {
    rapor.push(`✔️ **Kayıt kategorisi:** ${kategori.name}`);
  }

  /* --- Kayıt bekleme ses kanalı --- */
  let bekleme = g.channels.cache.get(ayar(g.id, 'kayitBekleme'));
  if (!bekleme) {
    bekleme = await g.channels.create({
      name: '⏳・kayıt bekleme',
      type: ChannelType.GuildVoice,
      parent: kategori.id,
      permissionOverwrites: [
        { id: g.roles.everyone.id, allow: [P.ViewChannel, P.Connect], deny: [P.Speak] },
        ...yetkiliIdleri.map((id) => ({
          id,
          allow: [P.ViewChannel, P.Connect, P.Speak, P.MoveMembers],
        })),
        { id: ben.id, allow: [P.ViewChannel, P.Connect, P.MoveMembers, P.ManageChannels] },
      ],
      reason: 'Kayıt sistemi kurulumu',
    });
    ayarla(g.id, 'kayitBekleme', bekleme.id);
    rapor.push(`🆕 **Kayıt bekleme kanalı:** ${bekleme.name} (mikrofon kapalı, bot otomatik taşır)`);
  } else {
    rapor.push(`✔️ **Kayıt bekleme kanalı:** ${bekleme.name}`);
  }

  /* --- Yazı kanalları --- */
  let kategoriMetin = g.channels.cache.find((c) =>
    c.type === ChannelType.GuildCategory && c.name.includes('KAYIT SİSTEMİ'));

  if (!kategoriMetin) {
    kategoriMetin = await g.channels.create({
      name: '📋・KAYIT SİSTEMİ',
      type: ChannelType.GuildCategory,
      reason: 'Kayıt sistemi kurulumu',
    });
  }

  const metinOlustur = async (anahtar, isim, sadeceYetkili) => {
    let kanal = g.channels.cache.get(ayar(g.id, anahtar));
    if (kanal) {
      rapor.push(`✔️ **${isim}:** ${kanal.name}`);
      return kanal;
    }

    kanal = await g.channels.create({
      name: isim,
      type: ChannelType.GuildText,
      parent: kategoriMetin.id,
      permissionOverwrites: sadeceYetkili ? [
        { id: g.roles.everyone.id, deny: [P.ViewChannel] },
        ...yetkiliIdleri.map((id) => ({
          id,
          allow: [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.ReadMessageHistory],
        })),
        { id: ben.id, allow: [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.ReadMessageHistory] },
      ] : [],
      reason: 'Kayıt sistemi kurulumu',
    });

    ayarla(g.id, anahtar, kanal.id);
    rapor.push(`🆕 **${isim}:** ${kanal.name}`);
    return kanal;
  };

  const kayitsizKanal = await metinOlustur('kayitsizSohbet', '💬・kayıtsız-sohbet', false);
  await metinOlustur('kayitLog', '📋・kayıt-log', true);
  await metinOlustur('sohbet', '💬・sohbet', false);
  await metinOlustur('gelenGiden', '📥・gelen-giden', true);

  /* Kayıtsız rolü bekleme sesini ve duyuru kanalını görebilsin */
  for (const rolId of mevcutRoller(g, KAYITSIZ_ROLU)) {
    for (const [kanal, izin] of [
      [bekleme, { ViewChannel: true, Connect: true }],
      [kayitsizKanal, { ViewChannel: true, ReadMessageHistory: true }],
    ]) {
      await kanal.permissionOverwrites.edit(rolId, izin)
        .catch((e) => rapor.push(`⚠️ ${kanal.name} izni ayarlanamadı: ${e.message}`));
    }
  }

  return {
    embeds: [kart(i, [
      ...rapor,
      '',
      '✅ Kurulum tamamlandı. Yeni üyeye kayıt bilgisi gönderilir.',
      '**Kayıt bekleme** ses kanalına giren üye otomatik olarak kendi **kayıt odasına** taşınır.',
    ].join('\n')).setTitle('🛠️ Kurulum Tamamlandı')],
  };
});

/* ------------------------------- 7. SES ----------------------------------- */

function sesKatil(kanal) {
  getVoiceConnection(kanal.guild.id)?.destroy();
  joinVoiceChannel({
    channelId: kanal.id,
    guildId: kanal.guild.id,
    adapterCreator: kanal.guild.voiceAdapterCreator,
    selfDeaf: true,
    selfMute: true,
  }).on('error', (e) => console.error('Ses bağlantı hatası:', e.message));
}

function sesiAyaktaTut() {
  for (const g of client.guilds.cache.values()) {
    const kanal = g.channels.cache.get(db.sabitSes?.[g.id]);
    if (!kanal) continue;

    const durum = getVoiceConnection(g.id)?.state.status;
    if (!durum || durum === 'disconnected' || g.members.me?.voice.channelId !== kanal.id) {
      sesKatil(kanal);
    }
  }
}
setInterval(() => client.isReady() && sesiAyaktaTut(), 60_000);

/* ------------------------- 8. OLAYLAR — SES ------------------------------- */

client.on(Events.VoiceStateUpdate, (eski, yeni) => {
  const uye = yeni.member ?? eski.member;
  if (!uye || uye.user.bot || !uye.guild) return;

  const guild = uye.guild;
  const bekleme = ayar(guild.id, 'kayitBekleme');

  // Üye bekleme kanalına girince kayıt odası açılır ve üyeye taşıma yapılır.
  if (bekleme && yeni.channelId === bekleme && eski.channelId !== bekleme) {
    odayaAl(uye).catch((e) => console.error('odayaAl:', e.message));
  }

  // Oda boşalınca gecikmeli silme başlatılır.
  bosOdalariTemizle(guild);
});

// Oda adı {kullanici} içeriyorsa takma ad değişince kanal adını güncelle.
client.on(Events.GuildMemberUpdate, async (eski, yeni) => {
  if (!ODA_ADI.includes('{kullanici}')) return;
  if (eski.nickname === yeni.nickname && eski.user.username === yeni.user.username) return;

  const oda = odaBul(yeni);
  if (!oda) return;

  const doluIsim = ODA_ADI
    .replaceAll('{n}', String(db.odalar[oda.id]?.no ?? 1))
    .replaceAll('{kullanici}', yeni.nickname || yeni.user.username)
    .slice(0, 100);

  if (oda.name !== doluIsim) await oda.setName(doluIsim).catch(() => {});
});

/* --------------------- 9. OLAYLAR — ÜYE KATILIMI -------------------------- */

async function dmGonder(uye) {
  const bekleme = ayar(uye.guild.id, 'kayitBekleme');
  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setAuthor({ name: `${MARKA} • Üye Kaydı`, iconURL: uye.guild.iconURL() ?? undefined })
    .setTitle('👋 Hoş geldin!')
    .setDescription([
      `**${uye.guild.name}** sunucusuna hoş geldin! Kayıt olmak için:`,
      '',
      bekleme ? `1️⃣ <#${bekleme}> ses kanalına katıl.` : '1️⃣ Kayıt ses kanalına katıl.',
      '2️⃣ Bot seni otomatik olarak **kayıt odasına** taşıyacak.',
      '3️⃣ Kayıt yetkilisi ismini alıp kaydını tamamlayacak.',
    ].join('\n'))
    .setThumbnail(uye.guild.iconURL({ size: 256 }))
    .setTimestamp();

  try {
    await uye.send({ embeds: [embed], components: beklemeButonu(uye.guild.id, bekleme) });
    return true;
  } catch {
    return false;
  }
}

async function karsilamaMesajiGonder(uye) {
  const g = uye.guild;
  const kanal = g.channels.cache.get(ayar(g.id, 'kayitsizSohbet'));
  if (!kanal?.isTextBased()) {
    console.warn('⚠️ Kayıtsız duyuru kanalı ayarlı değil (KAYITSIZ_SOHBET_KANAL_ID veya /kurulum).');
    return;
  }

  const bekleme = ayar(g.id, 'kayitBekleme');
  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setAuthor({ name: `${MARKA} • Yeni Üye`, iconURL: g.iconURL() ?? undefined })
    .setTitle('👋 Sunucuya hoş geldin!')
    .setDescription([
      `${uye} **${g.name}** sunucusuna katıldı.`,
      '',
      '📋 **Kayıt adımları**',
      bekleme ? `1️⃣ <#${bekleme}> ses kanalına katıl.` : '1️⃣ Kayıt ses kanalına katıl.',
      '2️⃣ Bot seni otomatik olarak **kayıt odasına** taşıyacak.',
      '3️⃣ Kayıt yetkilisi seninle ilgilenecek ve kaydını tamamlayacak.',
    ].join('\n'))
    .addFields(
      { name: '👤 Üye', value: `${uye} • \`${uye.id}\``, inline: true },
      { name: '📅 Hesap Açılışı', value: `<t:${Math.floor(uye.user.createdTimestamp / 1000)}:R>`, inline: true },
      { name: '👥 Üye Sayısı', value: `${g.memberCount}`, inline: true },
    )
    .setThumbnail(uye.user.displayAvatarURL({ size: 256 }))
    .setFooter({ text: `${g.name} • ${MARKA}` })
    .setTimestamp();

  const roller = mevcutRoller(g, KAYITCI_ROLLERI);
  const gizliEtiket = roller.length
    ? ` ||${roller.map((id) => `<@&${id}>`).join(' ')}||`
    : '';

  const mesaj = await kanal.send({
    content: `${uye}${gizliEtiket}`,
    allowedMentions: { users: [uye.id], roles: roller },
    embeds: [embed],
    components: beklemeButonu(g.id, bekleme),
  }).catch((e) => {
    console.error('Karşılama mesajı gönderilemedi:', e.message);
    return null;
  });

  if (mesaj) {
    db.karsilama[uye.id] = { kanal: kanal.id, mesaj: mesaj.id };
    kaydet();
  }
}

async function karsilamaMesajiSil(uye) {
  const kayit = db.karsilama[uye.id];
  if (!kayit) return;

  const kanal = uye.guild.channels.cache.get(kayit.kanal);
  if (kanal?.isTextBased()) await kanal.messages.delete(kayit.mesaj).catch(() => {});

  delete db.karsilama[uye.id];
  kaydet();
}

client.on(Events.GuildMemberAdd, async (uye) => {
  if (uye.user.bot) return;

  if (KAYITSIZ_ROLU.length) {
    await uye.roles.add(KAYITSIZ_ROLU, 'Sunucuya katıldı')
      .catch((e) => console.error('Kayıtsız rolü verilemedi:', e.message));
  }

  const dmGitti = await dmGonder(uye);
  await karsilamaMesajiGonder(uye);

  await logGonder(uye.guild, 'kayitLog', '📥 Yeni Üye Katıldı',
    `${uye} sunucuya katıldı.`, 0x2ecc71, [
      { name: 'Üye', value: `${uye} • \`${uye.id}\``, inline: false },
      { name: 'Hesap Açılışı', value: `<t:${Math.floor(uye.user.createdTimestamp / 1000)}:R>`, inline: true },
      { name: 'Özel Mesaj', value: dmGitti ? 'Gönderildi' : 'Gönderilemedi', inline: true },
    ]);

  await logGonder(uye.guild, 'gelenGiden', '📥 Yeni üye katıldı',
    `${uye.user.tag} sunucuya katıldı.`, 0x2ecc71, [
      { name: 'Üye', value: `${uye} • \`${uye.id}\``, inline: false },
      { name: 'Hesap açılışı', value: `<t:${Math.floor(uye.user.createdTimestamp / 1000)}:F>`, inline: true },
      { name: 'Üye sayısı', value: `${uye.guild.memberCount}`, inline: true },
    ]);
});

client.on(Events.GuildMemberRemove, async (uye) => {
  if (uye.user.bot) return;

  await karsilamaMesajiSil(uye);
  bosOdalariTemizle(uye.guild);

  await logGonder(uye.guild, 'gelenGiden', '📤 Üye ayrıldı',
    `**${uye.user.tag}** sunucudan ayrıldı.`, 0xe74c3c, [
      { name: 'Üye', value: `\`${uye.user.id}\``, inline: false },
      { name: 'Hesap açılışı', value: `<t:${Math.floor(uye.user.createdTimestamp / 1000)}:F>`, inline: true },
      { name: 'Güncel üye sayısı', value: `${uye.guild.memberCount}`, inline: true },
    ]);
});

/* ------------------------ 10. KAYIT TAMAMLAMA ----------------------------- */

const islemde = new Set();

async function kayitTamamla(i, uye, cinsiyet, isim) {
  const g = uye.guild;
  const rolListesi = cinsiyet === 'e' ? ERKEK_ROLU : KIZ_ROLU;

  if (!cinsiyet || !['e', 'k'].includes(cinsiyet)) {
    throw new Error('Geçersiz cinsiyet seçimi.');
  }
  if (!rolListesi.length) {
    throw new Error('Cinsiyet rolü tanımlı değil (ERKEK_ROL_ID / KIZ_ROL_ID).');
  }
  if (!KAYITSIZ_ROLU.length) {
    throw new Error('KAYITSIZ_ROL_ID tanımlı değil.');
  }
  if (!kayitsizMi(uye)) {
    throw new Error('Bu üye kayıtsız değil, kaydı zaten yapılmış.');
  }

  const takmaAd = etiketle(isim || uye.user.username);

  await rolDegistir(uye, [...rolListesi, ...KAYITLI_ROLU]);
  await uye.setNickname(takmaAd, 'Kayıt tamamlandı')
    .catch((e) => console.error('Takma ad ayarlanamadı:', e.message));

  (db.isimler[uye.id] ??= []).push(takmaAd);
  const sayac = (db.yetkililer[i.user.id] ??= { e: 0, k: 0 });
  sayac[cinsiyet] = (sayac[cinsiyet] || 0) + 1;
  kaydet();

  await karsilamaMesajiSil(uye);

  // Kayıt tamamlanınca oda açık kalır; boşalınca VoiceStateUpdate ile silinir.
  const sohbet = g.channels.cache.get(ayar(g.id, 'sohbet'));
  if (sohbet?.isTextBased()) {
    await sohbet.send({
      content: `${uye}`,
      allowedMentions: { users: [uye.id] },
      embeds: [new EmbedBuilder()
        .setColor(cinsiyet === 'e' ? 0x3498db : 0xeb459e)
        .setAuthor({ name: `${MARKA} • Aramıza Yeni Biri Katıldı`, iconURL: g.iconURL() ?? undefined })
        .setDescription(`### 🎉 Hoş geldin, ${takmaAd}!\nArtık resmi olarak aramızdasın, keyifli vakit geçirmen dileğiyle.`)
        .setThumbnail(uye.user.displayAvatarURL({ size: 256 }))
        .setFooter({ text: `${g.name} • ${g.memberCount} üye`, iconURL: g.iconURL() ?? undefined })
        .setTimestamp()],
    }).catch((e) => console.error('Kayıt duyurusu gönderilemedi:', e.message));
  }

  await logGonder(g, 'kayitLog', '✅ Kayıt Tamamlandı',
    `${uye} başarıyla kayıt edildi.`, 0x2ecc71, [
      { name: 'Yeni İsim', value: `> ${takmaAd}`, inline: false },
      { name: 'Cinsiyet', value: `> ${cinsiyet === 'e' ? '👨 Erkek' : '👩 Kız'}`, inline: true },
      { name: 'Kaydeden', value: `> ${i.user}`, inline: true },
    ]);

  return panelKart(i, uye, 0x2ecc71, '✅ Kayıt Tamamlandı',
    `${uye} başarıyla kayıt edildi.`)
    .addFields(
      { name: 'Yeni İsim', value: `> ${takmaAd}`, inline: false },
      { name: 'Cinsiyet', value: `> ${cinsiyet === 'e' ? '👨 Erkek' : '👩 Kız'}`, inline: true },
      { name: 'Kaydeden', value: `> ${i.user}`, inline: true },
    );
}

/* --------------------- 11. OLAYLAR — ETKİLEŞİMLER ------------------------- */

client.on(Events.InteractionCreate, async (i) => {
  try {
    if (!i.inGuild()) return;

    const dugmeMi = i.isButton()
      && (i.customId.startsWith('kayit:') || i.customId.startsWith('oda:'));
    if (!dugmeMi && !i.isChatInputCommand()) return;

    /* ---- Butonlar ---- */
    if (dugmeMi) {
      if (!yetkiliMi(i)) {
        throw new Error('Bu butonu sadece kayıt yetkilileri kullanabilir.');
      }
      await i.deferUpdate();

      if (i.customId.startsWith('oda:')) {
        const hedef = await i.guild.members.fetch(i.customId.split(':')[1]).catch(() => null);
        if (!hedef?.voice?.channelId) {
          throw new Error('Bu üye şu anda bir ses kanalında değil.');
        }

        const kanal = await odayaAl(hedef);
        if (!kanal) throw new Error('Kayıt odası açılamadı, ayarları kontrol et.');

        // Kayıt paneli (cinsiyet butonları) silinmesin
        return await i.followUp({
          content: `🎧 ${hedef} kayıt odasına alındı: ${kanal}`,
          flags: MessageFlags.Ephemeral,
        });
      }

      const [, cinsiyet, id, ...isimParca] = i.customId.split(':');

      if (cinsiyet === 'x') {
        return await i.editReply({
          embeds: [kart(i, 'Kayıt işlemi iptal edildi.', 0x95a5a6)
            .setTitle('✖️ İptal Edildi')],
          components: [],
        });
      }

      if (islemde.has(id)) {
        throw new Error('Bu üyenin kaydı zaten işleniyor, lütfen bekle.');
      }

      islemde.add(id);
      try {
        const hedef = uyeDogrula(i, await i.guild.members.fetch(id).catch(() => null));
        const embed = await kayitTamamla(i, hedef, cinsiyet, isimParca.join(':'));
        return await i.editReply({ embeds: [embed], components: [] });
      } finally {
        islemde.delete(id);
      }
    }

    /* ---- Slash komutları ---- */
    if (!yetkiliMi(i) && !['ses', 'kurulum', 'yedek'].includes(i.commandName)) {
      throw new Error('Bu komutu sadece kayıt yetkilileri kullanabilir.');
    }

    await i.deferReply(i.commandName === 'yedek'
      ? { flags: MessageFlags.Ephemeral }
      : {});

    const cikti = await calistir[i.commandName]?.(i);
    if (cikti) {
      await i.editReply(typeof cikti === 'string'
        ? { embeds: [kart(i, cikti)] }
        : cikti);
    }
  } catch (err) {
    console.error('Etkileşim hatası:', err.message);

    const govde = {
      embeds: [new EmbedBuilder()
        .setColor(0xed4245)
        .setDescription(`❌ ${err.message ?? err}`)],
      flags: MessageFlags.Ephemeral,
    };

    try {
      if (i.deferred || i.replied) await i.followUp(govde);
      else await i.reply(govde);
    } catch {
      // Etkileşim yanıtlanamıyorsa hata konsolda kalır.
    }
  }
});

/* ------------------------- 12. BAŞLATMA ----------------------------------- */

client.once(Events.ClientReady, async () => {
  console.log(`${client.user.tag} hazır • ${client.guilds.cache.size} sunucu`);

  for (const g of client.guilds.cache.values()) {
    await g.commands.set(komutlar)
      .then(() => console.log(`Komutlar yüklendi: ${g.name}`))
      .catch((e) => console.error(`Komutlar yüklenemedi (${g.name}):`, e.message));
  }

  sesiAyaktaTut();

  // Eski verilerde bekleme kanalı kayıt odası olarak tutulmuşsa temizle.
  for (const [kanalId, veri] of Object.entries(db.odalar)) {
    if (kanalId === ayar(veri.sunucu || '', 'kayitBekleme')
      || Object.values(VARSAYILAN_AYAR).includes(kanalId)) {
      delete db.odalar[kanalId];
    }
  }
  kaydet();

  // Bot kapalıyken boşalan odaları sil, beklemede kalanları odaya al.
  for (const g of client.guilds.cache.values()) {
    bosOdalariTemizle(g);
    const bekleme = g.channels.cache.get(ayar(g.id, 'kayitBekleme'));
    for (const uye of bekleme?.members?.values() ?? []) {
      if (!uye.user.bot) await odayaAl(uye);
    }
  }

  const ilk = client.guilds.cache.first();
  if (ilk) {
    const eksikler = Object.entries({
      'Kayıtsız sohbet': ayar(ilk.id, 'kayitsizSohbet'),
      'Kayıt bekleme sesi': ayar(ilk.id, 'kayitBekleme'),
      'Kayıt log': ayar(ilk.id, 'kayitLog'),
    }).filter(([, v]) => !v).map(([k]) => k);

    if (eksikler.length) {
      console.warn(`⚠️ Eksik ayar: ${eksikler.join(', ')} — sunucuda /kurulum komutunu çalıştır.`);
    }

    if (ODA_GIZLI && !KAYITCI_ROLLERI.length && !YONETICI_ROLLERI.length) {
      console.warn('⚠️ KAYIT_SES_GIZLI=true ama KAYITCI_ROL_ID boş: yetkililer kayıt odalarını göremez.');
    }
    if (!KAYITSIZ_ROLU.length) {
      console.warn('⚠️ KAYITSIZ_ROL_ID boş: yeni gelenlere kayıtsız rolü verilemez.');
    }
  }
});

client.on(Events.GuildCreate, (g) =>
  g.commands.set(komutlar).catch((e) => console.error(e.message)));

client.on(Events.Error, (e) => console.error('İstemci hatası:', e.message));
process.on('unhandledRejection', (e) => console.error('Yakalanmamış hata:', e));

client.login(TOKEN);
