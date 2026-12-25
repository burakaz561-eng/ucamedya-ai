// Pazaryeri Satıcıları uçtan uca testi (geçici veri klasörü; shell.openExternal yakalanır, hiçbir bağlantı veya WhatsApp açılmaz).
//   npm run build && node scripts/e2e-sellers.mjs        (--exe "<paket yolu>" ile paketlenmiş sürüm)
import { _electron as electron } from 'playwright-core'
import { mkdirSync, readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const i = process.argv.indexOf('--exe')
const exe = i > 0 ? process.argv[i + 1] : null
const shots = join(root, 'tests', '.tmp', 'screens')
const userData = join(root, 'tests', '.tmp', `e2e-sellers-${Date.now()}`)
mkdirSync(shots, { recursive: true })
mkdirSync(join(userData, 'Belgeler'), { recursive: true })
let failures = 0
const app = await electron.launch({ executablePath: exe ?? require('electron'), args: exe ? [] : [join(root, 'out', 'main', 'index.js')], env: { ...process.env, UCAMEDYA_USER_DATA: userData, ELECTRON_RENDERER_URL: '' }, timeout: 60000 })
const page = await app.firstWindow()
page.setDefaultTimeout(10000)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const inv = (ch, p) => page.evaluate(([c, x]) => window.api.invoke(c, x), [ch, p])
const size = async (width, height) => {
  // Büyütülmüş pencerede boyut komutu hemen işlemez; gerçekten uygulanana kadar yinelenir
  let got
  for (let k = 0; k < 20; k++) {
    got = await app.evaluate(async ({ BrowserWindow }, s) => {
      const w = BrowserWindow.getAllWindows()[0]
      if (w.isMaximized()) w.unmaximize()
      w.setContentSize(s.width, s.height)
      await new Promise((r) => setTimeout(r, 200))
      return [w.getContentSize()[0], w.isMaximized(), w.isMinimized()]
    }, { width, height })
    if (Math.abs(got[0] - width) <= 20 && Math.abs((await page.evaluate(() => window.innerWidth)) - width) <= 20) return
  }
  if (width < 900) throw new Error(`pencere daralmadı: ${got}, sayfa ${await page.evaluate(() => window.innerWidth)}`)
}
const shot = (n) => page.screenshot({ path: join(shots, `satici-${n}.png`) })
const opened = () => app.evaluate(() => globalThis.__opened)
const step = async (name, fn) => {
  try {
    await fn()
    console.log(`✓ ${name}`)
  } catch (e) {
    failures++
    console.error(`✗ ${name}: ${e.message.split('\n').slice(0, 3).join(' | ')}`)
    await shot(`hata-${failures}`).catch(() => undefined)
  }
}
const must = (c, m) => { if (!c) throw new Error(m) }
const dlg = () => page.locator('.modal').last()
const tab = (n) => page.getByRole('tab', { name: n }).click()
const csv = join(userData, 'firsat.csv')

await app.evaluate(({ shell, dialog }, out) => {
  globalThis.__opened = []
  shell.openExternal = async (u) => void globalThis.__opened.push(u)
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: out })
}, csv)
await inv('settings:update', { setupCompleted: true, showIntro: false, dataDir: join(userData, 'Belgeler') })
await page.reload()
await size(1440, 900)
await page.locator('.nav-item', { hasText: 'Pazaryeri Satıcıları' }).click({ timeout: 45000 })

let id
await step('boş durum ve zorunlu alan', async () => {
  await page.getByText('Henüz satıcı kaydı yok').waitFor()
  await page.getByRole('button', { name: 'Yeni satıcı' }).click()
  await dlg().getByRole('button', { name: 'Kaydet ve araştırmaya başla' }).click()
  await dlg().getByText('Şirket veya marka adı gerekli.').waitFor()
})
await step('yeni satıcı kaydı', async () => {
  await dlg().getByLabel('Şirket / marka adı *').fill('Pamuk Ev Tekstil')
  await dlg().getByLabel('Trendyol mağaza bağlantısı').fill('https://www.n11.com/magaza/x')
  await dlg().getByRole('button', { name: 'Kaydet ve araştırmaya başla' }).click()
  await dlg().locator('.callout.danger', { hasText: 'Trendyol adresi değil' }).waitFor()
  await dlg().getByLabel('Trendyol mağaza bağlantısı').fill('https://www.trendyol.com/magaza/pamuk-ev-m-12345')
  await dlg().getByLabel('Ürün kategorileri').fill('Ev tekstili, Havlu')
  await dlg().getByLabel('Telefon').fill('0532 111 22 33')
  await shot('01-yeni')
  await dlg().getByRole('button', { name: 'Kaydet ve araştırmaya başla' }).click()
  await page.getByRole('tab', { name: 'Kanal araştırması' }).waitFor()
  id = (await inv('sellers:list', {}))[0].id
})
await step('kanal: arama sayfası açılır, kaynaksız doğrulama reddedilir, sonra kaydedilir', async () => {
  const card = dlg().locator('.card.pad', { hasText: 'Amazon Türkiye' })
  await card.getByRole('button', { name: 'Ara', exact: true }).click()
  await card.getByRole('button', { name: 'Durumu kaydet' }).click()
  const form = dlg().locator('.card.pad', { hasText: 'Amazon Türkiye' })
  await form.getByLabel('Durum', { exact: true }).selectOption('bulunamadi')
  await form.getByLabel('Kesinlik').selectOption('verified')
  await form.getByRole('button', { name: 'Kaydet', exact: true }).click()
  await form.getByText('arama bağlantısı veya nasıl arandığını').waitFor()
  await form.getByLabel('Kısa kanıt / not').fill('Mağaza adıyla arandı')
  await form.getByRole('button', { name: 'Kaydet', exact: true }).click()
  await card.getByText('Bulunamadı').first().waitFor()
  must((await opened()).some((u) => u.startsWith('https://www.amazon.com.tr/s?k=')), `açılan: ${await opened()}`)
  await shot('02-kanallar')
})
await step('fırsat ve puan sekmesi', async () => {
  await tab('Fırsat ve puan')
  await dlg().getByText('kontrolünde bulunamadı', { exact: false }).first().waitFor()
  await dlg().getByText('Henüz yeterli doğrulanmış bilgi yok', { exact: false }).waitFor()
  await shot('03-firsat')
})
await step('danışmanlık: ihtiyaç + takip tarihi → görev; görüşme kaydı', async () => {
  await tab('Danışmanlık')
  await dlg().getByLabel('İhtiyaçlar').fill('Amazon’a açılmak istiyor')
  await dlg().getByLabel('Takip tarihi').fill('2030-01-05')
  await dlg().getByRole('button', { name: 'Kaydet', exact: true }).click()
  await dlg().locator('.list-item', { hasText: 'Satıcı takibi' }).waitFor()
  await dlg().getByLabel('Görüşme özeti').fill('Tanıtım notu alındı')
  await dlg().getByLabel('Yön', { exact: true }).selectOption('note')
  await dlg().getByRole('button', { name: 'Görüşmeyi kaydet' }).click()
  await dlg().locator('.list-item', { hasText: 'Tanıtım notu alındı' }).waitFor()
  await shot('04-danismanlik')
})
await step('WhatsApp: izin yokken kapalı; izin sonrası üç onay olmadan açılmaz', async () => {
  await tab('WhatsApp')
  must(await dlg().getByRole('button', { name: 'Taslak hazırla' }).first().isDisabled(), 'izin yokken taslak açık')
  await tab('Bilgiler')
  await dlg().getByLabel('WhatsApp iletişim izni').selectOption('b2b_legitimate_interest')
  await dlg().locator('.card', { hasText: 'İzin ve kişisel veri' }).getByRole('button', { name: 'Kaydet', exact: true }).click()
  await tab('WhatsApp')
  await dlg().getByRole('button', { name: 'Taslak hazırla' }).first().click()
  const m = dlg()
  await m.getByText('Test modu açık', { exact: false }).waitFor()
  const text = await m.getByLabel('Mesaj metni').inputValue()
  must(/Trendyol'da inceledik/.test(text) && /Amazon Türkiye'de/.test(text) && !/Hepsiburada/.test(text), text)
  must(await m.getByRole('button', { name: "WhatsApp'ta aç" }).isDisabled(), 'onaysız açık')
  await m.getByLabel('Mesaj metni').fill(`${text} Hepsiburada`)
  await m.getByText('doğrulanmamış kanal var', { exact: false }).waitFor()
  await shot('05-onay')
  await m.getByLabel('Mesaj metni').fill(text)
  await inv('settings:update', { outreach: { ...(await inv('settings:get')).outreach, testMode: false } })
  for (const b of await m.locator('input[type=checkbox]').all()) await b.check()
  const before = (await opened()).length
  await m.getByRole('button', { name: "WhatsApp'ta aç" }).click()
  await dlg().getByRole('button', { name: 'Gönderdim', exact: true }).waitFor()
  must((await opened()).length === before + 1 && /905321112233/.test((await opened()).pop()), 'WhatsApp bağlantısı açılmadı')
  must((await inv('sellers:get', { id })).stage === 'to_research', 'göndermeden aşama ilerledi')
  await dlg().getByRole('button', { name: 'Gönderdim', exact: true }).click()
  await dlg().getByText('en az 7 gün beklenir', { exact: false }).waitFor()
  const d = await inv('sellers:get', { id })
  must(d.stage === 'contacted' && d.reply_status === 'waiting', JSON.stringify([d.stage, d.reply_status]))
  await shot('06-whatsapp')
})
await step('Esc yalnızca en üstteki pencereyi kapatır', async () => {
  await dlg().getByRole('button', { name: 'Bir daha iletişim kurma' }).click()
  await page.keyboard.press('Escape')
  must((await page.locator('.modal').count()) === 1, 'iki pencere birden kapandı')
  await page.keyboard.press('Escape')
  must((await page.locator('.modal').count()) === 0, 'pencere kapanmadı')
})
await step('liste, süzme, fırsatlar ve CSV', async () => {
  const mk = (name, categories, channels, stage) => page.evaluate(async ([n, c, chs, s]) => {
    const sid = await window.api.invoke('sellers:create', { name: n, categories: c, trendyolUrl: `https://www.trendyol.com/magaza/x-m-${Math.floor(Math.random() * 1e6)}` })
    for (const [channel, status, certainty, source_url, checked_at] of chs) await window.api.invoke('sellers:saveChannel', { id: sid, channel: { channel, status, certainty, source_url, checked_at, evidence: 'test kaydı' } })
    if (s) await window.api.invoke('sellers:setStage', { id: sid, stage: s })
  }, [name, categories, channels, stage])
  await mk('Kuzey Oyuncak', 'Oyuncak', [['amazon', 'bulunamadi', 'verified', null, '2026-12-01'], ['hepsiburada', 'bulunamadi', 'verified', null, '2026-12-01'], ['n11', 'var', 'verified', 'https://www.n11.com/magaza/k', '2026-12-01'], ['own_site', 'dogrulanmadi', 'estimate', null, null]], 'meeting')
  await mk('Ege Kozmetik', 'Kozmetik', [['amazon', 'var', 'verified', 'https://www.amazon.com.tr/x', '2026-01-05'], ['pazarama', 'bulunamadi', 'estimate', null, null]], 'offer_sent')
  await mk('Yeni Ayakkabı', 'Ayakkabı', [], null)
  await page.getByText('Yeni Ayakkabı').waitFor()
  await shot('07-liste')
  await page.getByLabel('Satıcı ara').fill('oyuncak')
  await page.getByLabel('Satıcı ara').fill('kuzey')
  await page.getByText('1 kayıt').waitFor()
  await page.getByRole('button', { name: 'Temizle' }).click()
  await tab(/Fırsatlar/)
  await page.getByText('3 kayıt').waitFor()
  await shot('08-firsatlar')
  await page.getByRole('button', { name: 'CSV' }).click()
  await page.getByText('Kaydedildi:', { exact: false }).waitFor()
  must(existsSync(csv) && /Kuzey Oyuncak/.test(readFileSync(csv, 'utf8')) && !/Yeni Ayakkabı/.test(readFileSync(csv, 'utf8')), 'CSV içeriği yanlış')
})
await step('huni: aşama seçimi ve sürükle-bırak', async () => {
  await tab('Satış hunisi')
  await page.getByLabel('Yeni Ayakkabı aşaması').selectOption('ready')
  await page.locator('.kanban-col', { hasText: 'İletişime hazır' }).locator('.kanban-card', { hasText: 'Yeni Ayakkabı' }).waitFor()
  // Kaynak ve hedef aynı anda görünür olmalı; basılıyken kayan sayfa yanlış kartı tutturur
  await page.locator('.kanban').evaluate((k) => (k.scrollLeft = 0))
  await page.locator('.kanban-card', { hasText: 'Yeni Ayakkabı' }).dragTo(page.locator('.kanban-col').nth(3).locator('.kanban-list'))
  await page.locator('.kanban-col').nth(3).locator('.kanban-card', { hasText: 'Yeni Ayakkabı' }).waitFor()
  await shot('09-huni')
})
await step('rapor', async () => {
  await tab('Rapor')
  await page.getByText('Kanal dağılımı').waitFor()
  await shot('10-rapor')
})
await step('dar pencere: yatay taşma yok', async () => {
  await size(480, 860)
  await page.waitForTimeout(500)
  const over = () => page.evaluate(() => { const c = document.querySelector('.content'); return [c.scrollWidth - c.clientWidth, document.documentElement.scrollWidth - window.innerWidth] })
  for (const [t, n] of [['Rapor', '11-dar-rapor'], [/Satıcılar/, '12-dar-liste']]) {
    await tab(t)
    await page.waitForTimeout(400)
    await shot(n)
    const o = await over()
    must(o[0] <= 1 && o[1] <= 1, `${n} taşma: ${o}`)
  }
  await page.locator('.seller-card', { hasText: 'Pamuk Ev' }).click()
  await page.getByRole('tab', { name: 'Kanal araştırması' }).waitFor()
  await page.waitForTimeout(400)
  await shot('13-dar-kart')
  const b = await page.evaluate(() => { const c = document.querySelector('.modal-body'); return c.scrollWidth - c.clientWidth })
  must(b <= 1, `kart taşması ${b}`)
  await page.keyboard.press('Escape')
})
await step('koyu tema + sayfa hatası yok', async () => {
  await size(1440, 900)
  await page.getByLabel('Temayı değiştir').click()
  await tab('Rapor')
  await page.waitForTimeout(500)
  await shot('14-koyu-rapor')
  await tab(/Satıcılar/)
  await page.waitForTimeout(400)
  await shot('15-koyu-liste')
  must(!errors.length, errors.slice(0, 3).join(' | '))
})
await step('satıcı bul (ücretsiz): Google aç, yapıştır, seç, topluca ekle', async () => {
  const find = page.getByRole('button', { name: 'Satıcı bul' })
  await find.click()
  must((await dlg().getByRole('button', { name: 'Brave ile ara' }).count()) === 0, 'anahtar yokken Brave düğmesi var')
  await dlg().getByRole('button', { name: "Google'da ara" }).click()
  await dlg().getByText('Aranacak kategori veya ürünü yazın.').waitFor()
  await dlg().getByLabel('Kategori veya ürün').fill('doğal sabun')
  await dlg().getByRole('button', { name: "Google'da ara" }).click()
  await page.waitForTimeout(200)
  must((await opened()).some((u) => u.startsWith('https://www.google.com/search?q=site%3Atrendyol.com%2Fmagaza%20do')), 'Google açılmadı')
  // Gerçek pano kullanılmaz; yapıştırma olayı doğrudan üretilir
  const paste = (html, text) => dlg().getByLabel('Google sonuçlarını yapıştırın').evaluate((el, [h, t]) => {
    const d = new DataTransfer()
    d.setData('text/html', h)
    d.setData('text/plain', t)
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true }))
  }, [html, text])
  await paste('<p>merhaba</p>', 'merhaba')
  await dlg().getByText('Trendyol mağaza bağlantısı yok', { exact: false }).waitFor()
  const a = (slug, t) => `<a href="https://www.trendyol.com/magaza/${slug}?sst=0"><h3>${t} - Trendyol</h3></a>`
  await paste(a('pamuk-ev-m-12345', 'Pamuk Ev') + a('ege-sabun-m-801', 'Ege Sabun') + a('zeytin-evi-m-802', 'Zeytin Evi') + a('lavanta-m-803', 'Lavanta') + '<img src=x onerror="window.__xss=1">', '')
  await dlg().getByRole('button', { name: 'Seçilenleri ekle (3)' }).waitFor()
  await dlg().getByLabel('Seç: Lavanta').uncheck()
  await page.waitForTimeout(300)
  await shot('16-yapistir')
  await dlg().getByRole('button', { name: 'Seçilenleri ekle (2)' }).click()
  await dlg().getByText('2 satıcı eklendi.').waitFor()
  must((await dlg().getByText('Kayıtlı', { exact: true }).count()) === 3, 'kayıtlı işareti eksik')
  const l = await inv('sellers:list', {})
  const s = l.find((x) => x.name === 'Ege Sabun')
  must(s && s.channels.find((c) => c.channel === 'trendyol').status === 'dogrulanmadi' && !l.some((x) => x.name === 'Lavanta'), 'kayıt yanlış')
  must(!(await page.evaluate(() => window.__xss)), 'yapıştırılan içerik çalıştı')
  await size(480, 860)
  await page.waitForTimeout(400)
  await shot('16b-yapistir-dar')
  const over = await page.evaluate(() => { const c = document.querySelector('.modal-body'); return c.scrollWidth - c.clientWidth })
  await size(1440, 900)
  must(over <= 1, `dar pencerede taşma ${over}`)
  await page.keyboard.press('Escape')
})
await step('satıcı bul: ara, aç, ekle (sahte arama yanıtı)', async () => {
  // Gerçek Brave hesabı kullanılmaz: ana süreçte yalnızca Brave adresi sahte yanıt döndürür
  await app.evaluate(() => {
    globalThis.__asked = []
    globalThis.fetch = async (u) => {
      const x = new URL(String(u))
      if (x.hostname !== 'api.search.brave.com') throw new Error('testte ağ kapalı')
      const q = x.searchParams.get('q')
      globalThis.__asked.push(q)
      const results = q.startsWith('site:trendyol.com')
        ? [{ url: 'https://www.trendyol.com/magaza/pamuk-ev-m-12345', title: 'Pamuk Ev - Trendyol' }, { url: 'https://www.trendyol.com/magaza/cinar-home-m-777?sst=0', title: 'Çınar Home Ürünleri, İndirimleri ve Kampanyaları - Trendyol' }, { url: 'https://www.trendyol.com/ev-tekstili-x-c94', title: 'Ev Tekstili' }]
        : q.startsWith('site:n11.com') ? [{ url: 'https://www.n11.com/magaza/cinar-home', title: 'Çınar Home n11 mağazası' }] : []
      return new Response(JSON.stringify({ web: { results } }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
  })
  await inv('secrets:set', { name: 'brave_key', value: 'test-anahtari' })
  await page.getByRole('button', { name: 'Satıcı bul' }).click()
  await dlg().getByLabel('Kategori veya ürün').fill('ev tekstili')
  await dlg().getByRole('button', { name: 'Brave ile ara' }).click()
  const hit = dlg().locator('.find-hit', { hasText: 'Çınar Home' })
  await hit.waitFor()
  must((await dlg().locator('.find-hit').count()) === 2, 'iki mağaza bekleniyordu')
  await dlg().locator('.find-hit', { hasText: 'Pamuk Ev' }).getByText('Kayıtlı').waitFor()
  must(await hit.getByRole('button', { name: 'Satıcı olarak ekle' }).isDisabled(), 'mağaza açılmadan eklenebiliyor')
  await hit.getByRole('button', { name: 'Mağazayı aç' }).click()
  await shot('17-bul-sonuc')
  await hit.getByRole('button', { name: 'Satıcı olarak ekle' }).click()
  must((await dlg().getByLabel('Trendyol mağaza bağlantısı').inputValue()).endsWith('cinar-home-m-777'), 'bağlantı dolmadı')
  await dlg().getByRole('button', { name: 'Kaydet', exact: true }).click()
  const row = page.locator('.find-hit', { hasText: 'Çınar Home' })
  await row.getByText('Kayıtlı').waitFor()
  must((await opened()).includes('https://www.trendyol.com/magaza/cinar-home-m-777'), 'mağaza açılmadı')
  await row.getByRole('button', { name: 'Kaydı aç' }).click()
})
await step('kanal bağlantısı araması: aç, bak, kaydet', async () => {
  await dlg().getByRole('button', { name: 'Bağlantıları benim için ara' }).click()
  const n11 = dlg().locator('.card.pad', { hasText: 'n11' }).first()
  await n11.getByRole('button', { name: 'Aç ve bak' }).click()
  await dlg().getByText('Aramada çıkmadı', { exact: false }).nth(4).waitFor({ timeout: 40000 })
  await shot('18-kanal-arama')
  const ch = async () => (await inv('sellers:list', {})).find((s) => s.name === 'Çınar Home').channels.find((c) => c.channel === 'n11')
  must((await ch()).status === 'arastirilacak', 'onaysız kaydedildi')
  await n11.getByRole('button', { name: 'Baktım, bu satıcı' }).click()
  await dlg().getByRole('button', { name: 'Kaydet', exact: true }).click()
  await dlg().getByText('Web aramasıyla bulundu', { exact: false }).waitFor()
  const c = await ch()
  must(c.status === 'var' && c.certainty === 'verified' && c.source_url.includes('n11.com'), JSON.stringify(c))
  await page.keyboard.press('Escape')
  must(!errors.length, errors.join(' | '))
})
await app.close()
console.log(failures ? `${failures} adım başarısız` : 'Tüm adımlar geçti')
process.exit(failures ? 1 : 0)
