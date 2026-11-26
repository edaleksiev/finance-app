# Setup guide / Kurulum rehberi

- [English](#english)
- [Türkçe](#türkçe)

---

# English

This app stores your data **encrypted** in a **private** GitHub repository that you own. The app itself (code only, no data) is hosted for free on GitHub Pages. Nobody, including GitHub, can read your data without your password.

You need two repositories:

| Repository | Visibility | Contents |
| --- | --- | --- |
| Data repo | **Private** | Encrypted data files written by the app. |
| Code repo | Public (free plan) | The app code only. Never any data. |

## 1. Create a GitHub account

Sign up at github.com (free plan is enough) and turn on two-factor authentication.

## 2. Create the private data repo

1. New repository, give it any name, choose **Private**.
2. Tick "Add a README file". The repository must **not be empty**, otherwise the app cannot write to it.

## 3. Create a fine-grained access token

1. GitHub → Settings → Developer settings → Personal access tokens → **Fine-grained tokens** → Generate new token.
2. Repository access: **Only select repositories** → choose the data repo only.
3. Repository permissions: **Contents: Read and write** and **Metadata: Read**. Nothing else.
4. Expiration: for a personal account you may choose **No expiration**, or a long expiry. Trade-off: a token without expiry never needs renewing, but if it leaks it stays valid until you revoke it; a token with an expiry limits the damage window, but you must renew it (see "Token renewal") and re-invite every member each time.
5. Copy the token once and keep it in a password manager. If it ever leaks, **revoke it immediately** (Settings → Developer settings → Fine-grained tokens → Delete), then create a new one and follow "Token renewal".

How the token is kept: the app needs it to talk to the data repo, so it is stored **encrypted, never in plaintext**. It is sealed with your password inside your login code, inside your encrypted key file in the data repo, and inside each invite (sealed with that invite's secret). Anyone who has a login code **and** its password, or an invite code **and** its secret, can obtain the token. This is why a leaked token must be revoked, and why renewing the token means issuing new invites.

## 4. Create the code repo and enable Pages

1. Create a second repository. A **public** repository is required for GitHub Pages on the free plan. Only the app code goes here, no data.
2. Repository → Settings → Pages → **Source: GitHub Actions**.
3. Push the project code to the `main` branch. The workflow in `.github/workflows/pages.yml` runs the tests and the privacy check, builds the app, and publishes it.
4. When the workflow finishes, the site address is shown in Settings → Pages (for example `https://<account>.github.io/<code-repo>/`).

## 5. Install on every device (important order)

1. Open the site address in **Safari** on the device.
2. Tap Share → **Add to Home Screen** **first**.
3. Open the app **from the home screen** and run the setup (admin) or join (member) **inside it**. Home-screen apps have storage that is separate from Safari, so doing setup in Safari and then adding the icon would start from scratch.

## 6. First run (admin)

1. On the lock screen choose "First time here? Set up a new vault". Pick a language.
2. Enter the data repo owner ("Repository owner"), "Repository name" and "Access token", then "Check repository". It must report that the repository is private and reachable.
3. Enter a display name, a password, and the first space.
4. **Write the recovery phrase on paper** and keep it somewhere safe. It is shown once and is the only way back in if you forget your password.
5. Save the **login code** shown at the end (you need it together with your password on other devices).

## 7. Inviting a member

1. Settings → People and spaces → "Create user", then choose the spaces they can access.
2. An **invite code** and a **secret** are shown ("Invite code", "Secret"). Send them through **two different channels** (for example one by message, one by voice). The invite is valid for **24 hours**.
3. The member opens the app from their home screen, chooses "Have an invite? Join", enters both, and sets their own password. They save their own login code.
4. The admin opens the app once afterwards so the new member gets access to the shared spaces.

Forgotten password or lost invite for a **member**: only the admin can help. Settings → People and spaces → "Reset password" next to that member issues a new invite the same way.

Forgotten password for the **admin**: on the lock screen choose "Use recovery phrase", enter the repository details and the recovery phrase you wrote on paper, then "Recover", and set a new password ("Set a new password" → "Save password"). Save the new login code.

## 8. Token renewal

When the token is about to expire (the app warns you) or after revoking it:

1. Create a new token as in step 3.
2. Settings → "Update access token" → paste it into "New access token" → "Update token". Save the new login code shown.
3. Every member needs a new invite: Settings → People and spaces → "Reset password" for each member and send the invite as above.

After unlocking, the admin also sees a notice on every screen when the token expires within 30 days.

**If the token already expired (you cannot unlock):** unlocking fails with "The access token was rejected or has expired" and the lock screen shows a "New access token" field.

1. Create a new token as in step 3.
2. On the lock screen enter your password (and login code, if it is not remembered), paste the token into "New access token" and choose "Continue with the new token". The app checks your password first, then that the repository is still private, and opens the vault with the new token.
3. A new login code is issued (on your own device it replaces the remembered one; a PIN has to be set again). Save it: the old login code no longer works.
4. Continue with step 3 above (new invites for every member).

Members cannot do this: when a member's unlock fails because of the token, the member asks the admin for a new invite.

## 9. Shared or work computers

- On the lock screen choose **"Shared or work computer (leave no trace)"**. Nothing is stored on the device, and the app locks itself after 10 minutes of inactivity.
- Use a **private/incognito window** and close it afterwards.
- Be careful with the clipboard: anything you copy (login code, passwords) may stay available to other programs. Clear it afterwards.
- The quick-unlock PIN only protects against casual access: a PIN is short and can be attacked offline by someone who can copy the device storage. Use a strong device passcode and full-disk encryption, and do not rely on the PIN alone.

## 10. Backups

Once a month: Settings → "Backups" → "Download encrypted backup" (and optionally the readable and Excel exports). Keep them somewhere other than the data repo. Readable backups are **not encrypted**; store them carefully.

## 11. Optional: move to Cloudflare Pages later

The app uses relative asset paths and works on any static host. To move, connect Cloudflare Pages to the code repo, build command `npm run build`, output directory `dist`. You can then make the code repo **private**. The data repo and tokens are unaffected.

---

# Türkçe

Bu uygulama verilerinizi, sahibi olduğunuz **özel (private)** bir GitHub deposunda **şifreli** olarak saklar. Uygulamanın kendisi (yalnızca kod, veri yok) GitHub Pages üzerinde ücretsiz yayınlanır. Parolanız olmadan kimse, GitHub dahil, verilerinizi okuyamaz.

İki depoya ihtiyacınız var:

| Depo | Görünürlük | İçerik |
| --- | --- | --- |
| Veri deposu | **Özel (Private)** | Uygulamanın yazdığı şifreli veri dosyaları. |
| Kod deposu | Herkese açık (ücretsiz plan) | Yalnızca uygulama kodu. Asla veri yok. |

## 1. GitHub hesabı oluşturun

github.com üzerinden kaydolun (ücretsiz plan yeterli) ve iki adımlı doğrulamayı açın.

## 2. Özel veri deposunu oluşturun

1. New repository, istediğiniz bir ad verin, **Private** seçin.
2. "Add a README file" seçeneğini işaretleyin. Depo **boş olmamalıdır**, aksi halde uygulama yazamaz.

## 3. İnce ayarlı (fine-grained) erişim anahtarı oluşturun

1. GitHub → Settings → Developer settings → Personal access tokens → **Fine-grained tokens** → Generate new token.
2. Repository access: **Only select repositories** → yalnızca veri deposunu seçin.
3. Repository permissions: **Contents: Read and write** ve **Metadata: Read**. Başka izin vermeyin.
4. Son kullanma: kişisel hesapta **No expiration** (süresiz) seçebilir ya da uzun bir süre verebilirsiniz. Artı/eksi: süresiz anahtarı yenilemeniz gerekmez, ancak sızarsa siz iptal edene kadar geçerli kalır; süreli anahtar riski sınırlar, fakat yenilemeniz (bkz. "Anahtar yenileme") ve her seferinde tüm üyeleri yeniden davet etmeniz gerekir.
5. Anahtarı bir kez kopyalayın ve bir parola yöneticisinde saklayın. Sızarsa **hemen iptal edin** (Settings → Developer settings → Fine-grained tokens → Delete), sonra yenisini oluşturup "Anahtar yenileme" adımlarını izleyin.

Anahtarın saklanması: uygulama veri deposuyla konuşmak için ona ihtiyaç duyar; bu yüzden anahtar **şifreli** saklanır, asla düz metin olarak değil. Anahtar, parolanızla mühürlenerek giriş kodunuzun içinde, veri deposundaki şifreli anahtar dosyanızın içinde ve her davetin içinde (o davetin gizli koduyla mühürlenmiş olarak) bulunur. Bir giriş koduna **ve** parolasına ya da bir davet koduna **ve** gizli koduna sahip olan, anahtarı elde edebilir. Bu yüzden sızan bir anahtar iptal edilmeli ve anahtar yenilemek yeni davet çıkarmak anlamına gelir.

## 4. Kod deposunu oluşturun ve Pages'i açın

1. İkinci bir depo oluşturun. Ücretsiz planda GitHub Pages için depo **herkese açık (public)** olmalıdır. Buraya yalnızca uygulama kodu gider, veri gitmez.
2. Depo → Settings → Pages → **Source: GitHub Actions**.
3. Proje kodunu `main` dalına gönderin (push). `.github/workflows/pages.yml` iş akışı testleri ve gizlilik denetimini çalıştırır, uygulamayı derler ve yayınlar.
4. İş akışı bitince site adresi Settings → Pages içinde görünür (örneğin `https://<hesap>.github.io/<kod-deposu>/`).

## 5. Her cihaza kurulum (sıra önemli)

1. Site adresini cihazda **Safari** ile açın.
2. Paylaş → **Ana Ekrana Ekle** işlemini **önce** yapın.
3. Uygulamayı **ana ekrandan** açın ve kurulumu (yönetici) ya da katılmayı (üye) **uygulamanın içinde** yapın. Ana ekran uygulamalarının depolaması Safari'den ayrıdır; kurulumu Safari'de yapıp sonra simgeyi eklerseniz baştan başlamış olursunuz.

## 6. İlk çalıştırma (yönetici)

1. Kilit ekranında "İlk kez mi geliyorsun? Yeni kasa kur" seçeneğini seçin. Dili seçin.
2. "Depo sahibi", "Depo adı" ve "Erişim anahtarı" alanlarını doldurun, ardından "Depoyu denetle". Deponun özel ve erişilebilir olduğunu bildirmelidir.
3. Bir görünen ad, parola ve ilk alanı girin.
4. **Kurtarma ifadesini kâğıda yazın** ve güvenli bir yerde saklayın. Yalnızca bir kez gösterilir ve parolanızı unutursanız geri dönmenin tek yoludur.
5. Sonunda gösterilen **giriş kodunu** kaydedin (diğer cihazlarda parolanızla birlikte gerekir).

## 7. Üye davet etme

1. Ayarlar → Kişiler ve alanlar → "Kullanıcı oluştur", ardından erişebileceği alanları seçin.
2. Bir **davet kodu** ve bir **gizli kod** gösterilir ("Davet kodu", "Gizli kod"). Bunları **iki farklı kanaldan** gönderin (örneğin biri mesajla, biri sesli). Davet **24 saat** geçerlidir.
3. Üye uygulamayı ana ekranından açar, "Davetin var mı? Katıl" der, ikisini girer ve kendi parolasını belirler. Kendi giriş kodunu kaydeder.
4. Yönetici, yeni üyenin paylaşılan alanlara erişebilmesi için sonrasında uygulamayı bir kez açar.

Bir **üye** parolasını unutursa ya da daveti kaybolursa: yalnızca yönetici yardımcı olabilir. Ayarlar → Kişiler ve alanlar → o üyenin yanındaki "Parolayı sıfırla" aynı şekilde yeni davet üretir.

**Yönetici** parolasını unutursa: kilit ekranında "Kurtarma ifadesini kullan"ı seçin, depo bilgilerini ve kâğıda yazdığınız kurtarma ifadesini girin, "Kurtar"a basın ve yeni bir parola belirleyin ("Yeni parola belirle" → "Parolayı kaydet"). Yeni giriş kodunu kaydedin.

## 8. Anahtar yenileme

Anahtarın süresi dolmak üzereyken (uygulama uyarır) ya da iptal ettikten sonra:

1. 3. adımdaki gibi yeni bir anahtar oluşturun.
2. Ayarlar → "Erişim anahtarını güncelle" → "Yeni erişim anahtarı" alanına yapıştırın → "Anahtarı güncelle". Gösterilen yeni giriş kodunu kaydedin.
3. Her üyenin yeni bir davete ihtiyacı vardır: her üye için Ayarlar → Kişiler ve alanlar → "Parolayı sıfırla" ve daveti yukarıdaki gibi gönderin.

Kilidi açtıktan sonra, anahtarın süresinin dolmasına 30 günden az kaldığında yönetici her ekranda bir uyarı görür.

**Anahtarın süresi zaten dolduysa (kilit açılmıyorsa):** kilit açma "Erişim anahtarı reddedildi veya süresi doldu" hatasıyla başarısız olur ve kilit ekranında "Yeni erişim anahtarı" alanı görünür.

1. 3. adımdaki gibi yeni bir anahtar oluşturun.
2. Kilit ekranında parolanızı (ve hatırlanmıyorsa giriş kodunu) girin, anahtarı "Yeni erişim anahtarı" alanına yapıştırın ve "Yeni anahtarla devam et"i seçin. Uygulama önce parolanızı, sonra deponun hâlâ özel olduğunu denetler ve kasayı yeni anahtarla açar.
3. Yeni bir giriş kodu verilir (kendi cihazınızda hatırlanan kodun yerine geçer; PIN yeniden ayarlanmalıdır). Kaydedin: eski giriş kodu artık çalışmaz.
4. Yukarıdaki 3. adımla devam edin (her üye için yeni davet).

Üyeler bunu yapamaz: anahtar yüzünden kilit açılamadığında üye, yöneticiden yeni bir davet ister.

## 9. Ortak veya iş bilgisayarları

- Kilit ekranında **"Ortak veya iş bilgisayarı (iz bırakma)"** seçeneğini seçin. Cihazda hiçbir şey saklanmaz ve uygulama 10 dakika işlem yapılmazsa kendini kilitler.
- **Gizli/incognito pencere** kullanın ve sonra kapatın.
- Panoya dikkat edin: kopyaladığınız her şey (giriş kodu, parolalar) diğer programlarca erişilebilir kalabilir. Sonra panoyu temizleyin.
- Hızlı kilit açma PIN'i yalnızca gelişigüzel erişime karşı korur: PIN kısadır ve cihaz depolamasını kopyalayabilen biri tarafından çevrimdışı denenebilir. Güçlü bir cihaz parolası ve disk şifrelemesi kullanın; yalnızca PIN'e güvenmeyin.

## 10. Yedekler

Ayda bir: Ayarlar → "Yedekler" → "Şifreli yedeği indir" (isterseniz okunabilir ve Excel dışa aktarımını da). Yedekleri veri deposundan farklı bir yerde saklayın. Okunabilir yedekler **şifreli değildir**; dikkatle saklayın.

## 11. İsteğe bağlı: sonradan Cloudflare Pages'e geçiş

Uygulama göreli dosya yolları kullanır ve her statik barındırmada çalışır. Geçmek için Cloudflare Pages'i kod deposuna bağlayın; derleme komutu `npm run build`, çıktı klasörü `dist`. Ardından kod deposunu **özel** yapabilirsiniz. Veri deposu ve anahtarlar etkilenmez.
