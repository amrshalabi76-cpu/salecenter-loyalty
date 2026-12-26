# نظام ولاء سيل سنتر · Sale Center Loyalty

بطاقة أختام رقمية للزبائن على **Apple Wallet** و**Google Wallet**، مع:
- شاشة كاشير بتشتغل مع ماسح الباركود.
- لوحة تحكم بتقدر تعدّل منها الجوائز والقواعد.

---

## كيف بيشتغل النظام

1. **التسجيل:** الزبون بيصوّر كود البوستر عند الكاونتر (`/poster`)، وبيكتب اسمه ورقمه، وبيضيف البطاقة للـ Wallet.
2. **الختم:** الكاشير بيمسح الكود عن شاشة جوال الزبون بالماسح، وبيضغط «+ أضف ختم».
3. **تحديث البطاقة:** البطاقة بتتحدث لحالها على جوال الزبون، وبيوصله إشعار «باقيلك ختمين للهدية».
4. **الهدية:** لما يكمّل الأختام بتصير الهدية جاهزة، والكاشير بيضغط «سلّم الهدية».
5. **إشعار القرب:** لما الزبون يمر جنب المحل، بيطلع إشعار البطاقة على شاشة القفل.
6. **العروض:** من لوحة التحكم بتقدر تبعت عرض لكل الزبائن، وبيوصلهم كإشعار.

| الصفحة | الرابط | لمين |
|---|---|---|
| تسجيل زبون | `/join` | الزبون (من كود البوستر) |
| بطاقة الزبون | `/c/<token>` | الزبون (فيها زر Apple/Google Wallet) |
| رابط «ابعت لصاحبك» | `/j/<code>` | صاحب الزبون (صفحة التسجيل نفسها) |
| الكاشير | `/cashier` | الموظف (برمز PIN) |
| لوحة التحكم | `/admin` | المدير (بكلمة سر) |
| بوستر الكاونتر | `/poster` | للطباعة |

### شو بتقدر تعدّل من لوحة التحكم
- **الجوائز والقواعد:**
  - اسم الهدية وقيمتها ووصفها.
  - عدد الأختام المطلوبة للهدية (2 لـ 12).
  - أقل قيمة فاتورة للختم.
  - عدد الأختام لكل شراء، والحد اليومي للزبون.
  - أختام هدية عند التسجيل.
  - مدة التراجع المسموحة للكاشير.
  - كل تعديل بيتحدّث على بطاقات كل الزبائن تلقائياً.
- **الرسائل:**
  - نص إشعار القرب من المحل.
  - نص إشعار جهوزية الهدية.
  - الشروط.
  - إرسال عرض لكل الزبائن.
- **الزبائن:**
  - بحث، وتعديل البيانات، وتعديل الرصيد يدوياً.
  - تسليم هدية، وحذف زبون.
  - إرسال رابط البطاقة على واتساب.
  - تنزيل قائمة الزبائن كملف Excel.
- **الفروع (فرعين أو أكثر):**
  - بطاقة الزبون وحدة وبتشتغل بكل الفروع.
  - الكاشير بيختار فرعه لما يدخل، وكل ختم أو هدية بيتسجل على فرعه.
  - بالرئيسية في جدول لكل فرع: أختام اليوم و30 يوم، والمبيعات، والتسجيل، والهدايا.
  - السجل بيتفلتر حسب الفرع.
  - لكل فرع بوستر خاص، فبنعرف الزبون من وين سجّل.
  - لكل فرع موقع، وإشعار القرب بيذكر اسم الفرع، مثلاً «قريب من {branch}؟». في زر «📍 موقعي» لكل فرع.
- **السجل:** كل عملية، مين عملها ومتى.
- **الإعدادات:** اسم المحل، طرق التواصل، رمز الكاشير، البوستر، وحالة الربط مع Apple وGoogle.

### ربط المتجر (ختم تلقائي)
من **لوحة التحكم ← ربط المتجر**. النظام بيدخل على لوحة salecenter.ps بمستخدم بيشوف «الطلبات» و«نقاط المبيعات» بس، وبيقرأ:
- مبيعات الـPOS كل دقيقة تقريباً.
- الطلبات الأونلاين اللي صارت «تم التسليم» كل 5 دقائق (بدون رسوم التوصيل، وبدون طلبات الجملة).

في 3 أوضاع: مطفي، تجربة (بيسجّل شو كان بيصير بدون أختام)، وشغّال. البيعات اللي قبل التشغيل ما بتنحسب، وكل فاتورة بتنحسب مرة وحدة. المرتجع أو المحذوف بيرجع ختمه خلال ساعتين تقريباً. إذا القراءة وقفت بيطلع تنبيه بالرئيسية، و`/health` بيرجّع `storeLink: "stopped"`. الكود: `src/store-link.js`.

**هدية الأختام من البيع:** الكاشير بيكتب قيمة الهدية (مثلاً 100) بخانة «خصم خاص» مع رقم الجوال. إذا الزبون عنده هدية جاهزة من بيعة قبلها، الهدية بتتسجّل «مستلمة» لحالها مع رقم البيعة والفرع، وبتطلع بتقرير «هدايا الولاء من البيع» (وبملف `gifts.csv`). نفس الخصم بدون هدية جاهزة بيطلع تنبيه بس، وما بيلمس البطاقة. إذا انحذفت البيعة الهدية بترجع للزبون. الهدية بتنفع على فاتورة 200 ₪ أو أكثر قبل الخصم (قابل للتعديل من «الجوائز والقواعد»). على فاتورة أقل بتنحسب مستلمة، وبيطلع تنبيه.

### جيب صاحبك
ببطاقة الزبون زر «ابعت لصاحبك» بيبعت رابطه على واتساب. صاحبه بيسجّل من الرابط، وبعد أول فاتورة إله بـ200 ₪ أو أكثر بينزل ختم لكل واحد، زيادة على ختم التسجيل وختم الفاتورة. الكود: `src/referrals.js`.
- الصاحب لازم يكون رقم جديد، وبينحسب لزبون واحد بس. الفاتورة لازم تكون بعد التسجيل.
- لحد 5 أصحاب بالشهر للزبون. بعدها الصاحب بياخد ختمه، والزبون لأ.
- إذا انحذفت البيعة بيرجعوا الختمين، والصاحب بيرجع يستنى أول فاتورة. إذا الختم صار هدية واستُعملت، بتطلع «بدها مراجعة».
- الرابط فيه كود عشوائي، بدون رقم الزبون. صاحبه بيشوف اسمه الأول بس.
- من «الجوائز والقواعد» بتغيّر الـ200 والـ5 وبتطفي الزر. و«جيب صاحبك» بلوحة التحكم بتبيّن مين جاب مين.

### حماية من التلاعب
- كل زبون بياخد ختم واحد باليوم كحد أقصى. الحد قابل للتعديل، والمدير بس بيقدر يتجاوزه.
- الكاشير بيقدر يتراجع عن آخر عملية بس، وخلال 10 دقائق (المدة قابلة للتعديل).
- كل عملية متسجلة باسم الموظف.
- رقم الجوال ما بيتكرر. لو حدا حاول يسجل برقم موجود، ما بتنفتح بطاقة الزبون الأصلي.

---

## التشغيل من المتصفح (بدون أوامر)

1. **السيرفر:**
   1. اعمل سيرفر Ubuntu 24.04 على Hetzner.
   2. بخانة **Cloud config** الصق محتوى `deploy/cloud-init.yaml`، وعدّل فيه رابط GitHub وكلمة سر المدير والدومين.
   3. السيرفر بيركّب حاله لحاله خلال 5-10 دقائق.
2. **الدومين:** سجل A لـ `loyalty.salecenter.ps` بيأشّر على عنوان السيرفر.
3. **Apple Wallet:** من **لوحة التحكم ← الإعدادات ← تشغيل Apple Wallet**:
   1. نزّل `pass.csr` من الصفحة.
   2. ارفعه عند Apple، ونزّل منهم `pass.cer`.
   3. ارفع `pass.cer` بنفس الصفحة. بيشتغل فوراً.
   - **بدون حساب Apple:** من نفس الصفحة، حط مفتاح [WalletWallet](https://www.walletwallet.dev/) (خطة Pro). لما ترفع شهادتك بعدين، البطاقات الجديدة بتطلع باسمك، والقديمة بتضل تتحدّث عن طريقهم.
4. **Google Wallet:** من نفس الصفحة، Issuer ID وملف JSON.

## التشغيل السريع (بالسكربتات الجاهزة)

على سيرفر Ubuntu 24.04 جديد:

```bash
# 1) ارفع ملف المشروع على السيرفر وفكّه
scp salecenter-loyalty-server.zip root@SERVER_IP:/root/
ssh root@SERVER_IP
apt-get install -y unzip && unzip salecenter-loyalty-server.zip -d salecenter && cd salecenter

# 2) تركيب كل إشي (Docker + https + نسخ احتياطي). بيطبعلك كلمة سر لوحة التحكم
bash deploy/setup.sh loyalty.salecenter.ps

# 3) شهادة Apple: بيعمل ملف pass.csr ترفعه على موقع Apple
cd /opt/salecenter-loyalty && bash deploy/apple-csr.sh

# 4) بعد ما تنزّل pass.cer من Apple وترفعه على السيرفر
bash deploy/apple-cert.sh /root/pass.cer
```

السكربت الأخير بيتأكد إن الشهادة مطابقة، وبينزّل شهادة Apple الوسيطة، وبيعبّي الإعدادات لحاله، وبيشغّل Apple Wallet.

## التشغيل خطوة بخطوة (يدوي)

### 1) السيرفر والدومين
النظام لازم يكون على سيرفر عليه **https**، لأن Apple ما بتحدّث البطاقات بدونه.

- **الأسهل:** سيرفر VPS صغير، تكلفته تقريباً 5$ بالشهر (مثل Hetzner أو DigitalOcean)، عليه Docker.
- **الدومين:** دومين فرعي مثل `loyalty.salecenter.ps`، بسجل A بيأشّر على عنوان السيرفر.
- **شهادة https:** ركّب **Caddy** قدام النظام، وهو بيعمل الشهادة لحاله:

```
# /etc/caddy/Caddyfile
loyalty.salecenter.ps {
  reverse_proxy 127.0.0.1:3000
}
```

بعدها جهّز ملف الإعدادات وشغّل النظام:

```bash
cp .env.example .env     # عبّي القيم
docker compose up -d --build
```

### 2) Apple Wallet (حساب Apple Developer بـ 99$ بالسنة)
1. سجّل على [developer.apple.com](https://developer.apple.com/programs/) كمنظمة أو كفرد.
2. روح على **Certificates, Identifiers & Profiles** ثم **Identifiers**، واعمل **Pass Type ID** جديد، مثلاً `pass.ps.salecenter.loyalty`.
3. اعمل طلب شهادة على جهازك:
   ```bash
   openssl req -new -newkey rsa:2048 -nodes -keyout certs/signerKey.pem -out pass.csr -subj "/CN=Sale Center Pass"
   ```
4. افتح الـ Pass Type ID، واضغط **Create Certificate**، وارفع `pass.csr`، ونزّل `pass.cer`.
5. حوّل الشهادة لـ PEM:
   ```bash
   openssl x509 -inform DER -in pass.cer -out certs/signerCert.pem
   ```
6. نزّل شهادة Apple الوسيطة **WWDR G4** من [apple.com/certificateauthority](https://www.apple.com/certificateauthority/) (الملف `AppleWWDRCAG4.cer`):
   ```bash
   openssl x509 -inform DER -in AppleWWDRCAG4.cer -out certs/wwdr.pem
   ```
7. عبّي `APPLE_PASS_TYPE_ID` و`APPLE_TEAM_ID` بملف `.env`. الـ Team ID موجود بأعلى صفحة الحساب.

نفس الشهادة بتُستخدم لإرسال إشعارات التحديث (APNs)، فما في داعي لأي إشي إضافي.

### 3) Google Wallet (مجاني)
1. ادخل على [pay.google.com/business/console](https://pay.google.com/business/console)، واعمل حساب **Google Wallet API**، وخذ **Issuer ID**.
2. من [console.cloud.google.com](https://console.cloud.google.com):
   1. اعمل مشروع.
   2. فعّل **Google Wallet API**.
   3. اعمل **Service account**.
   4. نزّل مفتاح JSON وحطه في `certs/google-service-account.json`.
3. ارجع لكونسول Google Wallet. من **Users**، أضف إيميل الـ service account بصلاحية **Developer**.
4. عبّي `GOOGLE_ISSUER_ID` بملف `.env`.
5. بالبداية الحساب بيكون **Demo mode**: بس الإيميلات اللي بتضيفها كـ test users بتقدر تحفظ البطاقة. اطلب **Publishing access** من الكونسول لحتى يشتغل لكل الناس. المراجعة بتاخد كم يوم.

### 4) أول تشغيل
1. افتح `/admin` وادخل بكلمة السر `ADMIN_PASSWORD`. بتقدر تغيّرها من **الإعدادات**، «تغيير كلمة السر». إذا نسيتها، شغّل على السيرفر `docker compose exec loyalty node deploy/reset-admin-password.js` وبترجع كلمة السر اللي بملف `.env`.
2. من **الإعدادات** حدد **رمز الكاشير**، وعبّي أرقام التواصل.
3. من **الجوائز والقواعد** حدد الهدية وعدد الأختام.
4. من **الفروع والموقع** اكتب أسماء الفرعين وموقع كل واحد. أسهل طريقة: افتح الصفحة وانت بكل فرع، واضغط «📍 موقعي» جنب اسمه.
5. اطبع بوستر لكل فرع من زر «البوستر» جنب الفرع، وحطه عند الكاشير.

### 5) جهاز الكاشير
- افتح `/cashier` على كمبيوتر الكاشير، وادخل باسم الموظف والرمز.
- **ماسح الباركود** بيشتغل مباشرة: امسح كود الزبون والنظام بيلقاه لحاله، حتى لو لغة الكيبورد عربي.
- **قارئ NFC:**
  1. افتح الزبون واضغط «ربط بطاقة NFC».
  2. قرّب البطاقة من القارئ.
  3. بعد الربط، بطاقة الـ NFC بتشتغل بدل الكود.
- **بدون ماسح:** من التابلت أو الجوال بتقدر تستخدم «مسح بالكاميرا».

### 6) النسخ الاحتياطي
كل البيانات موجودة بملف واحد: `data/loyalty.db`. اعمل نسخة يومية:
```bash
0 3 * * * /path/to/loyalty-server/scripts-backup.sh
```

---

## English (developer notes)

- **Stack:** Node.js 22, Express 5, SQLite (better-sqlite3), sharp, passkit-generator, google-auth-library.
  - No build step; the frontend is plain HTML/JS in `public/`.
- **Code layout:** `src/`
  - `core.js`: stamp, redeem and undo logic, with snapshots.
  - `settings.js`: admin-editable settings, validated and clamped.
  - `apple.js`: pkpass generation, the PassKit web service and APNs push.
  - `hosted.js`: Apple Wallet through WalletWallet while there is no Apple certificate; updates go through a queue in SQLite.
  - `google.js`: loyalty class/object, save JWT, PATCH updates and `addMessage`.
  - `wallet.js`: debounced sync of both wallets on every change.
- **Apple web service:** mounted at `/wallet/apple/v1/...`. `webServiceURL` is only written when `PUBLIC_URL` is https.
- **Tests:** `npm test` (node:test + supertest).
  - Throwaway certificates are generated with openssl.
  - The pkpass signature is checked.
  - APNs is mocked with a local HTTP/2 server; the Google API client is stubbed.
- **Scanner input:**
  - Global keystroke buffer: fast bursts that end with Enter.
  - Normalises Arabic-Indic digits and Arabic-layout hex letters for NFC UIDs.
  - Matches on 8-digit code, NFC UID, phone or card URL.
