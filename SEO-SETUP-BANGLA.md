# Danger Zone SEO — বসানোর নিয়ম (v3)

## এই version-এ যা যোগ হয়েছে
- Homepage-এর নতুন title ও description (Bangla + English)
- Canonical URL, Open Graph, Twitter card, WebSite/Organization schema
- `/robots.txt` — Google-কে sitemap-এর ঠিকানা জানায়, admin/api বন্ধ রাখে
- `/sitemap.xml` — homepage + সব visible app-এর page নিজে নিজে তৈরি হয়
- প্রতিটা app page-এ (`/app/app-name`) server থেকে app-এর নাম, version, বিবরণ,
  ছবি আর SoftwareApplication schema বসে — Google সরাসরি পড়তে পারে
- Admin panel-এ `noindex`, www থেকে মূল domain-এ redirect, favicon

আগের সব feature হুবহু আগের মতোই আছে। Database, banner, notice, password — কিছুই বদলায়নি।

## Deploy (Render)
1. এই zip-এর code আগের মতোই Render-এ deploy করুন
2. Build Command: `npm install`
3. Start Command: `npm start`
4. `DATABASE_URL` আগেরটাই থাকবে — বদলাবেন না
5. (ঐচ্ছিক) Environment-এ `SITE_URL=https://dangerzone.cyou` দিতে পারেন;
   না দিলেও default হিসেবে এটাই ব্যবহার হবে

Deploy-এর পর নিজে দেখে নিন:
- https://dangerzone.cyou/robots.txt
- https://dangerzone.cyou/sitemap.xml

## Google Search Console (একবারই করতে হয়)
1. https://search.google.com/search-console — নিজের Google account দিয়ে login করুন
2. "Add property" → **URL prefix** → `https://dangerzone.cyou/` দিন
3. Verification-এর জন্য **HTML tag** পদ্ধতি বেছে নিন, Google একটা
   `<meta name="google-site-verification" content="...">` tag দেবে
4. সেই tag-টা Muse-কে পাঠান — Muse code-এ বসিয়ে নতুন zip দেবে,
   deploy হলেই "Verify" চাপলে হয়ে যাবে
   (অথবা domain যেখানে কেনা, সেখানে DNS TXT record বসিয়েও verify করা যায়)
5. Verify হলে বাম দিকে **Sitemaps** → `sitemap.xml` লিখে Submit করুন
6. উপরের search box-এ `https://dangerzone.cyou/` লিখে Enter →
   **Request indexing** চাপুন

## মনে রাখবেন
- Google-এ আসতে সাধারণত কয়েক দিন থেকে কয়েক সপ্তাহ লাগে
- শুধু "Danger Zone" লিখলে উপরে আসা কঠিন (অনেক বড় site আছে);
  "Danger Zone apps", "Danger Zone premium app download", "dangerzone.cyou"
  — এই search-গুলোতে উপরে ওঠাই আসল লক্ষ্য
- যত বেশি app, প্রতিটার ভালো বিবরণ, আর Facebook/YouTube থেকে যত বেশি
  link share — তত তাড়াতাড়ি উপরে উঠবে
