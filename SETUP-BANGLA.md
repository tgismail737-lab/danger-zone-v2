# Website স্থায়ী করার নির্দেশ (Render free-তে data আর মুছবে না)

## কেন data মুছত?
Render free-তে server sleep/restart হলে website-এর ভেতরের file মুছে যায়।
আগে data (SQLite) আর upload করা ছবি/APK website-এর ভেতরেই থাকত, তাই মুছে যেত।
এখন সব data বাইরের free database-এ (Neon PostgreSQL) থাকবে — restart হলেও মুছবে না।
ছবি, icon, banner (ছবি/video) আর APK-ও database-এই save হবে।

## ধাপ ১: Neon-এ free database বানাও
1. https://neon.tech -এ যাও, Google/GitHub দিয়ে sign up করো (free)।
2. "Create project" দাও, নাম দাও যেমন `dangerzone`, region কাছেরটা বেছে নাও।
3. Project তৈরি হলে "Connection string" দেখাবে, এমন:
   `postgresql://user:password@ep-xxxx.aws.neon.tech/neondb?sslmode=require`
4. এই পুরো লেখাটা copy করে রাখো। এটাই তোমার DATABASE_URL।
   **এটা কারো সঙ্গে share করবে না, chat-এও পাঠাবে না।**

## ধাপ ২: নতুন code GitHub-এ তোলো
1. এই zip-এর সব file তোমার GitHub repo-তে upload করো (আগের file-গুলোর বদলে)।
   - `server.js`, `db.js`, `package.json`, `public/` folder — সব।
   - `node_modules` upload করার দরকার নেই।
2. Commit করো।

## ধাপ ৩: Render-এ DATABASE_URL বসাও
1. Render dashboard-এ তোমার website service-এ যাও।
2. বাঁদিকে **Environment**-এ যাও।
3. **Add Environment Variable**:
   - Key: `DATABASE_URL`
   - Value: Neon থেকে copy করা connection string
4. চাইলে আরও দুটো বসাতে পারো (প্রথম admin-এর জন্য):
   - `ADMIN_USERNAME` = তোমার পছন্দের username
   - `ADMIN_PASSWORD` = তোমার পছন্দের শক্ত password
   (না বসালে প্রথমবার username `admin`, password `admin123` হবে — login করে সঙ্গে সঙ্গে বদলে নেবে।)
5. Save করো। Render নিজে থেকে নতুন deploy শুরু করবে।
   Build command: `npm install` । Start command: `npm start` ।

## ধাপ ৪: যাচাই করো
1. Deploy শেষ হলে website খোলো।
2. `/admin/`-এ login করো, একটা app/banner add করো।
3. কিছুক্ষণ অপেক্ষা করে (server sleep হওয়ার পর) আবার website খোলো —
   add করা জিনিস থাকবে, মুছবে না। ✅

## Banner সম্পর্কে
- Admin panel-এর **Banner** অংশে এখন **একাধিক banner** add করা যায়।
- ছবি upload করা যায়, আবার **video**-ও: ছোট MP4/WebM (সর্বোচ্চ 20MB) upload,
  অথবা বড় video হলে **YouTube link** বসালেই হবে।
- Homepage-এ banner-গুলো ৫ সেকেন্ড পরপর বদলে বদলে দেখাবে (slider)।
- Hide/Show আর Delete-ও আছে। সবই database-এ স্থায়ী।

## Password সম্পর্কে
- Admin panel-এ **Change Password** থেকে password বদলানো যায়।
- নতুন password database-এ save হয়, restart-এর পর পুরনো password ফিরে আসবে না।
- Password ভুলে গেলে: Render-এর Environment-এ `ADMIN_PASSWORD` বদলে দিলে হবে না
  (ওটা শুধু প্রথমবার কাজ করে)। তখন Neon database থেকে admins table মুছে
  redeploy করলে নতুন admin তৈরি হবে — দরকার হলে সাহায্য চেয়ো।

## খেয়াল রাখো
- Neon free database-এ মোট জায়গা প্রায় **0.5 GB**। ছবি/banner-এর জন্য যথেষ্ট,
  কিন্তু অনেক বড় APK (যেমন 100MB+) upload করলে জায়গা তাড়াতাড়ি ভরে যাবে।
  বড় APK-র জন্য বাইরে (যেমন Google Drive/GitHub release) রেখে link ব্যবহার করা ভালো।
- Render free-তে server এখনো sleep হবে, তাই অনেকক্ষণ পর প্রথমবার website খুলতে
  ৩০-৫০ সেকেন্ড দেরি হতে পারে। কিন্তু **data আর মুছবে না**।
