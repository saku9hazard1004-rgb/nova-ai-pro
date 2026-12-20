# NOVA AI

برنامه‌ی اندروید NOVA AI (چت، تصویر، ویدیو، پروژه‌ساز). APK به‌صورت خودکار با GitHub Actions ساخته می‌شود.

دانلود: بخش Releases ← فایل `NOVA-AI.apk`

بعد از نصب: تنظیمات ← اتصال به سرویس هوش مصنوعی، و آدرس API، مدل و کلید را وارد کنید (OpenAI، OpenRouter، Gemini و ...).

## اتصال بدون کلید در برنامه
فایل `worker/worker.js` را روی Cloudflare Workers بگذارید، کلید Gemini را در Secret با نام `GEMINI_API_KEY` ذخیره کنید، و آدرس Worker را در `www/config.js` (فیلد proxy) بنویسید.
